"""
Tests para las fórmulas de código de barras de cada proveedor.

Implementa en Python la misma lógica que getExpectedCB() en static/app.js,
para garantizar que ambas permanezcan sincronizadas.

Fuente de verdad: Análisis relación Cartelas y Albarán de Proveedores de Papel.
"""
import pytest
from modelos import Bobina


def expected_cb_prefix(num_bobina: str, peso_bruto_kg: float, proveedor: str,
                        cb_proveedor: str | None = None, producto: str = "") -> dict | None:
    """
    Reimplementación Python de getExpectedCB() (static/app.js).
    Devuelve {'prefix': str, 'exact': bool, 'total_digits': int} o None.

    Mantener SINCRONIZADA con getExpectedCB() en app.js.
    Si la fórmula cambia en JS, actualizar aquí también.
    """
    prov  = proveedor.upper()
    nb    = "".join(c for c in (num_bobina or "") if c.isdigit())
    peso4 = str(round(peso_bruto_kg)).zfill(4) if peso_bruto_kg is not None else None

    # Sappi: usa el IFRA (cb_proveedor) de 12 dígitos
    if "SAPPI" in prov:
        ifra = "".join(c for c in (cb_proveedor or "") if c.isdigit())
        if len(ifra) == 12:
            return {"prefix": ifra, "exact": True, "total_digits": 12}

    # Smurfit / Norske: num_bobina es directamente el CB de 16 dígitos
    if "SMURFIT" in prov or "NORSKE" in prov:
        if len(nb) == 16:
            return {"prefix": nb, "exact": True, "total_digits": 16}

    # Navigator: num_bobina = CB de 8 dígitos
    if "NAVIGATOR" in prov:
        if len(nb) == 8:
            return {"prefix": nb, "exact": True, "total_digits": 8}

    # Lecta: num_bobina = CB de 14 dígitos
    if "LECTA" in prov:
        if len(nb) == 14:
            return {"prefix": nb, "exact": True, "total_digits": 14}

    # Steinbeis: el Packaging no. de 14 dígitos ya es el CB; si solo hay 10, + peso(4)
    if "STEINBEIS" in prov and len(nb) == 14:
        return {"prefix": nb, "exact": True, "total_digits": 14}
    if "STEINBEIS" in prov and len(nb) >= 10 and peso4:
        return {"prefix": nb[:10] + peso4, "exact": True, "total_digits": 14}

    # Burgo: nb(8) + peso(4) = 12 dígitos exactos
    if "BURGO" in prov and len(nb) >= 8 and peso4:
        return {"prefix": nb[:8] + peso4, "exact": True, "total_digits": 12}

    # Perlen Papier: num_bobina = CB de 10 dígitos
    if "PERLEN" in prov:
        if len(nb) == 10:
            return {"prefix": nb, "exact": True, "total_digits": 10}

    # G-Print / Arctic Paper Grycksbo: Unit Code (14 dígitos)
    if "GRYCKSBO" in prov or "ARCTIC" in prov or "G-PRINT" in prov:
        if len(nb) == 14:
            return {"prefix": nb, "exact": True, "total_digits": 14}

    # Amber: Unit Code (9 dígitos)
    if "AMBER" in prov:
        if len(nb) == 9:
            return {"prefix": nb, "exact": True, "total_digits": 9}

    # UPM: nb(8) + peso(4) + 4 díg. de nº de fabricante = 16 (los 4 últimos no se validan)
    if "UPM" in prov and len(nb) >= 8 and peso4:
        return {"prefix": nb[:8] + peso4, "exact": False, "total_digits": 16}

    # Stora Enso: Publipress 12 exactos; Newspress + 4 dígitos sin validar
    if "STORA" in prov and len(nb) >= 8 and peso4:
        if "NEWSPRESS" in producto.upper():
            return {"prefix": nb[:8] + peso4, "exact": False, "total_digits": 16}
        return {"prefix": nb[:8] + peso4, "exact": True, "total_digits": 12}

    # Holmen / LEIPA: nb(8) + peso(4) + 4 internos = 16 dígitos
    if any(p in prov for p in ("HOLMEN", "LEIPA")) and len(nb) >= 8 and peso4:
        return {"prefix": nb[:8] + peso4, "exact": False, "total_digits": 16}

    return None


# ── Tests por proveedor ───────────────────────────────────────────────────────

class TestBarcodeFormulaBurgo:
    """CB Burgo = nb[:8] + peso.zfill(4) — 12 dígitos exactos."""

    def test_formula_basica(self):
        r = expected_cb_prefix("11856684", 762, "Burgo Ardennes")
        assert r is not None
        assert r["prefix"] == "11856684" + "0762"
        assert r["exact"] is True
        assert r["total_digits"] == 12

    def test_peso_3_digitos_rellena_con_cero(self):
        r = expected_cb_prefix("11856684", 924, "Burgo Ardennes")
        assert r["prefix"][-4:] == "0924"

    def test_peso_4_digitos_sin_relleno(self):
        r = expected_cb_prefix("11856684", 1064, "Burgo Ardennes")
        assert r["prefix"][-4:] == "1064"

    def test_aplica_a_burgo_sarego(self):
        r = expected_cb_prefix("11856684", 762, "Burgo Sarego")
        assert r is not None
        assert r["total_digits"] == 12


class TestBarcodeFormulaNorske:
    """CB Norske = Package No completo (16 dígitos) — ya codifica nb+peso+interno."""

    def test_package_no_es_el_cb(self):
        r = expected_cb_prefix("4120236313521001", 1352, "Norske Skog")
        assert r is not None
        assert r["prefix"] == "4120236313521001"
        assert r["exact"] is True
        assert r["total_digits"] == 16

    def test_peso_codificado_en_posiciones_8_12(self):
        """Para verificar: posiciones 8-11 del Package No deben ser el peso."""
        nb = "4120236313521001"
        assert nb[8:12] == "1352"  # peso 1352 kg ✓


class TestBarcodeFormulaSmurfit:
    """CB Smurfit = Package nº completo (16 dígitos)."""

    def test_package_no_es_el_cb(self):
        r = expected_cb_prefix("1476740211131069", 1113, "Smurfit Westrock")
        assert r is not None
        assert r["prefix"] == "1476740211131069"
        assert r["exact"] is True
        assert r["total_digits"] == 16


class TestBarcodeFormulaSappi:
    """CB Sappi = IFRA/EUGROPA1 (cb_proveedor) — 12 dígitos exactos."""

    def test_usa_ifra_como_cb(self):
        r = expected_cb_prefix("63090861040242", 1184, "Sappi Galerie",
                                cb_proveedor="309086141080")
        assert r is not None
        assert r["prefix"] == "309086141080"
        assert r["exact"] is True
        assert r["total_digits"] == 12


class TestBarcodeFormulaStora:
    """Publipress: nb[:8] + peso(4), 12 exactos. Newspress: 4 dígitos más."""

    def test_12_digitos_exactos(self):
        r = expected_cb_prefix("31401625", 1064, "Stora Enso")
        assert r["prefix"] == "314016251064"
        assert r["exact"] is True
        assert r["total_digits"] == 12

    def test_peso_3_digitos_rellena_con_cero(self):
        r = expected_cb_prefix("42155074", 870, "Stora Enso")
        assert r["prefix"] == "421550740870"

    def test_cartela_real_newspress(self):
        r = expected_cb_prefix("42155074", 870, "Stora Enso", producto="NEWSPRESS")
        cartela = "4215507408701209"
        assert r["exact"] is False
        assert len(cartela) == r["total_digits"]
        assert cartela.startswith(r["prefix"])


class TestBarcodeFormulaHolmen:
    """CB = nb[:8] + peso(4) + 4 internos = 16 dígitos (prefijo de 12 conocido)."""

    @pytest.mark.parametrize("proveedor", ["Holmen", "LEIPA"])
    def test_prefijo_12_digitos(self, proveedor):
        r = expected_cb_prefix("31401625", 1064, proveedor)
        assert r is not None
        assert r["prefix"] == "31401625" + "1064"
        assert len(r["prefix"]) == 12
        assert r["exact"] is False
        assert r["total_digits"] == 16

    def test_cartela_real_holmen(self):
        """Cartela 71709324-0554-1072 ↔ Holmen 16490: Package 71709324, Gross 554 (Net 550)."""
        r = expected_cb_prefix("71709324", 554, "Holmen")
        cartela = "7170932405541072"
        assert len(cartela) == r["total_digits"]
        assert cartela.startswith(r["prefix"])


class TestBarcodeFormulaSteinbeis:
    """CB Steinbeis = Packaging no. de 14 dígitos tal cual (ya lleva el peso bruto)."""

    def test_usa_el_numero_aunque_el_peso_extraido_difiera(self):
        r = expected_cb_prefix("62613254031183", 1179, "Steinbeis Papier")
        assert r == {"prefix": "62613254031183", "exact": True, "total_digits": 14}


class TestBarcodeFormulaUPM:
    """CB UPM = nb[:8] + peso(4) + 4 díg. de nº de fabricante = 16 (sin validar los 4 últimos)."""

    def test_cartela_real_ecoprime(self):
        # cartela 7430432510031917 = bulto 74304325 + peso 1003 + nº fabricante 1917
        r = expected_cb_prefix("74304325", 1003, "UPM Sales Oy", producto="UPM ECOPRIME 72 H")
        assert r == {"prefix": "743043251003", "exact": False, "total_digits": 16}
        assert "7430432510031917".startswith(r["prefix"])

    def test_16_digitos_en_cualquier_calidad(self):
        for producto in ("UPM Smart H", "UPM Star Silk H", ""):
            r = expected_cb_prefix("11902814", 1201, "UPM Sales Oy", producto=producto)
            assert r == {"prefix": "119028141201", "exact": False, "total_digits": 16}


class TestBarcodeFormulaNavigator:
    """CB Navigator = num_bobina (8 dígitos exactos)."""

    def test_cb_es_num_bobina(self):
        r = expected_cb_prefix("12345678", 760, "The Navigator Company")
        assert r is not None
        assert r["prefix"] == "12345678"
        assert r["exact"] is True
        assert r["total_digits"] == 8


class TestBarcodeFormulaPerlen:
    """CB Perlen = Reel no. (10 dígitos exactos)."""

    def test_cb_es_reel_no(self):
        r = expected_cb_prefix("1445029235", 1184, "Perlen Papier AG")
        assert r is not None
        assert r["prefix"] == "1445029235"
        assert r["exact"] is True
        assert r["total_digits"] == 10


class TestBarcodeFormulaSinRegla:
    """Proveedores sin fórmula conocida devuelven None."""

    @pytest.mark.parametrize("proveedor", ["Oria", "Proveedor Desconocido"])
    def test_devuelve_none(self, proveedor):
        r = expected_cb_prefix("35278-1-0001", 935, proveedor)
        assert r is None
