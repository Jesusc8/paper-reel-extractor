"""
Tests para las funciones _corregir_* de extractor.py.

Estrategia: dado un AlbaranExtraido con errores conocidos (simulando lo que
devolvería GPT con OCR imperfecto), verificar que la corrección produce
el resultado esperado sin llamar a la API de OpenAI.
"""
import pytest
from extractor import (
    _corregir_sappi,
    _corregir_norske,
    _corregir_holmen,
    _corregir_burgo_ardennes,
    _corregir_oria,
)
from modelos import AlbaranExtraido, OrdenCompra, Bobina


# ── Norske Skog ───────────────────────────────────────────────────────────────

class TestCorregirNorske:

    def test_normaliza_17_a_16_digitos(self, norske_con_17_digitos):
        _corregir_norske(norske_con_17_digitos)
        for b in norske_con_17_digitos.todas_bobinas:
            assert len(b.num_bobina) == 16, f"Package No con longitud incorrecta: {b.num_bobina}"

    def test_no_modifica_16_digitos_correctos(self, norske_correcto):
        originals = [b.num_bobina for b in norske_correcto.todas_bobinas]
        _corregir_norske(norske_correcto)
        for orig, b in zip(originals, norske_correcto.todas_bobinas):
            assert b.num_bobina == orig

    def test_elimina_caracteres_no_numericos(self):
        """Si GPT incluye espacios o guiones, se limpian."""
        from modelos import AlbaranExtraido, OrdenCompra, Bobina
        albaran = AlbaranExtraido(
            proveedor="Norske Skog",
            num_albaran="16092",
            fecha="2026-01-01",
            ordenes=[OrdenCompra(
                orden_compra="16092",
                bobinas=[Bobina(num_bobina="4120 2363 1352 1001", peso_bruto_kg=1352)],
            )],
        )
        _corregir_norske(albaran)
        assert albaran.todas_bobinas[0].num_bobina == "4120236313521001"

    def test_ignora_bobinas_sin_num_bobina(self, norske_correcto):
        """Bobinas con num_bobina=None (dudoso) no deben causar error."""
        norske_correcto.todas_bobinas[0].num_bobina = None
        _corregir_norske(norske_correcto)  # no debe lanzar excepción


# ── Sappi ─────────────────────────────────────────────────────────────────────

class TestCorregirSappi:

    def test_reconstruye_package_no_desde_ifra(self, sappi_con_ifra):
        _corregir_sappi(sappi_con_ifra)
        for b in sappi_con_ifra.todas_bobinas:
            ifra = b.cb_proveedor
            pkg  = b.num_bobina
            assert pkg is not None
            assert len(pkg) == 14, f"Package No debe tener 14 dígitos: {pkg}"
            # Verificar fórmula: "6" + IFRA[0:7] + "0" + IFRA[7] + sufijo(4)
            assert pkg[0]   == "6"
            assert pkg[1:8] == ifra[0:7]
            assert pkg[8]   == "0"
            assert pkg[9]   == ifra[7]

    def test_detecta_sufijo_desde_bobinas_consistentes(self, sappi_con_ifra):
        """El sufijo se autodetecta desde las primeras bobinas correctas."""
        _corregir_sappi(sappi_con_ifra)
        sufijos = {b.num_bobina[-4:] for b in sappi_con_ifra.todas_bobinas}
        assert len(sufijos) == 1, "Todas las bobinas deben tener el mismo sufijo de batch"

    def test_no_modifica_si_no_es_sappi(self, norske_correcto):
        originals = [b.num_bobina for b in norske_correcto.todas_bobinas]
        _corregir_sappi(norske_correcto)
        for orig, b in zip(originals, norske_correcto.todas_bobinas):
            assert b.num_bobina == orig


# ── Holmen ────────────────────────────────────────────────────────────────────

class TestCorregirHolmen:

    def test_trunca_delivery_note_a_8_digitos(self, holmen_delivery_note_largo):
        _corregir_holmen(holmen_delivery_note_largo)
        assert holmen_delivery_note_largo.num_albaran == "13072662"

    def test_no_trunca_si_ya_tiene_8_digitos(self):
        from modelos import AlbaranExtraido, OrdenCompra, Bobina
        albaran = AlbaranExtraido(
            proveedor="Holmen",
            num_albaran="13107804",
            fecha="2026-01-01",
            ordenes=[OrdenCompra(orden_compra="3063",
                                 bobinas=[Bobina(num_bobina="71709321", peso_bruto_kg=556)])],
        )
        _corregir_holmen(albaran)
        assert albaran.num_albaran == "13107804"

    def test_no_modifica_si_no_es_holmen(self, norske_correcto):
        _corregir_holmen(norske_correcto)
        assert norske_correcto.num_albaran == "16092"


# ── Burgo Ardennes ────────────────────────────────────────────────────────────

class TestCorregirBurgoArdennes:

    def test_fusiona_oe_poste_duplicados(self, burgo_ardennes_con_duplicado):
        bobinas_antes = sum(len(oc.bobinas) for oc in burgo_ardennes_con_duplicado.ordenes)
        _corregir_burgo_ardennes(burgo_ardennes_con_duplicado)

        # Debe quedar solo 2 OC (no 3): 8962051/1 y 8962051/2 fusionado
        assert len(burgo_ardennes_con_duplicado.ordenes) == 2

    def test_conserva_todas_las_bobinas_tras_fusion(self, burgo_ardennes_con_duplicado):
        total_antes = sum(len(oc.bobinas) for oc in burgo_ardennes_con_duplicado.ordenes)
        _corregir_burgo_ardennes(burgo_ardennes_con_duplicado)
        total_despues = sum(len(oc.bobinas) for oc in burgo_ardennes_con_duplicado.ordenes)
        assert total_despues == total_antes

    def test_no_modifica_si_no_hay_duplicados(self, holmen_delivery_note_largo):
        ordenes_antes = len(holmen_delivery_note_largo.ordenes)
        _corregir_burgo_ardennes(holmen_delivery_note_largo)
        assert len(holmen_delivery_note_largo.ordenes) == ordenes_antes

    def test_no_modifica_si_no_es_ardennes(self, norske_correcto):
        ordenes_antes = len(norske_correcto.ordenes)
        _corregir_burgo_ardennes(norske_correcto)
        assert len(norske_correcto.ordenes) == ordenes_antes


# ── Oria ──────────────────────────────────────────────────────────────────────

class TestCorregirOria:

    def test_descarta_longitud_cuando_igual_al_diametro(self, oria_con_longitud_confundida):
        _corregir_oria(oria_con_longitud_confundida)
        bobina_con_error = oria_con_longitud_confundida.todas_bobinas[0]
        assert bobina_con_error.longitud_m is None

    def test_conserva_longitud_correcta(self, oria_con_longitud_confundida):
        _corregir_oria(oria_con_longitud_confundida)
        bobina_ok = oria_con_longitud_confundida.todas_bobinas[1]
        assert bobina_ok.longitud_m is None  # ya era None y debe seguir así

    def test_no_modifica_si_no_es_oria(self, norske_correcto):
        for b in norske_correcto.todas_bobinas:
            b.longitud_m = 19500
            b.diametro_mm = 1250
        _corregir_oria(norske_correcto)
        # No debe tocar las bobinas de Norske
        assert all(b.longitud_m == 19500 for b in norske_correcto.todas_bobinas)


# ── Cartiere del Garda → Lecta ────────────────────────────────────────────────

from extractor import _normalizar_proveedor, _ExtractorState


@pytest.mark.parametrize("nombre", ["Garda Cartiere", "CARTIERE DEL GARDA SPA", "Cartiere del Garda S.p.A."])
def test_garda_se_normaliza_a_lecta(nombre):
    assert "LECTA" in _normalizar_proveedor(nombre).upper()


@pytest.mark.parametrize("nombre", ["Cartiere del Garda S.p.A. (Lecta)", "Lecta", "Holmen", ""])
def test_normalizar_no_toca_otros(nombre):
    assert _normalizar_proveedor(nombre) == nombre


def test_garda_valida_bulto_14_digitos_en_tiempo_real():
    """Con el nombre normalizado, el Lote de 10 díg. se rechaza al registrarlo."""
    st = _ExtractorState()
    st._cabecera("Garda Cartiere", "480908028", "2026-12-10")
    st._iniciar_oc("20063", producto="PASTA QUIMICA BRILLO", gramaje_gm2=130, ancho_mm=860)
    assert "14" in st._bobina(num_bobina="0016913821", peso_bruto_kg=1384)
    assert st._bobina(num_bobina="50510500274268", peso_bruto_kg=1384).startswith("OK")
