"""
Pruebas en navegador real de la sesión por recepción (static/sesion.js + app.js).

Levanta un Flask mínimo con la plantilla y los estáticos del proyecto (no importa app.py:
no lee .env ni toca FileMaker ni OpenAI), inyecta tests/web/mock_fm.js en el visor y abre
tests/web/harness.html en Edge/Chrome headless. La página ejecuta los escenarios con
localStorage e IndexedDB de verdad y devuelve el resultado por POST /__resultado__.

Se salta si no hay Edge ni Chrome instalados.
Para depurar un escenario a mano: abrir /__test__/harness.html?solo=<nombre> con el
servidor levantado (ver _servidor) en un navegador normal.
"""
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

import pytest
from flask import Flask, jsonify, make_response, render_template, request, send_from_directory
from werkzeug.serving import make_server

ROOT = Path(__file__).resolve().parent.parent
WEB  = Path(__file__).resolve().parent / "web"

ESCENARIOS = [
    "clave_por_recepcion",
    "otra_recepcion_no_ofrece_recuperar",
    "dos_recepciones_conviven",
    "pdf_se_recupera_y_va_antes_que_los_datos",
    "pdf_grande_se_recupera_integro",
    "escaneo_recuperado_llega_a_fm",
    "marca_enviado_y_reenvio_en_dos_pasos",
    "descartar_borra_datos_y_pdf",
    "analizar_con_sesion_pendiente_analiza_a_la_primera",
    "aviso_si_el_papel_no_coincide_con_la_url",
    "sin_aviso_si_los_datos_cuadran",
    "ancho_en_cm_de_fm_cuadra_con_mm_del_albaran",
    "sesion_de_otra_recepcion_se_avisa_y_no_se_recupera",
    "aviso_en_modo_oc_si_ninguna_linea_cuadra",
    "empezar_de_nuevo_no_borra_la_sesion_guardada",
    "empezar_de_nuevo_con_albaran_abierto_si_borra",
    "reset_por_url_borra",
    "reset_de_fm_en_caliente_borra",
    "scan_de_fm_no_abre_sesion_sin_recuperar",
    "cambio_de_recepcion_sin_recargar_no_mezcla",
    "analizar_sin_pdf_no_reutiliza_el_anterior",
    "sin_indexeddb_recupera_datos_sin_pdf",
    "poda_conserva_las_8_mas_recientes",
    "pdf_huerfano_se_limpia",
    "navegador_sin_fm_usa_clave_generica",
    "sesion_antigua_sin_contexto_no_se_ofrece",
    "modo_oc_clave_desde_lineas",
    "garda_solo_admite_14_digitos",
    "otros_escaneos_pendientes_se_listan",
    "admin_oculto_sin_flag",
    "admin_vinculo_explica_ko",
    "admin_json_fm_igual_guardado",
    "admin_no_modifica_lastData",
    "admin_alerta_layout_dev",
]

_NAVEGADORES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
]


def _navegador():
    for ruta in _NAVEGADORES:
        if Path(ruta).exists():
            return ruta
    for nombre in ("msedge", "chrome", "chromium", "google-chrome"):
        if ruta := shutil.which(nombre):
            return ruta
    return None


def _servidor(recibido, evento):
    app = Flask("prueba_sesion", template_folder=str(ROOT / "templates"),
                static_folder=str(ROOT / "static"))

    @app.route("/")
    def index():
        html = render_template("index.html", static_v="test", modo_pruebas=False, app_version="test")
        marca = '<script src="/static/sesion.js'
        assert marca in html, "index.html debe cargar sesion.js antes que app.js"
        return html.replace(marca, '<script src="/__test__/mock_fm.js"></script>\n' + marca, 1)

    @app.route("/__test__/<path:nombre>")
    def ficheros_prueba(nombre):
        resp = make_response(send_from_directory(WEB, nombre))
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.post("/__resultado__")
    def resultado():
        recibido.update(request.get_json())
        evento.set()
        return jsonify(ok=True)

    return make_server("127.0.0.1", 0, app, threaded=True)


@pytest.fixture(scope="module")
def resultados():
    exe = _navegador()
    if not exe:
        pytest.skip("No hay Edge ni Chrome para las pruebas de navegador")

    recibido, evento = {}, threading.Event()
    srv = _servidor(recibido, evento)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    perfil = tempfile.mkdtemp(prefix="sesion_navegador_")   # perfil limpio y aislado
    proc = subprocess.Popen(
        [exe, "--headless=new", f"--user-data-dir={perfil}", "--no-first-run",
         "--no-default-browser-check", "--disable-extensions", "--disable-gpu",
         "--window-size=1300,900",
         f"http://127.0.0.1:{srv.server_port}/__test__/harness.html"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        if not evento.wait(240):
            pytest.fail("El navegador no devolvió resultados en 240 s")
    finally:
        proc.kill()
        proc.wait(timeout=15)
        srv.shutdown()
        shutil.rmtree(perfil, ignore_errors=True)
    return recibido.get("escenarios", {})


@pytest.mark.parametrize("nombre", ESCENARIOS)
def test_escenario(resultados, nombre):
    r = resultados.get(nombre)
    assert r is not None, f"El escenario {nombre} no se ejecutó"
    assert r["ok"], r.get("error")


def test_lista_de_escenarios_completa(resultados):
    """Un escenario nuevo en harness.html debe añadirse también a ESCENARIOS."""
    assert sorted(resultados) == sorted(ESCENARIOS)
