"""
Tests para validators.py.

Cubre: aviso_bobina, sugerencias_norske, aviso_norske y validar_totales.
"""
import pytest
from modelos import Bobina, AlbaranExtraido, OrdenCompra, TotalesDocumento
from validators import aviso_bobina, sugerencias_norske, aviso_norske, validar_totales


# ── aviso_bobina ──────────────────────────────────────────────────────────────

class TestAvisoBobina:
    """Verifica que se genere aviso cuando el num_bobina tiene longitud incorrecta."""

    @pytest.mark.parametrize("proveedor,num_bobina,debe_avisar", [
        # Longitudes correctas → sin aviso
        ("Burgo Ardennes",        "11856684",         False),  # 8 díg. ✓
        ("Burgo Sarego",          "11856684",         False),  # 8 díg. ✓
        ("Sappi Galerie",         "63090861040242",   False),  # 14 díg. ✓
        ("Norske Skog",           "4120236313521001", False),  # 16 díg. ✓
        ("Smurfit Westrock",      "1476740211131069", False),  # 16 díg. ✓
        ("Holmen",                "71709321",         False),  # 8 díg. ✓
        ("Stora Enso",            "31401625",         False),  # 8 díg. ✓
        ("The Navigator Company", "12345678",         False),  # 8 díg. ✓
        ("Perlen Papier AG",      "1445029235",       False),  # 10 díg. ✓
        ("Arctic Paper Grycksbo", "60021971021817",   False),  # 14 díg. ✓
        ("Amber Paper",           "123456789",        False),  # 9 díg. ✓
        # Longitudes incorrectas → con aviso
        ("Burgo Ardennes",        "1185668",          True),   # 7 díg. (falta 1)
        ("Burgo Ardennes",        "118566840",        True),   # 9 díg. (sobra 1)
        ("Sappi Galerie",         "6309086104024",    True),   # 13 díg. (falta 1)
        ("Norske Skog",           "412023631352100",  True),   # 15 díg. (falta 1)
        ("Holmen",                "717093219",        True),   # 9 díg. (sobra 1)
    ])
    def test_aviso_por_longitud(self, proveedor, num_bobina, debe_avisar):
        b = Bobina(num_bobina=num_bobina, peso_bruto_kg=760)
        resultado = aviso_bobina(b, proveedor)
        if debe_avisar:
            assert resultado is not None, f"Se esperaba aviso para {proveedor} con {len(num_bobina)} díg."
            assert "díg." in resultado
        else:
            assert resultado is None, f"No se esperaba aviso: {resultado}"

    def test_no_avisa_si_num_bobina_es_none(self):
        b = Bobina(num_bobina=None, peso_bruto_kg=760)
        assert aviso_bobina(b, "Burgo Ardennes") is None

    def test_no_avisa_para_proveedor_desconocido(self):
        b = Bobina(num_bobina="12345", peso_bruto_kg=760)
        assert aviso_bobina(b, "Proveedor Nuevo Sin Regla") is None


# ── sugerencias_norske ────────────────────────────────────────────────────────

class TestSugerenciasNorske:

    def test_detecta_sufijo_erroneo(self, norske_con_sufijo_erroneo):
        sug = sugerencias_norske(norske_con_sufijo_erroneo)
        assert len(sug) == 1, "Debe detectar exactamente 1 bobina con sufijo erróneo"

    def test_sugerencia_corrige_sufijo(self, norske_con_sufijo_erroneo):
        sug = sugerencias_norske(norske_con_sufijo_erroneo)
        bobina_err = norske_con_sufijo_erroneo.todas_bobinas[3]  # la del sufijo "6100"
        assert id(bobina_err) in sug
        assert sug[id(bobina_err)]["tipo"] == "sufijo"
        # La sugerencia debe terminar en "1001" (el sufijo mayoritario)
        assert sug[id(bobina_err)]["valor"][-4:] == "1001"

    def test_sin_sugerencias_cuando_todo_correcto(self, norske_correcto):
        sug = sugerencias_norske(norske_correcto)
        assert len(sug) == 0

    def test_no_aplica_a_otros_proveedores(self, holmen_delivery_note_largo):
        sug = sugerencias_norske(holmen_delivery_note_largo)
        assert len(sug) == 0

    def test_prefijo_erroneo_detectado_con_patron_dominante(self):
        """Si > 80% comparten el mismo prefijo y 1 difiere → sugerencia de prefijo."""
        bobinas = [
            Bobina(num_bobina=f"4120{i:04d}13521001", peso_bruto_kg=1350)
            for i in range(9)
        ] + [
            Bobina(num_bobina="4190000013521001", peso_bruto_kg=1350)  # prefijo "4190" diferente
        ]
        albaran = AlbaranExtraido(
            proveedor="Norske Skog",
            num_albaran="TEST",
            fecha="2026-01-01",
            ordenes=[OrdenCompra(orden_compra="TEST", bobinas=bobinas)],
        )
        sug = sugerencias_norske(albaran)
        outlier = bobinas[-1]
        assert id(outlier) in sug
        assert sug[id(outlier)]["tipo"] == "prefijo"

    def test_prefijo_no_detectado_sin_patron_dominante(self):
        """Si los prefijos están repartidos (50/50), no debe haber sugerencia de prefijo."""
        bobinas = [
            Bobina(num_bobina=f"4120{i:04d}13521001", peso_bruto_kg=1350) for i in range(5)
        ] + [
            Bobina(num_bobina=f"4190{i:04d}13521001", peso_bruto_kg=1350) for i in range(5)
        ]
        albaran = AlbaranExtraido(
            proveedor="Norske Skog",
            num_albaran="TEST",
            fecha="2026-01-01",
            ordenes=[OrdenCompra(orden_compra="TEST", bobinas=bobinas)],
        )
        sug = sugerencias_norske(albaran)
        tipos = [s["tipo"] for s in sug.values()]
        assert "prefijo" not in tipos, "No debe haber sugerencias de prefijo cuando no hay patrón dominante"


class TestAvisoNorske:
    def test_sufijo_genera_texto_correcto(self):
        s = {"tipo": "sufijo", "valor": "4120236313521001"}
        assert aviso_norske(s).startswith("Sufijo")
        assert "4120236313521001" in aviso_norske(s)

    def test_prefijo_genera_texto_correcto(self):
        s = {"tipo": "prefijo", "valor": "4120236313521001"}
        assert aviso_norske(s).startswith("Prefijo")


# ── validar_totales ───────────────────────────────────────────────────────────

class TestValidarTotales:

    def test_ok_cuando_todo_cuadra(self, albaran_con_totales_correctos):
        r = validar_totales(albaran_con_totales_correctos)
        assert r is not None
        assert r["todo_ok"] is True
        assert r["bobinas"]["ok"] is True
        assert r["peso_kg"]["ok"] is True

    def test_falla_cuando_faltan_bobinas(self, albaran_con_totales_incorrectos):
        r = validar_totales(albaran_con_totales_incorrectos)
        assert r is not None
        assert r["todo_ok"] is False
        assert r["bobinas"]["ok"] is False
        assert r["bobinas"]["calculado"] == 2
        assert r["bobinas"]["doc"] == 5

    def test_falla_cuando_peso_no_cuadra(self):
        albaran = AlbaranExtraido(
            proveedor="Test",
            num_albaran="001",
            fecha="2026-01-01",
            totales_documento=TotalesDocumento(num_bultos=2, peso_kg=2000),
            ordenes=[OrdenCompra(
                orden_compra="T1",
                bobinas=[
                    Bobina(num_bobina="11111111", peso_bruto_kg=500),
                    Bobina(num_bobina="22222222", peso_bruto_kg=500),
                ],
            )],
        )
        r = validar_totales(albaran)
        assert r["todo_ok"] is False
        assert r["peso_kg"]["ok"] is False

    def test_tolerancia_5kg_en_peso(self):
        """Diferencias de hasta ±5 kg son aceptables (redondeos de conversión t→kg)."""
        albaran = AlbaranExtraido(
            proveedor="Test",
            num_albaran="001",
            fecha="2026-01-01",
            totales_documento=TotalesDocumento(num_bultos=2, peso_kg=1003),  # +3 kg de tolerancia
            ordenes=[OrdenCompra(
                orden_compra="T1",
                bobinas=[
                    Bobina(num_bobina="11111111", peso_bruto_kg=500),
                    Bobina(num_bobina="22222222", peso_bruto_kg=500),
                ],
            )],
        )
        r = validar_totales(albaran)
        assert r["peso_kg"]["ok"] is True

    def test_devuelve_none_sin_totales_documento(self):
        albaran = AlbaranExtraido(
            proveedor="Test",
            num_albaran="001",
            fecha="2026-01-01",
            ordenes=[OrdenCompra(orden_compra="T1", bobinas=[])],
        )
        assert validar_totales(albaran) is None
