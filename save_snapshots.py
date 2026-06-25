"""
save_snapshots.py — Genera snapshots de prueba por proveedor/PDF.

Para cada PDF en albaranes_prueba/, llama a la API de OpenAI una vez,
guarda la respuesta cruda de GPT (raw_gpt.json) y el resultado procesado
(expected.json) en tests/snapshots/{slug}/.

Uso:
    python save_snapshots.py              # Solo procesa PDFs sin snapshot
    python save_snapshots.py --update     # Sobreescribe snapshots existentes
    python save_snapshots.py sappi        # Solo PDFs cuyo nombre contiene 'sappi'

Los tests en tests/test_snapshots.py usan estos ficheros para verificar las
correcciones por proveedor sin llamar a la API de OpenAI.
"""
import argparse
import json
import os
import sys
from pathlib import Path

from dotenv import load_dotenv
from openai import OpenAI

from extractor import extraer_albaran

load_dotenv()

PDF_DIR      = Path("albaranes_prueba")
SNAPSHOT_DIR = Path("tests/snapshots")


def _slug(pdf_path: Path) -> str:
    return pdf_path.stem.lower().replace(" ", "_").replace("-", "_")


def procesar_pdf(client: OpenAI, pdf_path: Path, snap_dir: Path, update: bool) -> bool:
    raw_path      = snap_dir / "raw_gpt.json"
    expected_path = snap_dir / "expected.json"

    if snap_dir.exists() and not update:
        print(f"  SKIP  {pdf_path.name}  (ya existe, usa --update para regenerar)")
        return False

    print(f"  PROC  {pdf_path.name} ...", end=" ", flush=True)
    snap_dir.mkdir(parents=True, exist_ok=True)

    albaran = extraer_albaran(client, pdf_path, _save_raw_to=raw_path)

    expected = albaran.model_dump()
    expected_path.write_text(json.dumps(expected, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"OK  [{albaran.proveedor} · {albaran.num_bobinas} bob.]")
    return True


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("filtro", nargs="?", default="", help="Subcadena para filtrar PDFs por nombre")
    parser.add_argument("--update", action="store_true", help="Sobreescribe snapshots existentes")
    args = parser.parse_args()

    client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])
    pdfs   = sorted(PDF_DIR.glob("*.pdf"))

    if args.filtro:
        pdfs = [p for p in pdfs if args.filtro.lower() in p.name.lower()]

    if not pdfs:
        print(f"No se encontraron PDFs en '{PDF_DIR}/' (filtro: '{args.filtro}')")
        sys.exit(1)

    print(f"PDFs a procesar: {len(pdfs)}  |  update={args.update}\n")
    ok = skipped = errores = 0

    for pdf in pdfs:
        snap_dir = SNAPSHOT_DIR / _slug(pdf)
        try:
            procesado = procesar_pdf(client, pdf, snap_dir, args.update)
            if procesado:
                ok += 1
            else:
                skipped += 1
        except Exception as exc:
            print(f"  ERROR {pdf.name}: {exc}")
            errores += 1

    print(f"\nResumen: {ok} guardados · {skipped} omitidos · {errores} errores")
    if errores:
        sys.exit(1)


if __name__ == "__main__":
    main()
