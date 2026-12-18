import base64
import io
import json
import logging
import os
import re
import sys
import tempfile

# Windows cp1252 → forzar UTF-8 en stdout/stderr para evitar UnicodeEncodeError
# con caracteres como →, —, ñ, etc. en mensajes de consola.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
import time
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from openai import OpenAI
from PIL import Image

from extractor import extraer_albaran, orientar_imagen
from fm_client import FMClient
from validators import (
    PROVEEDORES_PENDIENTES,
    validar_totales,
    sugerencias_norske,
    aviso_norske,
    aviso_bobina,
    aviso_doble_codigo,
)

# Soporte para ejecutable PyInstaller (frozen)
if getattr(sys, "frozen", False):
    _base_dir    = Path(sys.executable).parent
    _meipass     = Path(sys._MEIPASS)
    load_dotenv(_base_dir / ".env")
    app = Flask(
        __name__,
        template_folder=str(_meipass / "templates"),
        static_folder=str(_meipass / "static"),
    )
else:
    load_dotenv()
    app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 50 * 1024 * 1024  # 50 MB

# Metrics log — JSON-lines, one entry per /upload, rotates at 5 MB
_log_dir = (Path(sys.executable).parent if getattr(sys, "frozen", False) else Path()) / "logs"
_log_dir.mkdir(exist_ok=True)
_mlog = logging.getLogger("extracciones")
_mlog.setLevel(logging.INFO)
_mlog.addHandler(RotatingFileHandler(
    _log_dir / "extracciones.log", maxBytes=5_242_880, backupCount=3, encoding="utf-8",
))

client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])

# Contadores en memoria — se reinician con el servidor
_MAX_PAGINAS_ARCHIVOS = 10   # máx. archivos (hojas) que se unen en un solo albarán

_stats: dict = {
    "inicio":           datetime.now(timezone.utc).isoformat(),
    "total":            0,
    "ok":               0,   # extracción completa, totales cuadran
    "advertencias":     0,   # extracción ok pero totales no cuadran (bobinas incompletas, etc.)
    "errores":          0,   # excepción durante la extracción
    "por_proveedor":    {},  # {"Sappi": {"ok": 2, "adv": 0, "err": 0}, ...}
    "duracion_total_s": 0.0,
    "ultimo":           None,
}


# Copia para el contenedor Albaran_PDF: lado largo de un A4 a 200 DPI. Una foto del
# iPad (4032 px, 3–4 MB) queda en unos 300 KB y sigue legible.
_GUARDAR_DPI    = 200
_GUARDAR_MAX_PX = round(11.69 * _GUARDAR_DPI)   # 2338 px


def _imagen_para_guardar(data: bytes) -> bytes:
    """Reduce una foto (ya enderezada) a JPEG de ~200 DPI para guardarla en FM."""
    im = Image.open(io.BytesIO(data)).convert("RGB")
    im.thumbnail((_GUARDAR_MAX_PX, _GUARDAR_MAX_PX))
    buf = io.BytesIO()
    # dpi en el JPEG → la página del PDF sale de tamaño A4 en vez de 4032 pt
    im.save(buf, "JPEG", quality=80, dpi=(_GUARDAR_DPI, _GUARDAR_DPI))
    return buf.getvalue()


def _static_v() -> str:
    """mtime de los estáticos: va en ?v= para que el navegador/Web Viewer no use una copia vieja."""
    _static = Path(__file__).parent / "static"
    return str(int(max(
        (_static / f).stat().st_mtime for f in ("app.js", "app.css", "sesion.js", "admin.js")
    )))


# Versión de la aplicación: se cambia a mano al publicar (y se etiqueta en git: v1.2…).
# La pantalla la muestra discreta (esquina inferior izquierda); /stats la da junto al build.
APP_VERSION = "1.2"


def _modo_pruebas() -> bool:
    # Botones de prueba (⚡ y "Verificar todas"): ocultos salvo MODO_PRUEBAS=1
    return os.getenv("MODO_PRUEBAS", "0").strip() == "1"


def _version() -> str:
    """Build desplegado: version.txt lo escribe build.ps1 (hash de git + fecha). En desarrollo no existe."""
    # Solo dentro del .exe: el version.txt que build.ps1 deja en la raíz es del último build, no del código en marcha
    if not getattr(sys, "frozen", False):
        return f"dev ({_static_v()})"
    try:
        return (Path(sys._MEIPASS) / "version.txt").read_text(encoding="utf-8-sig").strip()   # utf-8-sig: PS 5.1 escribe BOM
    except OSError:
        return f"dev ({_static_v()})"


def _layouts() -> dict:
    """Nombres de los layouts FM en uso (mismos valores por defecto que las rutas /fm/*).
    Solo nombres: nunca servidor, usuario ni contraseña."""
    return {
        "oc":        os.environ.get("FM_LAYOUT_OC", "Lineas_Orden_Compra DEV"),
        "zonas":     os.environ.get("FM_LAYOUT_ZONAS", "Movimientos_Stock_Zonas_DEV"),
        "recepcion": os.environ.get("FM_LAYOUT_RECEPCION", "Respuesta_IA_json"),
    }


@app.route("/")
def index():
    return render_template("index.html", static_v=_static_v(), modo_pruebas=_modo_pruebas(),
                           app_version=APP_VERSION)



@app.route("/upload", methods=["POST"])
def upload():
    archivos = [a for a in request.files.getlist("pdf") if a and a.filename]
    if not archivos:
        return jsonify({"error": "No se recibió ningún archivo"}), 400
    if len(archivos) > _MAX_PAGINAS_ARCHIVOS:
        return jsonify({"error": f"Máximo {_MAX_PAGINAS_ARCHIVOS} archivos por albarán."}), 400

    _ALLOWED = {".pdf", ".jpg", ".jpeg", ".png"}
    if any(Path(a.filename.lower()).suffix not in _ALLOWED for a in archivos):
        return jsonify({"error": "Formato no admitido. Usa PDF, JPG o PNG."}), 400

    nombre_log = " + ".join(a.filename for a in archivos)

    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    # pdf_guardar: copia del albarán que la web pasa a FM para el contenedor Albaran_PDF
    # (sustituye a la foto). Las fotos van reducidas a 200 DPI; el PDF de análisis no se toca.
    ext0 = Path(archivos[0].filename.lower()).suffix
    if len(archivos) == 1 and ext0 == ".pdf":
        archivos[0].save(str(tmp_path))
        pdf_guardar = tmp_path.read_bytes()
    else:
        # Una o varias hojas (PDF/imagen) → un único PDF, en el orden recibido
        import fitz as _fitz
        merged  = _fitz.open()
        guardar = _fitz.open()
        for a in archivos:
            ext = Path(a.filename.lower()).suffix
            data = a.read()
            if ext == ".pdf":
                src = _fitz.open(stream=data, filetype="pdf")
                guardar.insert_pdf(src)
            else:
                # Imagen escaneada → PDF de una página. Antes se endereza: una foto
                # tumbada hace que GPT lea filas cruzadas (ver orientar_imagen)
                enderezada = orientar_imagen(client, data)
                tipo = ext.lstrip(".") if enderezada is data else "jpg"
                data = enderezada
                img_doc = _fitz.open(stream=io.BytesIO(data), filetype=tipo)
                src = _fitz.open(stream=img_doc.convert_to_pdf(), filetype="pdf")
                img_doc.close()
                print(f"  [IMG→PDF] {a.filename} ({len(data)//1024} KB) convertida a PDF")
                ligera = _fitz.open(stream=io.BytesIO(_imagen_para_guardar(data)), filetype="jpg")
                guardar.insert_pdf(_fitz.open(stream=ligera.convert_to_pdf(), filetype="pdf"))
                ligera.close()
            merged.insert_pdf(src)
            src.close()
        merged.save(str(tmp_path))
        merged.close()
        pdf_guardar = guardar.tobytes(garbage=3, deflate=True)
        guardar.close()
        if len(archivos) > 1:
            print(f"  [MERGE] {len(archivos)} archivos unidos: {nombre_log}")

    fm_lineas_raw = request.form.get("fm_lineas")
    fm_lineas = json.loads(fm_lineas_raw) if fm_lineas_raw else None

    t0 = time.monotonic()
    try:
        albaran = extraer_albaran(client, tmp_path, fm_lineas=fm_lineas)
        sugerencias = sugerencias_norske(albaran)

        prov_upper = albaran.proveedor.upper()
        aviso_prov = next(
            (msg for key, msg in PROVEEDORES_PENDIENTES.items() if key in prov_upper),
            None,
        )

        validacion   = validar_totales(albaran)
        tiene_advert = validacion is not None and not validacion.get("todo_ok", True)
        estado       = "advertencia" if tiene_advert else "ok"

        dur = round(time.monotonic() - t0, 2)
        _mlog.info(json.dumps({
            "ts":          datetime.now(timezone.utc).isoformat(),
            "file":        nombre_log,
            "proveedor":   albaran.proveedor,
            "num_albaran": albaran.num_albaran,
            "num_bobinas": albaran.num_bobinas,
            "peso_kg":     int(albaran.peso_bruto_total_kg),
            "duration_s":  dur,
            "estado":      estado,
            "validacion":  validacion,
        }, ensure_ascii=False))

        _stats["total"]           += 1
        _stats["duracion_total_s"] = round(_stats["duracion_total_s"] + dur, 2)
        _stats["ultimo"]           = albaran.proveedor
        if tiene_advert:
            _stats["advertencias"] += 1
        else:
            _stats["ok"]           += 1
        prov_cnt = _stats["por_proveedor"].setdefault(albaran.proveedor, {"ok": 0, "adv": 0, "err": 0})
        prov_cnt["adv" if tiene_advert else "ok"] += 1

        datos = {
            "proveedor":           albaran.proveedor,
            "num_albaran":         albaran.num_albaran,
            "fecha":               albaran.fecha,
            "num_bobinas":         albaran.num_bobinas,
            "longitud_total_m":    round(albaran.longitud_total_m, 1),
            "peso_bruto_total_kg": int(albaran.peso_bruto_total_kg),
            "duracion_s":          dur,
            "aviso_proveedor":     aviso_prov,
            "validacion_totales":  validacion,
            "ordenes": [
                {
                    "orden_compra":      oc.orden_compra,
                    "producto":          oc.producto,
                    "gramaje_gm2":       oc.gramaje_gm2,
                    "ancho_mm":          oc.ancho_mm,
                    "diametro_mm":       oc.diametro_mm,
                    "num_bobinas":       oc.num_bobinas,
                    "longitud_total_m":  round(oc.longitud_total_m, 1),
                    "peso_total_kg":     int(oc.peso_total_kg),
                    "subtotal_bobinas":  oc.subtotal_bobinas,
                    "subtotal_peso_kg":  int(oc.subtotal_peso_kg) if oc.subtotal_peso_kg else None,
                    "linea_incompleta":  (
                        oc.subtotal_bobinas is not None
                        and oc.num_bobinas < oc.subtotal_bobinas
                    ),
                    "bobinas": [
                        # Omitir campos null o redundantes con la línea para JSON limpio
                        {k: v for k, v in {
                            "num_bobina":    b.num_bobina,
                            "peso_bruto_kg": int(b.peso_bruto_kg) if b.peso_bruto_kg is not None else None,
                            # ancho/diam solo si difieren del nivel de línea (o si línea no los tiene)
                            "ancho_mm":      b.ancho_mm if b.ancho_mm != oc.ancho_mm else None,
                            "longitud_m":    round(b.longitud_m, 1) if b.longitud_m else None,
                            "diametro_mm":   b.diametro_mm if b.diametro_mm != oc.diametro_mm else None,
                            "cb_proveedor":  b.cb_proveedor,
                            "codigo_cb":     None,
                            "dudoso":        b.dudoso if b.dudoso else None,
                            "aviso":         aviso_bobina(b, albaran.proveedor)
                                             or aviso_doble_codigo(b, albaran.proveedor)
                                             or (aviso_norske(sugerencias[id(b)])
                                                 if id(b) in sugerencias else None),
                            "sugerencia":    None,
                        }.items() if v is not None}
                        for b in oc.bobinas
                    ],
                }
                for oc in albaran.ordenes
            ],
            # La web lo separa de los datos (no va a la sesión de localStorage) y lo pasa
            # al script FM guardar_albaran_pdf al guardar la recepción
            "pdf_guardar": {
                "nombre": "albaran_" + (re.sub(r"[^\w-]+", "_", albaran.num_albaran).strip("_") or "sin_numero") + ".pdf",
                "b64":    base64.b64encode(pdf_guardar).decode(),
            },
        }
        print(f"  [PDF] Copia para el contenedor: {len(pdf_guardar)//1024} KB")
        return jsonify(datos)

    except Exception as exc:
        dur = round(time.monotonic() - t0, 2)
        _mlog.info(json.dumps({
            "ts": datetime.now(timezone.utc).isoformat(),
            "file": nombre_log,
            "duration_s": dur,
            "ok": False,
            "error": str(exc),
        }, ensure_ascii=False))
        _stats["total"]           += 1
        _stats["errores"]         += 1
        _stats["duracion_total_s"] = round(_stats["duracion_total_s"] + dur, 2)
        nombre = nombre_log  # proveedor desconocido en error; agrupamos por fichero
        _stats["por_proveedor"].setdefault(nombre, {"ok": 0, "adv": 0, "err": 0})["err"] += 1
        return jsonify({"error": str(exc)}), 500

    finally:
        tmp_path.unlink(missing_ok=True)


@app.route("/stats")
def stats():
    total = _stats["total"]
    return jsonify({
        **_stats,
        "duracion_media_s": round(_stats["duracion_total_s"] / total, 2) if total else None,
        # Para el panel de administrador (static/admin.js)
        "app_version":  APP_VERSION,
        "version":      _version(),          # build: hash de git + fecha
        "layouts":      _layouts(),
        "modo_pruebas": _modo_pruebas(),
    })


@app.route("/fm/zones")
def fm_zones():
    """Devuelve zonas y filas (con su __ID_Movimiento_Zona) desde Movimientos_Stock_Zonas_DEV."""
    layout = os.environ.get("FM_LAYOUT_ZONAS", "Movimientos_Stock_Zonas_DEV")
    try:
        with FMClient() as fm:
            records = fm.get_all_records(layout)
        from collections import defaultdict
        # {zona: {fila: (localizacion, id)}}
        groups: dict[str, dict] = defaultdict(dict)
        for rec in records:
            fd   = rec.get("fieldData", {})
            zona = str(fd.get("Zona", "")).strip()
            fila = str(fd.get("Fila", "")).strip()
            loc  = str(fd.get("Localizacion", "")).strip()
            zid  = str(fd.get("__ID_Movimiento_Zona", "")).strip()
            if zona and fila:
                if fila not in groups[zona]:
                    groups[zona][fila] = (loc or f"{zona} - Fila {fila}", zid)
        result = [
            {
                "zona": z,
                "filas": [
                    {"fila": f, "localizacion": groups[z][f][0], "id": groups[z][f][1]}
                    for f in sorted(groups[z], key=lambda x: int(x) if x.isdigit() else x)
                ],
            }
            for z in sorted(groups)
        ]
        return jsonify({"zones": result})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.route("/fm/fields")
def fm_fields():
    layout = os.environ.get("FM_LAYOUT_OC", "Lineas_Orden_Compra DEV")
    try:
        with FMClient() as fm:
            meta = fm.layout_fields(layout)
            return jsonify({"fields": [f["name"] for f in meta]})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.route("/fm/update", methods=["POST"])
def fm_update():
    """
    Busca cada línea en Respuesta_IA_json por __Lineas_OrdenCompra_ID
    y actualiza json_Recepcion + _ID_RecepcionMaterial.
    Body: {
      "id_recepcion": "<_ID_RecepcionMaterial>",
      "lineas": [
        { "lineas_oc_id": "<__Lineas_OrdenCompra_ID>", "json_recepcion": "..." },
        ...
      ]
    }
    """
    body         = request.get_json(force=True) or {}
    lineas       = body.get("lineas", [])
    id_recepcion = body.get("id_recepcion") or ""
    layout       = os.environ.get("FM_LAYOUT_RECEPCION", "Respuesta_IA_json")

    updated, errors = [], []
    try:
        with FMClient() as fm:
            for linea in lineas:
                lineas_oc_id = str(linea.get("lineas_oc_id", ""))
                num_oc       = linea.get("num_oc")
                linea_oc     = linea.get("linea_oc")
                json_rec     = linea.get("json_recepcion", "")
                try:
                    # Buscar por _ID_RecepcionMaterial + Num_OC + Linea_OC
                    criteria = {}
                    if id_recepcion: criteria["_ID_RecepcionMaterial"] = id_recepcion
                    if num_oc is not None: criteria["Num_OC"]          = num_oc
                    if linea_oc is not None: criteria["Linea_OC"]      = linea_oc
                    records = fm.find_records(layout, criteria)
                    if not records:
                        desc = f"Recepción {id_recepcion} / OC {num_oc} / Línea {linea_oc}"
                        errors.append(f"{desc}: registro no encontrado en {layout}")
                        continue
                    record_id = str(records[0]["recordId"])
                    fm.update_record(layout, record_id, {"json_Recepcion": json_rec})
                    updated.append({"lineas_oc_id": lineas_oc_id, "record_id": record_id})
                except Exception as exc:
                    errors.append(f"OC {num_oc} / Línea {linea_oc}: {exc}")
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500

    return jsonify({
        "updated":      len(updated),
        "records":      updated,
        "errors":       errors,
        "id_recepcion": id_recepcion,
    })


@app.route("/fm/insert", methods=["POST"])
def fm_insert():
    body    = request.get_json(force=True)
    records = body.get("records", [])
    layout  = os.environ.get("FM_LAYOUT_OC", "Lineas_Orden_Compra DEV")
    inserted, errors = [], []
    try:
        with FMClient() as fm:
            for rec in records:
                try:
                    rid = fm.create_record(layout, rec)
                    inserted.append(rid)
                except Exception as exc:
                    errors.append(str(exc))
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500
    return jsonify({"inserted": len(inserted), "record_ids": inserted, "errors": errors})


if __name__ == "__main__":
    app.run(debug=True, port=5000)
