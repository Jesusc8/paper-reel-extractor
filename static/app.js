// ── State ─────────────────────────────────────────────────────
let selectedFile = null;
let lastData       = null;   // full albaran response
let _renderBanner  = null;   // función de re-render de la totales-banner (si existe)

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
    const ext  = (nombre || '').toLowerCase().split('.').pop();
    const mime = { pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png' }[ext] || 'application/pdf';
    setFile(new File([buf.buffer], nombre || 'albaran.pdf', { type: mime }));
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
      resetUpload();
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
  if (!e.target.closest('.pick-wrap') && !e.target.closest('#dz-ready')) fileInput.click();
});

function _handleFileSelected() {
  if (fileInput.files && fileInput.files[0]) setFile(fileInput.files[0]);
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
dropZone.addEventListener('drop', e => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  const f = e.dataTransfer.files[0];
  if (f) setFile(f);
});

cancelBtn.addEventListener('click', resetUpload);
analyzeBtn.addEventListener('click', () => analyze(selectedFile));

// ── Upload helpers ─────────────────────────────────────────────
const _ALLOWED_TYPES = ['.pdf', '.jpg', '.jpeg', '.png'];
function setFile(file) {
  const ext = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? '';
  if (!_ALLOWED_TYPES.includes(ext)) {
    showError('Formato no admitido. Usa PDF, JPG o PNG.');
    return;
  }
  selectedFile = file;
  dzFilename.textContent = file.name;
  const fmt  = (ext.slice(1) || 'archivo').toUpperCase();
  const size = file.size < 1024 * 1024
    ? `${Math.round(file.size / 1024)} KB`
    : `${(file.size / 1024 / 1024).toFixed(1)} MB`;
  dzMeta.innerHTML =
    `<span class="dz-fmt dz-fmt-${ext.slice(1)}">${fmt}</span><span>${size}</span>`;
  dzEmpty.style.display = 'none';
  dzReady.style.display = 'flex';
  dropZone.classList.add('has-file');
  hideError();
}

function openPDF() {
  if (!selectedFile) return;
  const url = URL.createObjectURL(selectedFile);
  window.open(url, '_blank');
}

function resetUpload() {
  selectedFile = null;
  lastData = null;
  localStorage.removeItem('albaran_scan_data');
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
    const marca = spec.Marca ? `<span>${esc(spec.Marca)}</span>` : '';
    const gr    = spec.Gr    ? `<span>${spec.Gr} g/m²</span>` : '';
    const an    = spec.An    ? `<span>${spec.An} mm</span>` : '';
    const info  = [ocTag, marca, gr, an].filter(Boolean).join('<span class="fm-ctx-sep">·</span>');
    return `<div class="fm-ctx-linea">
      ${linea}
      <span class="chip chip-fm-id" title="__Lineas_OrdenCompra_ID">ID ${esc(String(id))}</span>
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

/**
 * Intenta vincular cada línea extraída con su record de FM usando Gr, An y Marca.
 * Almacena el resultado en oc._lineaFM_id.
 * Si solo hay una línea FM → se asigna a todos sin filtrar (caso habitual).
 */
function matchFMLineas(ordenes) {
  if (!fmLineas) { ordenes.forEach(oc => { oc._lineaFM_id = null; }); return; }
  const entries = Object.entries(fmLineas);
  if (entries.length === 1) {
    ordenes.forEach(oc => { oc._lineaFM_id = entries[0][0]; });
    return;
  }

  // Primera pasada: emparejamiento por Gr/An/Marca.
  // Cada línea FM solo puede capturar una orden (set de IDs ya usados).
  const usados = new Set();
  ordenes.forEach(oc => { oc._lineaFM_id = null; });
  for (const oc of ordenes) {
    for (const [lineaId, spec] of entries) {
      if (usados.has(lineaId)) continue;
      // Solo intentar match por spec si la línea FM tiene algún discriminador real
      const tieneSpec = spec.Gr != null || spec.An != null || spec.Marca;
      if (!tieneSpec) continue;
      const grOk    = spec.Gr    == null || spec.Gr    == oc.gramaje_gm2;
      const anOk    = spec.An    == null || spec.An    == oc.ancho_mm;
      const marcaOk = !spec.Marca || !oc.producto ||
        oc.producto.toUpperCase().includes(spec.Marca.toUpperCase());
      if (grOk && anOk && marcaOk) {
        oc._lineaFM_id = lineaId;
        usados.add(lineaId);
        break;
      }
    }
  }

  // Segunda pasada (fallback posicional): ordenes sin vincular → líneas FM sobrantes en orden
  const lineasSobrantes  = entries.filter(([id]) => !usados.has(id));
  const ordenesSinLinea  = ordenes.filter(oc => oc._lineaFM_id === null);
  ordenesSinLinea.forEach((oc, i) => {
    if (i < lineasSobrantes.length) oc._lineaFM_id = lineasSobrantes[i][0];
  });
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

function esc(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ── Analyze ────────────────────────────────────────────────────
async function analyze(file) {
  if (!file) return;
  uploadSection.style.display = 'none';
  resultsEl.style.display = 'none';
  loadingEl.style.display = 'flex';
  hideError();

  const form = new FormData();
  form.append('pdf', file);
  if (fmLineas) form.append('fm_lineas', JSON.stringify(fmLineas));

  try {
    const res = await fetch('/upload', { method: 'POST', body: form });
    let data;
    try { data = await res.json(); }
    catch { throw new Error('El servidor devolvió una respuesta inesperada'); }
    if (!res.ok || data.error) throw new Error(data.error || `Error ${res.status}`);

    lastData = data;
    localStorage.setItem('albaran_scan_data', JSON.stringify(data));
    loadingEl.style.display = 'none';
    renderResults(data);

  } catch (err) {
    loadingEl.style.display = 'none';
    uploadSection.style.display = '';
    if (!selectedFile) { dzEmpty.style.display = ''; dzReady.style.display = 'none'; dropZone.classList.remove('has-file'); }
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
      <button class="btn btn-outline btn-json-sm" id="show-json-btn" title="Ver JSON completo">
        <svg width="13" height="13" fill="none" viewBox="0 0 24 24"
             stroke="currentColor" stroke-width="2.2">
          <path stroke-linecap="round" stroke-linejoin="round"
            d="M17.25 6.75L22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3l-4.5 16.5"/>
        </svg>
        JSON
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
      <button class="btn btn-outline" id="new-btn">← Nuevo</button>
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

  document.getElementById('new-btn').addEventListener('click', resetUpload);
  document.getElementById('open-pdf-btn').addEventListener('click', openPDF);
  document.getElementById('show-json-btn').addEventListener('click', () => {
    const lineasFM = fmLineas
      ? Object.entries(fmLineas).filter(([, l]) => l.Linea != null)
      : [];
    if (lineasFM.length > 0) {
      const perLine = lineasFM.map(([id, l]) => _buildLineaJson(d, id, l));
      openModal(perLine, `JSON por línea · ${lineasFM.length} línea${lineasFM.length !== 1 ? 's' : ''}`);
    } else {
      // Sin contexto FM: misma estructura limpia por orden (sin campos internos ni validaciones)
      const perOrden = d.ordenes.map((oc, idx) => {
        const bobinas = (oc.bobinas ?? [])
          .filter(b => !b._placeholder)
          .map(b => {
            const out = {};
            for (const [k, v] of Object.entries(b))
              if (!k.startsWith('_') && v != null) out[k] = v;
            return out;
          });
        return {
          linea:            idx + 1,
          proveedor:        d.proveedor,
          num_albaran:      d.num_albaran,
          fecha:            d.fecha,
          orden_compra:     oc.orden_compra,
          num_bobinas:      bobinas.length,
          longitud_total_m: Math.round(oc.longitud_total_m * 10) / 10,
          peso_total_kg:    Math.round(oc.peso_total_kg),
          bobinas,
        };
      });
      openModal(perOrden, `JSON · ${d.proveedor} · ${d.num_albaran}`);
    }
  });
  document.getElementById('print-btn').addEventListener('click', () => window.print());

  // En contexto FM ocultamos Imprimir; el botón JSON siempre queda visible
  const _esFM = fmLineas && Object.values(fmLineas).some(l => l.Linea != null);
  if (_esFM) {
    document.getElementById('print-btn').style.display = 'none';
  }
  document.getElementById('global-fm-btn').addEventListener('click', () => openGlobalFMModal(d));
  document.getElementById('global-scan-btn').addEventListener('click', () => {
    openGlobalScanModal(d, doGlobalScanAccepted);
  });
  updateGlobalFMBtn();

  function doGlobalScanAccepted(scannedBobinas) {
    scannedBobinas.forEach(sb => {
      for (const oc of d.ordenes) {
        const b = oc.bobinas.find(x => x.num_bobina === sb.num_bobina);
        if (b) {
          if (sb.cb_escaneado)  b.codigo_cb  = sb.cb_escaneado;
          if (sb.incident)      b._incident  = true;
          if (sb._incidencia)   b._incidencia = sb._incidencia;
          if (sb.done || sb.incident) b.verified = true;
          break;
        }
      }
    });
    d.ordenes.forEach(oc => { oc._scanAccepted = true; });
    // Re-renderiza el listado completo para que las celdas CB Almacén se actualicen
    renderResults(d);
    // Actualizar el botón de escaneo que acaba de crearse en el re-render
    const incidents = scannedBobinas.filter(sb => sb.incident).length;
    const btn = document.getElementById('global-scan-btn');
    if (btn) {
      btn.innerHTML = incidents
        ? `⚠ ${incidents} incidencia${incidents !== 1 ? 's' : ''} · CB guardados`
        : '✓ CB escaneados';
      btn.classList.add('done');
    }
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
    ancho:    _anchoVals.length > 1,
    longitud: oc.bobinas.some(b => b.longitud_m  != null),
    diam:     _diamVals.length  > 1,
    cb:       oc.bobinas.some(b => b.cb_proveedor != null),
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

  // Chip de línea FM si hay contexto FM activo
  const fmLineaChip = oc._lineaFM_id
    ? `<span class="chip chip-fm-linea" title="ID de línea en FileMaker">FM #${esc(oc._lineaFM_id)}</span>`
    : (fmLineas ? `<span class="chip chip-fm-linea chip-fm-unmatched" title="Sin correspondencia con línea FM">FM sin vincular</span>` : '');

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
    verifyAllBtn.style.display = done < total ? '' : 'none';
  }

  function rebuildTbody() {
    tbody.innerHTML = '';
    const colCount = 4
      + (show.ancho ? 1 : 0) + (show.longitud ? 1 : 0)
      + (show.diam  ? 1 : 0) + (show.cb       ? 1 : 0) + 1;

    if (lineas.length > 1) {
      lineas.forEach((linea, idx) => {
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
        linea.bobinas.forEach(b =>
          tbody.appendChild(buildBobinaRow(b, show, fullData.proveedor, updateProgress, oc.bobinas.indexOf(b) + 1))
        );
      });
    } else {
      oc.bobinas.forEach((b, idx) =>
        tbody.appendChild(buildBobinaRow(b, show, fullData.proveedor, updateProgress, idx + 1))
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

  const headers = [
    '<th class="col-status" title="Verificado">✓</th>',
    '<th class="col-seq" title="Línea en el albarán">#</th>',
    '<th class="col-id">Nº Bobina</th>',
    '<th class="col-num">Peso (kg)</th>',
    show.ancho    ? '<th class="col-num">Ancho (mm)</th>'   : '',
    show.longitud ? '<th class="col-num">Long. (m)</th>'    : '',
    show.diam     ? '<th class="col-num">Diám. (mm)</th>'   : '',
    show.cb       ? '<th class="col-cb">CB Proveedor</th>'  : '',
    '<th class="col-cb">CB Almacén</th>',
    '<th class="col-actions"></th>',
  ].join('');

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  thead.innerHTML = `<tr>${headers}</tr>`;
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  table.appendChild(tbody);
  wrap.appendChild(table);
  card.appendChild(wrap);

  // ── Botones del header ────────────────────────────────────────
  const header = card.querySelector('.oc-header');
  header.appendChild(acceptAllBtn);
  header.appendChild(verifyAllBtn);
  header.appendChild(filterBtn);
  header.appendChild(btnAddBobina);   // esquina derecha — visible solo con discrepancia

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
  'HOLMEN': 8, 'STORA ENSO': 8, 'THE NAVIGATOR COMPANY': 8,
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

function buildBobinaRow(b, show, proveedor, updateProgress, seqNum) {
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
    openEditRowModal(b, tr, proveedor, tdPeso, tdCbAlm, onAutoVerify, updateProgress, refreshIdCell);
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
document.getElementById('fm-insert-btn').addEventListener('click', () => {
  if (_fmGuardarData) _doGuardarRecepcion();
  else doFMInsert();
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

function openGlobalFMModal(d) {
  // Si fmLineas tiene Linea → modo actualización (Guardar Recepción)
  const lineasFM = fmLineas ? Object.entries(fmLineas).filter(([, l]) => l.Linea != null) : [];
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

  document.getElementById('fm-map-body').innerHTML = `
    <tr style="background:#f0fdf4;">
      <td colspan="5" style="padding:.55rem .75rem;font-size:.78rem;color:#166534;font-weight:600;">
        Se actualizará <strong>json_Recepcion</strong> en ${nMatch}
        línea${nMatch !== 1 ? 's' : ''} de <em>Respuesta_IA_json</em>${recepTag}:
      </td>
    </tr>
    ${rows}`;

  document.getElementById('fm-mapping').style.display  = 'block';
  document.getElementById('fm-insert-btn').style.display = '';
  document.getElementById('fm-insert-btn').textContent = 'Guardar Recepción →';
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

async function _doGuardarRecepcion() {
  if (!_fmGuardarData) return;
  const { d, lineasFM } = _fmGuardarData;
  const btn = document.getElementById('fm-insert-btn');
  btn.disabled = true;
  btn.textContent = 'Guardando…';

  // Solo guardar líneas FM que tengan una orden vinculada en el albarán
  // (Gr/An/Marca deben coincidir — las que no coinciden se omiten sin error)
  const lineas = lineasFM
    .filter(([id]) => d.ordenes.some(oc => String(oc._lineaFM_id) === String(id)))
    .map(([id, l]) => ({
      lineas_oc_id:   id,
      num_oc:         l.OC    ?? null,
      linea_oc:       l.Linea ?? null,
      json_recepcion: JSON.stringify(_buildLineaJson(d, id, l)),
    }));

  try {
    const r = await fetch('/fm/update', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ lineas, id_recepcion: fmRecepId ?? undefined }),
    });
    const data = await r.json();

    document.getElementById('fm-mapping').style.display  = 'none';
    document.getElementById('fm-insert-btn').style.display = 'none';
    document.getElementById('fm-result').style.display   = 'block';

    if (data.error) {
      document.getElementById('fm-result').innerHTML =
        `<div class="fm-error"><strong>Error:</strong> ${esc(data.error)}</div>`;
    } else {
      const errPart = data.errors.length
        ? `<p class="fm-err-detail">⚠ ${data.errors.map(esc).join('<br>')}</p>` : '';
      const recPart = data.records.map(r =>
        `<span class="fm-record-ids">Línea FM ${esc(r.lineas_oc_id)} → record ${esc(r.record_id)}</span>`
      ).join('');
      const recepInfo = data.id_recepcion
        ? `<span style="font-size:.75rem;color:#166534;display:block;margin-top:.25rem">Recepción ${esc(data.id_recepcion)}</span>`
        : '';
      document.getElementById('fm-result').innerHTML = `
        <div class="fm-success">
          <strong>✓ ${data.updated} línea${data.updated !== 1 ? 's' : ''} guardada${data.updated !== 1 ? 's' : ''} en FileMaker</strong>
          ${recepInfo}${recPart}${errPart}
        </div>`;
      // Notificar a FileMaker si el visor tiene el API disponible (FM Go / FM Desktop)
      if (fmRecepId && typeof FileMaker !== 'undefined') {
        try { FileMaker.PerformScript('recepcion_completada', String(fmRecepId)); } catch {}
      }
    }
  } catch (err) {
    document.getElementById('fm-result').style.display = 'block';
    document.getElementById('fm-result').innerHTML =
      `<div class="fm-error"><strong>Error de conexión:</strong> ${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar Recepción →';
    _fmGuardarData = null;
  }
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
function openEditRowModal(b, tr, proveedor, tdPeso, tdCbAlm, onAutoVerify, updateProgress, refreshIdCell) {
  const modal = document.getElementById('edit-row-modal');
  document.getElementById('er-num').value   = b.num_bobina || '';
  document.getElementById('er-peso').value  = b.peso_bruto_kg ?? b._peso_sugerido ?? '';
  document.getElementById('er-ancho').value = b.ancho_mm  ?? '';
  document.getElementById('er-long').value  = b.longitud_m ?? '';
  document.getElementById('er-diam').value  = b.diametro_mm ?? '';
  document.getElementById('er-dudoso').checked = !!b.dudoso;
  document.getElementById('er-err').style.display = 'none';
  modal.hidden = false;
  document.getElementById('er-num').focus();

  function close() { modal.hidden = true; }
  document.getElementById('er-close').onclick  = close;
  document.getElementById('er-cancel').onclick = close;

  document.getElementById('er-ok').onclick = () => {
    const newNum  = document.getElementById('er-num').value.trim();
    const newPeso = parseFloat(document.getElementById('er-peso').value);
    if (!newNum)                { erErr('El número de bobina es obligatorio.'); return; }
    if (!newPeso || newPeso <= 0) { erErr('Introduce un peso válido.'); return; }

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
    b.dudoso        = document.getElementById('er-dudoso').checked;
    b.aviso         = computeAviso(newNum, proveedor);
    b.codigo_cb     = null;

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
    if (refreshIdCell) refreshIdCell();   // actualiza celda Nº Bobina y badges

    close();
    onAutoVerify();
    updateProgress();
  };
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

// ── Scan Modal ────────────────────────────────────────────────
let smBobinas   = [];
let smGroups    = [];   // [{label, bobinas}] — grupos por OC para cabeceras
let smAlbaran   = null;
let smPendCb    = null;
let smPendMatch = null;
let smOnAccept  = null;
let _incBobina  = null;  // bobina activa en el modal de incidencia

function openScanModal(oc, fullData, onAccept) {
  smAlbaran  = fullData;
  smOnAccept = onAccept || null;
  smBobinas  = oc.bobinas.map(b => ({
    ...b, oc: oc.orden_compra, cb_escaneado: null, done: false
  }));
  smGroups   = [];  // sin cabeceras de grupo en modo OC única
  smPendCb = smPendMatch = null;

  document.getElementById('sm-prov').textContent = fullData.proveedor;
  document.getElementById('sm-alb').textContent  = fullData.num_albaran;

  const showAncho = smBobinas.some(b => b.ancho_mm);
  document.getElementById('sm-thead').innerHTML =
    '<th></th><th>Nº Bobina</th><th class="r">Peso</th>' +
    (showAncho ? '<th class="r">Ancho</th>' : '') +
    '<th>CB Escaneado</th>';

  smRenderTable();
  smUpdateProgress();
  smHideMatch();
  smShowFormatHint(fullData.proveedor);
  document.getElementById('sm-error').textContent = '';
  document.getElementById('sm-fm-status').textContent = '';
  document.getElementById('scan-modal').hidden = false;

  // Wire events once
  if (!document.getElementById('sm-input')._wired) {
    document.getElementById('sm-input')._wired = true;
    document.getElementById('sm-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); smHandleScan(); }
    });
    document.getElementById('sm-input').addEventListener('input', () => {
      const digits = document.getElementById('sm-input').value.replace(/\D/g, '');
      const expected = smGetExpectedDigits();
      if (expected && digits.length === expected) smHandleScan();
    });
    document.getElementById('sm-input').addEventListener('focus', () =>
      document.getElementById('sm-zone').classList.add('ready'));
    document.getElementById('sm-input').addEventListener('blur', () =>
      document.getElementById('sm-zone').classList.remove('ready'));
    document.getElementById('sm-confirm').addEventListener('click', smConfirm);
    document.getElementById('sm-other').addEventListener('click', smOpenSel);
    document.getElementById('sm-incident-btn').addEventListener('click', smOpenIncidentSel);
    document.getElementById('sm-incident-match-btn').addEventListener('click', () => {
      if (smPendMatch) smOpenIncidentForm(smPendMatch, smPendCb);
      else smOpenIncidentSel();
    });
    document.getElementById('sm-close-x').addEventListener('click', smClose);
    document.getElementById('sm-close2').addEventListener('click', smClose);
    document.getElementById('sm-sel-cancel').addEventListener('click', () => {
      document.getElementById('sm-sel-modal').hidden = true; smFocus();
    });
    document.getElementById('sm-accept-btn').addEventListener('click', () => {
      if (smOnAccept) smOnAccept(smBobinas);
      smClose();
    });
    document.getElementById('sm-test-all-btn').addEventListener('click', smConfirmAll);
  }
  smFocus();
}

function smConfirmAll() {
  smBobinas.forEach(b => {
    if (!b.done) {
      b.cb_escaneado = b.codigo_cb || b.num_bobina || 'TEST';
      b.done     = true;
      b.incident = false;
    }
  });
  smPendCb = smPendMatch = null;
  smHideMatch();
  smRenderTable();
  smUpdateProgress();
}

function smClose() {
  document.getElementById('scan-modal').hidden = true;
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
//  Stora Enso         │  16     │ nb[:8] + peso.zfill(4) + 4 internos (desconocidos)
//  UPM                │  16     │ nb[:8] + peso.zfill(4) + 4 internos (desconocidos)
//  Holmen             │  16     │ nb[:8] + peso.zfill(4) + 4 internos (desconocidos)
//  LEIPA              │  16     │ nb[:8] + peso.zfill(4) + 4 internos (desconocidos)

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

  // Navigator: num_bobina = CB de 8 dígitos
  if (prov.includes('NAVIGATOR')) {
    if (nb.length === 8) return { prefix: nb, exact: true, totalDigits: 8, knownDigits: 8 };
  }

  // Papelera Guipuzcoana de Zicuñaga (PGZ): Nº REF 7 díg. + "0" al inicio = 8 díg. exactos
  if (prov.includes('GUIPUZCOANA') || prov.includes('ZICUÑAGA')) {
    if (nb.length === 8) return { prefix: nb, exact: true, totalDigits: 8, knownDigits: 8 };
  }

  // Papresa: nb(8) + peso(4) + 4 internos del fabricante = 16 dígitos
  if (prov.includes('PAPRESA') && nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: false, totalDigits: 16, knownDigits: 12 };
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

  // Steinbeis: nb(10) + peso(4) = 14 dígitos exactos
  if (prov.includes('STEINBEIS') && nb.length >= 10 && peso4) {
    return { prefix: nb.slice(0, 10) + peso4, exact: true, totalDigits: 14, knownDigits: 14 };
  }

  // Burgo: nb(8) + peso(4) = 12 dígitos exactos
  if (prov.includes('BURGO') && nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: true, totalDigits: 12, knownDigits: 12 };
  }

  // Stora Enso / UPM / Holmen / LEIPA: nb(8) + peso(4) + 4 internos = 16 dígitos
  // UPM: num_bobina = últimos 8 dígitos del Número de Bulto (ya extraídos como num_bobina en el PROMPT)
  if ((prov.includes('STORA') || prov.includes('UPM') ||
       prov.includes('HOLMEN') || prov.includes('LEIPA')) &&
      nb.length >= 8 && peso4) {
    return { prefix: nb.slice(0, 8) + peso4, exact: false, totalDigits: 16, knownDigits: 12 };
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

  const { prefix, exact } = expected;
  if (exact)  return sc === prefix ? 10000 : smLCS(prefix, sc);
  // Prefix (16-digit con 4 internos): los primeros knownDigits deben coincidir
  if (sc.startsWith(prefix))          return 5000;
  if (sc.startsWith(prefix.slice(0, 8))) return 200;   // coincide nº bobina pero no peso
  return smLCS(prefix, sc);
}

function smValidation(bobina, scanned) {
  const sc       = scanned.replace(/\D/g, '');
  const prov     = smAlbaran ? smAlbaran.proveedor : '';
  const expected = getExpectedCB(bobina, prov);
  if (!expected) return null;

  const { prefix, exact, knownDigits, totalDigits } = expected;

  if (exact) {
    if (sc === prefix)
      return { ok: true,  msg: `✓ CB verificado (${knownDigits} dígitos coinciden con el albarán)` };
    if (sc.length === totalDigits)
      return { ok: false, msg: `⚠ CB de ${totalDigits} dígitos pero no coincide con la fórmula del fabricante` };
    return { ok: false, msg: `⚠ Se esperan ${totalDigits} dígitos, escaneados ${sc.length}` };
  } else {
    // Prefijo parcial
    if (sc.startsWith(prefix)) {
      const interno = sc.slice(knownDigits);
      return { ok: true,  msg: `✓ ${knownDigits} dígitos verificados + ${interno} (cód. interno proveedor)` };
    }
    if (sc.length >= 8 && sc.startsWith(prefix.slice(0, 8))) {
      const pesoEsperado = prefix.slice(8, 12);
      const pesoLeido    = sc.slice(8, 12);
      return { ok: false, msg: `⚠ Nº bobina coincide pero peso difiere: leído ${pesoLeido}, esperado ${pesoEsperado}` };
    }
    return { ok: false, msg: `⚠ CB no coincide con la fórmula del fabricante` };
  }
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

// ── Handlers ──────────────────────────────────────────────────
function smHandleScan() {
  const inp = document.getElementById('sm-input');
  const raw = inp.value.trim();
  if (!raw) return;
  const digits = raw.replace(/\D/g,'');
  inp.value = '';

  if (digits.length < 4) {
    smError('⚠ Código demasiado corto. Inténtalo de nuevo.');
    return;
  }

  // Validar que el CB no esté ya asignado a otra bobina
  const duplicado = smBobinas.find(b => b.cb_escaneado === digits);
  if (duplicado) {
    smError(`⚠ CB duplicado — ya asignado a la bobina ${duplicado.num_bobina}. Revisa la cartela física.`);
    smHideMatch();
    smHighlightRow(duplicado.num_bobina);
    // Hacer scroll hasta la fila duplicada en la tabla
    const row = document.querySelector(`#sm-tbody tr[data-nb="${CSS.escape(duplicado.num_bobina)}"]`);
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  const res = smFindBest(digits);
  if (!res) { smError('Todas las bobinas ya tienen CB asignado.'); return; }
  smPendCb    = digits;
  smPendMatch = res.bobina;
  smError('');

  const formulaInvalida = res.valid !== null && res.valid !== undefined && res.valid.ok === false;
  if (res.confident && !formulaInvalida) {
    smConfirmAuto();
  } else {
    smShowMatch(res);
  }
}

function smShowMatch(res) {
  const card       = document.getElementById('sm-match');
  const zone       = document.getElementById('sm-zone');
  const confirmBtn = document.getElementById('sm-confirm');
  const { bobina, confident, valid } = res;

  // Fórmula no coincide → bloquear confirmación
  const formulaInvalida = valid !== null && valid !== undefined && valid.ok === false;
  // CB duplicado → bloquear confirmación (doble seguridad)
  const cbDuplicado = smPendCb && smBobinas.some(b => b.done && b.cb_escaneado === smPendCb);

  const bloqueado       = formulaInvalida || cbDuplicado;
  const reallyConfident = confident && !bloqueado;

  card.className = 'sm-match show ' + (reallyConfident ? 'ok' : 'warn');
  zone.className = 'sm-zone '       + (reallyConfident ? 'matched' : 'low');

  document.getElementById('sm-m-title').textContent =
    cbDuplicado      ? 'CB ya asignado a otra bobina' :
    formulaInvalida  ? 'CB no coincide — escanea de nuevo' :
    reallyConfident  ? 'Coincidencia encontrada' : 'Coincidencia incierta — revisa';

  document.getElementById('sm-m-badge').textContent =
    bloqueado       ? '✕ No confirmable' :
    reallyConfident ? '✓ Verificado'     : '⚠ Revisar';

  document.getElementById('sm-m-nb').textContent = bobina.num_bobina || '?';
  const ifraLine = bobina.cb_proveedor
    ? `<br><span style="font-size:.7rem;color:#64748b;font-family:monospace">IFRA: ${bobina.cb_proveedor}</span>`
    : '';
  document.getElementById('sm-m-info').innerHTML =
    `Peso: <strong>${bobina.peso_bruto_kg ?? '?'} kg</strong>` +
    (bobina.ancho_mm ? ` &nbsp;·&nbsp; Ancho: <strong>${bobina.ancho_mm} mm</strong>` : '') +
    ` &nbsp;·&nbsp; OC: <strong>${bobina.oc}</strong>${ifraLine}`;

  const validLine = cbDuplicado
    ? `<span style="font-size:.7rem;font-weight:600;color:#991b1b">⚠ Este CB ya fue asignado. Escanea la cartela correcta.</span>`
    : valid
      ? `<span style="font-size:.7rem;font-weight:600;color:${valid.ok ? '#166534' : '#991b1b'}">${valid.msg}</span>`
      : '';
  document.getElementById('sm-m-cb').innerHTML =
    `<span style="color:#64748b;font-size:.7rem">CB escaneado: ${smPendCb}</span>` +
    (validLine ? `<br>${validLine}` : '');

  // Habilitar / deshabilitar el botón Confirmar
  confirmBtn.disabled = bloqueado;
  confirmBtn.title    = bloqueado
    ? (cbDuplicado ? 'CB duplicado — escanea otra cartela' : 'CB no coincide con la fórmula del fabricante — escanea de nuevo o escribe manualmente')
    : '';

  smHighlightRow(bobina.num_bobina);
}

function smHideMatch() {
  document.getElementById('sm-match').className  = 'sm-match';
  document.getElementById('sm-zone').className   = 'sm-zone';
  // Resetear siempre el botón Confirmar al ocultar la tarjeta
  const btn = document.getElementById('sm-confirm');
  if (btn) { btn.disabled = true; btn.title = ''; }
}

function smConfirm() {
  if (!smPendMatch || !smPendCb) return;

  // Doble validación antes de asignar (por si el botón llegó a estar habilitado)
  const valid = smValidation(smPendMatch, smPendCb);
  if (valid && valid.ok === false) {
    smError(`⚠ No se puede confirmar — ${valid.msg}`);
    return;
  }
  if (smBobinas.some(b => b.done && b.cb_escaneado === smPendCb)) {
    smError('⚠ CB duplicado — ya asignado a otra bobina.');
    return;
  }

  smPendMatch.cb_escaneado = smPendCb;
  smPendMatch.done     = true;
  smPendMatch.incident = false;   // resuelve incidencia previa si la había
  smPendCb = smPendMatch = null;
  smHideMatch();
  smRenderTable();
  smUpdateProgress();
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
    row.innerHTML = `<span class="sm-sel-nb">${b.num_bobina}</span>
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

function smError(msg) {
  document.getElementById('sm-error').textContent = msg;
}

// ── Table ─────────────────────────────────────────────────────
function smRenderTable() {
  const tbody = document.getElementById('sm-tbody');
  if (!tbody) return;
  const showAncho = smBobinas.some(b => b.ancho_mm);
  const colCount  = showAncho ? 5 : 4;
  tbody.innerHTML = '';

  function addBobinaRow(b) {
    const tr = document.createElement('tr');
    tr.className = b.done ? 'sm-done' : b.incident ? 'sm-incident' : '';
    tr.dataset.nb = b.num_bobina;
    const cbRef = b.cb_proveedor
      ? `<br><span style="font-size:.65rem;color:#94a3b8;font-family:monospace">IFRA: ${b.cb_proveedor}</span>`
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
      `<td class="sm-nb">${b.num_bobina||'?'}${cbRef}</td>` +
      `<td class="r">${b.peso_bruto_kg??'?'}</td>` +
      (showAncho ? `<td class="r">${b.ancho_mm||'—'}</td>` : '') +
      `<td class="sm-cb">${cbCell}</td>`;
    tbody.appendChild(tr);
  }

  if (smGroups.length > 1) {
    smGroups.forEach(group => {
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
      group.bobinas.forEach(addBobinaRow);
    });
  } else {
    smBobinas.forEach(addBobinaRow);
  }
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
      .map(b => ({
        ...b,
        oc:           oc.orden_compra,
        ocIdx:        ocIdx,
        cb_escaneado: b.codigo_cb  || null,
        done:         !!b.codigo_cb,
        incident:     !!b._incident,
      }))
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

  const showAncho = smBobinas.some(b => b.ancho_mm);
  document.getElementById('sm-thead').innerHTML =
    '<th></th><th>Nº Bobina</th><th class="r">Peso</th>' +
    (showAncho ? '<th class="r">Ancho</th>' : '') +
    '<th>CB Escaneado</th>';

  smRenderTable();
  smUpdateProgress();
  smHideMatch();
  smShowFormatHint(fullData.proveedor);
  document.getElementById('sm-error').textContent = '';
  document.getElementById('sm-fm-status').textContent = '';
  document.getElementById('scan-modal').hidden = false;

  if (!document.getElementById('sm-input')._wired) {
    document.getElementById('sm-input')._wired = true;
    document.getElementById('sm-input').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); smHandleScan(); }
    });
    document.getElementById('sm-input').addEventListener('input', () => {
      const digits = document.getElementById('sm-input').value.replace(/\D/g, '');
      const expected = smGetExpectedDigits();
      if (expected && digits.length === expected) smHandleScan();
    });
    document.getElementById('sm-input').addEventListener('focus', () =>
      document.getElementById('sm-zone').classList.add('ready'));
    document.getElementById('sm-input').addEventListener('blur', () =>
      document.getElementById('sm-zone').classList.remove('ready'));
    document.getElementById('sm-confirm').addEventListener('click', smConfirm);
    document.getElementById('sm-other').addEventListener('click', smOpenSel);
    document.getElementById('sm-incident-btn').addEventListener('click', smOpenIncidentSel);
    document.getElementById('sm-incident-match-btn').addEventListener('click', () => {
      if (smPendMatch) smOpenIncidentForm(smPendMatch, smPendCb);
      else smOpenIncidentSel();
    });
    document.getElementById('sm-close-x').addEventListener('click', smClose);
    document.getElementById('sm-close2').addEventListener('click', smClose);
    document.getElementById('sm-sel-cancel').addEventListener('click', () => {
      document.getElementById('sm-sel-modal').hidden = true; smFocus();
    });
    document.getElementById('sm-accept-btn').addEventListener('click', () => {
      if (smOnAccept) smOnAccept(smBobinas);
      smClose();
    });
    document.getElementById('sm-test-all-btn').addEventListener('click', smConfirmAll);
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
    row.innerHTML = `<span class="sm-sel-nb">${esc(mark + (b.num_bobina || '?'))}</span>
      <span class="sm-sel-info">${b.peso_bruto_kg ?? '?'} kg${b.ancho_mm ? ' · ' + b.ancho_mm + ' mm' : ''} · OC ${b.oc}</span>`;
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
    (bobina._incidencia?.tipo === 'kilos_mas' || bobina._incidencia?.tipo === 'kilos_menos') ? '' : 'none';
  document.getElementById('inc-diff-msg').style.display = 'none';
  document.getElementById('inc-err').style.display = 'none';

  document.getElementById('incidencia-modal').hidden = false;
  document.getElementById('inc-tipo').focus();
}

function _incidentTypeLabel(tipo) {
  return { kilos_mas: 'Kilos de más', kilos_menos: 'Kilos de menos',
    no_recibida: 'No recibida', ilegible: 'CB ilegible', otro: 'Otra incidencia' }[tipo] || tipo;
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
  // Para CB parciales (Holmen/UPM/Stora/LEIPA): el barcode físico tiene
  // solo los dígitos conocidos (nb+peso); los 4 internos no están en la cartela.
  return exp.exact ? exp.totalDigits : exp.knownDigits;
}

// ── Hint de formato CB por fabricante ─────────────────────────
function smGetFormatHint(proveedor) {
  const p = (proveedor || '').toUpperCase();
  if (p.includes('SAPPI'))     return 'CB de <strong>12 dígitos</strong> — código IFRA/EUGROPA1 impreso en el albarán';
  if (p.includes('BURGO'))     return 'CB de <strong>12 dígitos</strong> — Nº Bobina (8 díg.) + Peso (4 díg.)';
  if (p.includes('SMURFIT'))   return 'CB de <strong>16 dígitos</strong> — Package No exacto del albarán';
  if (p.includes('NORSKE'))    return 'CB de <strong>16 dígitos</strong> — Package No exacto del albarán';
  if (p.includes('NAVIGATOR'))   return 'CB de <strong>8 dígitos</strong> — Nº Bobina exacto';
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
  if (p.includes('STEINBEIS')) return 'CB de <strong>14 dígitos</strong> — Nº Bobina (10 díg.) + Peso (4 díg.)';
  if (p.includes('STORA'))     return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('UPM'))       return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('HOLMEN'))    return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('LEIPA'))     return 'CB de <strong>16 dígitos</strong> — Nº Bobina (8) + Peso (4) + 4 dígitos internos del proveedor';
  if (p.includes('ORIA'))      return 'CB de <strong>20 dígitos</strong> — formato especial (Orden Fabricación + interno)';
  return null;
}

function smShowFormatHint(proveedor) {
  const el = document.getElementById('sm-format-hint');
  if (!el) return;
  const msg = smGetFormatHint(proveedor);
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
  const nb = smPendMatch.num_bobina;
  smPendMatch.cb_escaneado = smPendCb;
  smPendMatch.done     = true;
  smPendMatch.incident = false;   // resuelve incidencia previa si la había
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
  document.getElementById('sm-input').value = '';
  smFocus();
}

// ── Restaurar última sesión ────────────────────────────────────
// Si FM navega fuera y vuelve al visor, recupera el último albarán extraído.
// Solo si no hay un accion=reset explícito en los parámetros URL.
(function restoreLastSession() {
  if (fmParams.accion === 'reset') { localStorage.removeItem('albaran_scan_data'); return; }
  const saved = localStorage.getItem('albaran_scan_data');
  if (!saved) return;
  try {
    const data = JSON.parse(saved);
    if (!data?.proveedor) return;
    lastData = data;
    // Mostrar banner de restauración en vez de auto-renderizar (evita sorpresas)
    const banner = document.createElement('div');
    banner.className = 'restore-banner';
    banner.innerHTML = `
      <span>Sesión anterior: <strong>${esc(data.proveedor)}</strong> · Albarán ${esc(data.num_albaran)}</span>
      <div class="restore-actions">
        <button class="btn btn-outline btn-sm" id="restore-yes">Recuperar</button>
        <button class="btn btn-outline btn-sm" id="restore-no">Descartar</button>
      </div>`;
    uploadSection.appendChild(banner);
    banner.querySelector('#restore-yes').addEventListener('click', () => {
      banner.remove();
      uploadSection.style.display = 'none';
      renderResults(data);
    });
    banner.querySelector('#restore-no').addEventListener('click', () => {
      lastData = null;
      localStorage.removeItem('albaran_scan_data');
      banner.remove();
    });
  } catch(e) { console.warn('[restore] Error al restaurar sesión:', e); }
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
    const needsPeso = tipo === 'kilos_mas' || tipo === 'kilos_menos';
    document.getElementById('inc-peso-real-wrap').style.display = needsPeso ? '' : 'none';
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

    const needsPeso = tipo === 'kilos_mas' || tipo === 'kilos_menos';
    const pesoReal  = needsPeso ? parseFloat(document.getElementById('inc-peso-real').value) : null;
    if (needsPeso && (!pesoReal || pesoReal <= 0)) { incErr('Introduce el peso real recibido.'); return; }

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
      _incBobina.done = true;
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
    smFocus();
  });
})();
