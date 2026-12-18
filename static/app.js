
// ── State ─────────────────────────────────────────────────────
let selectedFiles = [];   // hojas del albarán, en orden
let lastData       = null;   // full albaran response
let _renderBanner  = null;   // función de re-render de la totales-banner (si existe)
// PDF del albarán (hojas unidas, fotos a 200 DPI) para el contenedor Albaran_PDF: {nombre, b64}.
// Va aparte de lastData (no cabe en localStorage): se guarda en IndexedDB con la misma clave
// de sesión (sesion.js) y "Recuperar" lo devuelve. Si IndexedDB falla, se recupera sin PDF.
let _pdfAlbaran    = null;

// ── FileMaker → WebViewer ─────────────────────────────────────
// Objeto Web Viewer en FM: nombre = "ia"  (Perform JavaScript → recibirDatos)
// URL del visor: "http://[IP]:5000"  (sin parámetros; FM inyecta datos via JS)
const fmParams = Object.fromEntries(new URLSearchParams(window.location.search));

// Líneas de OC pendientes enviadas desde FM: { lineaId: {Gr, An, Marca}, ... }
// Clave = __Lineas_OrdenCompra_ID; permite vincular cada línea extraída con su record FM.
let fmLineas  = null;
let fmRecepId = fmParams.id_recepcion ?? null;

if (fmParams.lineas) {
  try {
    let raw = fmParams.lineas;
    // Algunos entornos FM double-encodan la URL (%257B en lugar de %7B)
    if (raw.includes('%')) { try { raw = decodeURIComponent(raw); } catch {} }
    const parsed  = JSON.parse(raw);
    const entries = Object.entries(parsed);
    // Detectar formato anidado FM: { RecepId: { LineaId: { props } } }
    // FileMaker JSONSetElement crea objetos anidados cuando las claves llevan punto
    if (
      entries.length === 1 &&
      typeof entries[0][1] === 'object' && entries[0][1] !== null &&
      Object.values(entries[0][1]).some(v => typeof v === 'object' && v !== null)
    ) {
      if (!fmRecepId) fmRecepId = entries[0][0];   // "53214"
      fmLineas = entries[0][1];                     // { "4962": {...}, "4963": {...} }
    } else {
      fmLineas = parsed;
    }
  } catch { console.warn('[FM] param "lineas" no es JSON válido:', fmParams.lineas); }
}

// Administrador (?admin=1, lo calcula FM): muestra ⚡ y "✓ Verificar todas". MODO_PRUEBAS los
// activa también fuera de FM. La URL se puede editar a mano: esto solo oculta botones, no protege
const modoAdmin = window.MODO_PRUEBAS || fmParams.admin === '1';
if (modoAdmin) {
  const btnTest = document.getElementById('sm-test-all-btn');
  btnTest.hidden = false;
  btnTest.style.display = '';
}

// Modo cliente (capa Recepcionar_Material_Cliente_ipad_IA): no hay OC. FM manda el artículo
// que se recepciona (?id_articulo=UB_GCodigoArticulo&articulo=UB_GDescripcionArticulo) y hace
// de única "línea FM". Gramaje y ancho salen de la descripción ("… 90 gr 860 mm …"); la marca
// no se usa. Al guardar, el JSON va a Recepcion_Material::json_Recepcion vía script FM.
const fmArticuloId = fmParams.id_articulo || null;
if (fmArticuloId) {
  let desc = fmParams.articulo ?? '';
  // Igual que en "lineas": FM puede codificar la URL dos veces. Sin esto "90%20gr" daría 20 g/m²
  if (/%[0-9A-F]{2}/i.test(desc)) { try { desc = decodeURIComponent(desc); } catch {} }
  desc = desc.trim();
  fmLineas = { [fmArticuloId]: { ..._specDeDescripcion(desc), Desc: desc } };
}

function _specDeDescripcion(desc) {
  const gr = desc.match(/(\d+)\s*gr?\b/i);
  const an = desc.match(/(\d+)\s*mm\b/i);
  return { Gr: gr ? Number(gr[1]) : null, An: an ? Number(an[1]) : null };
}

/**
 * Punto de entrada desde FileMaker en Windows (CEF no permite fileInput.files).
 * El script FM lee el PDF con Insert File, lo codifica con Base64Encode() y llama:
 *   Perform JavaScript in Web Viewer [ "ia"; "recibirArchivo"; $nombre; $base64 ]
 */
function recibirArchivo(nombre, base64) {
  try {
    const b64 = base64.replace(/^data:[^;]+;base64,/, '');
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    const MIMES = { pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png' };
    let ext = (nombre || '').toLowerCase().split('.').pop();
    // Una foto del contenedor (FM Go) puede venir sin extensión: se deduce del contenido,
    // porque /upload solo admite .pdf/.jpg/.png por el nombre
    if (!MIMES[ext]) {
      ext = buf[0] === 0x25 && buf[1] === 0x50 ? 'pdf'          // %P(DF)
          : buf[0] === 0xFF && buf[1] === 0xD8 ? 'jpg'
          : buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : 'pdf';
      nombre = (nombre || 'albaran').replace(/\.[^.]*$/, '') + '.' + ext;
    }
    setFile(new File([buf.buffer], nombre, { type: MIMES[ext] }));
  } catch(e) {
    showError('Error al recibir el archivo desde FileMaker: ' + e.message);
  }
}

/**
 * Punto de entrada desde FileMaker (Perform JavaScript in Web Viewer).
 * El script FM llama a: recibirDatos($json)
 *
 * FileMaker JSONSetElement interpreta los PUNTOS como rutas de objeto anidadas,
 * por lo que "$RecepId.$LineaId.An" produce JSON ANIDADO, no claves planas:
 *
 *   Formato anidado FM (nuevo):  { RecepId: { LineaId: { An, Gr, Marca, OC, Linea, Linea_id } } }
 *   Formato plano legacy:        { "LineaId.An": 860, "LineaId.Gr": 70, … }
 *   Formato directo (accion):    { LineaId: { An, Gr, … } }  — sin RecepId wrapper
 */
function recibirDatos(jsonStr) {
  let raw;
  try { raw = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr; }
  catch { console.warn('[FM] recibirDatos: JSON inválido:', jsonStr); return; }

  if ('accion' in raw) { receiveFMData(jsonStr); return; }
  if (raw.id_recepcion != null) fmRecepId = String(raw.id_recepcion);

  const dataEntries = Object.entries(raw).filter(([k]) => k !== 'id_recepcion' && k !== 'accion');

  if (dataEntries.some(([k]) => k.includes('.'))) {
    // Formato plano legacy: claves con punto → "LineaId.Campo"
    const nested = {};
    for (const [key, val] of dataEntries) {
      const parts = key.split('.');
      if (parts.length >= 2) {
        (nested[parts[0]] ??= {})[parts.slice(1).join('.')] = val;
      }
    }
    fmLineas = nested;

  } else if (
    dataEntries.length === 1 &&
    typeof dataEntries[0][1] === 'object' && dataEntries[0][1] !== null &&
    Object.values(dataEntries[0][1]).some(v => typeof v === 'object' && v !== null)
  ) {
    // Formato anidado FM (nuevo): { RecepId: { LineaId: { props } } }
    // JSONSetElement usa los puntos como ruta → genera esta estructura de 2 niveles
    const [outerKey, outerVal] = dataEntries[0];
    if (!fmRecepId) fmRecepId = outerKey;
    fmLineas = outerVal;  // { LineaId: { An, Gr, Marca, OC, Linea, Linea_id } }

  } else {
    // Formato directo: { LineaId: { props } } sin RecepId wrapper
    fmLineas = Object.fromEntries(dataEntries);
  }

  console.log('[FM] recibirDatos — recepId:', fmRecepId, 'lineas:', fmLineas);
  renderFMContextBanner();
  if (lastData) { matchFMLineas(lastData.ordenes); renderResults(lastData); }
}

/**
 * Manejador de acciones FM (reset, scan, info, lineas).
 * Llamado directamente o desde recibirDatos cuando el JSON incluye campo "accion".
 */
function receiveFMData(jsonStr) {
  let data;
  try { data = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr; }
  catch { console.warn('[FM] JSON inválido:', jsonStr); return; }

  console.log('[FM] Datos recibidos:', data);

  // Almacenar por si se necesitan en el flujo
  Object.assign(fmParams, data);

  switch (data.accion) {
    case 'scan':
      if (lastData) openGlobalScanModal(lastData, null);
      break;
    case 'reset':
      resetUpload({ borrarSesion: true });   // FM lo pide explícitamente: también la guardada
      break;
    case 'info':
      console.log('[FM] Estado actual:', { lastData, fmParams, fmLineas });
      break;
    case 'lineas':
      // FM envía las líneas de OC pendientes para vincularlas con el albarán extraído
      try {
        fmLineas = typeof data.lineas === 'string' ? JSON.parse(data.lineas) : data.lineas;
        if (data.id_recepcion != null) fmRecepId = String(data.id_recepcion);
        if (lastData) { matchFMLineas(lastData.ordenes); renderResults(lastData); }
      } catch { console.warn('[FM] lineas inválidas:', data.lineas); }
      break;
  }
}

// ── Elements ──────────────────────────────────────────────────
const dropZone      = document.getElementById('drop-zone');
const fileInput     = document.getElementById('file-input');
const pickBtn    = document.getElementById('pick-btn');
const dzEmpty    = document.getElementById('dz-empty');
const dzReady    = document.getElementById('dz-ready');
const dzFilename = document.getElementById('dz-filename');
const dzMeta     = document.getElementById('dz-meta');
const analyzeBtn = document.getElementById('analyze-btn');
const cancelBtn     = document.getElementById('cancel-btn');
const loadingEl     = document.getElementById('loading');
const errorBox      = document.getElementById('error-box');
const resultsEl     = document.getElementById('results');
const uploadSection = document.getElementById('upload-section');

const jsonModal     = document.getElementById('json-modal');
const jsonPre       = document.getElementById('json-pre');
const modalBadge    = document.getElementById('modal-badge');
const copyBtn       = document.getElementById('copy-btn');
const downloadBtn   = document.getElementById('download-btn');
const copyStatus    = document.getElementById('copy-status');

// ── Upload zone ────────────────────────────────────────────────
// El input cubre el botón (.pick-wrap): el clic llega directo al input sin JS.
// El handler en dropZone cubre clicks fuera del .pick-wrap (área libre del drop zone).
dropZone.addEventListener('click', e => {
  // Con archivos cargados la zona ya no abre el selector: hay botones propios (+ Añadir otra hoja).
  // (Además, los botones de la lista se repintan y salen del DOM antes de llegar aquí.)
  if (selectedFiles.length || e.target.closest('button, #dz-ready')) return;
  if (!e.target.closest('.pick-wrap')) fileInput.click(); // en FM Windows lo intercepta el handler de abajo
});

// FM Pro en Windows (CEF) no abre el diálogo de input[file]: se delega en un script FM
// que selecciona/escanea el archivo y lo devuelve con recibirArchivo(nombre, base64).
// En iPad (FM Go) y en navegadores el input nativo funciona, así que no se intercepta.
const FM_SCRIPT_SELECCIONAR = 'seleccionar_albaran';
function _esFMWindows() {
  return typeof FileMaker !== 'undefined' && /Windows/i.test(navigator.userAgent);
}
// El aviso sobre la Fototeca solo aplica a FileMaker Go (iPad)
if (_esFMWindows()) document.getElementById('go-warning')?.setAttribute('hidden', '');
fileInput.addEventListener('click', e => {
  if (!_esFMWindows()) return;
  e.preventDefault();
  try { FileMaker.PerformScript(FM_SCRIPT_SELECCIONAR, String(fmRecepId ?? '')); }
  catch (err) { showError('No se pudo llamar al script FM "' + FM_SCRIPT_SELECCIONAR + '": ' + err.message); }
});

// Al abrir el visor desde el ERP: si la recepción ya tiene el albarán en el contenedor
// Albaran_PDF (foto de 1 hoja), el script FM lo devuelve con recibirArchivo y queda como
// hoja 1. No se analiza solo: el bobinero pulsa "Analizar" (y puede añadir más hojas).
// Se pide desde la web y no lo empuja FM: así el visor ya está cargado cuando llega.
// El objeto FileMaker puede inyectarse unos ms después de cargar → se espera hasta 5 s.
const FM_SCRIPT_CONTENEDOR  = 'cargar_albaran_guardado';
const FM_SCRIPT_GUARDAR_PDF = 'guardar_albaran_pdf';   // al guardar: PDF unido → Albaran_PDF
(function pedirAlbaranContenedor(intentos = 25) {
  if (typeof FileMaker === 'undefined') {
    if (intentos > 0) setTimeout(() => pedirAlbaranContenedor(intentos - 1), 200);
    return;
  }
  if (fmParams.accion === 'reset' || selectedFiles.length) return;
  try { FileMaker.PerformScript(FM_SCRIPT_CONTENEDOR, String(fmRecepId ?? '')); }
  catch (err) { console.warn('[FM] No se pudo llamar a "' + FM_SCRIPT_CONTENEDOR + '":', err); }
})();

function _handleFileSelected() {
  if (!fileInput.files || !fileInput.files.length) return;
  addFiles(Array.from(fileInput.files));
  fileInput.value = '';   // evita duplicados (input+change) y permite re-elegir el mismo archivo
}
fileInput.addEventListener('change', _handleFileSelected);
fileInput.addEventListener('input',  _handleFileSelected);

dropZone.addEventListener('dragover', e => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', e => {
  if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('drag-over');
});
// Soltar un archivo en CUALQUIER punto de la página: si no se intercepta, el navegador
// abre el PDF y se pierde la interfaz. Se acepta como hoja solo si se está en la pantalla de subida.
window.addEventListener('dragover', e => {
  if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
});
window.addEventListener('drop', e => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  if (uploadSection.style.display === 'none') return;   // analizando o viendo resultados
  if (e.dataTransfer.files.length) addFiles(Array.from(e.dataTransfer.files));
});

cancelBtn.addEventListener('click', () => resetUpload());
analyzeBtn.addEventListener('click', () => analyze(selectedFiles));
// El clic programático también pasa por el handler FM Windows de fileInput
document.getElementById('add-page-btn').addEventListener('click', () => fileInput.click());

// ── Upload helpers ─────────────────────────────────────────────
const _ALLOWED_TYPES = ['.pdf', '.jpg', '.jpeg', '.png'];
const _MAX_FILES = 10;   // debe coincidir con _MAX_PAGINAS_ARCHIVOS en app.py
const _fmtSize = n => n < 1024 * 1024
  ? `${Math.round(n / 1024)} KB`
  : `${(n / 1024 / 1024).toFixed(1)} MB`;

// Las hojas se acumulan en orden; el backend las une en un único PDF.
function addFiles(files) {
  for (const file of files) {
    const ext = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? '';
    if (!_ALLOWED_TYPES.includes(ext)) {
      showError('Formato no admitido. Usa PDF, JPG o PNG.');
      return renderFileList();
    }
    if (selectedFiles.length >= _MAX_FILES) {
      showError(`Máximo ${_MAX_FILES} archivos por albarán.`);
      return renderFileList();
    }
    selectedFiles.push(file);
  }
  hideError();
  renderFileList();
}
const setFile = f => addFiles([f]);   // usado por recibirArchivo (FM)

function renderFileList() {
  const list = document.getElementById('dz-list');
  if (!selectedFiles.length) {
    dzEmpty.style.display = '';
    dzReady.style.display = 'none';
    dropZone.classList.remove('has-file');
    list.innerHTML = '';
    return;
  }
  const total = selectedFiles.reduce((s, f) => s + f.size, 0);
  const n = selectedFiles.length;
  dzFilename.textContent = n === 1 ? selectedFiles[0].name : `Albarán de ${n} hojas`;
  dzMeta.innerHTML = `<span>${_fmtSize(total)}</span>`;
  list.innerHTML = selectedFiles.map((f, i) => `
    <li>
      <span class="dz-li-n">${i + 1}</span>
      <span class="dz-li-name" title="${esc(f.name)}">${esc(f.name)}</span>
      <span class="dz-li-size">${_fmtSize(f.size)}</span>
      <button type="button" data-act="del" data-i="${i}" title="Quitar">✕</button>
    </li>`).join('');
  dzEmpty.style.display = 'none';
  dzReady.style.display = 'flex';
  dropZone.classList.add('has-file');
}

document.getElementById('dz-list').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const i = Number(b.dataset.i);
  if (b.dataset.act === 'del') selectedFiles.splice(i, 1);
  renderFileList();
});

function openPDF() {
  if (!selectedFiles.length) return;
  const url = URL.createObjectURL(selectedFiles[0]);
  window.open(url, '_blank');
}

// La sesión guardada solo se borra si hay un albarán abierto en la página o FM lo pide
// (accion 'reset'). "Empezar de nuevo" con el aviso de sesión anterior a la vista solo quita las
// hojas: si no, quitar la foto del contenedor borraría un escaneo a medias sin avisar.
function resetUpload({ borrarSesion = false } = {}) {
  if (borrarSesion || lastData) {
    Sesion.borrar(sessionKey());
    document.querySelector('.restore-banner')?.remove();
  }
  selectedFiles = [];
  lastData = null;
  _pdfAlbaran = null;
  fileInput.value = '';
  dzEmpty.style.display = '';
  dzReady.style.display = 'none';
  dropZone.classList.remove('has-file');
  uploadSection.style.display = '';
  resultsEl.style.display = 'none';
  loadingEl.style.display = 'none';
  hideError();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// Mostrar banner de contexto FM si se abrió con parámetros
// Se puede llamar de nuevo si fmLineas llega tarde vía recibirDatos
function renderFMContextBanner() {
  document.getElementById('fm-ctx-banner')?.remove();

  const { oc, proveedor, albaran } = fmParams;
  const lineasEntries = fmLineas ? Object.entries(fmLineas) : [];
  if (!oc && !proveedor && !albaran && !lineasEntries.length && !fmRecepId) return;

  const svgIcon = `<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" style="flex-shrink:0;margin-top:1px">
    <path stroke-linecap="round" stroke-linejoin="round"
      d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098
         -1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0
         .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8
         0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8
         0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0
         0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125
         1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125
         -1.125-1.125H8.25zM6.75 12h.008v.008H6.75V12zm0 3h.008v.008H6.75V15z"/>
  </svg>`;

  const headerParts = [
    proveedor   && `Proveedor: <strong>${esc(proveedor)}</strong>`,
    oc          && `OC: <strong>${esc(oc)}</strong>`,
    albaran     && `Albarán: <strong>${esc(albaran)}</strong>`,
    fmRecepId   && `Recepción: <strong>${esc(fmRecepId)}</strong>`,
  ].filter(Boolean);

  const lineasHtml = lineasEntries.map(([id, spec]) => {
    const linea = spec.Linea != null ? `<span class="chip chip-fm-linea">L${esc(String(spec.Linea))}</span>` : '';
    const ocTag = spec.OC    ? `<span>OC ${esc(String(spec.OC))}</span>` : '';
    const marca = spec.Marca ? `<span>${esc(spec.Marca)}</span>`
                : spec.Desc  ? `<span>${esc(spec.Desc)}</span>` : '';
    const gr    = spec.Gr    ? `<span>${spec.Gr} g/m²</span>` : '';
    const an    = spec.An    ? `<span>${spec.An} mm</span>` : '';
    const info  = [ocTag, marca, gr, an].filter(Boolean).join('<span class="fm-ctx-sep">·</span>');
    return `<div class="fm-ctx-linea">
      ${linea}
      <span class="chip chip-fm-id" title="${fmArticuloId ? 'UB_GCodigoArticulo' : '__Lineas_OrdenCompra_ID'}">${fmArticuloId ? 'Art.' : 'ID'} ${esc(String(id))}</span>
      <span class="fm-ctx-linea-info">${info}</span>
    </div>`;
  }).join('');

  const banner = document.createElement('div');
  banner.id = 'fm-ctx-banner';
  banner.className = 'fm-context-banner';
  banner.innerHTML = `
    ${svgIcon}
    <div class="fm-ctx-body">
      <div class="fm-ctx-header">FM${headerParts.length ? ' &nbsp;·&nbsp; ' + headerParts.join(' &nbsp;·&nbsp; ') : ''}</div>
      ${lineasHtml || '<div class="fm-ctx-linea" style="color:#6b7280;font-size:.78rem;">Sin líneas FM recibidas</div>'}
    </div>`;
  uploadSection.insertBefore(banner, uploadSection.firstChild);
}
renderFMContextBanner();

// Puntuación orden ↔ línea FM por especificación del papel: gramaje, ancho (dimensión)
// y calidad/marca. El nº de OC NO se usa: la referencia del albarán no tiene por qué
// coincidir con la OC de FM. score -1 = incompatible; si no, nº de discriminantes coincidentes.
// gr/an/marca = 'ok' | 'ko' | 'n/a' (falta en algún lado): el panel de administrador
// (admin.js) lo muestra para explicar un vínculo. No modifica la orden.
function _puntuarLineaFM(oc, spec) {
  const norm = v => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const r = { gr: 'n/a', an: 'n/a', marca: 'n/a' };
  if (spec.Gr != null && oc.gramaje_gm2 != null)
    r.gr = Number(spec.Gr) === Number(oc.gramaje_gm2) ? 'ok' : 'ko';
  if (spec.An != null && oc.ancho_mm != null) {
    const an = Number(spec.An), ex = Number(oc.ancho_mm);
    r.an = (an === ex || an * 10 === ex) ? 'ok' : 'ko';   // FM puede tener el ancho en cm
  }
  if (spec.Marca && oc.producto) {
    // Calidad del papel: obligatoria si ambos lados la tienen. Se compara sin
    // espacios ni signos ("Galerie Brite Silk" = "GALERIE-BRITE SILK").
    const m = norm(spec.Marca), p = norm(oc.producto);
    r.marca = (p.includes(m) || m.includes(p)) ? 'ok' : 'ko';
  }
  const v = [r.gr, r.an, r.marca];
  r.score = v.includes('ko') ? -1 : v.filter(x => x === 'ok').length;
  return r;
}

/**
 * Clasifica las bobinas extraídas en las líneas de pedido seleccionadas en FM.
 * Las líneas FM mandan: cada orden extraída se asigna a la línea FM cuyas
 * especificaciones de papel coinciden (gramaje, ancho; calidad/marca), y las
 * órdenes que caen en la misma línea FM se UNEN en una sola (si no, al guardar
 * solo viajaría la primera — ver _buildLineaJson).
 * Sin coincidencia clara (ninguna o empate) → oc._lineaFM_id = null ("sin vincular").
 * No hay asignación por posición: es preferible "sin vincular" a una línea equivocada.
 * Una asignación manual (oc._lineaFM_manual, desde el selector de la tarjeta) se respeta
 * siempre: '' = desvinculada a mano; un ID = esa línea FM.
 * Modifica `ordenes` en el sitio (fusiona y elimina las absorbidas).
 */
function matchFMLineas(ordenes) {
  ordenes.forEach(oc => { oc._lineaFM_id = null; });
  if (!fmLineas) return;
  const entries = Object.entries(fmLineas);
  if (!entries.length) return;
  const idsFM = new Set(entries.map(([id]) => String(id)));

  // Asignaciones manuales primero (si la línea sigue existiendo en FM)
  ordenes.forEach(oc => {
    if (oc._lineaFM_manual === undefined) return;
    oc._lineaFM_id = idsFM.has(String(oc._lineaFM_manual)) ? oc._lineaFM_manual : null;
  });
  const auto = ordenes.filter(oc => oc._lineaFM_manual === undefined);

  // Caso habitual: una sola línea FM y una sola orden → se vinculan sin más
  if (entries.length === 1 && ordenes.length === 1 && auto.length === 1) {
    ordenes[0]._lineaFM_id = entries[0][0];
    return;
  }

  for (const oc of auto) {
    const cands = entries
      .map(([id, spec]) => ({ id, s: _puntuarLineaFM(oc, spec).score }))
      .filter(c => c.s > 0)
      .sort((a, z) => z.s - a.s);
    if (!cands.length) continue;
    if (cands.length > 1 && cands[0].s === cands[1].s) continue;   // empate → ambiguo
    oc._lineaFM_id = cands[0].id;
  }

  // Unir órdenes que caen en la misma línea FM
  const porLinea = new Map();
  for (let i = 0; i < ordenes.length; i++) {
    const oc = ordenes[i];
    if (oc._lineaFM_id == null) continue;
    const base = porLinea.get(oc._lineaFM_id);
    if (!base) { porLinea.set(oc._lineaFM_id, oc); continue; }
    base.bobinas.push(...oc.bobinas);
    const sum = k => (base[k] != null && oc[k] != null) ? base[k] + oc[k] : null;
    base.subtotal_bobinas = sum('subtotal_bobinas');
    base.subtotal_peso_kg = sum('subtotal_peso_kg');
    const reales = base.bobinas.filter(b => !b._placeholder);
    base.num_bobinas      = reales.length;
    base.peso_total_kg    = Math.round(reales.reduce((s, b) => s + (b.peso_bruto_kg || 0), 0));
    base.longitud_total_m = Math.round(reales.reduce((s, b) => s + (b.longitud_m || 0), 0) * 10) / 10;
    base.linea_incompleta = base.subtotal_bobinas != null && base.num_bobinas < base.subtotal_bobinas;
    ordenes.splice(i--, 1);
  }
}

function showError(msg) {
  errorBox.textContent = '⚠ ' + msg;
  errorBox.style.display = 'block';
}
function hideError() { errorBox.style.display = 'none'; }

function fmt(n, dec = 0) {
  if (n === null || n === undefined) return '—';
  return Number(n).toLocaleString('es-ES', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  });
}

// "Zona E08 - Fila 3" → "E08-F3"
function fmtUbic(loc) {
  if (!loc) return '—';
  const m = loc.match(/Zona\s+(\S+)\s*-\s*Fila\s+(\S+)/i);
  return m ? `${m[1]}-F${m[2]}` : loc;
}

// ── Orden y filtro de tablas (principal y lista del escaneo) ───
// Copia ordenada de arr por getter(b); dir 1 = ascendente, -1 = descendente.
// Los vacíos van siempre al final, en ambos sentidos.
function sortBy(arr, getter, dir) {
  return [...arr].sort((a, z) => {
    const va = getter(a), vz = getter(z);
    const ea = va == null || va === '', ez = vz == null || vz === '';
    if (ea || ez) return ea === ez ? 0 : ea ? 1 : -1;
    const r = typeof va === 'number' && typeof vz === 'number'
      ? va - vz
      : String(va).localeCompare(String(vz), 'es', { numeric: true });
    return r * dir;
  });
}

// Clic en una cabecera: ascendente → descendente → orden del albarán
function nextSort(state, key) {
  if (state.key !== key) return { key, dir: 1 };
  if (state.dir === 1)   return { key, dir: -1 };
  return { key: null, dir: 1 };
}

function sortArrow(state, key) {
  return state.key === key ? (state.dir === 1 ? ' ▲' : ' ▼') : '';
}

// Filtro de ubicación: '' = todas, UBIC_NONE = sin ubicación, otro = esa localización
const UBIC_NONE = '__none__';

function matchUbic(b, filtro) {
  if (!filtro) return true;
  if (filtro === UBIC_NONE) return !b.ubicacion;
  return b.ubicacion === filtro;
}

// Rellena el <select> con las ubicaciones en uso. Devuelve el filtro vigente
// (vuelve a "todas" si la ubicación filtrada ya no la tiene ninguna bobina).
function fillUbicFilter(sel, bobinas, filtro) {
  if (!sel) return filtro;
  const usadas = [...new Set(bobinas.map(b => b.ubicacion).filter(Boolean))]
    .sort((a, z) => a.localeCompare(z, 'es', { numeric: true }));
  if (filtro && filtro !== UBIC_NONE && !usadas.includes(filtro)) filtro = '';
  sel.innerHTML =
    '<option value="">Ubicación: todas</option>' +
    `<option value="${UBIC_NONE}">Sin ubicación</option>` +
    usadas.map(u => `<option value="${esc(u)}">${esc(fmtUbic(u))}</option>`).join('');
  sel.value = filtro;
  sel.classList.toggle('active', !!filtro);
  return filtro;
}

function esc(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── Sesión (localStorage) ──────────────────────────────────────
// Guarda lastData completo: CB escaneados, ubicaciones, incidencias, verificaciones y
// ediciones. Las bobinas guardan referencias a celdas (b._tdUbic): los nodos DOM se omiten.
// La clave lleva el contexto de la URL (id_recepcion + id_articulo en modo cliente): cada
// recepción tiene su propia sesión. Así "Recuperar" nunca ofrece el albarán de otra recepción
// y una interrupción en la recepción A no se pisa al abrir la B. Sin contexto FM (navegador
// suelto) se usa la clave genérica. El PDF va en IndexedDB con la misma clave (sesion.js).
// lastData._ctx = recepción/artículo con los que se analizó: si FM cambia el contexto sin
// recargar el visor (recibirDatos), no se guarda en la sesión ni se envía a la otra recepción.
function sessionKey() { return Sesion.clave(fmRecepId, fmArticuloId); }
function _ctxConflicto(d) { return Sesion.ctxConflicto(d?._ctx, fmRecepId, fmArticuloId); }

let _avisoSesionMostrado = false;
function saveSession() {
  if (!lastData) return;
  const conflicto = _ctxConflicto(lastData);
  if (conflicto) { console.warn('[session] No se guarda: el albarán es de la ' + conflicto); return; }
  if (!Sesion.guardar(sessionKey(), lastData) && !_avisoSesionMostrado) {
    _avisoSesionMostrado = true;   // una vez: si no, saldría tras cada clic
    showError('No se pudo guardar la sesión en este dispositivo: si se cierra el visor, el escaneo no se podrá recuperar.');
  }
}

// PDFs que se quedaron sin sesión (poda fallida, localStorage borrado…)
setTimeout(() => Sesion.pdfLimpiarHuerfanos(), 3000);

// Red de seguridad para lo que no llama a saveSession() explícitamente (editar fila,
// verificar, aceptar sugerencias, vincular línea FM…): guarda poco después de cada interacción.
let _saveTimer = null;
function saveSessionSoon() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(saveSession, 300);
}
['click', 'change', 'input'].forEach(ev => document.addEventListener(ev, saveSessionSoon, true));
document.addEventListener('visibilitychange', () => { if (document.hidden) saveSession(); });
window.addEventListener('pagehide', saveSession);

// ── Analyze ────────────────────────────────────────────────────
async function analyze(files) {
  if (!files.length) return;
  // El nuevo análisis sustituye a la sesión anterior: el aviso de recuperar sobra
  document.querySelector('.restore-banner')?.remove();
  uploadSection.style.display = 'none';
  resultsEl.style.display = 'none';
  loadingEl.style.display = 'flex';
  hideError();

  const form = new FormData();
  files.forEach(f => form.append('pdf', f));
  if (fmLineas) form.append('fm_lineas', JSON.stringify(fmLineas));

  try {
    const res = await fetch('/upload', { method: 'POST', body: form });
    let data;
    try { data = await res.json(); }
    catch { throw new Error('El servidor devolvió una respuesta inesperada'); }
    if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);

    _pdfAlbaran = data.pdf_guardar || null;
    delete data.pdf_guardar;
    data._ctx = Sesion.ctx(fmRecepId, fmArticuloId);
    lastData = data;
    saveSession();
    // Sin PDF nuevo, pdfGuardar borra el anterior de esta recepción (no se mezclan albaranes)
    Sesion.pdfGuardar(sessionKey(), _pdfAlbaran);
    loadingEl.style.display = 'none';
    renderResults(data);

  } catch (err) {
    loadingEl.style.display = 'none';
    uploadSection.style.display = '';
    renderFileList();
    showError(err.message);
  }
}

// ── Render results ─────────────────────────────────────────────
function renderResults(d) {
  resultsEl.innerHTML = '';

  // Summary bar
  const bar = document.createElement('div');
  bar.className = 'summary-bar';
  bar.innerHTML = `
    <span class="proveedor">${esc(d.proveedor)}</span>
    <div class="summary-meta">
      <div class="meta-item">
        <span class="key">Albarán</span>
        <span class="val">${esc(d.num_albaran)}</span>
      </div>
      <div class="meta-item">
        <span class="key">Fecha</span>
        <span class="val">${esc(d.fecha)}</span>
      </div>
      <div class="meta-item">
        <span class="key">Bobinas</span>
        <span class="val">${d.num_bobinas}</span>
      </div>
      ${d.longitud_total_m > 0 ? `
      <div class="meta-item">
        <span class="key">Longitud total</span>
        <span class="val">${fmt(d.longitud_total_m)} m</span>
      </div>` : ''}
      <div class="meta-item">
        <span class="key">Peso bruto</span>
        <span class="val">${fmt(d.peso_bruto_total_kg)} kg</span>
      </div>
      ${d.duracion_s != null ? `
      <div class="meta-item">
        <span class="key">Tiempo IA</span>
        <span class="val meta-duracion${d.duracion_s > 120 ? ' meta-duracion-slow' : ''}">
          ${d.duracion_s >= 60
            ? Math.floor(d.duracion_s / 60) + ' min ' + (d.duracion_s % 60).toFixed(0) + ' s'
            : d.duracion_s + ' s'}
        </span>
      </div>` : ''}
    </div>
    <div class="summary-actions">
      <button class="btn btn-outline" id="open-pdf-btn" title="Abrir PDF en nueva pestaña para verificar">
        <svg width="14" height="14" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round"
            d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0
               0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621
               0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621
               0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/>
        </svg>
        Ver PDF
      </button>
      <button class="btn btn-outline" id="print-btn" title="Imprimir listado">
        <svg width="14" height="14" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round"
            d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415
               0 0110.56 0m-10.56 0L6.75 19.5m10.56-5.671c.24.03.48.062.72.096
               m-.72-.096L17.25 19.5m0 0H6.75m10.5 0a48.11 48.11 0 00.24-3.935
               M6.75 19.5a48.11 48.11 0 01-.24-3.935m0 0a48.25 48.25 0
               0111.52 0M3 8.25V6a2.25 2.25 0 012.25-2.25h13.5A2.25 2.25 0
               0121 6v2.25m-18 0h18M6 12h.008v.008H6V12zm.375 0a.375.375
               0 11-.75 0 .375.375 0 01.75 0z"/>
        </svg>
        Imprimir
      </button>
      <button class="btn btn-scan" id="global-scan-btn"
              title="Escanear los códigos de barras de todas las bobinas recibidas">
        <svg width="13" height="13" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round"
            d="M3.75 4.875c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504
               1.125 1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125
               0 013.75 9.375v-4.5zM3.75 14.625c0-.621.504-1.125 1.125-1.125h4.5
               c.621 0 1.125.504 1.125 1.125v4.5c0 .621-.504 1.125-1.125
               1.125h-4.5a1.125 1.125 0 01-1.125-1.125v-4.5zM13.5 4.875
               c0-.621.504-1.125 1.125-1.125h4.5c.621 0 1.125.504 1.125
               1.125v4.5c0 .621-.504 1.125-1.125 1.125h-4.5A1.125 1.125 0
               0113.5 9.375v-4.5z"/>
          <path stroke-linecap="round" stroke-linejoin="round"
            d="M6.75 6.75h.75v.75h-.75v-.75zM6.75 16.5h.75v.75h-.75V16.5z
               M16.5 6.75h.75v.75h-.75v-.75z"/>
        </svg>
        Escaneo de llegada
      </button>
      <button class="btn btn-fm" id="global-fm-btn" disabled
              title="Completa el escaneo de llegada en todas las líneas">
        <svg width="14" height="14" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2.5">
          <path stroke-linecap="round" stroke-linejoin="round"
            d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021
               18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5"/>
        </svg>
        Guardar Recepción
      </button>
    </div>
  `;
  resultsEl.appendChild(bar);

  // Banner proveedor pendiente
  if (d.aviso_proveedor) {
    const pb = document.createElement('div');
    pb.className = 'prov-pending-banner';
    pb.innerHTML = `
      <svg width="18" height="18" fill="none" viewBox="0 0 24 24"
           stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round"
          d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0
             015.636 5.636m12.728 12.728L5.636 5.636"/>
      </svg>
      <div><strong>Fabricante con lógica de CB pendiente</strong><br>${esc(d.aviso_proveedor)}</div>`;
    resultsEl.appendChild(pb);
  }

  // Banner de advertencia IA — siempre visible
  const iaBanner = document.createElement('div');
  iaBanner.className = 'ia-warning-banner';
  iaBanner.innerHTML = `
    <svg width="16" height="16" fill="none" viewBox="0 0 24 24"
         stroke="currentColor" stroke-width="2" style="flex-shrink:0;margin-top:1px;color:#ca8a04">
      <path stroke-linecap="round" stroke-linejoin="round"
        d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0
           2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898
           0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"/>
    </svg>
    <span>
      <strong>Revisión obligatoria antes de continuar.</strong>
      Los datos han sido extraídos automáticamente por IA y el modelo puede cometer errores:
      números de bobina incorrectos, pesos mal leídos o bobinas omitidas.
      Compara cada registro con el PDF original usando el botón <strong>Ver PDF</strong>
      y verifica todos los campos marcados en naranja antes de enviar a FileMaker.
    </span>`;
  resultsEl.appendChild(iaBanner);

  // Banner validación totales
  const vt = d.validacion_totales;
  if (vt) {
    const banner = document.createElement('div');
    banner.className = 'totales-banner';

    function tvItem(label, v) {
      if (v == null) return '';
      const cls = v.ok ? 'tv-ok' : 'tv-err';
      const icon = v.ok ? '✓' : '⚠';
      const diff = !v.ok ? ` (Δ ${v.calculado > v.doc ? '+' : ''}${fmt(v.calculado - v.doc)})` : '';
      return `<span><span class="tv-label">${label}</span><span class="${cls}">${icon} ${fmt(v.calculado)}${diff}</span></span>`;
    }

    function renderBanner() {
      // Recalcular valores actuales (pueden haber cambiado por añadir bobinas)
      const calcBobinas = d.ordenes.reduce((s, oc) => s + oc.bobinas.length, 0);
      const calcPeso    = d.ordenes.reduce((s, oc) => s + oc.bobinas.reduce((p, b) => p + b.peso_bruto_kg, 0), 0);
      const vtLive = {
        bobinas:    vt.bobinas    ? { ...vt.bobinas,    calculado: calcBobinas,          ok: calcBobinas === vt.bobinas.doc } : null,
        peso_kg:    vt.peso_kg    ? { ...vt.peso_kg,    calculado: Math.round(calcPeso),  ok: Math.abs(Math.round(calcPeso) - vt.peso_kg.doc) <= 5 } : null,
        longitud_m: vt.longitud_m ? vt.longitud_m : null,
      };
      const deficit = vtLive.bobinas && !vtLive.bobinas.ok && vtLive.bobinas.doc > vtLive.bobinas.calculado
        ? vtLive.bobinas.doc - vtLive.bobinas.calculado : 0;
      const pesoPorFalta = deficit && vtLive.peso_kg && !vtLive.peso_kg.ok
        ? Math.round(Math.abs(vtLive.peso_kg.doc - vtLive.peso_kg.calculado) / deficit) : null;

      let html = [
        vtLive.bobinas    ? tvItem('Bultos',  vtLive.bobinas)    : '',
        vtLive.peso_kg    ? tvItem('Peso kg', vtLive.peso_kg)    : '',
        vtLive.longitud_m ? tvItem('Long. m', vtLive.longitud_m) : '',
      ].join('') || '<span class="tv-label">Sin fila de totales en el documento</span>';

      banner.innerHTML = html;
    }

    _renderBanner = renderBanner;   // exponer para que rebuildTbody la llame tras cambios
    renderBanner();
    resultsEl.appendChild(banner);
  } else {
    _renderBanner = null;
  }

  document.getElementById('open-pdf-btn').addEventListener('click', openPDF);
  document.getElementById('print-btn').addEventListener('click', () => window.print());

  // En contexto FM ocultamos Imprimir
  const _esFM = fmArticuloId || (fmLineas && Object.values(fmLineas).some(l => l.Linea != null));
  if (_esFM) {
    document.getElementById('print-btn').style.display = 'none';
  }
  document.getElementById('global-fm-btn').addEventListener('click', () => openGlobalFMModal(d));
  document.getElementById('global-scan-btn').addEventListener('click', () => {
    openGlobalScanModal(d, doGlobalScanAccepted);
  });
  updateGlobalFMBtn();
  updateGlobalScanBtn(d);

  function doGlobalScanAccepted() {
    // smPersist() ya volcó CB, ubicaciones e incidencias en d
    d.ordenes.forEach(oc => { oc._scanAccepted = true; });
    // Re-render: celdas CB Almacén / Ubicación y etiqueta del botón de escaneo
    renderResults(d);
  }

  // Vincular líneas extraídas con sus records de FM (si hay contexto FM)
  matchFMLineas(d.ordenes);

  // One card per OC
  for (const oc of d.ordenes) {
    resultsEl.appendChild(buildCard(oc, d));
  }

  resultsEl.style.display = 'block';
  resultsEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ── OC Card ────────────────────────────────────────────────────
function buildCard(oc, fullData) {
  // Ancho y diámetro: mostrar columna solo si hay múltiples valores distintos entre bobinas.
  // Si todas comparten el mismo valor ya se muestra como chip en la cabecera de la OC.
  const _anchoVals = [...new Set(oc.bobinas.map(b => b.ancho_mm    ?? oc.ancho_mm).filter(v => v != null))];
  const _diamVals  = [...new Set(oc.bobinas.map(b => b.diametro_mm ?? oc.diametro_mm).filter(v => v != null))];
  const show = {
    ancho:    false,
    longitud: oc.bobinas.some(b => b.longitud_m  != null),
    diam:     false,
    cb:       false,
  };

  // Declarar btnAddBobina aquí para que rebuildTbody (definido más abajo) pueda
  // referenciarlo sin riesgo de TDZ (temporal dead zone de const).
  const btnAddBobina = document.createElement('button');
  btnAddBobina.className = 'btn-add-bobina';
  btnAddBobina.textContent = '+ Bobina faltante';
  btnAddBobina.style.display = 'none';

  const card = document.createElement('div');
  card.className = 'oc-card';

  // ── Inicializar bobinas y añadir placeholders para las no extraídas ──
  oc.bobinas.forEach(b => { if (b.verified === undefined) b.verified = false; });

  // Las bobinas reales (excluye placeholders de renders anteriores)
  const bobasReales  = oc.bobinas.filter(b => !b._placeholder);
  const faltantes    = oc.subtotal_bobinas
    ? Math.max(0, oc.subtotal_bobinas - bobasReales.length) : 0;

  if (faltantes > 0) {
    // Eliminar placeholders antiguos antes de recrearlos
    oc.bobinas = [...bobasReales];
    const pesoConocido = bobasReales.reduce((s, b) => s + (b.peso_bruto_kg || 0), 0);
    const pesoSugerido = oc.subtotal_peso_kg && faltantes > 0
      ? Math.round((oc.subtotal_peso_kg - pesoConocido) / faltantes) : null;
    // Heredar ancho y diámetro: nivel OC primero, luego primera bobina real
    const anchoRef = oc.ancho_mm    ?? bobasReales.find(b => b.ancho_mm)?.ancho_mm    ?? null;
    const diamRef  = oc.diametro_mm ?? bobasReales.find(b => b.diametro_mm)?.diametro_mm ?? null;
    for (let i = 0; i < faltantes; i++) {
      oc.bobinas.push({
        num_bobina:    null,
        peso_bruto_kg: null,
        _peso_sugerido: pesoSugerido,
        ancho_mm:      anchoRef,
        diametro_mm:   diamRef,
        longitud_m:    null,
        cb_proveedor:  null,
        codigo_cb:     null,
        dudoso:        true,
        aviso:         null,
        sugerencia:    null,
        verified:      false,
        _placeholder:  true,     // marca para no duplicar en re-renders
      });
    }
  }

  // Características comunes de la línea — preferir el nivel OC, fallback a bobinas
  const anchoVal  = oc.ancho_mm    ?? ([...new Set(oc.bobinas.map(b => b.ancho_mm).filter(Boolean))][0] ?? null);
  const diamVal   = oc.diametro_mm ?? ([...new Set(oc.bobinas.map(b => b.diametro_mm).filter(Boolean))][0] ?? null);
  const anchoUniq = oc.ancho_mm ? [oc.ancho_mm] : [...new Set(oc.bobinas.map(b => b.ancho_mm).filter(Boolean))];
  const diamUniq  = oc.diametro_mm ? [oc.diametro_mm] : [...new Set(oc.bobinas.map(b => b.diametro_mm).filter(Boolean))];
  const anchoChip = anchoVal ? `<span class="chip">${anchoVal} mm</span>` : '';
  const diamChip  = diamVal ? `<span class="chip">Ø ${diamVal} mm</span>` : '';
  const gramChip  = oc.gramaje_gm2   ? `<span class="chip">${oc.gramaje_gm2} g/m²</span>` : '';

  // Chip de bobinas: refleja la situación real + placeholders
  const bobinaChip = faltantes > 0
    ? `<span class="chip chip-warn">${bobasReales.length} / ${oc.subtotal_bobinas} bobinas ⚠ ${faltantes} pendientes</span>`
    : `<span class="chip">${oc.bobinas.length} bobina${oc.bobinas.length !== 1 ? 's' : ''}</span>`;

  // Subtitle de producto — solo si hay info de producto
  const productoSub = oc.producto
    ? `<span class="oc-producto-sub">${esc(oc.producto)}</span>` : '';

  // Selector de línea FM (si hay contexto FM): muestra la vinculación automática y
  // permite asignarla/corregirla a mano. Elegir una línea ya usada une ambas tarjetas.
  let fmLineaChip = '';
  if (fmLineas) {
    const usadas = new Set((lastData?.ordenes ?? [])
      .filter(o => o !== oc && o._lineaFM_id != null).map(o => String(o._lineaFM_id)));
    const opts = Object.entries(fmLineas).map(([id, l]) => {
      const txt = [
        l.Linea != null ? `L${l.Linea}` : fmArticuloId ? `Art. ${id}` : `#${id}`,
        l.OC    != null ? `OC ${l.OC}` : '',
        l.Gr    != null ? `${l.Gr} g/m²` : '',
        l.An    != null ? `${l.An} mm` : '',
      ].filter(Boolean).join(' · ') + (usadas.has(String(id)) ? ' (unir)' : '');
      const sel = String(oc._lineaFM_id) === String(id) ? ' selected' : '';
      return `<option value="${esc(id)}"${sel}>${esc(txt)}</option>`;
    }).join('');
    fmLineaChip = `<select class="chip chip-fm-linea fm-linea-sel${oc._lineaFM_id ? '' : ' chip-fm-unmatched'}"
        data-fm-sel title="Línea de pedido en FileMaker${oc._lineaFM_manual !== undefined ? ' (asignada a mano)' : ''}">
        <option value=""${oc._lineaFM_id ? '' : ' selected'}>FM sin vincular</option>${opts}
      </select>`;
  }

  card.innerHTML = `
    <div class="oc-header">
      <h2>Línea &nbsp;·&nbsp; ${esc(oc.orden_compra)}</h2>
      ${productoSub}
      ${fmLineaChip}
      ${bobinaChip}
      ${gramChip}${anchoChip}${diamChip}
      ${oc.longitud_total_m > 0
        ? `<span class="chip">${fmt(oc.longitud_total_m)} m</span>` : ''}
      <span class="chip">${fmt(oc.peso_total_kg)} kg</span>
      <span class="chip verify-chip" data-verify></span>
    </div>
  `;
  const verifyChip = card.querySelector('[data-verify]');
  card.querySelector('[data-fm-sel]')?.addEventListener('change', e => {
    oc._lineaFM_manual = e.target.value;   // '' = desvincular a mano
    renderResults(lastData);
  });

  // ── Declaraciones previas a updateProgress ─────────────────────
  // Los botones del header y del footer se declaran aquí para que
  // updateProgress los capture por closure desde el principio.
  const acceptAllBtn = document.createElement('button');
  acceptAllBtn.className = 'btn-accept-all';

  const verifyAllBtn = document.createElement('button');
  verifyAllBtn.className = 'btn-verify-all';
  verifyAllBtn.textContent = '✓ Verificar todas';

  const filterBtn = document.createElement('button');
  filterBtn.className = 'btn-filter-warn';
  filterBtn.textContent = 'Sólo con avisos';

  const ubicFilterSel = document.createElement('select');
  ubicFilterSel.className = 'ubic-filter ubic-filter-dark';
  ubicFilterSel.title = 'Filtrar por ubicación';

  // Orden y filtro por ubicación: se guardan en la OC para sobrevivir a los re-render
  // (y a la sesión). Ordenan dentro de cada línea, sin mezclar grupos.
  oc._sort       ??= { key: null, dir: 1 };
  oc._ubicFiltro ??= '';
  const sortGetters = {
    estado:   b => b.verified ? 1 : 0,
    seq:      b => oc.bobinas.indexOf(b),
    nb:       b => b.num_bobina || '',
    peso:     b => b.peso_bruto_kg,
    ancho:    b => b.ancho_mm,
    longitud: b => b.longitud_m,
    diam:     b => b.diametro_mm,
    cb_prov:  b => b.cb_proveedor || '',
    cb:       b => b.codigo_cb || '',
    ubic:     b => b.ubicacion || '',
  };
  const visibles = arr => {
    const f = arr.filter(b => matchUbic(b, oc._ubicFiltro));
    return oc._sort.key ? sortBy(f, sortGetters[oc._sort.key], oc._sort.dir) : f;
  };

  // Líneas detectadas (grupos por ancho + diámetro) — disponible para rebuildTbody
  const lineas = detectLines(oc.bobinas);

  // ── Funciones ──────────────────────────────────────────────────
  function applyFilter(active) {
    Array.from(tbody.querySelectorAll('tr')).forEach(tr => {
      tr.style.display = active && !tr.classList.contains('row-warn') ? 'none' : '';
    });
  }

  function updateProgress() {
    const total   = oc.bobinas.length;
    const done    = oc.bobinas.filter(b => b.verified).length;
    const pending = oc.bobinas.filter(b => b.sugerencia).length;
    verifyChip.textContent = done === total ? `✓ todas verificadas` : `${done}/${total} verificadas`;
    verifyChip.classList.toggle('all-ok', done === total);
    acceptAllBtn.style.display = pending > 0 ? '' : 'none';
    acceptAllBtn.textContent   = `Aceptar ${pending} sugerencia${pending !== 1 ? 's' : ''}`;
    verifyAllBtn.style.display = (modoAdmin && done < total) ? '' : 'none';
  }

  function rebuildTbody() {
    tbody.innerHTML = '';
    const colCount = 4
      + (show.ancho ? 1 : 0) + (show.longitud ? 1 : 0)
      + (show.diam  ? 1 : 0) + (show.cb       ? 1 : 0) + 2;

    oc._ubicFiltro = fillUbicFilter(ubicFilterSel, oc.bobinas, oc._ubicFiltro);
    updateSortHeaders();

    if (lineas.length > 1) {
      lineas.forEach((linea, idx) => {
        const filas = visibles(linea.bobinas);
        if (!filas.length) return;   // línea sin bobinas con el filtro actual
        // ── Cabecera de grupo ──────────────────────────────────────
        const totalKg = linea.bobinas.reduce((s, b) => s + (b.peso_bruto_kg || 0), 0);
        const metaParts = [
          linea.ancho_mm    ? `Ancho: <strong>${linea.ancho_mm} mm</strong>`   : '',
          linea.diametro_mm ? `Ø <strong>${linea.diametro_mm} mm</strong>`     : '',
          linea.longitud_ref? `<strong>${fmt(linea.longitud_ref, 1)} m</strong>` : '',
        ].filter(Boolean).join(' &nbsp;·&nbsp; ');

        const hdr = document.createElement('tr');
        hdr.className = 'linea-group-header';
        hdr.innerHTML = `<td colspan="${colCount}">
          <span class="linea-group-label">Línea ${idx + 1}</span>
          <span class="linea-group-meta">${metaParts}</span>
          <span class="linea-group-count">${linea.bobinas.length} bobinas &nbsp;·&nbsp; ${fmt(totalKg)} kg</span>
        </td>`;
        tbody.appendChild(hdr);

        // ── Bobinas de esta línea (índice global en oc.bobinas) ────
        filas.forEach(b =>
          tbody.appendChild(buildBobinaRow(b, show, fullData.proveedor, updateProgress, oc.bobinas.indexOf(b) + 1, rebuildTbody))
        );
      });
    } else {
      visibles(oc.bobinas).forEach(b =>
        tbody.appendChild(buildBobinaRow(b, show, fullData.proveedor, updateProgress, oc.bobinas.indexOf(b) + 1, rebuildTbody))
      );
    }

    if (filterBtn.classList.contains('active')) applyFilter(true);

    // Actualizar resumen de línea y banner de totales globales
    updateSummaryRow();
    if (_renderBanner) _renderBanner();
  }

  // ── Table ─────────────────────────────────────────────────────
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';

  // Cabeceras ordenables: clic → ascendente, otro clic → descendente, tercero → orden del albarán
  const sortTh = (key, cls, label, title = '') =>
    `<th class="${cls} sortable" data-sort="${key}"${title ? ` title="${title}"` : ''}>` +
    `${label}<span class="sort-arrow"></span></th>`;
  const headers = [
    sortTh('estado', 'col-status', '✓', 'Verificado'),
    sortTh('seq', 'col-seq', '#', 'Línea en el albarán'),
    sortTh('nb', 'col-id', 'Nº Bobina'),
    sortTh('peso', 'col-num', 'Peso (kg)'),
    show.ancho    ? sortTh('ancho', 'col-num', 'Ancho (mm)')    : '',
    show.longitud ? sortTh('longitud', 'col-num', 'Long. (m)')  : '',
    show.diam     ? sortTh('diam', 'col-num', 'Diám. (mm)')     : '',
    show.cb       ? sortTh('cb_prov', 'col-cb', 'CB Proveedor') : '',
    sortTh('cb', 'col-cb', 'CB Almacén'),
    sortTh('ubic', 'col-ubic', 'Ubicación'),
    '<th class="col-actions"></th>',
  ].join('');

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  thead.innerHTML = `<tr>${headers}</tr>`;

  function updateSortHeaders() {
    thead.querySelectorAll('th[data-sort]').forEach(th => {
      const activo = oc._sort.key === th.dataset.sort;
      th.classList.toggle('sorted', activo);
      th.querySelector('.sort-arrow').textContent = sortArrow(oc._sort, th.dataset.sort);
    });
  }
  thead.addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]');
    if (!th) return;
    oc._sort = nextSort(oc._sort, th.dataset.sort);
    rebuildTbody();
  });
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  wrap.appendChild(table);
  card.appendChild(wrap);

  // ── Botones del header ────────────────────────────────────────
  const header = card.querySelector('.oc-header');
  header.appendChild(acceptAllBtn);
  header.appendChild(verifyAllBtn);
  // Los dos filtros van siempre juntos (un solo bloque: el salto de línea no los separa)
  const filtrosBox = document.createElement('div');
  filtrosBox.className = 'oc-filtros';
  filtrosBox.appendChild(filterBtn);
  filtrosBox.appendChild(ubicFilterSel);
  header.appendChild(filtrosBox);
  header.appendChild(btnAddBobina);   // esquina derecha — visible solo con discrepancia

  ubicFilterSel.addEventListener('change', () => {
    oc._ubicFiltro = ubicFilterSel.value;
    rebuildTbody();
  });

  acceptAllBtn.addEventListener('click', () => {
    oc.bobinas.forEach(b => {
      if (!b.sugerencia) return;
      b.num_bobina = b.sugerencia;
      b.codigo_cb  = null;   // CB solo se asigna escaneando la cartela física
      b.aviso      = computeAviso(b.num_bobina, fullData.proveedor);
      b.sugerencia = null;
      b.verified   = true;
    });
    rebuildTbody();
    updateProgress();
  });

  verifyAllBtn.addEventListener('click', () => {
    oc.bobinas.forEach(b => { b.verified = true; });
    rebuildTbody();
    updateProgress();
  });

  filterBtn.addEventListener('click', () => {
    const active = !filterBtn.classList.contains('active');
    filterBtn.classList.toggle('active', active);
    filterBtn.textContent = active ? 'Mostrar todas' : 'Sólo con avisos';
    applyFilter(active);
  });

  // ── Resumen de pie de tabla (reactivo) ──────────────────────
  const summaryRow = document.createElement('div');
  summaryRow.className = 'linea-summary';
  if (oc.linea_incompleta) summaryRow.classList.add('linea-summary-warn');

  const subtotalTxtFijo = oc.subtotal_bobinas
    ? `Subtotal documento: <strong>${oc.subtotal_bobinas} bobinas</strong> · <strong>${fmt(oc.subtotal_peso_kg)} kg</strong>`
    : '';

  // Listener del botón (creado al inicio de buildCard para evitar TDZ)
  btnAddBobina.addEventListener('click', () => {
    openAddBobinaModal(fullData, null, () => { rebuildTbody(); updateProgress(); }, oc);
  });

  function updateSummaryRow() {
    const reales  = oc.bobinas.filter(b => !b._placeholder);
    const pesoSum = reales.reduce((s, b) => s + (b.peso_bruto_kg || 0), 0);
    const exTxt   = `Extraídas: <strong>${reales.length} bobinas</strong> · <strong>${fmt(pesoSum)} kg</strong>`;
    summaryRow.innerHTML = exTxt + (subtotalTxtFijo ? ` &nbsp;|&nbsp; ${subtotalTxtFijo}` : '');

    // Mostrar botón solo si hay discrepancia en el conteo
    const hayFaltantes = oc.subtotal_bobinas
      ? reales.length < oc.subtotal_bobinas
      : false;
    btnAddBobina.style.display = hayFaltantes ? '' : 'none';
  }

  updateSummaryRow();
  wrap.appendChild(summaryRow);

  // Render inicial
  updateProgress();
  rebuildTbody();

  // Chip informativo de líneas en el header
  if (lineas.length > 1) {
    const lineasChip = document.createElement('span');
    lineasChip.className = 'lineas-chip';
    lineasChip.textContent = `${lineas.length} líneas`;
    lineasChip.title = lineas.map((l, i) =>
      `Línea ${i+1}: ${l.ancho_mm ? l.ancho_mm+' mm' : '?'} — ${l.bobinas.length} bob.`
    ).join('\n');
    card.querySelector('.oc-header').insertBefore(lineasChip, acceptAllBtn);
  }

  // Ahora que los botones existen, sincronizar su estado inicial
  updateProgress();

  return card;
}


// ── Bobina row helpers ─────────────────────────────────────────
const EXPECTED_LENGTHS = {
  'SAPPI': 14, 'NORSKE SKOG': 16, 'SMURFIT WESTROCK': 16,
  'BURGO SAREGO': 8, 'BURGO ARDENNES': 8,
  'HOLMEN': 8, 'STORA ENSO': 8, 'NAVIGATOR': 8,
  'GUIPUZCOANA': 8, 'ZICUÑAGA': 8,   // PGZ: 7 dígitos + 0 inicial = 8
  'PAPRESA': 8,
};

function isFabricatedNum(s) {
  if (!s) return true;
  const alnum = s.replace(/[^a-zA-Z0-9]/g, '');
  return !alnum || new Set(alnum).size <= 1;
}

function computeAviso(numBobina, proveedor) {
  const prov = proveedor.toUpperCase();
  for (const [key, expected] of Object.entries(EXPECTED_LENGTHS)) {
    if (prov.includes(key)) {
      const actual = numBobina.replace(/-/g, '').replace(/ /g, '').length;
      return actual !== expected
        ? `Nº bobina: ${actual} díg. (se esperan ${expected})`
        : null;
    }
  }
  return null;
}

function recomputeCodCB(b, proveedor) {
  if (b.cb_proveedor) return b.cb_proveedor;
  const prov = proveedor.toUpperCase();
  if (prov.includes('SMURFIT') || prov.includes('NORSKE') || prov.includes('NAVIGATOR'))
    return b.num_bobina;
  // PGZ: num_bobina ya incluye el 0 inicial — CB exacto de 8 dígitos
  if (prov.includes('GUIPUZCOANA') || prov.includes('ZICUÑAGA'))
    return b.num_bobina;
  if (prov.includes('ORIA')) return b.num_bobina.replace(/-/g, '0');
  const peso4 = String(Math.round(b.peso_bruto_kg)).padStart(4, '0');
  return b.num_bobina.slice(0, 8) + peso4;
}

function makeNumTd(v, dec = 0) {
  const td = document.createElement('td');
  td.className = v == null ? 'col-num' : 'col-num filled';
  td.textContent = v == null ? '—' : fmt(v, dec);
  return td;
}
function makeCbTd(v) {
  const td = document.createElement('td');
  td.className = v ? 'col-cb filled' : 'col-cb';
  td.textContent = v || '—';
  return td;
}

function buildBobinaRow(b, show, proveedor, updateProgress, seqNum, onChange) {
  const tr = document.createElement('tr');
  if (b.dudoso) tr.classList.add('row-dudoso');
  else if (b.aviso) tr.classList.add('row-warn');

  // CB Almacén — created early so edit cell can update it
  const tdCbAlm = document.createElement('td');
  tdCbAlm.className = b.codigo_cb ? 'col-cb filled' : 'col-cb';
  tdCbAlm.textContent = b.codigo_cb || '—';

  // Peso — created early so row-edit can update it
  const tdPeso = document.createElement('td');
  const pesoReal    = b.peso_bruto_kg != null && b.peso_bruto_kg > 0;
  const pesoBlanked = b.dudoso && !b._placeholder && !pesoReal;
  tdPeso.className  = pesoReal && !pesoBlanked ? 'col-num filled' : 'col-num dudoso-cell';
  if (pesoBlanked) {
    tdPeso.textContent = '—';
  } else if (pesoReal) {
    tdPeso.textContent = fmt(b.peso_bruto_kg);
  } else if (b._peso_sugerido) {
    tdPeso.innerHTML = `? <span class="peso-hint">≈ ${fmt(b._peso_sugerido)}</span>`;
  } else {
    tdPeso.textContent = '?';
  }

  // Verify button — bloqueado si faltan campos obligatorios
  const camposFaltantes = b.dudoso && (!b.num_bobina || b.peso_bruto_kg == null);
  const verifyBtn = document.createElement('button');
  verifyBtn.className = 'verify-btn' + (b.verified ? ' verified' : '');
  verifyBtn.disabled  = camposFaltantes;
  verifyBtn.title = camposFaltantes
    ? 'Completa los campos marcados con ? antes de verificar'
    : b.verified ? 'Verificado' : 'Marcar como verificado';
  verifyBtn.innerHTML = '&#10003;';
  verifyBtn.addEventListener('click', () => {
    if (verifyBtn.disabled) return;
    b.verified = !b.verified;
    verifyBtn.classList.toggle('verified', b.verified);
    verifyBtn.title = b.verified ? 'Verificado' : 'Marcar como verificado';
    updateProgress();
  });
  const tdStatus = document.createElement('td');
  tdStatus.className = 'col-status';
  tdStatus.appendChild(verifyBtn);

  function onAutoVerify() {
    b.verified = true;
    verifyBtn.classList.add('verified');
    verifyBtn.title = 'Verificado';
    updateProgress();
  }

  tr.appendChild(tdStatus);
  const tdSeq = document.createElement('td');
  tdSeq.className = 'col-seq';
  tdSeq.textContent = seqNum != null ? seqNum : '';
  tr.appendChild(tdSeq);
  const tdId = buildEditableIdCell(b, tr, proveedor, tdCbAlm, onAutoVerify);
  tr.appendChild(tdId);
  tr.appendChild(tdPeso);

  if (show.ancho)    tr.appendChild(makeNumTd(b.ancho_mm));
  if (show.longitud) tr.appendChild(makeNumTd(b.longitud_m, 1));
  if (show.diam)     tr.appendChild(makeNumTd(b.diametro_mm));
  if (show.cb)       tr.appendChild(makeCbTd(b.cb_proveedor));
  tr.appendChild(tdCbAlm);

  const tdUbic = document.createElement('td');
  tdUbic.className = b.ubicacion ? 'col-ubic filled' : 'col-ubic';
  tdUbic.textContent = fmtUbic(b.ubicacion);
  b._tdUbic = tdUbic;
  tr.appendChild(tdUbic);

  // Actualiza la celda Nº Bobina y sus badges en tiempo real tras edición
  function refreshIdCell() {
    tdId.innerHTML = '';
    const txt = document.createElement('span');
    const numMostrarR = b.dudoso && isFabricatedNum(b.num_bobina) ? null : b.num_bobina;
    txt.textContent = numMostrarR ?? (b.dudoso ? '—' : '?');
    if (!numMostrarR) txt.style.cssText = b.dudoso
      ? 'color:#9ca3af'
      : 'color:#c2410c;font-weight:700;font-size:.95rem';
    tdId.appendChild(txt);
    if (b.dudoso) {
      const db = document.createElement('span');
      db.className = 'dudoso-badge';
      db.textContent = '🤖 IA dudosa — revisar';
      tdId.appendChild(db);
    }
    if (b.aviso) {
      const badge = document.createElement('span');
      badge.className = 'warn-badge';
      badge.textContent = '⚠ Revisar';
      badge.dataset.tip = b.aviso;
      badge.addEventListener('click', e => { e.stopPropagation(); smWarnPopup(badge); });
      tdId.appendChild(badge);
    }
  }

  // Columna de acciones: botón editar al extremo derecho
  const tdAct = document.createElement('td');
  tdAct.className = 'col-actions';
  const editBtn = document.createElement('button');
  editBtn.className = 'btn-row-edit';
  editBtn.title = 'Editar bobina';
  editBtn.textContent = '✏';
  editBtn.addEventListener('click', () => {
    openEditRowModal(b, tr, proveedor, tdPeso, tdCbAlm, onAutoVerify, updateProgress, refreshIdCell, onChange);
  });
  tdAct.appendChild(editBtn);
  tr.appendChild(tdAct);

  return tr;
}

function buildEditableIdCell(b, tr, proveedor, tdCbAlm, onAutoVerify) {
  const td = document.createElement('td');
  td.className = 'col-id';

  function render() {
    td.innerHTML = '';
    const text = document.createElement('span');
    const numMostrar = b.dudoso && isFabricatedNum(b.num_bobina) ? null : b.num_bobina;
    text.textContent = numMostrar ?? (b.dudoso ? '—' : '?');
    if (!numMostrar) text.style.cssText = b.dudoso
      ? 'color:#9ca3af'
      : 'color:#c2410c;font-weight:700;font-size:.95rem';
    td.appendChild(text);

    if (b.dudoso) {
      const db = document.createElement('span');
      db.className = 'dudoso-badge';
      db.textContent = '🤖 IA dudosa — revisar';
      td.appendChild(db);
    }
    if (b.aviso) {
      const badge = document.createElement('span');
      badge.className = 'warn-badge';
      badge.textContent = '⚠ Revisar';
      badge.dataset.tip = b.aviso;
      badge.addEventListener('click', e => { e.stopPropagation(); smWarnPopup(badge); });
      td.appendChild(badge);
    }
  }

  function startEdit() {
    td.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'bobina-edit-wrap';

    const input = document.createElement('input');
    input.className = 'bobina-edit-input';
    // Si hay sugerencia del servidor, pre-carga el valor corregido
    input.value = b.sugerencia || b.num_bobina;

    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn-save-edit';
    saveBtn.title = 'Guardar (Enter)';
    saveBtn.textContent = '✓';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'btn-cancel-edit';
    cancelBtn.title = 'Cancelar (Esc)';
    cancelBtn.textContent = '✕';

    function save() {
      const newVal = input.value.trim();
      if (newVal && newVal !== b.num_bobina) {
        b.num_bobina = newVal;
        b.codigo_cb  = null;  // el CB se confirma escaneando la cartela física
        b.aviso      = computeAviso(newVal, proveedor);
        b.sugerencia = null;
        tdCbAlm.className = 'col-cb';
        tdCbAlm.textContent = '—';
        if (b.aviso) tr.classList.add('row-warn');
        else         tr.classList.remove('row-warn');
        onAutoVerify();
      }
      render();
    }

    saveBtn.addEventListener('click', save);
    cancelBtn.addEventListener('click', render);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); save(); }
      if (e.key === 'Escape') render();
    });

    wrap.appendChild(input);
    wrap.appendChild(saveBtn);
    wrap.appendChild(cancelBtn);
    td.appendChild(wrap);
    input.focus();
    input.select();
  }

  render();
  return td;
}

// ── Modal ──────────────────────────────────────────────────────
let _currentJson = '';

function openModal(data, label = 'Albarán completo') {
  _currentJson = JSON.stringify(data, (k, v) => k.startsWith('_') ? undefined : v, 2);
  jsonPre.innerHTML = highlightJson(esc(_currentJson));
  modalBadge.textContent = label;
  jsonModal.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  jsonModal.hidden = true;
  document.body.style.overflow = '';
}

document.getElementById('modal-close').addEventListener('click', closeModal);
document.getElementById('modal-close-btn').addEventListener('click', closeModal);

jsonModal.addEventListener('click', e => {
  if (e.target === jsonModal) closeModal();
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!jsonModal.hidden) closeModal();
  else if (!document.getElementById('fm-modal').hidden) closeFMModal();
});

copyBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(_currentJson).then(() => {
    copyStatus.classList.add('show');
    setTimeout(() => copyStatus.classList.remove('show'), 2000);
  });
});

downloadBtn.addEventListener('click', () => {
  const blob = new Blob([_currentJson], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const fname = (lastData?.num_albaran || 'albaran') + '.json';
  a.download = fname;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ── FileMaker Integration ──────────────────────────────────
const FM_STORAGE_KEY = 'fm_field_mapping_v1';
let fmFields = null;
let _fmOC    = null;
let _fmFull  = null;

const OUR_FIELDS = [
  { key: 'proveedor',       label: 'Proveedor',              scope: 'common' },
  { key: 'num_albaran',     label: 'Nº Albarán',             scope: 'common' },
  { key: 'fecha',           label: 'Fecha',                  scope: 'common' },
  { key: 'orden_compra',    label: 'Orden de Compra',        scope: 'common' },
  { key: 'linea_fm_id',     label: 'ID Línea OC (FM)',       scope: 'common' },
  { key: 'num_bobina',      label: 'Nº Bobina',              scope: 'bobina' },
  { key: 'peso_bruto_kg',   label: 'Peso bruto (kg)',        scope: 'bobina' },
  { key: 'ancho_mm',        label: 'Ancho (mm)',             scope: 'bobina' },
  { key: 'longitud_m',      label: 'Longitud (m)',           scope: 'bobina' },
  { key: 'diametro_mm',     label: 'Diámetro (mm)',          scope: 'bobina' },
  { key: 'cb_proveedor',    label: 'CB Proveedor',           scope: 'bobina' },
  { key: 'codigo_cb',       label: 'Código CB Almacén',      scope: 'bobina' },
  { key: 'ubicacion',       label: 'Ubicación',              scope: 'bobina' },
  { key: 'json_recepcion',  label: 'JSON Recepción (completo)', scope: 'special' },
];

function getSavedMapping() {
  try { return JSON.parse(localStorage.getItem(FM_STORAGE_KEY) || '{}'); }
  catch { return {}; }
}

function buildMappingTable() {
  const saved = getSavedMapping();
  const tbody = document.getElementById('fm-map-body');
  tbody.innerHTML = '';
  for (const f of OUR_FIELDS) {
    const tr = document.createElement('tr');
    const opts = fmFields.map(name => {
      const sel = saved[f.key] === name ? ' selected' : '';
      return `<option value="${esc(name)}"${sel}>${esc(name)}</option>`;
    }).join('');
    tr.innerHTML = `
      <td class="fm-field-label">${f.label}</td>
      <td><select class="fm-select" data-key="${f.key}">
        <option value="__none__">— no mapear —</option>
        ${opts}
      </select></td>`;
    tbody.appendChild(tr);
  }
}

function readMapping() {
  const m = {};
  for (const sel of document.querySelectorAll('#fm-map-body .fm-select')) {
    if (sel.value !== '__none__') m[sel.dataset.key] = sel.value;
  }
  return m;
}

async function openFMModal(oc, fullData) {
  _fmOC   = oc;
  _fmFull = fullData;
  document.getElementById('fm-modal-badge').textContent =
    `OC ${oc.orden_compra} · ${oc.num_bobinas} bob.`;
  document.getElementById('fm-loading').style.display  = 'flex';
  document.getElementById('fm-mapping').style.display  = 'none';
  document.getElementById('fm-result').style.display   = 'none';
  document.getElementById('fm-insert-btn').style.display = 'none';
  document.getElementById('fm-modal').hidden = false;
  document.body.style.overflow = 'hidden';

  if (fmFields === null) {
    try {
      const r = await fetch('/fm/fields');
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      fmFields = d.fields;
    } catch (err) {
      document.getElementById('fm-loading').style.display = 'none';
      document.getElementById('fm-result').style.display = 'block';
      document.getElementById('fm-result').innerHTML =
        `<div class="fm-error"><strong>Error al conectar con FileMaker:</strong><br>${esc(err.message)}</div>`;
      return;
    }
  }

  document.getElementById('fm-loading').style.display = 'none';

  const unverified = _fmOC.bobinas.filter(b => !b.verified).length;
  const warnEl = document.getElementById('fm-unverified-warn');
  if (unverified > 0) {
    warnEl.innerHTML = `<span>⚠</span>
      <span><strong>${unverified} bobina${unverified !== 1 ? 's' : ''} sin verificar.</strong>
      Compara los Nº Bobina con el PDF antes de subir.</span>`;
    warnEl.style.display = 'flex';
  } else {
    warnEl.style.display = 'none';
  }

  buildMappingTable();
  document.getElementById('fm-mapping').style.display = 'block';
  document.getElementById('fm-insert-btn').style.display = '';
}

async function doFMInsert() {
  const mapping = readMapping();
  if (document.getElementById('fm-remember-cb').checked) {
    localStorage.setItem(FM_STORAGE_KEY, JSON.stringify(mapping));
  }

  const btn = document.getElementById('fm-insert-btn');
  btn.disabled = true;
  btn.textContent = 'Insertando…';

  // JSON completo del albarán serializado para el campo json_recepcion
  const jsonRecepcionStr = JSON.stringify(_fmFull, (k, v) =>
    k.startsWith('_') ? undefined : v   // excluir campos internos (_placeholder, etc.)
  );

  const records = _fmOC.bobinas
    .filter(b => !b._placeholder)       // no enviar filas placeholder vacías
    .map(b => {
      const common = {
        proveedor:      _fmFull.proveedor,
        num_albaran:    _fmFull.num_albaran,
        fecha:          _fmFull.fecha,
        orden_compra:   b._real_oc || _fmOC.orden_compra,
        linea_fm_id:    b._real_oc_lineaFM_id ?? null,
      };
      const bobina = {
        num_bobina:     b.num_bobina,
        peso_bruto_kg:  b.peso_bruto_kg,
        ancho_mm:       b.ancho_mm,
        longitud_m:     b.longitud_m,
        diametro_mm:    b.diametro_mm,
        cb_proveedor:   b.cb_proveedor,
        codigo_cb:      b.codigo_cb,
        ubicacion:      b.ubicacion,
        json_recepcion: jsonRecepcionStr,   // campo especial: JSON completo
      };
      const fd = {};
      for (const f of OUR_FIELDS) {
        const fm = mapping[f.key];
        if (!fm) continue;
        const v = f.scope === 'common'  ? common[f.key]
                : f.scope === 'special' ? bobina[f.key]   // json_recepcion
                :                         bobina[f.key];
        if (v != null) fd[fm] = v;
      }
      return fd;
    });

  try {
    const r = await fetch('/fm/insert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ records }),
    });
    const d = await r.json();
    document.getElementById('fm-mapping').style.display = 'none';
    document.getElementById('fm-insert-btn').style.display = 'none';
    document.getElementById('fm-result').style.display = 'block';

    if (d.error) {
      document.getElementById('fm-result').innerHTML =
        `<div class="fm-error"><strong>Error:</strong> ${esc(d.error)}</div>`;
    } else {
      const errPart = d.errors.length
        ? `<p class="fm-err-detail">${d.errors.length} error(es): ${esc(d.errors[0])}</p>` : '';
      document.getElementById('fm-result').innerHTML = `
        <div class="fm-success">
          <strong>✓ ${d.inserted} registro${d.inserted !== 1 ? 's' : ''} insertado${d.inserted !== 1 ? 's' : ''} en FileMaker</strong>
          ${errPart}
          <p class="fm-record-ids">Record IDs: ${d.record_ids.join(', ')}</p>
        </div>`;
    }
  } catch (err) {
    document.getElementById('fm-result').style.display = 'block';
    document.getElementById('fm-result').innerHTML =
      `<div class="fm-error"><strong>Error de conexión:</strong> ${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar Recepción →';
  }
}

function closeFMModal() {
  document.getElementById('fm-modal').hidden = true;
  document.body.style.overflow = '';
  _fmGuardarData = null;
  // Restaurar título por si se abrió en modo "Guardar Recepción"
  document.getElementById('fm-heading').textContent = 'Guardar Recepción';
  document.getElementById('fm-remember-cb').closest('label').style.display = '';
}

document.getElementById('fm-modal-close').addEventListener('click', closeFMModal);
document.getElementById('fm-cancel-btn').addEventListener('click', closeFMModal);
document.getElementById('fm-modal').addEventListener('click', e => {
  if (e.target === document.getElementById('fm-modal')) closeFMModal();
});
// Confirmación en dos pasos (no confirm(): los Web Viewer de FM no lo muestran de forma fiable)
let _reenvioConfirmado = false;
document.getElementById('fm-insert-btn').addEventListener('click', () => {
  if (!_fmGuardarData) { doFMInsert(); return; }
  const enviado = _fmGuardarData.d._enviado_fm;
  if (enviado && !_reenvioConfirmado) {
    _reenvioConfirmado = true;
    document.getElementById('fm-insert-btn').textContent = '⚠ Pulsa otra vez para reenviar';
    return;
  }
  _doGuardarRecepcion();
});

// Basic JSON syntax highlighter
function highlightJson(s) {
  return s
    // keys
    .replace(/^(\s*)(&quot;)([\w\d_\- ]+)(&quot;)(\s*:)/gm,
      '$1<span class="jk">$2$3$4</span>$5')
    // string values
    .replace(/:\s*(&quot;)(.*?)(&quot;)/g,
      ': <span class="js">$1$2$3</span>')
    // numbers
    .replace(/:\s*(-?\d+\.?\d*)/g,
      ': <span class="jn">$1</span>')
    // booleans
    .replace(/:\s*(true|false)/g,
      ': <span class="jb">$1</span>')
    // null
    .replace(/:\s*(null)/g,
      ': <span class="jl">$1</span>');
}

// ── Botón de escaneo global ───────────────────────────────────
// Etiqueta según el progreso guardado (también tras recuperar la sesión).
// Procesada = con CB, marcada como hecha o con incidencia.
function updateGlobalScanBtn(d) {
  const btn = document.getElementById('global-scan-btn');
  if (!btn) return;
  const bobs    = d.ordenes.flatMap(oc => oc.bobinas.filter(b => !b._placeholder));
  const hechas  = bobs.filter(b => b.codigo_cb || b._scan_done || b._incident).length;
  const inc     = bobs.filter(b => b._incident).length;
  if (!hechas) return;   // sin empezar: etiqueta original
  const incTxt   = inc ? ` · ⚠ ${inc}` : '';
  const completo = hechas === bobs.length;
  btn.innerHTML  = completo
    ? `✓ CB escaneados${incTxt}`
    : `▶ Continuar escaneo (${hechas}/${bobs.length})${incTxt}`;
  btn.classList.toggle('done', completo);
}

// ── Botón FM global ───────────────────────────────────────────
function updateGlobalFMBtn() {
  const btn = document.getElementById('global-fm-btn');
  if (!btn || !lastData) return;
  // Habilitado siempre que haya datos cargados.
  // El escaneo añade los CB reales; sin escanear, codigo_cb será null en FM.
  btn.disabled = false;
  const allScanned = lastData.ordenes.every(oc => oc._scanAccepted);
  btn.title = allScanned
    ? 'Enviar todos los registros con CB escaneados a FileMaker'
    : 'Enviar a FileMaker (CB Almacén estará vacío en los registros sin escanear)';
  btn.style.opacity = allScanned ? '1' : '0.75';
}

// Líneas FM a las que se puede guardar: en modo cliente, el artículo; en modo OC, las que
// traen Linea. Vacío → modo inserción clásico (sin contexto FM).
function _lineasFMGuardables() {
  return !fmLineas ? []
    : fmArticuloId ? Object.entries(fmLineas)
    : Object.entries(fmLineas).filter(([, l]) => l.Linea != null);
}

function openGlobalFMModal(d) {
  // Si fmLineas tiene Linea → modo actualización (Guardar Recepción); en modo cliente, el artículo
  const lineasFM = _lineasFMGuardables();
  if (lineasFM.length > 0) {
    _openGuardarRecepcionModal(d, lineasFM);
    return;
  }
  // Modo inserción clásico (sin contexto FM)
  const todasBobinas = d.ordenes.flatMap(oc =>
    oc.bobinas.map(b => ({ ...b, _real_oc: oc.orden_compra, _real_oc_lineaFM_id: oc._lineaFM_id ?? null }))
  );
  const virtualOC = {
    orden_compra:     d.num_albaran,
    num_bobinas:      todasBobinas.length,
    longitud_total_m: d.longitud_total_m,
    peso_total_kg:    d.peso_bruto_total_kg,
    bobinas:          todasBobinas,
  };
  openFMModal(virtualOC, d);
}

let _fmGuardarData = null;   // albarán completo en espera de guardado

function _openGuardarRecepcionModal(d, lineasFM) {
  _fmGuardarData = { d, lineasFM };

  document.getElementById('fm-heading').textContent    = 'Guardar Recepción';
  document.getElementById('fm-modal-badge').textContent =
    `${d.proveedor} · ${d.num_albaran} · ${d.num_bobinas} bob.`;
  document.getElementById('fm-loading').style.display    = 'none';
  document.getElementById('fm-unverified-warn').style.display = 'none';
  document.getElementById('fm-result').style.display    = 'none';
  document.getElementById('fm-remember-cb').closest('label').style.display = 'none';

  // Tabla resumen: una fila por línea FM — solo las vinculadas al albarán se guardarán
  const rows = lineasFM.map(([id, l]) => {
    // Busca la orden cuyo _lineaFM_id coincide EXACTAMENTE — sin fallback
    const matched = d.ordenes.find(oc => String(oc._lineaFM_id) === String(id)) ?? null;
    const specs = [
      l.Marca ? esc(l.Marca)   : '',
      l.Gr    ? `${l.Gr} g/m²` : '',
      l.An    ? `${l.An} mm`   : '',
    ].filter(Boolean).join(' · ');

    if (fmArticuloId) {
      // Con un solo artículo se vincula sin comparar: avisar si el albarán no cuadra con él
      const avisos = matched ? [
        l.Gr && matched.gramaje_gm2 && Number(l.Gr) !== Number(matched.gramaje_gm2)
          && `gramaje del albarán ${matched.gramaje_gm2} g/m²`,
        l.An && matched.ancho_mm && Number(l.An) !== Number(matched.ancho_mm) && Number(l.An) * 10 !== Number(matched.ancho_mm)
          && `ancho del albarán ${matched.ancho_mm} mm`,
      ].filter(Boolean) : [];
      const avisoHtml = avisos.length
        ? `<div style="color:#b45309;font-size:.75rem;margin-top:.2rem">⚠ No coincide con el artículo: ${avisos.join(', ')}</div>` : '';
      return `<tr${matched ? '' : ' style="opacity:.4"'}>
        <td><span class="chip chip-fm-linea">Art. ${esc(String(id))}</span></td>
        <td style="color:#475569">${esc(l.Desc || '—')}${avisoHtml}</td>
        <td class="r" style="font-variant-numeric:tabular-nums">${matched
          ? `${matched.bobinas.filter(b => !b._placeholder).length} bob.`
          : '<span style="color:#dc2626;font-size:.75rem">Sin coincidencia — no se guardará</span>'}</td>
        <td></td>
      </tr>`;
    }

    if (matched) {
      const nbobinas = matched.bobinas.filter(b => !b._placeholder).length;
      return `<tr>
        <td><span class="chip chip-fm-linea">OC ${esc(String(l.OC ?? '—'))}</span> L${esc(String(l.Linea))}</td>
        <td style="color:#475569">${specs || '—'}</td>
        <td class="r" style="font-variant-numeric:tabular-nums">${nbobinas} bob.</td>
        <td style="font-family:monospace;font-size:.75rem;color:#059669" title="__Lineas_OrdenCompra_ID">ID ${esc(String(id))}</td>
      </tr>`;
    } else {
      return `<tr style="opacity:.4">
        <td><span class="chip chip-fm-linea" style="background:#94a3b8">OC ${esc(String(l.OC ?? '—'))}</span> L${esc(String(l.Linea))}</td>
        <td style="color:#94a3b8">${specs || '—'}</td>
        <td class="r" style="color:#dc2626;font-size:.75rem">Sin coincidencia — no se guardará</td>
        <td style="font-family:monospace;font-size:.75rem;color:#94a3b8">ID ${esc(String(id))}</td>
      </tr>`;
    }
  }).join('');

  const nMatch   = lineasFM.filter(([id]) => d.ordenes.some(oc => String(oc._lineaFM_id) === String(id))).length;
  const recepTag = fmRecepId
    ? `<span style="margin-left:.5rem;font-weight:400;color:#166534;">· Recepción <strong>${esc(fmRecepId)}</strong></span>`
    : `<span style="margin-left:.5rem;font-weight:400;color:#b45309;">· ⚠ sin id_recepcion</span>`;

  const destino = fmArticuloId
    ? `Se guardará <strong>json_Recepcion</strong> en <em>Recepcion_Material</em>${recepTag}:`
    : `Se actualizará <strong>json_Recepcion</strong> en ${nMatch}
        línea${nMatch !== 1 ? 's' : ''} de <em>Respuesta_IA_json</em>${recepTag}:`;
  // Sin PDF (IndexedDB no disponible al recuperar, o /upload no lo devolvió): que se vea
  const avisoPdf = _pdfAlbaran ? '' : `
    <tr id="fm-sin-pdf"><td colspan="5" style="padding:.45rem .75rem;font-size:.75rem;color:#b45309;background:#fffbeb;">
      ⚠ No hay PDF del albarán en este dispositivo: el contenedor <em>Albaran_PDF</em> se quedará como está.
    </td></tr>`;
  document.getElementById('fm-map-body').innerHTML = `
    <tr style="background:#f0fdf4;">
      <td colspan="5" style="padding:.55rem .75rem;font-size:.78rem;color:#166534;font-weight:600;">
        ${destino}
      </td>
    </tr>
    ${avisoPdf}
    ${rows}`;

  document.getElementById('fm-mapping').style.display  = 'block';
  document.getElementById('fm-insert-btn').style.display = '';
  _reenvioConfirmado = false;
  document.getElementById('fm-insert-btn').textContent = d._enviado_fm
    ? `Reenviar a FM (enviado el ${Sesion.fecha(d._enviado_fm)}) →`
    : 'Guardar Recepción →';
  document.getElementById('fm-insert-btn').disabled    = false;
  document.getElementById('fm-modal').hidden = false;
  document.body.style.overflow = 'hidden';
}

// Construye el JSON de una línea FM (para modal y para guardado en FM)
function _buildLineaJson(d, id, l) {
  const orden = d.ordenes.find(oc => String(oc._lineaFM_id) === String(id))
    ?? (d.ordenes.length === 1 ? d.ordenes[0] : null);
  const bobinas = (orden?.bobinas ?? [])
    .filter(b => !b._placeholder)
    .map(b => {
      const out = {};
      for (const [k, v] of Object.entries(b))
        if (!k.startsWith('_') && v != null) out[k] = v;
      // FM necesita el id de la ubicación (__ID_Movimiento_Zona), no solo el texto de `ubicacion`
      const idZona = zonaIdDeLoc(b.ubicacion);
      if (idZona) out.id_zona = idZona;
      else if (b.ubicacion) console.warn('[json] Ubicación sin id en FM:', b.ubicacion, '(bobina', b.num_bobina + ')');
      return out;
    });
  return {
    linea_fm:         l.Linea,
    proveedor:        d.proveedor,
    num_albaran:      d.num_albaran,
    fecha:            d.fecha,
    orden_compra:     orden?.orden_compra ?? null,
    num_bobinas:      bobinas.length,
    longitud_total_m: orden ? Math.round(orden.longitud_total_m * 10) / 10 : null,
    peso_total_kg:    orden ? Math.round(orden.peso_total_kg) : null,
    bobinas,
  };
}

// El JSON de la recepción no pasa por el servidor: lo escribe un script FM.
// Cliente: en Recepcion_Material::json_Recepcion del registro abierto (uno por recepción).
// OC: en Respuesta_IA_json::json_Recepcion (uno por línea) y luego llama a recepcion_completada.
const FM_SCRIPT_CLIENTE = 'recepcion_cliente_completada';   // parámetro {id_recepcion, json}
const FM_SCRIPT_OC      = 'recepcion_oc_completada';        // parámetro {id_recepcion, lineas:[{lineas_oc_id, num_oc, linea_oc, json}]}

function _buildArticuloJson(d, id, l) {
  const { linea_fm, ...resto } = _buildLineaJson(d, id, l);
  return { id_articulo: String(id), articulo: l.Desc || null, ...resto };
}

// Script FM y parámetro que recibe al guardar. Sin efectos: lo usa también el panel de
// administrador (admin.js) para enseñar el JSON que llegaría a FM sin enviarlo.
function _montarParamGuardado(d, lineasFM) {
  // Solo guardar líneas FM que tengan una orden vinculada en el albarán
  // (Gr/An/Marca deben coincidir — las que no coinciden se omiten sin error)
  const vinculadas = lineasFM.filter(([id]) => d.ordenes.some(oc => String(oc._lineaFM_id) === String(id)));
  const id_recepcion = String(fmRecepId ?? '');
  const script = fmArticuloId ? FM_SCRIPT_CLIENTE : FM_SCRIPT_OC;
  const param  = fmArticuloId
    ? { id_recepcion, json: _buildArticuloJson(d, ...lineasFM[0]) }
    : { id_recepcion, lineas: vinculadas.map(([id, l]) => ({
        lineas_oc_id: id,
        num_oc:       l.OC    ?? null,
        linea_oc:     l.Linea ?? null,
        json:         _buildLineaJson(d, id, l),
      })) };
  return { script, param, vinculadas, id_recepcion };
}

async function _doGuardarRecepcion() {
  if (!_fmGuardarData) return;
  const { d, lineasFM } = _fmGuardarData;
  const btn = document.getElementById('fm-insert-btn');
  btn.disabled = true;   // evita un doble guardado mientras se monta el JSON
  btn.textContent = 'Guardando…';

  // Las zonas dan el id de cada ubicación (id_zona): si aún no cargaron, esperarlas antes de montar el JSON
  if (!_smZonesData) await smFetchZones();

  const { script, param, vinculadas, id_recepcion } = _montarParamGuardado(d, lineasFM);
  console.log('[FM] ' + script + ':', param);

  const nBobinas = (param.json ? [param.json] : param.lineas.map(x => x.json))
    .reduce((s, j) => s + j.num_bobinas, 0);
  const detalle = fmArticuloId
    ? `Artículo ${esc(String(fmArticuloId))}`
    : `${vinculadas.length} línea${vinculadas.length !== 1 ? 's' : ''}`;

  let html;
  const conflicto = _ctxConflicto(d);
  if (conflicto) {
    html = `<div class="fm-error"><strong>No se guarda:</strong> este albarán se analizó para la
      ${esc(conflicto)}. Ábrelo desde su recepción.</div>`;
  } else if (!vinculadas.length) {
    html = `<div class="fm-error"><strong>No se guarda:</strong> ninguna línea del albarán está vinculada ${
      fmArticuloId ? `al artículo ${esc(String(fmArticuloId))}` : 'a una línea de la OC'}.</div>`;
  } else if (!fmRecepId) {
    html = `<div class="fm-error"><strong>No se guarda:</strong> FileMaker no ha enviado el id de la recepción.</div>`;
  } else if (typeof FileMaker === 'undefined') {
    html = `<div class="fm-error"><strong>Solo desde FileMaker:</strong> este guardado lo hace el script
      <em>${esc(script)}</em>. El JSON está en la consola del navegador.</div>`;
  } else {
    // FM encola los PerformScript: primero el PDF (sustituye Albaran_PDF), luego el JSON
    let pdfInfo = '';
    if (_pdfAlbaran) {
      try {
        FileMaker.PerformScript(FM_SCRIPT_GUARDAR_PDF, JSON.stringify({ id_recepcion, ..._pdfAlbaran }));
        pdfInfo = `<span style="font-size:.75rem;color:#166534;display:block;margin-top:.25rem">📎 PDF del albarán enviado al ERP (${esc(_pdfAlbaran.nombre)})</span>`;
      } catch (err) { console.warn('[FM] No se pudo llamar a "' + FM_SCRIPT_GUARDAR_PDF + '":', err); }
    } else {
      console.warn('[FM] Sin PDF del albarán (sesión recuperada): Albaran_PDF no se actualiza');
    }
    try {
      FileMaker.PerformScript(script, JSON.stringify(param));
      // Marca (no borra) la sesión: si el script FM fallase, el escaneo sigue disponible
      d._enviado_fm = new Date().toISOString();
      saveSession();
      html = `<div class="fm-success">
        <strong>✓ Recepción enviada a FileMaker (${nBobinas} bob.)</strong>
        <span style="font-size:.75rem;color:#166534;display:block;margin-top:.25rem">Recepción ${esc(id_recepcion)} · ${detalle}</span>
        ${pdfInfo}
      </div>`;
    } catch (err) {
      html = `<div class="fm-error"><strong>Error al llamar a "${esc(script)}":</strong> ${esc(err.message)}</div>`;
    }
  }

  document.getElementById('fm-mapping').style.display    = 'none';
  btn.style.display                                      = 'none';
  document.getElementById('fm-result').style.display     = 'block';
  document.getElementById('fm-result').innerHTML         = html;
  _fmGuardarData = null;
}

// ── Detección y selector de líneas ───────────────────────────
function detectLines(bobinas) {
  const map = new Map();
  bobinas.forEach(b => {
    // Clave: ancho + diámetro (características fijas de la línea de producción)
    const key = `${b.ancho_mm ?? 'x'}_${b.diametro_mm ?? 'x'}`;
    if (!map.has(key)) {
      map.set(key, {
        ancho_mm:    b.ancho_mm,
        diametro_mm: b.diametro_mm,
        longitud_ref: b.longitud_m,
        bobinas:     [],
      });
    }
    map.get(key).bobinas.push(b);
  });
  return [...map.values()];
}

function openLineaSelector(oc, fullData, lineas, onSelect) {
  const list = document.getElementById('linea-list');
  list.innerHTML = '';

  lineas.forEach((linea, idx) => {
    const totalKg  = linea.bobinas.reduce((s, b) => s + (b.peso_bruto_kg || 0), 0);
    const anchTxt  = linea.ancho_mm    ? `${linea.ancho_mm} mm` : '—';
    const diamTxt  = linea.diametro_mm ? `Ø ${linea.diametro_mm} mm` : '';
    const longTxt  = linea.longitud_ref ? `${fmt(linea.longitud_ref, 1)} m` : '';

    const card = document.createElement('div');
    card.className = 'linea-card';
    card.innerHTML = `
      <div class="linea-count">${linea.bobinas.length}</div>
      <div class="linea-info">
        <div class="linea-title">Línea ${idx + 1} — Ancho ${anchTxt}</div>
        <div class="linea-meta">
          ${diamTxt ? `<span>Diámetro: <strong>${diamTxt}</strong></span>` : ''}
          ${longTxt ? `<span>Longitud: <strong>${longTxt}</strong></span>` : ''}
          <span>Total: <strong>${fmt(totalKg)} kg</strong></span>
          <span><strong>${linea.bobinas.length}</strong> bobina${linea.bobinas.length !== 1 ? 's' : ''}</span>
        </div>
      </div>
      <button class="btn-scan-linea">
        🔍 Escanear esta línea
      </button>`;

    card.querySelector('.btn-scan-linea').addEventListener('click', () => {
      document.getElementById('linea-modal').hidden = true;
      onSelect(linea.bobinas);
    });
    list.appendChild(card);
  });

  document.getElementById('linea-modal').hidden = false;
}

// Listeners permanentes del selector de líneas
document.getElementById('linea-close').addEventListener('click',  () => { document.getElementById('linea-modal').hidden = true; });
document.getElementById('linea-cancel').addEventListener('click', () => { document.getElementById('linea-modal').hidden = true; });

// ── Edit Row Modal ────────────────────────────────────────────
function openEditRowModal(b, tr, proveedor, tdPeso, tdCbAlm, onAutoVerify, updateProgress, refreshIdCell, onSaved) {
  const modal = document.getElementById('edit-row-modal');
  document.getElementById('er-num').value       = b.num_bobina || '';
  document.getElementById('er-peso').value      = b.peso_bruto_kg ?? b._peso_sugerido ?? '';
  document.getElementById('er-ancho').value     = b.ancho_mm  ?? '';
  document.getElementById('er-long').value      = b.longitud_m ?? '';
  document.getElementById('er-diam').value      = b.diametro_mm ?? '';
  document.getElementById('er-dudoso').checked  = !!b.dudoso;
  document.getElementById('er-cb').value        = b.codigo_cb || '';
  document.getElementById('er-err').style.display = 'none';
  // Poblar selects de ubicación
  _erFillUbicSelects(b.ubicacion || '');
  modal.hidden = false;
  document.getElementById('er-num').focus();

  // CB de la cartela tecleado a mano: se valida igual que un escaneo (validarCB) con el
  // Nº bobina y el peso que haya en el formulario en ese momento.
  function cbDelForm() { return document.getElementById('er-cb').value.replace(/\D/g, ''); }
  function validarCbForm() {
    const cb = cbDelForm();
    if (!cb) return null;
    const tmp = { ...b, _src: b, num_bobina: document.getElementById('er-num').value.trim(),
                  peso_bruto_kg: parseFloat(document.getElementById('er-peso').value) || null };
    return validarCB(tmp, proveedor, cb);
  }
  function pintarCbMsg() {
    const el = document.getElementById('er-cb-msg');
    const v  = validarCbForm();
    el.className = 'er-cb-msg';
    el.innerHTML = '';
    if (!cbDelForm()) return;
    if (v === null) { el.textContent = 'Sin fórmula para este proveedor: se guarda tal cual'; return; }
    if (v.ok) { el.classList.add('ok'); el.textContent = v.msg; return; }
    if (v.pesoDistinto) {
      el.classList.add('warn');
      el.innerHTML = `⚖ El código lleva ${v.pesoCartela} kg y la bobina ${v.pesoAlbaran} kg `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `Usar ${v.pesoCartela} kg`;
      btn.onclick = () => { document.getElementById('er-peso').value = v.pesoCartela; pintarCbMsg(); };
      el.appendChild(btn);
      return;
    }
    el.classList.add('bad');
    el.textContent = v.short || v.msg;
  }
  ['er-cb', 'er-num', 'er-peso'].forEach(id => { document.getElementById(id).oninput = pintarCbMsg; });
  pintarCbMsg();

  function close() { modal.hidden = true; }
  document.getElementById('er-close').onclick  = close;
  document.getElementById('er-cancel').onclick = close;

  document.getElementById('er-ok').onclick = () => {
    const newNum  = document.getElementById('er-num').value.trim();
    const newPeso = parseFloat(document.getElementById('er-peso').value);
    if (!newNum)                { erErr('El número de bobina es obligatorio.'); return; }
    if (!newPeso || newPeso <= 0) { erErr('Introduce un peso válido.'); return; }

    // CB: si hay fórmula tiene que cuadrar (con peso distinto basta pulsar "Usar X kg")
    const newCb = cbDelForm();
    if (newCb) {
      const v = validarCbForm();
      if (v && !v.ok) {
        erErr(v.pesoDistinto
          ? `El peso del código (${v.pesoCartela} kg) no coincide con el de la bobina: pulsa "Usar ${v.pesoCartela} kg" o corrige el código.`
          : `CB de la cartela: ${v.short || v.msg}`);
        return;
      }
      const todas = lastData ? lastData.ordenes.flatMap(o => o.bobinas) : [];
      const otra  = todas.find(o => o !== b && o.codigo_cb === newCb);
      if (otra) { erErr(`Ese CB ya está asignado a la bobina ${otra.num_bobina}.`); return; }
    }

    // Validar unicidad global (excluir la bobina actual)
    if (newNum !== b.num_bobina && lastData) {
      const todas = lastData.ordenes.flatMap(o => o.bobinas);
      if (todas.some(other => other !== b && other.num_bobina === newNum)) {
        erErr(`El número "${newNum}" ya existe en el albarán.`);
        return;
      }
    }


    b.num_bobina    = newNum;
    b.peso_bruto_kg = newPeso;
    b.ancho_mm      = document.getElementById('er-ancho').value ? parseInt(document.getElementById('er-ancho').value)   : null;
    b.longitud_m    = document.getElementById('er-long').value  ? parseFloat(document.getElementById('er-long').value)  : null;
    b.diametro_mm   = document.getElementById('er-diam').value  ? parseInt(document.getElementById('er-diam').value)    : null;
    b.ubicacion     = document.getElementById('er-ubic-sel')?.value || null;
    b.dudoso        = document.getElementById('er-dudoso').checked;
    b.aviso         = computeAviso(newNum, proveedor);
    // El CB del formulario ya está validado con el Nº y el peso nuevos. Tecleado a mano
    // cuenta como escaneado (_cb_manual lo distingue); vaciarlo deja la bobina pendiente.
    if (newCb !== (b.codigo_cb || '')) {
      b.codigo_cb  = newCb || null;
      b._scan_done = !!newCb;
      b._cb_manual = !!newCb;
      if (newCb && !b._scan_seq && lastData) {
        b._scan_seq = 1 + lastData.ordenes.flatMap(o => o.bobinas)
          .reduce((m, x) => Math.max(m, x._scan_seq || 0), 0);
      }
    }

    // Actualizar clase de fila
    tr.classList.remove('row-warn', 'row-dudoso');
    if (b.dudoso)      tr.classList.add('row-dudoso');
    else if (b.aviso)  tr.classList.add('row-warn');

    // Actualizar celdas visibles en tiempo real
    b._peso_sugerido = null;           // consumido tras confirmar
    tdPeso.textContent = fmt(b.peso_bruto_kg);
    tdPeso.className   = 'col-num filled';
    tdCbAlm.textContent = b.codigo_cb || '—';
    tdCbAlm.className   = b.codigo_cb ? 'col-cb filled' : 'col-cb';
    if (b._tdUbic) {
      b._tdUbic.textContent = fmtUbic(b.ubicacion);
      b._tdUbic.className   = b.ubicacion ? 'col-ubic filled' : 'col-ubic';
    }
    if (refreshIdCell) refreshIdCell();   // actualiza celda Nº Bobina y badges

    close();
    onAutoVerify();
    updateProgress();
    // Reconstruye la tarjeta: el filtro de ubicación incorpora la nueva ubicación y la tabla
    // reaplica filtro y orden activos (antes solo se actualizaban las celdas de esta fila).
    if (onSaved) onSaved();
  };
}
function _erFillUbicSelects(savedLoc = '') {
  const sel = document.getElementById('er-ubic-sel');
  if (!sel) return;
  // Un solo desplegable "Zona - Fila" con las zonas permitidas (SM_ZONAS_PREFIJOS). Si la bobina ya tiene
  // una ubicación fuera de ellas, smUbicOptionsHtml la conserva como primera opción: editar otro campo
  // no debe borrarle la ubicación al guardar.
  sel.innerHTML = '<option value="">Sin ubicación</option>' + smUbicOptionsHtml(savedLoc);
  sel.value = savedLoc || '';
}

function erErr(msg) {
  const el = document.getElementById('er-err');
  el.textContent = msg; el.style.display = 'block';
}

// ── Add Bobina Modal ──────────────────────────────────────────
function openAddBobinaModal(d, pesoProbable, onAdded, preselectedOC = null) {
  const modal  = document.getElementById('add-bobina-modal');
  const ocSel  = document.getElementById('ab-oc');
  const ocWrap = document.getElementById('ab-oc-wrap');
  const numInp = document.getElementById('ab-num');
  const pesoInp= document.getElementById('ab-peso');
  const errEl  = document.getElementById('ab-err');

  // Rellenar selector de OC
  ocSel.innerHTML = '';
  d.ordenes.forEach((oc, idx) => {
    const opt = document.createElement('option');
    opt.value = idx;
    opt.textContent = _smOcLabel(oc);
    ocSel.appendChild(opt);
  });
  // Pre-seleccionar la OC desde la que se abrió el modal
  if (preselectedOC) {
    const idx = d.ordenes.indexOf(preselectedOC);
    if (idx >= 0) ocSel.value = idx;
    ocWrap.style.display = 'none';
  }
  numInp.value  = '';
  pesoInp.value = pesoProbable || '';
  document.getElementById('ab-pos').value = '';

  // Selector de OC: ocultar si pre-seleccionada o si hay solo una
  if (preselectedOC) {
    // ya manejado arriba
  } else {
    ocWrap.style.display = d.ordenes.length > 1 ? '' : 'none';
  }
  errEl.style.display = 'none';
  modal.hidden  = false;
  numInp.focus();

  function close() { modal.hidden = true; }

  document.getElementById('ab-close').onclick  = close;
  document.getElementById('ab-cancel').onclick = close;

  document.getElementById('ab-ok').onclick = () => {
    const numVal  = numInp.value.trim();
    const pesoVal = parseFloat(pesoInp.value);
    if (!numVal) { showErr('Introduce el número de bobina.'); return; }
    if (!pesoVal || pesoVal <= 0) { showErr('Introduce un peso válido.'); return; }

    // Buscar OC destino por índice (evita ambigüedad cuando varias OC tienen mismo orden_compra)
    const ocIdx = parseInt(ocSel.value, 10);
    const oc    = d.ordenes[isNaN(ocIdx) ? 0 : ocIdx] || d.ordenes[0];

    // Validar unicidad global: el número de bobina debe ser único en todo el albarán
    const todasLasBobinas = d.ordenes.flatMap(o => o.bobinas);
    if (todasLasBobinas.some(b => b.num_bobina === numVal)) {
      showErr(`El número de bobina "${numVal}" ya existe en el albarán.`);
      return;
    }

    const nuevaBobina = {
      num_bobina:    numVal,
      peso_bruto_kg: pesoVal,
      ancho_mm:      null,
      longitud_m:    null,
      diametro_mm:   null,
      cb_proveedor:  null,
      codigo_cb:     null,
      aviso:         null,
      sugerencia:    null,
      dudoso:        false,
      verified:      false,
    };

    // Insertar en la posición indicada o al final
    const posVal = document.getElementById('ab-pos').value;
    const pos    = posVal ? parseInt(posVal, 10) - 1 : -1;
    if (pos >= 0 && pos < oc.bobinas.length) {
      oc.bobinas.splice(pos, 0, nuevaBobina);
    } else {
      oc.bobinas.push(nuevaBobina);
    }

    close();
    renderResults(d);
    if (onAdded) onAdded();
  };

  function showErr(msg) {
    errEl.textContent = msg;
    errEl.style.display = 'block';
  }
}

// ── Beeps del escáner (Web Audio API, sin archivos externos) ──
let _audioCtx = null;
function _beep(freq, ms, type = 'square', vol = 0.28) {
  try {
    if (!_audioCtx) _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc  = _audioCtx.createOscillator();
    const gain = _audioCtx.createGain();
    osc.connect(gain);
    gain.connect(_audioCtx.destination);
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(vol, _audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, _audioCtx.currentTime + ms / 1000);
    osc.start(_audioCtx.currentTime);
    osc.stop(_audioCtx.currentTime + ms / 1000);
  } catch {}
}
function smBeepOk()    { _beep(880, 110); }
function smBeepError() { _beep(280, 380, 'sawtooth'); }

// Aviso verde grande tras escanear bien: ✓ + código de la bobina + posición en el albarán + ubicación.
function smFlashOk(b, zona) {
  const el = document.getElementById('sm-last-ok');
  if (!el) return;
  const { pos } = smPosicion(b);
  // Peso del albarán en grande: el bobinero lo compara con el impreso en la cartela
  // (en Navigator el código escaneado no lleva peso; es la única comprobación)
  el.innerHTML =
    `<span class="sm-ok-mark">✓</span>` +
    `<span class="sm-ok-code">${esc(smCodigoPrincipal(b).main || '?')}</span>` +
    (b.peso_bruto_kg != null ? `<span class="sm-ok-peso">${esc(fmt(b.peso_bruto_kg))} kg</span>` : '') +
    `<span class="sm-ok-sub">Nº ${pos} del albarán${zona ? ' · ' + esc(fmtUbic(zona)) : ''}</span>`;
  el.classList.remove('visible');
  void el.offsetWidth;               // reinicia la animación en cada escaneo
  el.classList.add('visible');
  document.getElementById('sm-error').innerHTML = '';
}

// ── Zona selects ──────────────────────────────────────────────
let _smZonesData = null;  // [{zona, filas:[{fila, localizacion, id}]}] cacheado tras primer fetch

async function smFetchZones() {
  try {
    const r = await fetch('/fm/zones');
    if (!r.ok) return;
    const d = await r.json();
    if (Array.isArray(d.zones)) _smZonesData = d.zones;
  } catch {}
}

// __ID_Movimiento_Zona de FM a partir de la localizacion guardada en b.ubicacion
function zonaIdDeLoc(loc) {
  if (!loc || !_smZonesData) return null;
  for (const z of _smZonesData) {
    const f = z.filas.find(f => f.localizacion === loc);
    if (f) return f.id || null;
  }
  return null;
}

// Zonas que se ofrecen en el escaneo: PB, Guillotina, Provisional, M600, K16 y K32 (rotativas y
// almacén de paso). Prefijo del nombre de zona, sin distinguir mayúsculas (en FM hay "pb7", "guillotina", "k32"…).
// Solo filtra lo que se muestra: _smZonesData sigue completo para resolver id_zona de cualquier ubicación.
const SM_ZONAS_PREFIJOS = ['PB', 'Guillotina', 'Provisional', 'M600', 'K16', 'K32'];

function smZonasVisibles() {
  if (!_smZonesData) return [];
  return _smZonesData.filter(z =>
    SM_ZONAS_PREFIJOS.some(p => z.zona.toLowerCase().startsWith(p.toLowerCase())));
}

// <optgroup> por zona con una <option> "Zona G10 - Fila 2" por fila (value = localizacion de FM).
// Si `actual` no está entre las permitidas (p. ej. ubicación antigua) se conserva como primera opción.
function smUbicOptionsHtml(actual = '') {
  let found = !actual;
  const grupos = smZonasVisibles().map(z =>
    `<optgroup label="${esc(z.zona)}">` +
    z.filas.map(f => {
      const sel = f.localizacion === actual;
      if (sel) found = true;
      return `<option value="${esc(f.localizacion)}"${sel ? ' selected' : ''}>${esc(f.localizacion)}</option>`;
    }).join('') +
    '</optgroup>').join('');
  const extra = found ? '' : `<option value="${esc(actual)}" selected>${esc(actual)}</option>`;
  return extra + grupos;
}

// Desplegable de la ubicación por defecto (un solo select con "Zona - Fila").
// Called from both open functions. savedLoc is the localizacion string stored in localStorage.
async function smPopulateZonaSelects(savedLoc = '') {
  if (!_smZonesData) await smFetchZones();
  const sel = document.getElementById('sm-zona-sel');
  if (!sel) return;
  // Una ubicación guardada que ya no es de las permitidas no se arrastra como valor por defecto
  const permitida = smZonasVisibles().some(z => z.filas.some(f => f.localizacion === savedLoc));
  const loc = permitida ? savedLoc : '';
  sel.innerHTML = '<option value="">Selecciona zona y fila…</option>' + smUbicOptionsHtml(loc);
  sel.value = loc;
  smDefaultZona = sel.value || '';
  localStorage.setItem('sm_default_zona', smDefaultZona);
}

// Cambio de la ubicación por defecto → smDefaultZona = localizacion completa de FM
function smZonaChange() {
  smDefaultZona = document.getElementById('sm-zona-sel')?.value || '';
  localStorage.setItem('sm_default_zona', smDefaultZona);
}

// ── Scan Modal ────────────────────────────────────────────────
let smBobinas   = [];
let smGroups    = [];   // [{label, bobinas}] — grupos por OC para cabeceras
let smAlbaran   = null;
let smPendCb    = null;
let smPendMatch = null;
let smOnAccept   = null;
let _incBobina   = null;  // bobina activa en el modal de incidencia
let smDefaultZona = '';   // zona asignada por defecto a cada bobina confirmada

// Copia de trabajo de una bobina para el modal de escaneo. Parte del estado ya guardado
// (codigo_cb, ubicacion, incidencia) y guarda la bobina original en _src (no enumerable,
// no se serializa) para que smPersist() escriba cada cambio en el albarán al momento.
function smCopia(b, extra) {
  const c = {
    ...b, ...extra,
    cb_escaneado: b.codigo_cb || null,
    done:         !!b.codigo_cb || !!b._scan_done,
    incident:     !!b._incident,
  };
  Object.defineProperty(c, '_src', { value: b, enumerable: false });
  return c;
}

// Vuelca el estado del escaneo en las bobinas reales y guarda la sesión. Se llama tras
// cada confirmación, incidencia o cambio de ubicación: cerrar el modal o recargar el
// visor ya no pierde nada.
function smPersist() {
  smBobinas.forEach(sb => {
    const b = sb._src;
    if (!b) return;
    b._scan_seq  = sb._scan_seq || null;
    b.codigo_cb  = sb.cb_escaneado || null;
    b.ubicacion  = sb.ubicacion || null;
    b._incident  = !!sb.incident;
    b._scan_done = !!sb.done;
    if (sb._peso_albaran != null) {          // peso corregido con la cartela al escanear
      b._peso_albaran  = sb._peso_albaran;
      b.peso_bruto_kg  = sb.peso_bruto_kg;
    }
    if (sb._incidencia) b._incidencia = sb._incidencia;
    if (sb.done || sb.incident) b.verified = true;
  });
  saveSession();
}

// Marca la bobina como escaneada y le da el siguiente nº de orden de escaneo (_scan_seq).
function smMarcarEscaneada(b) {
  b.done = true;
  if (!b._scan_seq) b._scan_seq = 1 + smBobinas.reduce((m, x) => Math.max(m, x._scan_seq || 0), 0);
}

function openScanModal(oc, fullData, onAccept) {
  smAlbaran  = fullData;
  smOnAccept = onAccept || null;
  smBobinas  = oc.bobinas.map(b => smCopia(b, { oc: oc.orden_compra }));
  smGroups   = [];  // sin cabeceras de grupo en modo OC única
  smPendCb = smPendMatch = null;

  document.getElementById('sm-prov').textContent = fullData.proveedor;
  document.getElementById('sm-alb').textContent  = fullData.num_albaran;

  smUbicFiltro = '';

  smRenderTable();
  smUpdateProgress();
  smHideMatch();
  smShowFormatHint(fullData.proveedor);
  smError('');
  document.getElementById('sm-last-ok').classList.remove('visible');
  document.getElementById('sm-fm-status').textContent = '';
  document.getElementById('scan-modal').hidden = false;

  // Restaurar zona por defecto y poblar selects de sector/fila
  smDefaultZona = localStorage.getItem('sm_default_zona') || '';
  smPopulateZonaSelects(smDefaultZona).then(smRenderTable);  // selects de ubicación de la lista
  document.getElementById('sm-lista-view').hidden = true;
  document.getElementById('sm-bober-body').hidden = false;

  // Wire events once
  if (!document.getElementById('sm-input')._wired) {
    document.getElementById('sm-input')._wired = true;
    document.getElementById('sm-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); smHandleScan(); }
    });
    document.getElementById('sm-input').addEventListener('input', smOnInput);
    document.getElementById('sm-input').addEventListener('focus', () =>
      document.getElementById('sm-zone').classList.add('ready'));
    document.getElementById('sm-input').addEventListener('blur', () =>
      document.getElementById('sm-zone').classList.remove('ready'));
    document.getElementById('sm-confirm').addEventListener('click', smConfirm);
    document.getElementById('sm-m-peso').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); smConfirm(); }
    });
    document.getElementById('sm-other').addEventListener('click', smOpenSel);
    document.getElementById('sm-incident-btn').addEventListener('click', smOpenIncidentSel);
    document.getElementById('sm-incident-match-btn').addEventListener('click', () => {
      if (smPendMatch) smOpenIncidentForm(smPendMatch, smPendCb);
      else smOpenIncidentSel();
    });
    document.getElementById('sm-close-x').addEventListener('click', smClose);

    document.getElementById('sm-sel-cancel').addEventListener('click', () => {
      document.getElementById('sm-sel-modal').hidden = true; smFocus();
    });
    document.getElementById('sm-accept-btn').addEventListener('click', smClose);
    document.getElementById('sm-test-all-btn').addEventListener('click', smConfirmAll);
    document.getElementById('sm-zona-sel')?.addEventListener('change', smZonaChange);

    document.getElementById('sm-lista-btn').addEventListener('click', () => {
      document.getElementById('sm-bober-body').hidden = true;
      document.getElementById('sm-lista-view').hidden = false;
    });
    document.getElementById('sm-lista-back').addEventListener('click', () => {
      document.getElementById('sm-lista-view').hidden = true;
      document.getElementById('sm-bober-body').hidden = false;
      smFocus();
    });
  }
  smFocus();
}

// ⚡ Solo pruebas: simula el escaneo de todas las pendientes con el CB que espera la
// fórmula del proveedor (getExpectedCB), lo valida igual que un escaneo real
// (smValidation + duplicados) y asigna la zona por defecto, como smConfirm().
// En proveedores con 4 dígitos internos (Holmen/LEIPA/PAPRESA) los internos se simulan con "0000".
function smConfirmAll() {
  const prov  = smAlbaran ? smAlbaran.proveedor : '';
  const usados = new Set(smBobinas.filter(b => b.done && b.cb_escaneado).map(b => b.cb_escaneado));
  let ok = 0, sinFormula = 0, rechazadas = 0;

  smBobinas.forEach(b => {
    if (b.done) return;
    const exp = getExpectedCB(b, prov);
    let cb;
    if (exp) {
      cb = exp.exact ? exp.prefix : exp.prefix + '0'.repeat(exp.totalDigits - exp.knownDigits);
    } else {
      cb = (b.num_bobina || '').replace(/\D/g, '');   // sin fórmula conocida
      sinFormula++;
    }
    const valid = exp ? smValidation(b, cb) : null;
    if (!cb || (valid && valid.ok === false) || usados.has(cb)) { rechazadas++; return; }
    usados.add(cb);
    b.cb_escaneado = cb;
    smMarcarEscaneada(b);
    b.incident     = false;
    b.ubicacion    = smDefaultZona || null;
    ok++;
  });

  smPendCb = smPendMatch = null;
  smHideMatch();
  smRenderTable();
  smUpdateProgress();
  smPersist();

  const avisos = [];
  if (rechazadas)     avisos.push(`${rechazadas} con CB inválido o duplicado (quedan pendientes)`);
  if (sinFormula)     avisos.push(`${sinFormula} sin fórmula conocida — se usó el Nº Bobina`);
  if (!smDefaultZona) avisos.push('no hay zona por defecto seleccionada');
  document.getElementById('sm-error').textContent =
    avisos.length ? `⚡ Prueba: ${ok} confirmadas · ⚠ ${avisos.join(' · ')}` : '';
  if (ok) smBeepOk();
}


// ✕ y "Aceptar" hacen lo mismo: el progreso ya está guardado (smPersist) y al cerrar
// se refresca la tabla principal. Reabrir el escaneo continúa donde se dejó.
function smClose() {
  document.getElementById('scan-modal').hidden = true;
  smPersist();
  if (smOnAccept) smOnAccept(smBobinas);
  else if (lastData) renderResults(lastData);
}
function smFocus() {
  setTimeout(() => {
    const i = document.getElementById('sm-input'); if (i) i.focus();
  }, 60);
}

// ── Matching ──────────────────────────────────────────────────
// ── Fórmulas de CB por proveedor ──────────────────────────────
//
// Fuente: Análisis relación Cartelas y Albarán (documento interno)
//
//  Proveedor          │ Dígitos │ Fórmula conocida desde albarán
//  ───────────────────┼─────────┼────────────────────────────────────────
//  Sappi              │  12     │ cb_proveedor (IFRA, 12 dígitos exactos)
//  Burgo Sarego/Ard.  │  12     │ nb[:8] + peso.zfill(4)
//  Smurfit Westrock   │  16     │ num_bobina (Package No, 16 dígitos)
//  Norske Skog        │  16     │ num_bobina (Package No ya = nb+peso+int)
//  The Navigator      │   8     │ num_bobina (8 dígitos exactos)
//  Lecta              │  14     │ num_bobina (14 dígitos exactos)
//  Steinbeis          │  14     │ nb[:10] + peso.zfill(4)
//  Stora Enso         │ 12 / 16 │ nb[:8] + peso.zfill(4); Newspress + 4 dígitos sin validar
//  UPM                │  16     │ nb[:8] + peso.zfill(4) + 4 díg. nº de fabricante
//  Holmen             │  16     │ nb[:8] + peso.zfill(4) + 4 internos (desconocidos)
//  LEIPA              │  16     │ nb[:8] + peso.zfill(4) + 4 internos (desconocidos)
//
// Se escanea y se guarda siempre el código completo (totalDigits), internos incluidos.
// `peso: [ini, fin]` = posiciones del peso dentro del código cuando la fórmula usa el peso
// extraído del albarán: si solo difiere el peso, la cartela manda (ver validarCB).

// Producto de la línea del albarán a la que pertenece la bobina (`_src` = bobina real en las copias)
function productoDeBobina(b) {
  const real = b._src || b;
  return lastData?.ordenes?.find(oc => oc.bobinas.includes(real))?.producto || '';
}

function getExpectedCB(b, proveedor) {
  const prov  = (proveedor || '').toUpperCase();
  const nb    = (b.num_bobina || '').replace(/\D/g, '');
  const pesoN = b.peso_bruto_kg != null ? Math.round(b.peso_bruto_kg) : null;
  // Peso siempre en 4 dígitos: si tiene 3 se añade un 0 a la izquierda (ej: 924 → "0924")
  const peso4 = pesoN != null ? String(pesoN).padStart(4, '0') : null;

  // Sappi: usa el IFRA/EUGROPA1 (cb_proveedor) de 12 dígitos
  if (prov.includes('SAPPI')) {
    const ifra = b.cb_proveedor ? b.cb_proveedor.replace(/\D/g, '') : null;
    if (ifra && ifra.length === 12) return { prefix: ifra, exact: true,  totalDigits: 12,  knownDigits: 12 };
  }

  // Arctic Paper Kostrzyn: IFRA de 16 dígitos = "119" + nb[4:] + peso(4) + "5002"
  // GPT lo extrae como cb_proveedor; si no está disponible, se calcula desde la fórmula.
  if (prov.includes('KOSTRZYN')) {
    const ifra = b.cb_proveedor ? b.cb_proveedor.replace(/\D/g, '') : null;
    if (ifra && ifra.length === 16) return { prefix: ifra, exact: true, totalDigits: 16, knownDigits: 16 };
    if (nb.length === 9 && peso4) {
      const computed = '119' + nb.slice(4) + peso4 + '5002';
      return { prefix: computed, exact: true, totalDigits: 16, knownDigits: 16 };
    }
  }

  // Smurfit / Norske: num_bobina es directamente el CB de 16 dígitos
  if (prov.includes('SMURFIT') || prov.includes('NORSKE')) {
    if (nb.length === 16) return { prefix: nb, exact: true, totalDigits: 16, knownDigits: 16 };
  }

  // Navigator: se escanea el código GRANDE de arriba ("Reel numbers") = Pack Nº del albarán,
  // 8 dígitos exactos. No lleva peso: el bobinero lo compara a ojo con el aviso verde (smFlashOk).
  // (El GS1 de abajo del todo también lleva nº y peso — 00 + SSCC + 3300 + peso — pero se
  // descartó el 2026-10-30: el grande es el que ve cualquiera sin conocer el sistema.)
  if (prov.includes('NAVIGATOR')) {
    if (nb.length === 8) return { prefix: nb, exact: true, totalDigits: 8, knownDigits: 8 };
  }

  // Papelera Guipuzcoana de Zicuñaga (PGZ): Nº REF 7 díg. + "0" al inicio = 8 díg. exactos
  if (prov.includes('GUIPUZCOANA') || prov.includes('ZICUÑAGA')) {
    if (nb.length === 8) return { prefix: nb, exact: true, totalDigits: 8, knownDigits: 8 };
  }

  // Papresa: nb(8) + peso(4) + 4 internos del fabricante = 16 dígitos
  if (prov.includes('PAPRESA') && nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: false, totalDigits: 16, knownDigits: 12, peso: [8, 12] };
  }

  // Perlen Papier: Reel no. (10 dígitos) = barcode exacto
  if (prov.includes('PERLEN')) {
    if (nb.length === 10) return { prefix: nb, exact: true, totalDigits: 10, knownDigits: 10 };
  }

  // G-Print / Arctic Paper Grycksbo: Unit Code (14 dígitos) = barcode exacto
  if (prov.includes('GRYCKSBO') || prov.includes('G-PRINT') || prov.includes('G PRINT') ||
      (prov.includes('ARCTIC') && !prov.includes('KOSTRZYN'))) {
    if (nb.length === 14) return { prefix: nb, exact: true, totalDigits: 14, knownDigits: 14 };
  }

  // Amber: Unit Code (9 dígitos) = barcode exacto
  if (prov.includes('AMBER')) {
    if (nb.length === 9) return { prefix: nb, exact: true, totalDigits: 9, knownDigits: 9 };
  }

  // Lecta: num_bobina = CB de 14 dígitos
  if (prov.includes('LECTA')) {
    if (nb.length === 14) return { prefix: nb, exact: true, totalDigits: 14, knownDigits: 14 };
  }

  // Steinbeis: el Packaging no. de 14 dígitos ya es el CB (nb(10) + peso bruto(4)): se usa tal
  // cual, sin depender del peso extraído. Si solo hay 10 dígitos, se completa con el peso.
  if (prov.includes('STEINBEIS') && nb.length === 14) {
    return { prefix: nb, exact: true, totalDigits: 14, knownDigits: 14, peso: [10, 14] };
  }
  if (prov.includes('STEINBEIS') && nb.length >= 10 && peso4) {
    return { prefix: nb.slice(0, 10) + peso4, exact: true, totalDigits: 14, knownDigits: 14, peso: [10, 14] };
  }

  // Burgo: nb(8) + peso(4) = 12 dígitos exactos
  if (prov.includes('BURGO') && nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: true, totalDigits: 12, knownDigits: 12, peso: [8, 12] };
  }

  // UPM: 16 = nb(8) + peso(4) + 4 díg. de nº de fabricante (confirmado por el usuario, 2026-11-27;
  // cartela EcoPrime 74304325 1003 1917). Los 4 últimos no están en el albarán: no se validan.
  // num_bobina = últimos 8 dígitos del Nº de bulto (ya extraídos como num_bobina en el PROMPT)
  if (prov.includes('UPM') && nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: false, totalDigits: 16, knownDigits: 12, peso: [8, 12] };
  }

  // Stora Enso: depende del papel. Publipress: nb(8) + peso(4) = 12 dígitos exactos.
  // Newspress: 16 dígitos, cartela 42155074-0870-1209. Los 4 últimos no están en el albarán y
  // no se validan: basta nº de bobina + peso. El peso es el único en kg del albarán
  if (prov.includes('STORA') && nb.length >= 8 && peso4) {
    return /NEWSPRESS/i.test(productoDeBobina(b))
      ? { prefix: nb.slice(0, 8) + peso4, exact: false, totalDigits: 16, knownDigits: 12, peso: [8, 12] }
      : { prefix: nb.slice(0, 8) + peso4, exact: true,  totalDigits: 12, knownDigits: 12, peso: [8, 12] };
  }

  // Holmen / LEIPA: nb(8) + peso(4) + 4 internos = 16 dígitos
  // (Holmen: cartela 71709324-0554-1072 → peso bruto 554, interno 1072)
  if ((prov.includes('HOLMEN') || prov.includes('LEIPA')) &&
      nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: false, totalDigits: 16, knownDigits: 12, peso: [8, 12] };
  }

  return null; // proveedor sin fórmula conocida → fallback LCS
}

function smLCS(a, b) {
  let best = 0;
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++) {
      let l = 0;
      while (i+l < a.length && j+l < b.length && a[i+l] === b[j+l]) l++;
      if (l > best) best = l;
    }
  return best;
}

function smScore(bobina, scanned) {
  const sc       = scanned.replace(/\D/g, '');
  const prov     = smAlbaran ? smAlbaran.proveedor : '';
  const expected = getExpectedCB(bobina, prov);

  if (!expected) {
    const nb = (bobina.num_bobina || '').replace(/\D/g, '');
    return smLCS(nb, sc);
  }

  const { prefix, exact, peso } = expected;
  if (sc.startsWith(prefix)) return exact && sc.length === prefix.length ? 10000 : 5000;
  if (peso && sc.startsWith(prefix.slice(0, peso[0]))) return 200;   // coincide nº bobina pero no peso
  return smLCS(prefix, sc);
}

// Valida un CB (escaneado o tecleado) contra la bobina. null = proveedor sin fórmula.
// Se exige el código completo (totalDigits). En proveedores con 4 internos solo se
// comprueban los knownDigits; los internos se guardan tal cual vienen en la cartela.
// Si coincide el nº de bobina pero no el peso → { ok:false, pesoDistinto:true, pesoCartela }:
// la cartela es el dato físico y el usuario puede aceptar su peso (o corregirlo a mano).
function validarCB(bobina, proveedor, scanned) {
  const sc       = (scanned || '').replace(/\D/g, '');
  const expected = getExpectedCB(bobina, proveedor || '');
  if (!expected) return null;

  const { prefix, exact, knownDigits, totalDigits, peso } = expected;

  if (sc.length === totalDigits && sc.startsWith(prefix)) {
    return exact
      ? { ok: true, msg: `✓ CB verificado (${knownDigits} dígitos coinciden con el albarán)` }
      : { ok: true, msg: `✓ ${knownDigits} dígitos verificados + ${sc.slice(knownDigits)} (cód. interno proveedor)` };
  }
  if (sc.length !== totalDigits)
    return { ok: false, msg: `⚠ Se esperan ${totalDigits} dígitos, escaneados ${sc.length}`,
             short: `Debe tener ${totalDigits} dígitos (leídos ${sc.length})` };
  if (peso && sc.startsWith(prefix.slice(0, peso[0]))) {
    const pesoCartela = parseInt(sc.slice(peso[0], peso[1]), 10);
    const pesoAlbaran = parseInt(prefix.slice(peso[0], peso[1]), 10);
    if (pesoCartela > 0)
      return { ok: false, pesoDistinto: true, pesoCartela, pesoAlbaran,
               msg: `⚠ Nº bobina coincide pero el peso difiere: cartela ${pesoCartela} kg, albarán ${pesoAlbaran} kg`,
               short: `Peso cartela ${pesoCartela} kg ≠ albarán ${pesoAlbaran} kg` };
  }
  return { ok: false, msg: `⚠ CB no coincide con la fórmula del fabricante`,
           short: 'No corresponde a esta bobina' };
}

function smValidation(bobina, scanned) {
  return validarCB(bobina, smAlbaran ? smAlbaran.proveedor : '', scanned);
}

// Código principal que el bobinero compara con la cartela. En Sappi es el IFRA
// (Package No pasa a ser referencia secundaria); en el resto, num_bobina.
function smCodigoPrincipal(b) {
  const prov = (smAlbaran ? smAlbaran.proveedor : '').toUpperCase();
  if (prov.includes('SAPPI') && b.cb_proveedor) return { main: b.cb_proveedor, sub: b.num_bobina, subLabel: 'Package No' };
  return { main: b.num_bobina, sub: b.cb_proveedor, subLabel: prov.includes('SAPPI') || prov.includes('KOSTRZYN') ? 'IFRA' : 'CB prov.' };
}

function smFindBest(sc) {
  const pending = smBobinas.filter(b => !b.done);
  if (!pending.length) return null;
  const scored  = pending.map(b => ({ b, s: smScore(b, sc) }));
  scored.sort((a, z) => z.s - a.s);
  const best      = scored[0];
  const confident = best.s >= 200;
  const valid     = smValidation(best.b, sc);
  return { bobina: best.b, score: best.s, confident, valid };
}

// ── Fabricantes que solo admiten el largo exacto ─────────────
// Lecta / Cartiere del Garda: solo el "Numero de bobina" (14 díg.) coincide con el albarán. Cualquier
// código más largo (el IFRA de junto al peso, 16 díg., u otro de la cartela) es "Código no válido".
// Ver docs/proveedores/lecta.md.
function smSoloLargoExacto() {
  const prov = (smAlbaran ? smAlbaran.proveedor : '').toUpperCase();
  return prov.includes('LECTA');
}

// La pistola envía los dígitos de uno en uno: al llegar a los esperados se valida sin esperar al Enter.
// En los de largo exacto, desde ese dígito se espera un instante por si siguen llegando más: si no,
// un código largo se cortaría en dos escaneos (14 + resto) y daría dos errores en vez de uno.
let _smInputTimer = null;
function smOnInput() {
  clearTimeout(_smInputTimer);
  const digits   = document.getElementById('sm-input').value.replace(/\D/g, '');
  const expected = smGetExpectedDigits();
  if (!expected) return;
  if (smSoloLargoExacto()) {
    if (digits.length >= expected) _smInputTimer = setTimeout(smHandleScan, 200);
  } else if (digits.length === expected) {
    smHandleScan();
  }
}

// ── Handlers ──────────────────────────────────────────────────
function smHandleScan() {
  clearTimeout(_smInputTimer);
  const inp = document.getElementById('sm-input');
  const raw = inp.value.trim();
  if (!raw) return;
  const digits = raw.replace(/\D/g,'');
  inp.value = '';

  if (digits.length < 4) {
    smBeepError();
    smError('✕ Código incompleto', 'Vuelve a escanear la cartela');
    return;
  }

  const expected = smGetExpectedDigits();
  if (smSoloLargoExacto() && expected && digits.length > expected) {
    smBeepError();
    smHideMatch();
    smError('✕ Código no válido',
      `Tiene ${digits.length} dígitos: escanea el "Numero de bobina" (${expected} dígitos)`);
    return;
  }

  // Validar que el CB no esté ya asignado a otra bobina
  const duplicado = smBobinas.find(b => b.cb_escaneado === digits);
  if (duplicado) {
    smBeepError();
    smHideMatch();
    smError('✕ Ya escaneada', `Bobina ${smCodigoPrincipal(duplicado).main || duplicado.num_bobina}`);
    smHighlightRow(duplicado.num_bobina);
    // Hacer scroll hasta la fila duplicada en la tabla
    const row = document.querySelector(`#sm-tbody tr[data-nb="${CSS.escape(duplicado.num_bobina)}"]`);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const res = smFindBest(digits);
  if (!res) { smError('Ya no quedan bobinas pendientes'); return; }
  smPendCb    = digits;
  smPendMatch = res.bobina;
  smError('');

  const formulaInvalida = res.valid !== null && res.valid !== undefined && res.valid.ok === false;
  if (res.confident && !formulaInvalida) {
    smConfirmAuto();
  } else {
    if (formulaInvalida) smBeepError();
    smShowMatch(res);
  }
}

// Tarjeta tras un escaneo dudoso. Dos estados, legibles de un vistazo:
//  · rojo  "✕ Código no válido" + motivo en una frase (no se puede confirmar)
//  · ámbar "¿Es esta bobina?"   + código y peso para comparar con la cartela
function smShowMatch(res) {
  const card       = document.getElementById('sm-match');
  const zone       = document.getElementById('sm-zone');
  const confirmBtn = document.getElementById('sm-confirm');
  const { bobina, confident, valid } = res;

  // Fórmula no coincide o CB duplicado → bloquear confirmación.
  // Solo el peso distinto → ámbar con el peso de la cartela editable (se puede confirmar).
  const cbDuplicado  = smPendCb && smBobinas.some(b => b.done && b.cb_escaneado === smPendCb);
  const pesoDistinto = !cbDuplicado && !!valid && valid.pesoDistinto === true;
  const formulaInvalida = valid !== null && valid !== undefined && valid.ok === false && !pesoDistinto;
  const bloqueado   = formulaInvalida || cbDuplicado;
  const segura      = confident && !bloqueado && !pesoDistinto;

  card.className = 'sm-match show ' + (bloqueado ? 'bad' : segura ? 'ok' : 'warn');
  zone.className = 'sm-zone '       + (bloqueado ? 'bad' : segura ? 'matched' : 'low');

  document.getElementById('sm-m-title').textContent =
    bloqueado ? '✕ Código no válido' : pesoDistinto ? '⚖ Peso distinto' : segura ? '✓ Coincide' : '¿Es esta bobina?';
  document.getElementById('sm-m-badge').textContent = '';

  const cod = smCodigoPrincipal(bobina);
  document.getElementById('sm-m-nb').textContent = cod.main || '?';

  const pesoRow = document.getElementById('sm-m-peso-row');
  pesoRow.hidden = !pesoDistinto;

  if (bloqueado) {
    const motivo = cbDuplicado ? 'Ya asignado a otra bobina' : (valid.short || 'No corresponde a esta bobina');
    document.getElementById('sm-m-info').textContent = motivo;
    document.getElementById('sm-m-cb').textContent   = `Leído: ${smPendCb}`;
  } else if (pesoDistinto) {
    document.getElementById('sm-m-info').textContent =
      `Albarán ${valid.pesoAlbaran} kg · Cartela ${valid.pesoCartela} kg`;
    document.getElementById('sm-m-cb').textContent = `Leído: ${smPendCb}`;
    document.getElementById('sm-m-peso').value = valid.pesoCartela;
  } else {
    document.getElementById('sm-m-info').textContent =
      `${bobina.peso_bruto_kg ?? '?'} kg` + (bobina.ancho_mm ? ` · ${bobina.ancho_mm} mm` : '');
    document.getElementById('sm-m-cb').textContent = '';
  }

  // Bloqueado: sin botón Confirmar (solo reintentar escaneando, otra bobina o incidencia)
  confirmBtn.disabled = bloqueado;
  confirmBtn.hidden   = bloqueado;
  confirmBtn.title    = '';

  document.getElementById('sm-last-ok').classList.remove('visible');
  smHighlightRow(bobina.num_bobina);
}

function smHideMatch() {
  document.getElementById('sm-match').className  = 'sm-match';
  document.getElementById('sm-zone').className   = 'sm-zone';
  // Resetear siempre el botón Confirmar al ocultar la tarjeta
  const btn = document.getElementById('sm-confirm');
  if (btn) { btn.disabled = true; btn.hidden = false; btn.title = ''; }
}

function smConfirm() {
  if (!smPendMatch || !smPendCb) return;

  // Doble validación antes de asignar (por si el botón llegó a estar habilitado)
  const valid = smValidation(smPendMatch, smPendCb);
  if (valid && valid.ok === false && !valid.pesoDistinto) {
    smError('✕ Código no válido', valid.short || '');
    return;
  }
  if (smBobinas.some(b => b.done && b.cb_escaneado === smPendCb)) {
    smError('✕ Ya escaneada', 'Ese código ya está asignado a otra bobina');
    return;
  }
  // Peso distinto: se guarda el peso de la casilla (por defecto el de la cartela) y se
  // conserva el del albarán en _peso_albaran por si hay que revisarlo.
  if (valid && valid.pesoDistinto) {
    // Llegando desde "Otra bobina" la tarjeta no muestra aún el peso de esta bobina
    if (document.getElementById('sm-m-peso-row').hidden) {
      smShowMatch({ bobina: smPendMatch, confident: false, valid });
      return;
    }
    const nuevo = parseFloat(document.getElementById('sm-m-peso').value);
    if (!(nuevo > 0)) { smError('✕ Peso no válido', 'Escribe el peso en kg'); return; }
    if (smPendMatch._peso_albaran == null) smPendMatch._peso_albaran = smPendMatch.peso_bruto_kg;
    smPendMatch.peso_bruto_kg = nuevo;
  }

  const bob = smPendMatch;
  smPendMatch.cb_escaneado = smPendCb;
  smMarcarEscaneada(smPendMatch);
  smPendMatch.incident   = false;
  smPendMatch.ubicacion  = smDefaultZona || null;
  smBeepOk();
  smPendCb = smPendMatch = null;
  smHideMatch();
  smRenderTable();
  smUpdateProgress();
  smPersist();
  smFlashOk(bob, smDefaultZona);
  const inp = document.getElementById('sm-input');
  inp.value = '';
  smFocus();
}

function smOpenSel() {
  const list = document.getElementById('sm-sel-list');
  list.innerHTML = '';
  document.querySelector('.sm-sel-head').textContent = 'Seleccionar bobina manualmente';
  smBobinas.filter(b => !b.done).forEach(b => {
    const row = document.createElement('div');
    row.className = 'sm-sel-row';
    row.innerHTML = `<span class="sm-sel-nb">${esc(smCodigoPrincipal(b).main || '?')}</span>
      <span class="sm-sel-info">${b.peso_bruto_kg} kg${b.ancho_mm?' · '+b.ancho_mm+' mm':''} · OC ${b.oc}</span>`;
    row.addEventListener('click', () => {
      smPendMatch = b;
      document.getElementById('sm-sel-modal').hidden = true;
      smConfirm();
    });
    list.appendChild(row);
  });
  document.getElementById('sm-sel-modal').hidden = false;
}

function smHighlightRow(nb) {
  document.querySelectorAll('#sm-tbody tr').forEach(tr =>
    tr.classList.toggle('sm-active', tr.dataset.nb === nb));
}

// Aviso rojo grande: título corto + una línea de detalle opcional. smError('') lo limpia.
let _smBadTimer = null;
function smError(msg, detalle) {
  const el = document.getElementById('sm-error');
  el.innerHTML = msg
    ? `<strong>${esc(msg)}</strong>${detalle ? `<span>${esc(detalle)}</span>` : ''}`
    : '';
  if (!msg) return;
  document.getElementById('sm-last-ok').classList.remove('visible');
  const zone = document.getElementById('sm-zone');
  zone.classList.add('bad');
  clearTimeout(_smBadTimer);
  _smBadTimer = setTimeout(() => zone.classList.remove('bad'), 1500);
}

// ── Table ─────────────────────────────────────────────────────
// ── Pila de escaneadas ────────────────────────────────────────
// Posición (1-based) de la bobina en su línea del albarán y el grupo al que pertenece.
function smPosicion(b) {
  const grupo = smGroups.length > 1 ? smGroups.find(g => g.bobinas.includes(b)) : null;
  const lista = grupo ? grupo.bobinas : smBobinas;
  return { pos: lista.indexOf(b) + 1, total: lista.length, grupo };
}

// Última escaneada arriba (pila). Con varias líneas, un bloque por línea en el orden del
// albarán y, dentro de cada una, la más reciente primero. Sin _scan_seq (sesiones antiguas) van al final.
// El orden en que llegan las bobinas del camión no tiene por qué seguir el albarán: no se marca.
function smRenderPila() {
  const cont = document.getElementById('sm-pila-list');
  if (!cont) return;
  const ultima  = smBobinas.reduce((m, b) => (b.done && (b._scan_seq || 0) > (m?._scan_seq || 0)) ? b : m, null);
  const recientesPrimero = arr => arr.filter(b => b.done)
    .sort((a, z) => (z._scan_seq || 0) - (a._scan_seq || 0));

  const fila = b => {
    const { pos } = smPosicion(b);
    const cls = 'sm-pila-row' + (b === ultima ? ' nuevo' : '');
    const marca = b.incident ? '<span class="sm-pila-inc" title="Incidencia">⚠</span>' : '';
    return `<div class="${cls}">` +
      `<span class="sm-pila-pos" title="Posición en el albarán">${pos}</span>` +
      `<span class="sm-pila-code">${esc(smCodigoPrincipal(b).main || '?')}</span>` +
      `<span class="sm-pila-kg">${b.peso_bruto_kg ?? '?'} kg</span>` +
      `<span class="sm-pila-ubic">${b.ubicacion ? esc(fmtUbic(b.ubicacion)) : ''}</span>` +
      marca +
      `</div>`;
  };

  const grupos = smGroups.length > 1 ? smGroups : [{ label: null, bobinas: smBobinas }];
  const html = grupos.map(g => {
    const hechas = recientesPrimero(g.bobinas);
    const cab = g.label
      ? `<div class="sm-pila-grupo">OC&nbsp;${esc(g.label)}<span>${hechas.length} / ${g.bobinas.length}</span></div>`
      : '';
    return cab + hechas.map(fila).join('');
  }).join('');
  cont.innerHTML = html || '<div class="sm-pila-vacia">Aún no has escaneado ninguna bobina</div>';
}

// Orden y filtro de la lista del escaneo (se conservan entre aperturas; el filtro se limpia al abrir)
let smSort       = { key: null, dir: 1 };
let smUbicFiltro = '';

const SM_SORT_GETTERS = {
  estado: b => b.done ? 2 : b.incident ? 1 : 0,
  cb:     b => smCodigoPrincipal(b).main || '',
  peso:   b => b.peso_bruto_kg,
  ancho:  b => b.ancho_mm,
  cb_esc: b => b.cb_escaneado || '',
  ubic:   b => b.ubicacion || '',
};

function smRenderThead(showAncho) {
  const th = (key, label, cls = '') =>
    `<th class="sortable${cls ? ' ' + cls : ''}${smSort.key === key ? ' sorted' : ''}" data-sort="${key}">` +
    `${label}${sortArrow(smSort, key)}</th>`;
  document.getElementById('sm-thead').innerHTML =
    th('estado', '') + th('cb', 'CB Bobina') + th('peso', 'Peso', 'r') +
    (showAncho ? th('ancho', 'Ancho', 'r') : '') +
    th('cb_esc', 'CB Escaneado') + th('ubic', 'Ubicación');
}

// Selector de ubicación por bobina (lista del escaneo). Opciones agrupadas por zona;
// si la ubicación guardada ya no existe en FM se conserva como primera opción.
function smUbicSelectHtml(idx, loc) {
  if (!_smZonesData) return loc ? esc(loc) : '<span class="sm-ubic-warn">Sin ubicación</span>';
  return `<select class="sm-ubic-sel${loc ? '' : ' empty'}" data-idx="${idx}">` +
    `<option value="">Sin ubicación</option>${smUbicOptionsHtml(loc)}</select>`;
}

function smRenderTable() {
  const tbody = document.getElementById('sm-tbody');
  if (!tbody) return;
  const showAncho    = smBobinas.some(b => b.ancho_mm);
  const colCount     = 4 + (showAncho ? 1 : 0) + 1;
  tbody.innerHTML = '';
  smRenderThead(showAncho);
  smUbicFiltro = fillUbicFilter(document.getElementById('sm-ubic-filter'), smBobinas, smUbicFiltro);

  // Filtra por ubicación y ordena dentro del grupo (sin orden activo: orden del albarán)
  const visibles = arr => {
    const f = arr.filter(b => matchUbic(b, smUbicFiltro));
    return smSort.key ? sortBy(f, SM_SORT_GETTERS[smSort.key], smSort.dir) : f;
  };

  function addBobinaRow(b) {
    const tr = document.createElement('tr');
    tr.className = b.done ? 'sm-done' : b.incident ? 'sm-incident' : '';
    tr.dataset.nb = b.num_bobina;
    const idx = smBobinas.indexOf(b);
    const cod = smCodigoPrincipal(b);
    const cbRef = cod.sub
      ? `<br><span style="font-size:.65rem;color:#94a3b8;font-family:monospace">${cod.subLabel}: ${esc(cod.sub)}</span>`
      : '';
    const dotClass = b.done ? (b.incident ? 'incident-done' : 'done') : b.incident ? 'incident' : '';
    const dotSym   = b.done || !b.incident ? '✓' : '⚠';
    let cbCell;
    if (b.cb_escaneado) {
      cbCell = `<span class="sm-cb has">${b.cb_escaneado}</span>`;
      if (b._incidencia) {
        const diffStr = b._incidencia.diferencia != null
          ? ` (Δ${b._incidencia.diferencia > 0 ? '+' : ''}${b._incidencia.diferencia} kg)` : '';
        cbCell += `<br><span class="sm-inc-label">⚠ ${esc(_incidentTypeLabel(b._incidencia.tipo))}${diffStr}</span>`;
        if (b._incidencia.es_faltante)
          cbCell += `<br><span class="sm-faltante-label">Posible bobina faltante</span>`;
      }
    } else if (b._incidencia) {
      cbCell = `<span class="sm-incident-cb">⚠ ${esc(_incidentTypeLabel(b._incidencia.tipo))}</span>`;
      if (b._incidencia.es_faltante)
        cbCell += `<br><span class="sm-faltante-label">Posible bobina faltante</span>`;
    } else if (b.incident) {
      cbCell = '<span class="sm-incident-cb">⚠ Sin lectura</span>';
    } else {
      cbCell = '—';
    }
    tr.innerHTML =
      `<td><span class="sm-dot ${dotClass}">${dotSym}</span></td>` +
      `<td class="sm-nb">${esc(cod.main||'?')}${cbRef}</td>` +
      `<td class="r">${b.peso_bruto_kg??'?'}</td>` +
      (showAncho ? `<td class="r">${b.ancho_mm||'—'}</td>` : '') +
      `<td class="sm-cb">${cbCell}</td>` +
      `<td class="sm-ubic">${b.done ? smUbicSelectHtml(idx, b.ubicacion) : '—'}</td>`;
    tbody.appendChild(tr);
  }

  if (smGroups.length > 1) {
    smGroups.forEach(group => {
      const filas = visibles(group.bobinas);
      if (!filas.length) return;   // grupo sin bobinas con el filtro actual
      const doneCnt  = group.bobinas.filter(b => b.done).length;
      const incCnt   = group.bobinas.filter(b => b.incident && !b.done).length;
      const allDone  = (doneCnt + incCnt) === group.bobinas.length;
      const hdr = document.createElement('tr');
      hdr.className = 'sm-group-header';
      hdr.innerHTML = `<td colspan="${colCount}">
        <span class="sm-group-label">OC&nbsp;${esc(group.label)}</span>
        <span class="sm-group-meta">${group.bobinas.length} bobinas</span>
        <span class="sm-group-count ${allDone ? 'done' : ''}">${doneCnt}${incCnt ? ` + ⚠${incCnt}` : ''} / ${group.bobinas.length}</span>
      </td>`;
      tbody.appendChild(hdr);
      filas.forEach(addBobinaRow);
    });
  } else {
    visibles(smBobinas).forEach(addBobinaRow);
  }
  smRenderPila();
}

function smUpdateProgress() {
  const done      = smBobinas.filter(b => b.done).length;
  const incidents = smBobinas.filter(b => b.incident && !b.done).length;
  const processed = done + incidents;
  const total     = smBobinas.length;
  const totalInc  = smBobinas.filter(b => b._incidencia).length;  // todas (incluye peso)
  const chip      = document.getElementById('sm-chip');
  if (chip) {
    chip.textContent  = totalInc ? `${done} / ${total}  ⚠${totalInc}` : `${done} / ${total}`;
    chip.className    = 'sm-chip' + (processed === total ? ' done' : '');
  }
  const counterNums = document.getElementById('sm-counter-nums');
  if (counterNums) {
    counterNums.textContent = `${done} / ${total}`;
    counterNums.className   = 'sm-counter-nums' + (done === total && total > 0 ? ' done' : '');
  }
  const acceptBtn = document.getElementById('sm-accept-btn');
  if (acceptBtn) {
    acceptBtn.disabled = processed < total;
    acceptBtn.textContent = processed < total
      ? `Aceptar (${processed}/${total})`
      : totalInc > 0
        ? `✓ Aceptar — ${totalInc} incidencia${totalInc !== 1 ? 's' : ''}`
        : '✓ Aceptar — todos escaneados';
  }
  const status = document.getElementById('sm-fm-status');
  if (status && processed === total && total > 0) {
    status.textContent = totalInc > 0
      ? `⚠ ${done} CB capturados · ${totalInc} incidencia${totalInc !== 1 ? 's' : ''}. Pulsa Aceptar para guardar.`
      : '✓ Todos los CB capturados. Pulsa Aceptar para guardar en el listado.';
    status.className = 'sm-fm-status ' + (totalInc > 0 ? 'warn' : 'ok');
  }

}

function smFmStatus(cls, msg) {
  const el = document.getElementById('sm-fm-status');
  if (el) { el.className='sm-fm-status '+cls; el.textContent=msg; }
}

// ── Popup de aviso (tap en ⚠ Revisar — touch friendly) ────────
function smWarnPopup(badge) {
  document.querySelectorAll('.warn-popup-card').forEach(c => c.remove());
  const card = document.createElement('div');
  card.className = 'warn-popup-card';
  card.textContent = badge.dataset.tip;
  document.body.appendChild(card);
  const rect = badge.getBoundingClientRect();
  card.style.top  = `${rect.bottom + 6}px`;
  card.style.left = `${Math.min(rect.left, window.innerWidth - card.offsetWidth - 12)}px`;
  const dismiss = () => {
    card.remove();
    document.removeEventListener('click', dismiss);
    document.removeEventListener('touchstart', dismiss);
  };
  setTimeout(() => {
    document.addEventListener('click', dismiss);
    document.addEventListener('touchstart', dismiss);
  }, 0);
}

// Etiqueta de grupo para el scan modal — incluye producto y gramaje si los hay
function _smOcLabel(oc) {
  let label = `OC ${oc.orden_compra}`;
  if (oc.producto) {
    label += ` — ${oc.producto}`;
    if (oc.gramaje_gm2) label += ` · ${oc.gramaje_gm2} g/m²`;
  }
  return label;
}

// ── Modal de escaneo global (todas las OC juntas) ────────────
function openGlobalScanModal(fullData, onAccept) {
  smAlbaran  = fullData;
  smOnAccept = onAccept || null;
  smBobinas  = fullData.ordenes.flatMap((oc, ocIdx) =>
    oc.bobinas
      .filter(b => !b._placeholder)
      .map(b => smCopia(b, { oc: oc.orden_compra, ocIdx }))
  );
  smGroups = fullData.ordenes
    .map((oc, ocIdx) => ({ oc, ocIdx }))
    .filter(({ oc }) => oc.bobinas.some(b => !b._placeholder))
    .map(({ oc, ocIdx }) => ({
      label:   _smOcLabel(oc),
      bobinas: smBobinas.filter(b => b.ocIdx === ocIdx),
    }));
  smPendCb = smPendMatch = null;

  document.getElementById('sm-prov').textContent = fullData.proveedor;
  document.getElementById('sm-alb').textContent  = fullData.num_albaran;

  smUbicFiltro = '';

  smRenderTable();
  smUpdateProgress();
  smHideMatch();
  smShowFormatHint(fullData.proveedor);
  smError('');
  document.getElementById('sm-last-ok').classList.remove('visible');
  document.getElementById('sm-fm-status').textContent = '';
  document.getElementById('scan-modal').hidden = false;

  // Restaurar zona por defecto y poblar selects de sector/fila
  smDefaultZona = localStorage.getItem('sm_default_zona') || '';
  smPopulateZonaSelects(smDefaultZona).then(smRenderTable);  // selects de ubicación de la lista
  document.getElementById('sm-lista-view').hidden = true;
  document.getElementById('sm-bober-body').hidden = false;

  if (!document.getElementById('sm-input')._wired) {
    document.getElementById('sm-input')._wired = true;
    document.getElementById('sm-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); smHandleScan(); }
    });
    document.getElementById('sm-input').addEventListener('input', smOnInput);
    document.getElementById('sm-input').addEventListener('focus', () =>
      document.getElementById('sm-zone').classList.add('ready'));
    document.getElementById('sm-input').addEventListener('blur', () =>
      document.getElementById('sm-zone').classList.remove('ready'));
    document.getElementById('sm-confirm').addEventListener('click', smConfirm);
    document.getElementById('sm-m-peso').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); smConfirm(); }
    });
    document.getElementById('sm-other').addEventListener('click', smOpenSel);
    document.getElementById('sm-incident-btn').addEventListener('click', smOpenIncidentSel);
    document.getElementById('sm-incident-match-btn').addEventListener('click', () => {
      if (smPendMatch) smOpenIncidentForm(smPendMatch, smPendCb);
      else smOpenIncidentSel();
    });
    document.getElementById('sm-close-x').addEventListener('click', smClose);

    document.getElementById('sm-sel-cancel').addEventListener('click', () => {
      document.getElementById('sm-sel-modal').hidden = true; smFocus();
    });
    document.getElementById('sm-accept-btn').addEventListener('click', smClose);
    document.getElementById('sm-test-all-btn').addEventListener('click', smConfirmAll);
    document.getElementById('sm-zona-sel')?.addEventListener('change', smZonaChange);

    document.getElementById('sm-lista-btn').addEventListener('click', () => {
      document.getElementById('sm-bober-body').hidden = true;
      document.getElementById('sm-lista-view').hidden = false;
    });
    document.getElementById('sm-lista-back').addEventListener('click', () => {
      document.getElementById('sm-lista-view').hidden = true;
      document.getElementById('sm-bober-body').hidden = false;
      smFocus();
    });
  }
  smFocus();
}

// ── Incidencia de recepción ───────────────────────────────────
function smOpenIncidentSel() {
  // Si hay escaneo pendiente, va directo al formulario con esa bobina
  if (smPendMatch) { smOpenIncidentForm(smPendMatch, smPendCb); return; }

  const list = document.getElementById('sm-sel-list');
  list.innerHTML = '';
  document.querySelector('.sm-sel-head').textContent = '⚠ Incidencia — selecciona la bobina afectada';
  smBobinas.forEach(b => {
    const row = document.createElement('div');
    row.className = 'sm-sel-row sm-sel-row-incident';
    const mark = b.done ? '✓ ' : b.incident ? '⚠ ' : '';
    const fisica = [
      b.peso_bruto_kg != null ? `${b.peso_bruto_kg} kg` : null,
      b.ancho_mm      != null ? `${b.ancho_mm} mm` : null,
      b.longitud_m    != null ? `${b.longitud_m} m` : null,
      b.diametro_mm   != null ? `Ø${b.diametro_mm}` : null,
    ].filter(Boolean).join(' · ');
    row.innerHTML = `<span class="sm-sel-nb">${esc(mark + (b.num_bobina || '?'))}</span>
      <span class="sm-sel-info">${fisica || '—'} · OC ${b.oc}</span>`;
    row.addEventListener('click', () => {
      document.getElementById('sm-sel-modal').hidden = true;
      smOpenIncidentForm(b, b.cb_escaneado || null);
    });
    list.appendChild(row);
  });
  document.getElementById('sm-sel-modal').hidden = false;
}

function smOpenIncidentForm(bobina, cb) {
  _incBobina = bobina;
  const cbText  = cb || bobina.codigo_cb || '—';
  const nbText  = bobina.num_bobina || '?';
  const pesoDecl = bobina.peso_bruto_kg;

  document.getElementById('inc-bobina-card').innerHTML = `
    <div class="inc-bobina-row">
      <span class="inc-meta-lbl">CB afectado</span>
      <span class="inc-meta-val mono">${esc(cbText)}</span>
    </div>
    <div class="inc-bobina-row">
      <span class="inc-meta-lbl">Nº Bobina</span>
      <span class="inc-meta-val">${esc(nbText)}</span>
      <span class="inc-meta-lbl" style="margin-left:.75rem">Peso declarado</span>
      <span class="inc-meta-val">${pesoDecl != null ? pesoDecl + ' kg' : '—'}</span>
    </div>`;

  document.getElementById('inc-tipo').value = bobina._incidencia ? bobina._incidencia.tipo : '';
  document.getElementById('inc-peso-real').value = bobina._incidencia?.peso_real ?? '';
  document.getElementById('inc-notas').value = bobina._incidencia?.notas ?? '';
  document.getElementById('inc-peso-real-wrap').style.display =
    _incNeedsPeso(bobina._incidencia?.tipo) ? '' : 'none';
  document.getElementById('inc-diff-msg').style.display = 'none';
  document.getElementById('inc-err').style.display = 'none';

  document.getElementById('incidencia-modal').hidden = false;
  document.getElementById('inc-tipo').focus();
}

function _incNeedsPeso(tipo) {
  return ['kilos_mas', 'kilos_menos', 'cartela_rota', 'cb_ilegible'].includes(tipo);
}

function _incidentTypeLabel(tipo) {
  return { kilos_mas: 'Kilos de más', kilos_menos: 'Kilos de menos',
    no_recibida: 'No recibida', cartela_rota: 'Cartela rota',
    cb_ilegible: 'CB ilegible', ilegible: 'CB ilegible', otro: 'Otra incidencia' }[tipo] || tipo;
}

function incErr(msg) {
  const el = document.getElementById('inc-err');
  el.textContent = msg; el.style.display = 'block';
}

function closeIncidentModal() {
  document.getElementById('incidencia-modal').hidden = true;
  _incBobina = null;
  smFocus();
}

// ── Longitud esperada del CB según proveedor ──────────────────
function smGetExpectedDigits() {
  if (!smAlbaran || !smBobinas.length) return null;
  const pending = smBobinas.find(b => !b.done);
  if (!pending) return null;
  const exp = getExpectedCB(pending, smAlbaran.proveedor);
  if (!exp) return null;
  // Código completo, también en Holmen/LEIPA/PAPRESA: la cartela lleva los 4
  // internos (71709324-0554-1072). Cortar en 12 perdía los internos y "1072" llegaba
  // como un escaneo nuevo y erróneo.
  return exp.totalDigits;
}

// ── Hint de formato CB por fabricante ─────────────────────────
function smGetFormatHint(proveedor) {
  const p = (proveedor || '').toUpperCase();
  if (p.includes('SAPPI'))     return 'CB de <strong>12 dígitos</strong> — código IFRA/EUGROPA1 impreso en el albarán';
  if (p.includes('BURGO'))     return 'CB de <strong>12 dígitos</strong> — Nº Bobina (8 díg.) + Peso (4 díg.)';
  if (p.includes('SMURFIT'))   return 'CB de <strong>16 dígitos</strong> — Package No exacto del albarán';
  if (p.includes('NORSKE'))    return 'CB de <strong>16 dígitos</strong> — Package No exacto del albarán';
  if (p.includes('NAVIGATOR'))   return 'CB de <strong>8 dígitos</strong> — Nº Bobina (= Pack Nº del albarán)';
  if (p.includes('GUIPUZCOANA') || p.includes('ZICUÑAGA'))
                                 return 'CB de <strong>8 dígitos</strong> — Nº REF (7 díg.) con 0 al inicio';
  if (p.includes('PAPRESA'))     return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('PERLEN'))    return 'CB de <strong>10 dígitos</strong> — Reel No exacto';
  if (p.includes('KOSTRZYN'))  return 'CB de <strong>16 dígitos</strong> — IFRA (Nº Bobina + Peso)';
  if (p.includes('GRYCKSBO') || p.includes('G-PRINT') || p.includes('G PRINT') ||
      (p.includes('ARCTIC') && !p.includes('KOSTRZYN')))
                               return 'CB de <strong>14 dígitos</strong> — Unit Code exacto';
  if (p.includes('AMBER'))     return 'CB de <strong>9 dígitos</strong> — Unit Code exacto';
  if (p.includes('LECTA'))     return 'CB de <strong>14 dígitos</strong> — Nº Bobina exacto';
  if (p.includes('STEINBEIS')) return 'CB de <strong>14 dígitos</strong> — Packaging no. exacto del albarán';
  if (p.includes('STORA'))     return 'CB de <strong>12 dígitos</strong> en Publipress y <strong>16</strong> en Newspress — Nº Bobina (8) + Peso kg (4), y en Newspress 4 dígitos más';
  if (p.includes('UPM'))       return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + Nº de fabricante (4)';
  if (p.includes('HOLMEN'))    return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('LEIPA'))     return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('ORIA'))      return 'CB de <strong>20 dígitos</strong> — formato especial (Orden Fabricación + interno)';
  return null;
}

// Qué código de la cartela escanear cuando lleva varios (indicado por el almacén, 2026-10-29).
// Escanear otro da "No corresponde" o se corta a mitad.
function smGetEtiquetaHint(proveedor) {
  const p = (proveedor || '').toUpperCase();
  if (p.includes('NORSKE'))    return 'Escanea las etiquetas de la <strong>derecha</strong> (una debajo de otra, mismo código)';
  // Lecta / Cartiere del Garda: el IFRA (junto al peso, 16 díg.) NO sale en el albarán;
  // el "Numero de bobina" (14 díg.) = columna Bulto del albarán.
  if (p.includes('LECTA'))     return 'Escanea el código <strong>"Numero de bobina"</strong> (centro, 14 dígitos), <strong>no</strong> el IFRA de junto al peso';
  if (p.includes('NAVIGATOR')) return 'Escanea el <strong>código grande de arriba</strong> ("Reel numbers") y compara el peso del aviso verde con el "Peso bruto" de la cartela (es el neto del albarán)';
  if (p.includes('STORA'))     return 'Escanea los códigos de la <strong>derecha</strong>, uno encima de otro';
  if (p.includes('BURGO'))     return 'Escanea uno de los <strong>3 primeros</strong> códigos (arriba), con la etiqueta "CUSTOMER BARCODE"';
  if (p.includes('STEINBEIS')) return 'Escanea el <strong>código grande, abajo a la derecha</strong>';
  return null;
}

function smShowFormatHint(proveedor) {
  const el = document.getElementById('sm-format-hint');
  if (!el) return;
  const msg = [smGetFormatHint(proveedor), smGetEtiquetaHint(proveedor)].filter(Boolean).join('<br>📍 ');
  if (msg) { el.innerHTML = msg; el.style.display = ''; }
  else     { el.style.display = 'none'; }
}

// ── Auto-confirmación sin botón ───────────────────────────────
function smConfirmAuto() {
  if (!smPendMatch || !smPendCb) return;
  const valid = smValidation(smPendMatch, smPendCb);
  if (valid && valid.ok === false) {
    smShowMatch({ bobina: smPendMatch, confident: false, valid });
    return;
  }
  const nb  = smPendMatch.num_bobina;
  const bob = smPendMatch;
  smPendMatch.cb_escaneado = smPendCb;
  smMarcarEscaneada(smPendMatch);
  smPendMatch.incident   = false;
  smPendMatch.ubicacion  = smDefaultZona || null;
  smBeepOk();
  smPendCb = smPendMatch = null;
  smHideMatch();
  smRenderTable();
  const row = document.querySelector(`#sm-tbody tr[data-nb="${CSS.escape(nb)}"]`);
  if (row) {
    row.classList.add('sm-confirmed');
    setTimeout(() => row.classList.remove('sm-confirmed'), 900);
    row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  smUpdateProgress();
  smPersist();
  smFlashOk(bob, smDefaultZona);
  document.getElementById('sm-input').value = '';
  smFocus();
}

// Pre-cargar zonas al arrancar para que el modal las tenga listas de inmediato
smFetchZones();

// ── Lista del escaneo: ordenar, filtrar y cambiar ubicación ───
document.getElementById('sm-thead').addEventListener('click', e => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  smSort = nextSort(smSort, th.dataset.sort);
  smRenderTable();
});
document.getElementById('sm-ubic-filter').addEventListener('change', e => {
  smUbicFiltro = e.target.value;
  smRenderTable();
});
document.getElementById('sm-tbody').addEventListener('change', e => {
  const sel = e.target.closest('.sm-ubic-sel');
  const b   = sel && smBobinas[+sel.dataset.idx];
  if (!b) return;
  b.ubicacion = sel.value || null;
  smPersist();
  smRenderTable();
});

// ── Restaurar última sesión ────────────────────────────────────
// Si FM navega fuera y vuelve al visor, recupera el último albarán extraído.
// Solo si no hay un accion=reset explícito en los parámetros URL.
// Avisos si el albarán guardado no cuadra con lo que FM manda en la URL. Devuelve {texto, bloquea}
// o null. `bloquea` = es de otra recepción/artículo: no se puede recuperar. Si solo no cuadra el
// papel (gramaje/ancho) se avisa pero se deja recuperar: puede ser un albarán con varios papeles.
function _avisoDatosURL(data) {
  const conflicto = _ctxConflicto(data);
  if (conflicto) {
    return { bloquea: true,
      texto: `⚠ Este escaneo es de la ${conflicto}. No coincide con la recepción abierta: descártalo.` };
  }
  const lineas = fmLineas ? Object.values(fmLineas) : [];
  if (!lineas.length) return null;
  const cuadra = (fm, v, factor = 1) => fm == null || v == null || Number(fm) === Number(v) || Number(fm) * factor === Number(v);
  const sinLinea = (data.ordenes || []).filter(oc =>
    !lineas.some(l => cuadra(l.Gr, oc.gramaje_gm2) && cuadra(l.An, oc.ancho_mm, 10)));
  if (!sinLinea.length) return null;
  const papel = oc => [oc.gramaje_gm2 && `${oc.gramaje_gm2} g/m²`, oc.ancho_mm && `${oc.ancho_mm} mm`]
    .filter(Boolean).join(' · ') || 'papel sin especificar';
  const pedido = [...new Set(lineas.map(l => [l.Gr && `${l.Gr} g/m²`, l.An && `${l.An} mm`]
    .filter(Boolean).join(' · ')).filter(Boolean))].join(' / ');
  return { bloquea: false,
    texto: `⚠ El albarán guardado (${sinLinea.map(papel).join(', ')}) no coincide con lo que pide esta recepción`
         + (pedido ? ` (${pedido})` : '') + '.' };
}

// lastData no se fija hasta pulsar "Recuperar": mientras el aviso está a la vista no hay
// albarán abierto (los clics no vuelven a guardar la sesión ni FM 'scan' abre un escaneo).
(function restoreLastSession() {
  const key = sessionKey();
  if (fmParams.accion === 'reset') { Sesion.borrar(key); return; }
  const data = Sesion.leer(key);
  if (!data) return;
  try {
    const bobs  = (data.ordenes || []).flatMap(oc => oc.bobinas || []).filter(b => !b._placeholder);
    const hechas = bobs.filter(b => b.codigo_cb || b._scan_done).length;
    const guardada = Sesion.fechaGuardado(key);
    const enviado = data._enviado_fm
      ? ` · <strong>ya enviada a FM el ${esc(Sesion.fecha(data._enviado_fm))}</strong>` : '';
    // Mostrar banner de restauración en vez de auto-renderizar (evita sorpresas)
    const aviso = _avisoDatosURL(data);
    const banner = document.createElement('div');
    banner.className = 'restore-banner' + (aviso ? ' restore-banner-alerta' : '');
    banner.innerHTML = `
      <span>Sesión anterior: <strong>${esc(data.proveedor)}</strong> · Albarán ${esc(data.num_albaran)}
        · escaneadas ${hechas}/${bobs.length}${guardada ? ` · guardada el ${esc(Sesion.fecha(guardada))}` : ''}${enviado}</span>
      ${aviso ? `<span class="restore-aviso">${esc(aviso.texto)}</span>` : ''}
      <div class="restore-actions">
        ${aviso?.bloquea ? '' : `<button class="btn btn-outline btn-sm" id="restore-yes">${data._enviado_fm ? 'Ver' : 'Recuperar'}</button>`}
        <button class="btn btn-outline btn-sm" id="restore-no">Descartar</button>
      </div>`;
    uploadSection.appendChild(banner);
    const btnSi = banner.querySelector('#restore-yes');
    btnSi?.addEventListener('click', async () => {
      if (btnSi.disabled) return;
      btnSi.disabled = true;   // la lectura del PDF es asíncrona: evita un doble clic
      _pdfAlbaran = await Sesion.pdfCargar(key);
      if (!_pdfAlbaran) console.warn('[restore] Sesión sin PDF guardado: Albaran_PDF no se actualizará');
      banner.remove();
      lastData = data;
      uploadSection.style.display = 'none';
      hideError();
      renderResults(data);
    });
    banner.querySelector('#restore-no').addEventListener('click', () => {
      lastData = null;
      _pdfAlbaran = null;
      Sesion.borrar(key);
      banner.remove();
    });
  } catch(e) { console.warn('[restore] Error al restaurar sesión:', e); }
})();

// ── Escaneos a medias de otros camiones ───────────────────────
// Si el bobinero deja un camión a medias y empieza otro, aquí ve que el anterior sigue
// guardado en este dispositivo. Solo informa (fabricante + fecha/hora del último guardado):
// para seguir con uno hay que abrir su recepción en el ERP, que es quien da la clave.
// No se listan los ya enviados a FM (están terminados) ni la recepción abierta (tiene su aviso).
(function avisoOtrosEscaneos() {
  try {
    if (fmParams.accion === 'reset') return;
    const pendientes = Sesion.listar(sessionKey()).filter(s => !s.enviado);
    if (!pendientes.length) return;
    const div = document.createElement('div');
    div.className = 'otros-escaneos';
    div.innerHTML = `
      <span class="otros-escaneos-tit">💾 ${pendientes.length === 1
        ? 'Hay un escaneo sin terminar guardado' : `Hay ${pendientes.length} escaneos sin terminar guardados`}</span>
      <ul>${pendientes.map(s =>
        `<li><strong>${esc(s.proveedor)}</strong> · ${esc(Sesion.fecha(s.ts))}</li>`).join('')}</ul>
      <span class="otros-escaneos-nota">No se ha perdido: para seguir con él, abre su recepción en el ERP.</span>`;
    uploadSection.appendChild(div);
  } catch (e) { console.warn('[otros-escaneos]', e); }
})();

// ── Incidencia modal — listeners permanentes ──────────────────
(function wireIncidentModal() {
  document.getElementById('inc-close').addEventListener('click',  closeIncidentModal);
  document.getElementById('inc-cancel').addEventListener('click', closeIncidentModal);
  document.getElementById('incidencia-modal').addEventListener('click', e => {
    if (e.target === document.getElementById('incidencia-modal')) closeIncidentModal();
  });

  document.getElementById('inc-tipo').addEventListener('change', () => {
    const tipo = document.getElementById('inc-tipo').value;
    document.getElementById('inc-peso-real-wrap').style.display = _incNeedsPeso(tipo) ? '' : 'none';
    document.getElementById('inc-diff-msg').style.display = 'none';
    document.getElementById('inc-peso-real').value = '';
    document.getElementById('inc-err').style.display = 'none';
  });

  document.getElementById('inc-peso-real').addEventListener('input', () => {
    if (!_incBobina) return;
    const pesoReal = parseFloat(document.getElementById('inc-peso-real').value);
    const pesoDecl = _incBobina.peso_bruto_kg;
    const diffEl   = document.getElementById('inc-diff-msg');
    if (!isNaN(pesoReal) && pesoDecl != null) {
      const diff    = pesoReal - pesoDecl;
      const absDiff = Math.abs(diff);
      if (absDiff > 100) {
        diffEl.innerHTML = `⚠ Diferencia de <strong>${Math.round(absDiff)} kg</strong> — supera 100 kg. Posible bobina faltante.`;
        diffEl.className = 'inc-diff-msg warn';
      } else {
        diffEl.innerHTML = `Diferencia: <strong>${diff > 0 ? '+' : ''}${Math.round(diff)} kg</strong> — variación normal (&le;100 kg).`;
        diffEl.className = 'inc-diff-msg ok';
      }
      diffEl.style.display = '';
    } else {
      diffEl.style.display = 'none';
    }
  });

  document.getElementById('inc-ok').addEventListener('click', () => {
    if (!_incBobina) return;
    const tipo = document.getElementById('inc-tipo').value;
    if (!tipo) { incErr('Selecciona el tipo de incidencia.'); return; }

    const needsPeso = _incNeedsPeso(tipo);
    const pesoReal  = needsPeso ? parseFloat(document.getElementById('inc-peso-real').value) : null;
    if ((tipo === 'kilos_mas' || tipo === 'kilos_menos') && (!pesoReal || pesoReal <= 0)) { incErr('Introduce el peso real recibido.'); return; }

    const notas    = document.getElementById('inc-notas').value.trim();
    const pesoDecl = _incBobina.peso_bruto_kg;
    const diff     = needsPeso && pesoDecl != null ? Math.round(pesoReal - pesoDecl) : null;
    const esFaltante = tipo === 'no_recibida' || (diff !== null && Math.abs(diff) > 100);

    _incBobina._incidencia = {
      tipo,
      cb_afectado:    smPendCb || _incBobina.cb_escaneado || _incBobina.codigo_cb || null,
      peso_declarado: pesoDecl,
      peso_real:      pesoReal,
      diferencia:     diff,
      es_faltante:    esFaltante,
      notas:          notas || null,
      timestamp:      new Date().toISOString(),
    };
    _incBobina.incident = true;

    // Recibida con incidencia → marcar como escaneada y guardada (salvo no_recibida)
    if (tipo !== 'no_recibida') {
      smMarcarEscaneada(_incBobina);
      if (smPendCb && smPendMatch === _incBobina && !_incBobina.cb_escaneado)
        _incBobina.cb_escaneado = smPendCb;
    }

    // Limpiar escaneo pendiente si la incidencia lo consume
    if (smPendMatch === _incBobina) {
      smPendCb = smPendMatch = null;
      smHideMatch();
    }

    closeIncidentModal();
    smRenderTable();
    smUpdateProgress();
    smPersist();
    smFocus();
  });
})();
