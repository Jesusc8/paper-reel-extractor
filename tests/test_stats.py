"""
/stats para el panel de administrador (static/admin.js): versión, nombres de layouts y
MODO_PRUEBAS, sin filtrar credenciales.

Importa app.py con variables de entorno de prueba puestas ANTES: load_dotenv no pisa las
que ya existen, así que la respuesta se comprueba contra valores conocidos y falsos.
No llama a OpenAI ni a FileMaker.
"""
import importlib
import sys

import pytest

SECRETOS = {
    "OPENAI_API_KEY": "sk-prueba-no-debe-salir",
    "FM_SERVER":      "https://servidor-prueba.invalid",
    "FM_USER":        "usuario-prueba",
    "FM_PASSWORD":    "contrasena-prueba",
}


@pytest.fixture
def cliente(monkeypatch):
    for k, v in SECRETOS.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("FM_LAYOUT_OC", "Lineas_Orden_Compra")
    monkeypatch.setenv("FM_LAYOUT_ZONAS", "Movimientos_Stock_Zonas_DEV")
    monkeypatch.delenv("FM_LAYOUT_RECEPCION", raising=False)
    monkeypatch.setenv("MODO_PRUEBAS", "0")
    sys.modules.pop("app", None)
    app = importlib.import_module("app")
    yield app.app.test_client()
    sys.modules.pop("app", None)


def test_stats_trae_version_layouts_y_modo(cliente):
    d = cliente.get("/stats").get_json()
    assert d["app_version"] == importlib.import_module("app").APP_VERSION
    assert d["version"].startswith("dev")          # sin version.txt (no es un build)
    assert d["layouts"] == {
        "oc":        "Lineas_Orden_Compra",
        "zonas":     "Movimientos_Stock_Zonas_DEV",
        "recepcion": "Respuesta_IA_json",          # valor por defecto
    }
    assert d["modo_pruebas"] is False
    assert {"total", "ok", "errores", "por_proveedor"} <= d.keys()


def test_stats_no_filtra_credenciales(cliente):
    texto = cliente.get("/stats").get_data(as_text=True)
    for valor in SECRETOS.values():
        assert valor not in texto


def test_index_carga_admin_js(cliente):
    html = cliente.get("/").get_data(as_text=True)
    assert html.index("app.js") < html.index("admin.js")   # admin.js usa globales de app.js
