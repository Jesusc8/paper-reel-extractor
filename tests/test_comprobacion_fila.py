"""
Tests de _ExtractorState._bobina: el peso debe cuadrar con otro dato de su misma fila.

- HOLMEN: Gross Weight = Net Weight + 4 kg.
- STEINBEIS: los 4 últimos dígitos del Packaging no. = Gross(kg).
Se rechaza una vez para que GPT relea la fila; si repite la misma llamada, se acepta.
"""
from extractor import _ExtractorState


def _estado(proveedor: str) -> _ExtractorState:
    e = _ExtractorState()
    e.ejecutar("registrar_cabecera", {"proveedor": proveedor, "num_albaran": "13107804", "fecha": "2026-10-13"})
    e.ejecutar("iniciar_orden_compra", {"orden_compra": "18976"})
    return e


def _bobina(e, **args):
    return e.ejecutar("registrar_bobina", {"dudoso": False, **args})


class TestHolmenBrutoNeto:

    def test_fila_coherente_se_acepta(self):
        e = _estado("Holmen")
        assert _bobina(e, num_bobina="74115605", peso_bruto_kg=562, peso_neto_kg=558).startswith("OK")

    def test_peso_de_otra_fila_se_rechaza(self):
        # Caso real de la foto tumbada: 74115605 es 562/558 y GPT leyó 552 (neto de otra fila)
        e = _estado("Holmen")
        r = _bobina(e, num_bobina="74115605", peso_bruto_kg=552, peso_neto_kg=558)
        assert r.startswith("Error") and "4 kg" in r
        assert e._n == 0

    def test_repetir_la_misma_llamada_se_acepta(self):
        e = _estado("Holmen")
        _bobina(e, num_bobina="74115605", peso_bruto_kg=552, peso_neto_kg=558)
        assert _bobina(e, num_bobina="74115605", peso_bruto_kg=552, peso_neto_kg=558).startswith("OK")

    def test_sin_neto_no_se_comprueba(self):
        e = _estado("Holmen")
        assert _bobina(e, num_bobina="74115605", peso_bruto_kg=552).startswith("OK")

    def test_el_neto_no_se_guarda_en_la_bobina(self):
        e = _estado("Holmen")
        _bobina(e, num_bobina="74115605", peso_bruto_kg=562, peso_neto_kg=558)
        assert "peso_neto_kg" not in e._ordenes[0]["bobinas"][0]


class TestSteinbeisPesoEnNumero:

    def test_fila_coherente_se_acepta(self):
        e = _estado("Steinbeis Papier")
        assert _bobina(e, num_bobina="62613254031183", peso_bruto_kg=1183).startswith("OK")

    def test_peso_de_otra_fila_se_rechaza(self):
        e = _estado("Steinbeis Papier")
        r = _bobina(e, num_bobina="62613254031183", peso_bruto_kg=1179)
        assert r.startswith("Error") and "1183" in r

    def test_dudoso_no_se_comprueba(self):
        e = _estado("Steinbeis Papier")
        r = e.ejecutar("registrar_bobina", {"num_bobina": "62613254031183", "peso_bruto_kg": 1179, "dudoso": True})
        assert r.startswith("OK")
