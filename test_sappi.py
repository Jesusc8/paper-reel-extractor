"""
Test con sappi_15251.pdf. Ejecutar: python test_sappi.py
"""
import os
from pathlib import Path
from dotenv import load_dotenv
from openai import OpenAI

from extractor import extraer_albaran
from salida import exportar

load_dotenv()

PDF = Path("albaranes_prueba/sappi_15251.pdf")
client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])

print(f"Procesando: {PDF.name}\n")
albaran = extraer_albaran(client, PDF)

print(f"Proveedor:  {albaran.proveedor}")
print(f"Albaran:    {albaran.num_albaran}  ({albaran.fecha})")
print(f"Bobinas:    {albaran.num_bobinas}  |  "
      f"Longitud: {albaran.longitud_total_m:,.1f} m  |  "
      f"Peso: {albaran.peso_bruto_total_kg:,.0f} kg\n")

for oc in albaran.ordenes:
    print(f"OC: {oc.orden_compra}  "
          f"({oc.num_bobinas} bob. | {oc.longitud_total_m:,.1f} m | {oc.peso_total_kg:,.0f} kg)")
    print(f"{'N Bobina (Package No)':<22} {'Peso':>6}  CB proveedor (IFRA)")
    print("-" * 55)
    for b in oc.bobinas:
        print(f"{b.num_bobina:<22} {int(b.peso_bruto_kg):>6}  {b.cb_proveedor or '-'}")
    print()

ruta_json, ruta_csv = exportar(albaran)
print(f"JSON: {ruta_json}")
print(f"CSV:  {ruta_csv}")
