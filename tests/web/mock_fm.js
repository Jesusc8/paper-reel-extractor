// Se inyecta en el visor ANTES de sesion.js/app.js durante las pruebas de navegador
// (tests/test_sesion_navegador.py). Simula FileMaker y el backend: no llama a OpenAI ni a FM.
// La configuración de cada escenario la pone la página de pruebas en window.parent.__cfg.
(function () {
  const cfg = () => (window.parent && window.parent.__cfg) || {};

  // Cualquier error JS del visor hace fallar el escenario
  const anotar = msg => { try { window.parent.__errores.push(msg); } catch { /* sin página de pruebas */ } };
  window.addEventListener('error', e => anotar(e.message));
  window.addEventListener('unhandledrejection', e => anotar('promesa: ' + (e.reason?.message || e.reason)));

  // FileMaker: registra cada PerformScript para comprobar qué se envió y en qué orden
  window.__fm = [];
  window.FileMaker = {
    PerformScript(nombre, param) { window.__fm.push({ nombre, param }); },
  };

  // Dispositivo sin IndexedDB (Web Viewer antiguo, modo privado…)
  if (cfg().sinIndexedDB) {
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
  }

  const json = obj => new Response(JSON.stringify(obj), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
  const original = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('/upload')) {
      const c = cfg();
      c.subidas = (c.subidas || 0) + 1;
      return json(c.respuestaUpload());
    }
    if (u.startsWith('/fm/zones')) return json({ zones: [] });
    if (u.startsWith('/stats'))    return json(cfg().stats || {
      total: 0, ok: 0, advertencias: 0, errores: 0, por_proveedor: {}, duracion_media_s: null,
      version: 'test', layouts: { oc: 'L_OC', zonas: 'L_ZONAS', recepcion: 'L_REC' }, modo_pruebas: false,
    });
    if (u.startsWith('/fm/'))      return json({ error: 'FM no disponible en pruebas' });
    return original(url, opts);
  };
})();
