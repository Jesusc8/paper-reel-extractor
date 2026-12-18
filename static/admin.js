// ── Panel de administrador ────────────────────────────────────
// Solo con modoAdmin (?admin=1 o MODO_PRUEBAS=1). Botón ⚙ abajo a la derecha que abre un
// panel lateral de SOLO LECTURA para diagnosticar: contexto que llegó de FM, por qué cada
// tarjeta se vinculó (o no) a una línea FM, el CB que se espera de cada bobina, el JSON que
// recibiría FM y el estado del servidor (/stats).
// No modifica lastData ni llama a FileMaker: ?admin=1 se puede escribir a mano en la URL,
// así que el panel no debe dar más poder que la pantalla normal.
// Se carga después de app.js y usa sus globales (lastData, fmLineas, esc, getExpectedCB…).
(function () {
  'use strict';
  if (!modoAdmin) return;

  const btn = document.createElement('button');
  btn.id = 'adm-btn';
  btn.type = 'button';
  btn.title = 'Panel de administrador';
  btn.setAttribute('aria-label', 'Panel de administrador');
  btn.textContent = '⚙';
  document.body.appendChild(btn);

  const panel = document.createElement('aside');
  panel.id = 'adm-panel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="adm-head">
      <strong>Administrador</strong>
      <span class="adm-sub">solo lectura</span>
      <button type="button" class="adm-ico" id="adm-refresh" title="Actualizar">↻</button>
      <button type="button" class="adm-ico" id="adm-close" title="Cerrar">✕</button>
    </div>
    <div class="adm-body" id="adm-body"></div>`;
  document.body.appendChild(panel);

  const body = panel.querySelector('#adm-body');

  btn.addEventListener('click', () => (panel.hidden ? abrir() : cerrar()));
  panel.querySelector('#adm-close').addEventListener('click', cerrar);
  panel.querySelector('#adm-refresh').addEventListener('click', render);
  body.addEventListener('click', e => {
    const b = e.target.closest('[data-adm]');
    if (b) acciones[b.dataset.adm]?.(b);
  });

  function abrir()  { panel.hidden = false; btn.classList.add('adm-on'); render(); }
  function cerrar() { panel.hidden = true;  btn.classList.remove('adm-on'); }

  // ── Utilidades ──────────────────────────────────────────────
  const v = x => (x == null || x === '') ? '<span class="adm-nul">—</span>' : esc(String(x));
  const marca = r => ({ ok: '<span class="adm-ok">✓</span>', ko: '<span class="adm-ko">✕</span>' }[r]
    ?? '<span class="adm-nul">—</span>');
  const seccion = (titulo, html, id = '') =>
    `<section class="adm-sec"${id ? ` id="${id}"` : ''}><h3>${titulo}</h3>${html}</section>`;
  const fila = (k, val) => `<tr><th>${k}</th><td>${val}</td></tr>`;

  function render() {
    body.innerHTML =
      seccion('Servidor', '<p class="adm-nul">Cargando /stats…</p>', 'adm-servidor') +
      seccionContexto() +
      seccionVinculo() +
      seccionCB() +
      seccionJSON();
    cargarStats();
  }

  // ── Servidor (/stats) ───────────────────────────────────────
  async function cargarStats() {
    const cont = body.querySelector('#adm-servidor');
    if (!cont) return;
    let s;
    try {
      const r = await fetch('/stats', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      s = await r.json();
    } catch (err) {
      cont.innerHTML = '<h3>Servidor</h3>' +
        `<p class="adm-ko">No se pudo leer /stats: ${esc(err.message)}</p>`;
      return;
    }
    const lay = s.layouts || {};
    const conDev = Object.entries(lay).filter(([, n]) => /dev/i.test(n || ''));
    const alerta = (conDev.length && !s.modo_pruebas)
      ? `<div class="adm-alerta" id="adm-alerta-dev">⚠ Layouts DEV sin MODO_PRUEBAS:
           ${conDev.map(([k, n]) => `${esc(k)} = <code>${esc(n)}</code>`).join(', ')}.
           Si esto es producción, revisa FM_LAYOUT_* en el .env del servidor.</div>`
      : '';
    const prov = Object.entries(s.por_proveedor || {})
      .sort((a, z) => (z[1].ok + z[1].adv + z[1].err) - (a[1].ok + a[1].adv + a[1].err));
    const tablaProv = prov.length
      ? `<table class="adm-tab"><thead><tr><th>Proveedor</th><th>OK</th><th>Aviso</th><th>Error</th></tr></thead>
         <tbody>${prov.map(([n, c]) => `<tr><td>${esc(n)}</td><td>${c.ok}</td><td>${c.adv}</td>
           <td${c.err ? ' class="adm-ko"' : ''}>${c.err}</td></tr>`).join('')}</tbody></table>`
      : '<p class="adm-nul">Sin extracciones desde el arranque.</p>';
    cont.innerHTML = '<h3>Servidor</h3>' + alerta + `
      <table class="adm-kv">
        ${fila('Versión', esc(s.app_version ?? '—'))}
        ${fila('Build', `<code id="adm-version">${v(s.version)}</code>`)}
        ${fila('Arranque', v(s.inicio ? Sesion.fecha(s.inicio) : null))}
        ${fila('Extracciones', `${s.total} · ${s.ok} OK · ${s.advertencias} aviso · ${s.errores} error`)}
        ${fila('Duración media', s.duracion_media_s != null ? `${fmt(s.duracion_media_s, 1)} s` : v(null))}
        ${fila('Último proveedor', v(s.ultimo))}
        ${fila('Layout OC', `<code>${v(lay.oc)}</code>`)}
        ${fila('Layout zonas', `<code>${v(lay.zonas)}</code>`)}
        ${fila('Layout recepción', `<code>${v(lay.recepcion)}</code>`)}
        ${fila('MODO_PRUEBAS', s.modo_pruebas ? 'sí' : 'no')}
      </table>
      <p class="adm-nota">Contadores en memoria: se reinician con el servicio.</p>
      ${tablaProv}`;
  }

  // ── Contexto FM ─────────────────────────────────────────────
  function seccionContexto() {
    const modo = fmArticuloId ? 'Cliente (artículo)' : fmLineas ? 'OC' : 'Sin FM (inserción clásica)';
    const conflicto = lastData ? _ctxConflicto(lastData) : null;
    const lineas = fmLineas ? Object.entries(fmLineas) : [];
    const tabla = lineas.length
      ? `<table class="adm-tab"><thead><tr><th>Id</th><th>OC</th><th>Lín.</th><th>Gr</th><th>An</th><th>Marca / Desc.</th></tr></thead>
         <tbody>${lineas.map(([id, l]) => `<tr><td><code>${esc(id)}</code></td><td>${v(l.OC)}</td>
           <td>${v(l.Linea)}</td><td>${v(l.Gr)}</td><td>${v(l.An)}</td><td>${v(l.Marca ?? l.Desc)}</td></tr>`).join('')}
         </tbody></table>`
      : '<p class="adm-nul">FM no ha enviado líneas.</p>';
    return seccion('Contexto FM', `
      <table class="adm-kv" id="adm-ctx">
        ${fila('Modo', esc(modo))}
        ${fila('id_recepcion', `<code>${v(fmRecepId)}</code>`)}
        ${fila('id_articulo', `<code>${v(fmArticuloId)}</code>`)}
        ${fila('FileMaker', typeof FileMaker !== 'undefined'
          ? `sí${_esFMWindows() ? ' (Windows)' : ''}` : '<span class="adm-ko">no</span> (navegador)')}
        ${fila('Clave de sesión', `<code>${esc(sessionKey())}</code>`)}
        ${fila('Albarán abierto', lastData ? `${esc(lastData.proveedor ?? '')} · ${esc(lastData.num_albaran ?? '')}` : v(null))}
        ${conflicto ? fila('Conflicto', `<span class="adm-ko">analizado para la ${esc(conflicto)}</span>`) : ''}
        ${lastData?._enviado_fm ? fila('Enviado a FM', esc(Sesion.fecha(lastData._enviado_fm))) : ''}
      </table>
      ${tabla}`);
  }

  // ── Vínculo tarjeta ↔ línea FM ──────────────────────────────
  function seccionVinculo() {
    if (!lastData) return seccion('Vínculo tarjetas ↔ líneas FM', '<p class="adm-nul">Sin albarán analizado.</p>');
    const lineas = fmLineas ? Object.entries(fmLineas) : [];
    if (!lineas.length) return seccion('Vínculo tarjetas ↔ líneas FM', '<p class="adm-nul">Sin líneas FM con las que comparar.</p>');
    const filas = lastData.ordenes.map((oc, i) => {
      const elegida = oc._lineaFM_id != null ? String(oc._lineaFM_id) : null;
      const manual = oc._lineaFM_manual !== undefined;
      const celdas = lineas.map(([id, spec]) => {
        const r = _puntuarLineaFM(oc, spec);
        const cls = String(id) === elegida ? ' class="adm-elegida"' : '';
        return `<td${cls}><span class="adm-score">${r.score < 0 ? '✕' : r.score}</span>
          <span class="adm-det">Gr ${marca(r.gr)} An ${marca(r.an)} M ${marca(r.marca)}</span></td>`;
      }).join('');
      const resultado = elegida
        ? `<code>${esc(elegida)}</code>${manual ? ' <span class="adm-tag">manual</span>' : ''}`
        : `<span class="adm-ko">sin vincular</span>${manual ? ' <span class="adm-tag">manual</span>' : ''}`;
      return `<tr><th>${i + 1}. ${v(oc.producto)}<br><span class="adm-nota">${v(oc.gramaje_gm2)} g · ${v(oc.ancho_mm)} mm</span></th>
        ${celdas}<td>${resultado}</td></tr>`;
    }).join('');
    return seccion('Vínculo tarjetas ↔ líneas FM', `
      <p class="adm-nota">Nota = discriminantes que coinciden (✕ = incompatible). Gana la nota más alta; empate → sin vincular.
        No se usa el nº de OC.</p>
      <div class="adm-scroll"><table class="adm-tab" id="adm-vinculo">
        <thead><tr><th>Tarjeta</th>${lineas.map(([id, l]) =>
          `<th><code>${esc(id)}</code><br><span class="adm-nota">${v(l.Gr)} g · ${v(l.An)}</span></th>`).join('')}<th>Vínculo</th></tr></thead>
        <tbody>${filas}</tbody></table></div>`);
  }

  // ── CB esperado por bobina ──────────────────────────────────
  function seccionCB() {
    if (!lastData) return seccion('CB esperado', '<p class="adm-nul">Sin albarán analizado.</p>');
    let sinFormula = 0;
    const bloques = lastData.ordenes.map((oc, i) => {
      const bobs = oc.bobinas.filter(b => !b._placeholder);
      const filas = bobs.map(b => {
        const cb = getExpectedCB(b, lastData.proveedor);
        if (!cb) sinFormula++;
        const esperado = cb
          ? `<code>${esc(cb.prefix)}${'·'.repeat(Math.max(0, cb.totalDigits - cb.prefix.length))}</code>
             <span class="adm-nota">${cb.totalDigits} díg.${cb.exact ? '' : ' · internos sin validar'}</span>`
          : '<span class="adm-ko">sin fórmula</span>';
        return `<tr><td>${v(b.num_bobina)}</td><td>${b.peso_bruto_kg != null ? fmt(b.peso_bruto_kg) : v(null)}</td>
          <td>${esperado}</td><td>${b.codigo_cb ? `<code>${esc(b.codigo_cb)}</code>` : v(null)}</td></tr>`;
      }).join('');
      return `<details${lastData.ordenes.length === 1 ? ' open' : ''}>
        <summary>${i + 1}. ${v(oc.orden_compra)} · ${bobs.length} bob.</summary>
        <div class="adm-scroll"><table class="adm-tab"><thead><tr><th>Nº bobina</th><th>kg</th><th>CB esperado</th><th>Escaneado</th></tr></thead>
        <tbody>${filas}</tbody></table></div></details>`;
    }).join('');
    const aviso = sinFormula
      ? `<p class="adm-ko" id="adm-sin-formula">${sinFormula} bobina${sinFormula !== 1 ? 's' : ''} sin fórmula de CB: el escaneo no podrá validarlas.</p>`
      : '';
    return seccion(`CB esperado · ${esc(lastData.proveedor ?? '')}`, aviso + bloques);
  }

  // ── JSON ────────────────────────────────────────────────────
  function seccionJSON() {
    if (!lastData) return seccion('JSON', '<p class="adm-nul">Sin albarán analizado.</p>');
    return seccion('JSON', `
      <div class="adm-btns">
        <button type="button" class="btn btn-outline" data-adm="jsonAlbaran">Albarán completo</button>
        <button type="button" class="btn btn-outline" data-adm="jsonFM" id="adm-json-fm">Lo que recibiría FM</button>
      </div>
      <p class="adm-nota">Solo se muestra: no se envía nada a FileMaker.</p>`);
  }

  // JSON que recibiría el script FM al pulsar "Guardar" (mismo montaje que _doGuardarRecepcion)
  async function paramFM() {
    const lineasFM = _lineasFMGuardables();
    if (!lineasFM.length) return null;
    if (!_smZonesData) await smFetchZones();   // id_zona de cada ubicación, igual que al guardar
    return _montarParamGuardado(lastData, lineasFM);
  }

  const acciones = {
    jsonAlbaran() { if (lastData) openModal(lastData, 'Albarán completo'); },
    async jsonFM() {
      if (!lastData) return;
      const p = await paramFM();
      if (!p) { openModal({ aviso: 'Sin contexto FM: el guardado iría por /fm/insert (un registro por bobina).' }, 'Sin FM'); return; }
      openModal({ script: p.script, parametro: p.param }, p.script);
    },
  };

  // Para las pruebas de navegador (tests/web/harness.html)
  window.__admin = { abrir, cerrar, render, paramFM };
})();
