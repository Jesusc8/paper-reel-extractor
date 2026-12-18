"""
Tests de regresión por proveedor basados en snapshots.

Cómo funciona:
  1. `python save_snapshots.py` genera tests/snapshots/{slug}/raw_gpt.json + expected.json
  2. Este fichero carga cada raw_gpt.json, aplica _procesar_respuesta() (sin llamar a la API)
     y compara el resultado contra expected.json.

Si no hay snapshots guardados, los tests se marcan como SKIP (no fallan).
Para regenerar un snapshot concreto: python save_snapshots.py sappi --update
"""
import json
from pathlib import Path

import pytest

from extractor import _aplicar_correcciones, _ExtractorState, _procesar_respuesta

SNAPSHOT_DIR = Path(__file__).parent / "snapshots"


def _reproducir(raw: str):
    """Reconstruye el albarán desde raw_gpt.json sin llamar a la API.

    Modo tool calling (activo): raw es el log [{fn, args, result}]; se reproducen las
    llamadas contra un _ExtractorState nuevo y se aplican las correcciones por proveedor.
    Modo JSON legacy: raw es el JSON del albarán.
    """
    datos = json.loads(raw)
    if isinstance(datos, list):
        estado = _ExtractorState()
        for llamada in datos:
            estado.ejecutar(llamada["fn"], llamada["args"])
        return _aplicar_correcciones(estado.to_albaran())
    return _procesar_respuesta(raw)


def _snapshots() -> list[tuple[str, Path]]:
    if not SNAPSHOT_DIR.exists():
        return []
    return [
        (d.name, d)
        for d in sorted(SNAPSHOT_DIR.iterdir())
        if d.is_dir() and (d / "raw_gpt.json").exists() and (d / "expected.json").exists()
    ]


@pytest.mark.parametrize("slug,snap_dir", _snapshots())
def test_snapshot(slug: str, snap_dir: Path) -> None:
    raw      = (snap_dir / "raw_gpt.json").read_text(encoding="utf-8")
    expected = json.loads((snap_dir / "expected.json").read_text(encoding="utf-8"))

    albaran = _reproducir(raw)
    actual  = albaran.model_dump()

    # num_bobinas / peso son @property en Pydantic → no están en model_dump().
    # Los calculamos desde ordenes (que sí se serializa) para comparar igual en ambos lados.
    def _num_bob(data: dict) -> int:
        return sum(len(oc["bobinas"]) for oc in data["ordenes"])

    def _peso_total(data: dict) -> int:
        return int(sum(
            b["peso_bruto_kg"] or 0
            for oc in data["ordenes"]
            for b in oc["bobinas"]
        ))

    assert actual["proveedor"]   == expected["proveedor"],   "proveedor cambió"
    assert actual["num_albaran"] == expected["num_albaran"], "num_albaran cambió"
    assert _num_bob(actual)      == _num_bob(expected),      \
        f"num_bobinas: {_num_bob(actual)} != {_num_bob(expected)}"
    assert _peso_total(actual)   == _peso_total(expected),   \
        f"peso_total_kg: {_peso_total(actual)} != {_peso_total(expected)}"

    # Verifica que los num_bobina de cada OC coincidan en orden
    for i, (oc_act, oc_exp) in enumerate(zip(actual["ordenes"], expected["ordenes"])):
        assert oc_act["orden_compra"] == oc_exp["orden_compra"], \
            f"OC[{i}].orden_compra cambió"
        nums_act = [b["num_bobina"] for b in oc_act["bobinas"]]
        nums_exp = [b["num_bobina"] for b in oc_exp["bobinas"]]
        assert nums_act == nums_exp, \
            f"OC[{i}] num_bobina(s) cambiaron:\n  actual:   {nums_act}\n  expected: {nums_exp}"


def test_hay_snapshots_o_skip() -> None:
    """Falla si el directorio de snapshots existe pero está vacío."""
    if not SNAPSHOT_DIR.exists():
        pytest.skip("Directorio tests/snapshots/ no existe — ejecuta save_snapshots.py primero")
    snaps = _snapshots()
    if not snaps:
        pytest.fail(
            "tests/snapshots/ existe pero no contiene ningún snapshot válido. "
            "Ejecuta: python save_snapshots.py"
        )
