import io
import json
import logging
import os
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

from extractor import extraer_albaran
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


@app.route("/")
def index():
    return render_template("index.html")



@app.route("/upload", methods=["POST"])
def upload():
    if "pdf" not in request.files:
        return jsonify({"error": "No se recibió ningún archivo"}), 400

    archivo = request.files["pdf"]
    nombre  = archivo.filename.lower()
    ext     = Path(nombre).suffix

    _ALLOWED = {".pdf", ".jpg", ".jpeg", ".png"}
    if ext not in _ALLOWED:
        return jsonify({"error": "Formato no admitido. Usa PDF, JPG o PNG."}), 400

    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        tmp_path = Path(tmp.name)

    if ext == ".pdf":
        archivo.save(str(tmp_path))
    else:
        # Imagen escaneada → convertir a PDF de una página con PyMuPDF
        import fitz as _fitz
        img_bytes = archivo.read()
        img_stream = io.BytesIO(img_bytes)
        img_doc = _fitz.open(stream=img_stream, filetype=ext.lstrip("."))
        pdf_bytes = img_doc.convert_to_pdf()
        img_doc.close()
        tmp_path.write_bytes(pdf_bytes)
        print(f"  [IMG→PDF] {nombre} ({len(img_bytes)//1024} KB) convertida a PDF")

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
            "file":        archivo.filename,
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
        }
        return jsonify(datos)

    except Exception as exc:
        dur = round(time.monotonic() - t0, 2)
        _mlog.info(json.dumps({
            "ts": datetime.now(timezone.utc).isoformat(),
            "file": archivo.filename,
            "duration_s": dur,
            "ok": False,
            "error": str(exc),
        }, ensure_ascii=False))
        _stats["total"]           += 1
        _stats["errores"]         += 1
        _stats["duracion_total_s"] = round(_stats["duracion_total_s"] + dur, 2)
        nombre = archivo.filename  # proveedor desconocido en error; agrupamos por fichero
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
    })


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
