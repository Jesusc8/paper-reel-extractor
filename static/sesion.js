// ── Sesión por recepción ───────────────────────────────────────
// Guarda el albarán analizado (lastData) en localStorage y el PDF unido de las hojas en
// IndexedDB, los dos con la misma clave por recepción. El PDF va aparte porque pesa varios MB
// y localStorage no lo admite (~5 MB por origen para todo). Así "Recuperar" tras una
// interrupción devuelve también el PDF y el contenedor Albaran_PDF se rellena al guardar.
//
// Clave = contexto de la URL: albaran_scan_data:<id_recepcion>[:<id_articulo>]. Sin contexto
// FM (navegador suelto) se usa la clave genérica 'albaran_scan_data'.
//
// Todo falla en silencio (devuelve null/false): si IndexedDB no existe o está bloqueada, la
// web sigue funcionando como antes, solo que sin PDF al recuperar.
(function (global) {
  'use strict';

  const PREFIJO   = 'albaran_scan_data';
  const INDICE    = 'albaran_scan_index';   // { clave: ms del último guardado }
  const MAX       = 8;                      // sesiones (y PDFs) que se conservan
  const DB_NOMBRE = 'albaranes_jomagar';
  const DB_STORE  = 'pdf';
  const DB_TIMEOUT_MS = 4000;               // un Web Viewer puede dejar IndexedDB colgada

  // ── Claves y contexto ─────────────────────────────────────────
  function clave(recepId, articuloId) {
    if ((recepId == null || recepId === '') && !articuloId) return PREFIJO;
    return `${PREFIJO}:${recepId ?? ''}${articuloId ? ':' + articuloId : ''}`;
  }

  function ctx(recepId, articuloId) {
    return {
      id_recepcion: recepId == null || recepId === '' ? null : String(recepId),
      id_articulo:  articuloId ? String(articuloId) : null,
    };
  }

  // Devuelve un texto si el albarán (analizado con el contexto `guardado`) no es de la
  // recepción/artículo abiertos ahora; null si cuadra o si falta el dato en algún lado.
  function ctxConflicto(guardado, recepId, articuloId) {
    if (!guardado) return null;
    const act = ctx(recepId, articuloId);
    if (guardado.id_recepcion && act.id_recepcion && guardado.id_recepcion !== act.id_recepcion)
      return `recepción ${guardado.id_recepcion} (abierta ahora: ${act.id_recepcion})`;
    if (guardado.id_articulo && act.id_articulo && guardado.id_articulo !== act.id_articulo)
      return `artículo ${guardado.id_articulo} (abierto ahora: ${act.id_articulo})`;
    return null;
  }

  // ── localStorage ─────────────────────────────────────────────
  function _ls() { try { return global.localStorage; } catch { return null; } }

  function _leerIndice(ls) {
    try {
      const idx = JSON.parse(ls.getItem(INDICE) || '{}');
      return idx && typeof idx === 'object' && !Array.isArray(idx) ? idx : {};
    } catch { return {}; }
  }

  // Los nodos DOM (b._tdUbic…) no se serializan
  function _replacer(_k, v) {
    return typeof Node !== 'undefined' && v instanceof Node ? undefined : v;
  }

  function leer(key) {
    const ls = _ls();
    if (!ls) return null;
    try {
      const d = JSON.parse(ls.getItem(key));
      return d && d.proveedor ? d : null;
    } catch { return null; }
  }

  function fechaGuardado(key) {
    const ls = _ls();
    return ls ? (_leerIndice(ls)[key] ?? null) : null;
  }

  // Deja solo las `max` claves más recientes; borra las demás (y su PDF). Devuelve las borradas.
  function podar(keyActual, max = MAX) {
    const ls = _ls();
    if (!ls) return [];
    try {
      const idx = _leerIndice(ls);
      if (keyActual) idx[keyActual] = Date.now();
      const viejas = Object.entries(idx).sort((a, b) => b[1] - a[1]).slice(max).map(([k]) => k);
      viejas.forEach(k => { ls.removeItem(k); delete idx[k]; pdfBorrar(k); });
      ls.setItem(INDICE, JSON.stringify(idx));
      return viejas;
    } catch { return []; }
  }

  // Sesiones guardadas en este dispositivo, la más reciente primero:
  // [{clave, ts, proveedor, num_albaran, enviado}]. `excluir` = clave que no se lista (la abierta).
  function listar(excluir) {
    const ls = _ls();
    if (!ls) return [];
    return Object.entries(_leerIndice(ls))
      .filter(([k]) => k !== excluir)
      .sort((a, b) => b[1] - a[1])
      .map(([k, ts]) => {
        const d = leer(k);
        return d && { clave: k, ts, proveedor: d.proveedor, num_albaran: d.num_albaran ?? null,
                      enviado: !!d._enviado_fm };
      })
      .filter(Boolean);
  }

  function guardar(key, data) {
    const ls = _ls();
    if (!ls || !data) return false;
    try {
      ls.setItem(key, JSON.stringify(data, _replacer));
    } catch (e) {
      console.warn('[sesion] No se pudo guardar en localStorage:', e);
      return false;
    }
    podar(key);
    return true;
  }

  function borrar(key) {
    const ls = _ls();
    if (ls) {
      try {
        ls.removeItem(key);
        const idx = _leerIndice(ls);
        if (key in idx) { delete idx[key]; ls.setItem(INDICE, JSON.stringify(idx)); }
      } catch { /* nada que hacer */ }
    }
    return pdfBorrar(key);
  }

  // ── IndexedDB (PDF) ──────────────────────────────────────────
  let _dbPromesa = null;

  function _abrir() {
    if (_dbPromesa) return _dbPromesa;
    _dbPromesa = new Promise((res, rej) => {
      let idb;
      try { idb = global.indexedDB; } catch { idb = null; }
      if (!idb) { rej(new Error('IndexedDB no disponible')); return; }
      const req = idb.open(DB_NOMBRE, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
      req.onsuccess = () => {
        const db = req.result;
        // Otra pestaña (o las pruebas) quiere borrar/actualizar la base: soltarla
        db.onversionchange = () => { db.close(); _dbPromesa = null; };
        res(db);
      };
      req.onerror   = () => rej(req.error || new Error('IndexedDB: error al abrir'));
      req.onblocked = () => rej(new Error('IndexedDB bloqueada'));
    });
    _dbPromesa.catch(() => { _dbPromesa = null; });   // reintentar en la próxima llamada
    return _dbPromesa;
  }

  function _conTimeout(p) {
    let t;
    const limite = new Promise((_, rej) => {
      t = setTimeout(() => rej(new Error('IndexedDB: tiempo agotado')), DB_TIMEOUT_MS);
    });
    return Promise.race([p, limite]).finally(() => clearTimeout(t));
  }

  function _op(modo, fn) {
    return _conTimeout(_abrir().then(db => new Promise((res, rej) => {
      const tx  = db.transaction(DB_STORE, modo);
      const req = fn(tx.objectStore(DB_STORE));
      let valor;
      req.onsuccess = () => { valor = req.result; };
      tx.oncomplete = () => res(valor);
      tx.onerror = tx.onabort = () => rej(tx.error || new Error('IndexedDB: transacción abortada'));
    })));
  }

  async function pdfGuardar(key, pdf) {
    // Sin PDF nuevo hay que borrar el anterior: si no, se uniría a otro albarán
    if (!pdf || !pdf.b64) return pdfBorrar(key).then(() => false);
    try {
      await _op('readwrite', s => s.put({ nombre: pdf.nombre, b64: pdf.b64, ts: Date.now() }, key));
      return true;
    } catch (e) {
      console.warn('[sesion] No se pudo guardar el PDF:', e);
      return false;
    }
  }

  async function pdfCargar(key) {
    try {
      const v = await _op('readonly', s => s.get(key));
      return v && v.b64 ? { nombre: v.nombre, b64: v.b64 } : null;
    } catch (e) {
      console.warn('[sesion] No se pudo leer el PDF:', e);
      return null;
    }
  }

  async function pdfBorrar(key) {
    try { await _op('readwrite', s => s.delete(key)); return true; }
    catch { return false; }
  }

  // PDFs sin sesión en el índice (localStorage borrado a mano, poda fallida…)
  async function pdfLimpiarHuerfanos() {
    const ls = _ls();
    if (!ls) return [];
    try {
      const vivas = _leerIndice(ls);
      const claves = await _op('readonly', s => s.getAllKeys());
      const huerfanas = (claves || []).filter(k => !(k in vivas));
      await Promise.all(huerfanas.map(pdfBorrar));
      return huerfanas;
    } catch { return []; }
  }

  // ── Formato ──────────────────────────────────────────────────
  function fecha(valor) {
    if (valor == null) return '';
    const d = new Date(valor);
    if (isNaN(d)) return String(valor);
    return d.toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' });
  }

  global.Sesion = {
    PREFIJO, INDICE, MAX,
    clave, ctx, ctxConflicto,
    leer, guardar, borrar, podar, fechaGuardado, listar,
    pdfGuardar, pdfCargar, pdfBorrar, pdfLimpiarHuerfanos,
    fecha,
  };
})(window);
