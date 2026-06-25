"""
salida.py — Exportación de albaranes extraídos a JSON y CSV.
Usado por main.py (CLI batch).
"""
import csv
import json
from pathlib import Path

from modelos import AlbaranExtraido

_OUTPUT_DIR = Path("resultados")


def exportar(albaran: AlbaranExtraido) -> tuple[Path, Path]:
    """
    Guarda el albarán en:
      resultados/{num_albaran}/albaran_{num_albaran}.json
      resultados/{num_albaran}/bobinas_{num_albaran}.csv

    Devuelve (ruta_json, ruta_csv).
    """
    alb_id  = albaran.num_albaran
    dir_out = _OUTPUT_DIR / alb_id
    dir_out.mkdir(parents=True, exist_ok=True)

    # ── JSON ──────────────────────────────────────────────────────
    datos = {
        "proveedor":           albaran.proveedor,
        "num_albaran":         albaran.num_albaran,
        "fecha":               albaran.fecha,
        "num_bobinas":         albaran.num_bobinas,
        "longitud_total_m":    round(albaran.longitud_total_m, 1),
        "peso_bruto_total_kg": int(albaran.peso_bruto_total_kg),
        "ordenes": [
            {
                "orden_compra":     oc.orden_compra,
                "producto":         oc.producto,
                "gramaje_gm2":      oc.gramaje_gm2,
                "num_bobinas":      oc.num_bobinas,
                "longitud_total_m": round(oc.longitud_total_m, 1),
                "peso_total_kg":    int(oc.peso_total_kg),
                "bobinas": [
                    {
                        "num_bobina":    b.num_bobina,
                        "peso_bruto_kg": int(b.peso_bruto_kg) if b.peso_bruto_kg is not None else None,
                        "ancho_mm":      b.ancho_mm,
                        "longitud_m":    round(b.longitud_m, 1) if b.longitud_m is not None else None,
                        "diametro_mm":   b.diametro_mm,
                        "cb_proveedor":  b.cb_proveedor,
                        "codigo_cb":     None,
                    }
                    for b in oc.bobinas
                ],
            }
            for oc in albaran.ordenes
        ],
    }

    ruta_json = dir_out / f"albaran_{alb_id}.json"
    ruta_json.write_text(
        json.dumps(datos, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    # ── CSV ───────────────────────────────────────────────────────
    campos = [
        "proveedor", "num_albaran", "fecha", "orden_compra",
        "producto", "gramaje_gm2",
        "num_bobina", "peso_bruto_kg", "ancho_mm", "longitud_m",
        "diametro_mm", "cb_proveedor", "codigo_cb",
    ]
    ruta_csv = dir_out / f"bobinas_{alb_id}.csv"
    with ruta_csv.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=campos)
        writer.writeheader()
        for oc in albaran.ordenes:
            for b in oc.bobinas:
                writer.writerow({
                    "proveedor":    albaran.proveedor,
                    "num_albaran":  albaran.num_albaran,
                    "fecha":        albaran.fecha,
                    "orden_compra": oc.orden_compra,
                    "producto":     oc.producto     or "",
                    "gramaje_gm2":  oc.gramaje_gm2  or "",
                    "num_bobina":   b.num_bobina    or "",
                    "peso_bruto_kg": int(b.peso_bruto_kg) if b.peso_bruto_kg is not None else "",
                    "ancho_mm":     b.ancho_mm      or "",
                    "longitud_m":   round(b.longitud_m, 1) if b.longitud_m is not None else "",
                    "diametro_mm":  b.diametro_mm   or "",
                    "cb_proveedor": b.cb_proveedor  or "",
                    "codigo_cb":    "",
                })

    return ruta_json, ruta_csv
