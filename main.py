"""
main.py — Procesamiento CLI en batch.
Procesa todos los PDFs de albaranes_prueba/ y guarda resultados en resultados/.
Uso: python main.py
Para la interfaz web usar: python server.py
"""
import os
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI

from extractor import extraer_albaran
from salida import exportar

load_dotenv()

PDF_DIR = Path("albaranes_prueba")


def procesar(pdf_path: Path, client: OpenAI) -> None:
    sep = "-" * 70
    print(f"\n{sep}")
    print(f"  {pdf_path.name}")
    print(sep)

    albaran = extraer_albaran(client, pdf_path)

    print(f"  Proveedor:  {albaran.proveedor}")
    print(f"  Albaran:    {albaran.num_albaran}  ({albaran.fecha})")
    print(f"  Bobinas:    {albaran.num_bobinas}  |  "
          f"Longitud: {albaran.longitud_total_m:,.1f} m  |  "
          f"Peso: {albaran.peso_bruto_total_kg:,.0f} kg")

    for oc in albaran.ordenes:
        print(f"\n  OC: {oc.orden_compra}  "
              f"({oc.num_bobinas} bob. | {oc.longitud_total_m:,.1f} m | {oc.peso_total_kg:,.0f} kg)")
        print(f"  {'N Bobina':<20} {'Peso':>6}  {'Ancho':>6}  {'Long':>7}  {'Diam':>5}  CB proveedor")
        print(f"  {'-'*65}")
        for b in oc.bobinas:
            ancho = f"{b.ancho_mm}" if b.ancho_mm else "-"
            long_ = f"{b.longitud_m:.1f}" if b.longitud_m else "-"
            diam  = f"{b.diametro_mm}" if b.diametro_mm else "-"
            print(f"  {b.num_bobina:<20} {int(b.peso_bruto_kg):>6}  "
                  f"{ancho:>6}  {long_:>7}  {diam:>5}  {b.cb_proveedor or '-'}")

    ruta_json, ruta_csv = exportar(albaran)
    print(f"\n  JSON: {ruta_json}")
    print(f"  CSV:  {ruta_csv}")


def main() -> None:
    client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
    pdfs = sorted(PDF_DIR.glob("*.pdf"))
    if not pdfs:
        print(f"No hay PDFs en '{PDF_DIR}/'")
        return
    print(f"PDFs encontrados: {len(pdfs)}")
    for pdf in pdfs:
        try:
            procesar(pdf, client)
        except Exception as e:
            print(f"\nERROR en {pdf.name}: {e}")


if __name__ == "__main__":
    main()
