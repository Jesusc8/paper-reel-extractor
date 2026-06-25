"""
Tests para las propiedades calculadas de los modelos Pydantic (modelos.py).
Verifica que los agregados (totales, conteos) sean siempre consistentes.
"""
import pytest
from modelos import Bobina, OrdenCompra, AlbaranExtraido, TotalesDocumento


class TestBobina:

    def test_campos_opcionales_son_none_por_defecto(self):
        b = Bobina(num_bobina="11856684", peso_bruto_kg=762)
        assert b.ancho_mm    is None
        assert b.longitud_m  is None
        assert b.diametro_mm is None
        assert b.cb_proveedor is None
        assert b.dudoso is False

    def test_num_bobina_puede_ser_none(self):
        """Bobinas dudosas donde GPT no pudo leer el número."""
        b = Bobina(num_bobina=None, peso_bruto_kg=760, dudoso=True)
        assert b.num_bobina is None

    def test_peso_puede_ser_none(self):
        """Bobinas dudosas donde GPT no pudo leer el peso."""
        b = Bobina(num_bobina="11856684", peso_bruto_kg=None, dudoso=True)
        assert b.peso_bruto_kg is None


class TestOrdenCompra:

    def test_num_bobinas_cuenta_correctamente(self):
        oc = OrdenCompra(
            orden_compra="TEST",
            bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762),
                Bobina(num_bobina="11507031", peso_bruto_kg=768),
                Bobina(num_bobina="11507011", peso_bruto_kg=756),
            ],
        )
        assert oc.num_bobinas == 3

    def test_peso_total_suma_todos_los_pesos(self):
        oc = OrdenCompra(
            orden_compra="TEST",
            bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762),
                Bobina(num_bobina="11507031", peso_bruto_kg=768),
            ],
        )
        assert oc.peso_total_kg == 1530

    def test_peso_total_ignora_pesos_none(self):
        """Bobinas dudosas con peso=None no deben romper el cálculo del total."""
        oc = OrdenCompra(
            orden_compra="TEST",
            bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762),
                Bobina(num_bobina=None, peso_bruto_kg=None, dudoso=True),
            ],
        )
        assert oc.peso_total_kg == 762

    def test_longitud_total_ignora_none(self):
        oc = OrdenCompra(
            orden_compra="TEST",
            bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762, longitud_m=19500),
                Bobina(num_bobina="11507031", peso_bruto_kg=768, longitud_m=None),
                Bobina(num_bobina="11507011", peso_bruto_kg=756, longitud_m=19250),
            ],
        )
        assert oc.longitud_total_m == 38750

    def test_num_bobinas_cero_si_lista_vacia(self):
        oc = OrdenCompra(orden_compra="TEST", bobinas=[])
        assert oc.num_bobinas == 0
        assert oc.peso_total_kg == 0


class TestAlbaranExtraido:

    def test_todas_bobinas_agrega_de_multiples_oc(self):
        albaran = AlbaranExtraido(
            proveedor="Test",
            num_albaran="001",
            fecha="2026-01-01",
            ordenes=[
                OrdenCompra(orden_compra="OC1", bobinas=[
                    Bobina(num_bobina="11111111", peso_bruto_kg=762),
                    Bobina(num_bobina="22222222", peso_bruto_kg=768),
                ]),
                OrdenCompra(orden_compra="OC2", bobinas=[
                    Bobina(num_bobina="33333333", peso_bruto_kg=820),
                ]),
            ],
        )
        assert albaran.num_bobinas == 3
        assert len(albaran.todas_bobinas) == 3

    def test_peso_bruto_total_suma_todas_oc(self):
        albaran = AlbaranExtraido(
            proveedor="Test",
            num_albaran="001",
            fecha="2026-01-01",
            ordenes=[
                OrdenCompra(orden_compra="OC1", bobinas=[
                    Bobina(num_bobina="11111111", peso_bruto_kg=1000),
                ]),
                OrdenCompra(orden_compra="OC2", bobinas=[
                    Bobina(num_bobina="22222222", peso_bruto_kg=500),
                ]),
            ],
        )
        assert albaran.peso_bruto_total_kg == 1500

    def test_longitud_total_suma_todas_oc(self):
        albaran = AlbaranExtraido(
            proveedor="Test",
            num_albaran="001",
            fecha="2026-01-01",
            ordenes=[
                OrdenCompra(orden_compra="OC1", bobinas=[
                    Bobina(num_bobina="11111111", peso_bruto_kg=762, longitud_m=19500),
                ]),
                OrdenCompra(orden_compra="OC2", bobinas=[
                    Bobina(num_bobina="22222222", peso_bruto_kg=820, longitud_m=18000),
                ]),
            ],
        )
        assert albaran.longitud_total_m == 37500


class TestTotalesDocumento:

    def test_todos_los_campos_opcionales(self):
        td = TotalesDocumento()
        assert td.num_bultos  is None
        assert td.peso_kg     is None
        assert td.longitud_m  is None

    def test_acepta_valores_parciales(self):
        td = TotalesDocumento(num_bultos=18)
        assert td.num_bultos == 18
        assert td.peso_kg    is None
