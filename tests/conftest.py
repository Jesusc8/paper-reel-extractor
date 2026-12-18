"""
Fixtures compartidas para toda la suite de tests.

Cada fixture representa datos realistas de un proveedor — equivalente a lo que
GPT devolvería antes de las correcciones Python. Se crean programáticamente para
no depender de ficheros externos ni de llamadas a la API de OpenAI.
"""
import pytest
from modelos import AlbaranExtraido, OrdenCompra, Bobina, TotalesDocumento


# ── Norske Skog ───────────────────────────────────────────────────────────────

@pytest.fixture
def norske_correcto():
    """18 bobinas con Package No de 16 dígitos exactos, sufijo '1001' consistente.
    Formato: 4120236X + peso(4) + 1001 = 7+1+4+4 = 16 dígitos."""
    bobinas = [
        Bobina(num_bobina=f"4120236{i % 10}{1350 + i * 2:04d}1001", peso_bruto_kg=1350 + i * 2)
        for i in range(18)
    ]
    return AlbaranExtraido(
        proveedor="Norske Skog",
        num_albaran="16092",
        fecha="2026-01-01",
        totales_documento=TotalesDocumento(num_bultos=18, peso_kg=24_300),
        ordenes=[OrdenCompra(orden_compra="16092", bobinas=bobinas)],
    )


@pytest.fixture
def norske_con_17_digitos():
    """GPT absorbe un dígito del Weight adyacente → Package No de 17 dígitos."""
    return AlbaranExtraido(
        proveedor="Norske Skog",
        num_albaran="16092",
        fecha="2026-01-01",
        ordenes=[OrdenCompra(
            orden_compra="16092",
            bobinas=[
                Bobina(num_bobina="41202363135210011", peso_bruto_kg=1352),   # 17 díg.
                Bobina(num_bobina="41202366134810011", peso_bruto_kg=1348),   # 17 díg.
                Bobina(num_bobina="4120236713541001",  peso_bruto_kg=1354),   # 16 díg. ✓
            ],
        )],
    )


@pytest.fixture
def norske_con_sufijo_erroneo():
    """3 bobinas con sufijo '1001' correcto, 1 con '6100' (OCR error)."""
    return AlbaranExtraido(
        proveedor="Norske Skog",
        num_albaran="16092",
        fecha="2026-01-01",
        ordenes=[OrdenCompra(
            orden_compra="16092",
            bobinas=[
                Bobina(num_bobina="4120236313521001", peso_bruto_kg=1352),
                Bobina(num_bobina="4120236613481001", peso_bruto_kg=1348),
                Bobina(num_bobina="4120236713541001", peso_bruto_kg=1354),
                Bobina(num_bobina="4180000011276100", peso_bruto_kg=1276),   # ← sufijo erróneo
            ],
        )],
    )


# ── Sappi ─────────────────────────────────────────────────────────────────────

@pytest.fixture
def sappi_con_ifra():
    """
    Sappi: GPT lee el IFRA correctamente pero puede errar en el Package No.
    Fórmula verificada: Package No = "6" + IFRA[0:7] + "0" + IFRA[7] + sufijo
    IFRA "309086141080" + sufijo "0242" → "63090861040242"
    """
    return AlbaranExtraido(
        proveedor="Sappi Galerie",
        num_albaran="519328",
        fecha="2026-01-01",
        ordenes=[OrdenCompra(
            orden_compra="10035",
            bobinas=[
                Bobina(num_bobina="63090861040242", cb_proveedor="309086141080", peso_bruto_kg=1184),
                Bobina(num_bobina="63090862040242", cb_proveedor="309086241080", peso_bruto_kg=1183),
                # Package No erróneo — IFRA es la fuente fiable
                Bobina(num_bobina="63090863999999", cb_proveedor="309086341080", peso_bruto_kg=1185),
            ],
        )],
    )


# ── Holmen ────────────────────────────────────────────────────────────────────

@pytest.fixture
def holmen_delivery_note_largo():
    """OCR pega el Delivery Note (8 díg.) con el Waybill adyacente → más de 8 dígitos."""
    return AlbaranExtraido(
        proveedor="Holmen",
        num_albaran="130726623000436779",    # Delivery Note + Waybill — debe quedar en 8
        fecha="2026-04-28",
        ordenes=[OrdenCompra(
            orden_compra="3063",
            bobinas=[
                Bobina(num_bobina="71709321", peso_bruto_kg=556, ancho_mm=860, longitud_m=7969),
                Bobina(num_bobina="71709322", peso_bruto_kg=552, ancho_mm=860, longitud_m=7963),
            ],
        )],
    )


# ── Burgo Ardennes ────────────────────────────────────────────────────────────

@pytest.fixture
def burgo_ardennes_con_duplicado():
    """
    GPT crea dos entradas para el mismo OE/Poste 8962051/2 (una por página).
    La corrección debe fusionarlas en una sola con todas las bobinas.
    """
    bobinas_pag1 = [Bobina(num_bobina=f"1150700{i}", peso_bruto_kg=760) for i in range(7)]
    bobinas_pag2 = [Bobina(num_bobina=f"1185600{i}", peso_bruto_kg=820) for i in range(6)]
    return AlbaranExtraido(
        proveedor="Burgo Ardennes",
        num_albaran="089008098",
        fecha="2026-04-30",
        ordenes=[
            OrdenCompra(orden_compra="8962051/1", bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762)
            ]),
            OrdenCompra(orden_compra="8962051/2", bobinas=bobinas_pag1),   # página 1
            OrdenCompra(orden_compra="8962051/2", bobinas=bobinas_pag2),   # página 2 (duplicado)
        ],
    )


# ── Oria ──────────────────────────────────────────────────────────────────────

@pytest.fixture
def oria_con_longitud_confundida():
    """GPT asigna el valor del diámetro (125) a longitud_m por confusión de columnas."""
    return AlbaranExtraido(
        proveedor="Papelera del Oria",
        num_albaran="48022",
        fecha="2026-03-29",
        ordenes=[OrdenCompra(
            orden_compra="35278-1",
            bobinas=[
                Bobina(num_bobina="35278-1-0001", peso_bruto_kg=935, diametro_mm=125, longitud_m=125),
                Bobina(num_bobina="35278-1-0002", peso_bruto_kg=940, diametro_mm=125, longitud_m=None),
            ],
        )],
    )


# ── Totales del documento ─────────────────────────────────────────────────────

@pytest.fixture
def albaran_con_totales_correctos():
    return AlbaranExtraido(
        proveedor="Burgo Ardennes",
        num_albaran="089008098",
        fecha="2026-04-30",
        totales_documento=TotalesDocumento(num_bultos=3, peso_kg=2286),
        ordenes=[OrdenCompra(
            orden_compra="8962051/1",
            bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762),
                Bobina(num_bobina="11507031", peso_bruto_kg=768),
                Bobina(num_bobina="11507011", peso_bruto_kg=756),
            ],
        )],
    )


@pytest.fixture
def albaran_con_totales_incorrectos():
    """Faltan bobinas — el total del documento no cuadra con lo extraído."""
    return AlbaranExtraido(
        proveedor="Burgo Ardennes",
        num_albaran="089008098",
        fecha="2026-04-30",
        totales_documento=TotalesDocumento(num_bultos=5, peso_kg=3800),  # doc dice 5
        ordenes=[OrdenCompra(
            orden_compra="8962051/1",
            bobinas=[
                Bobina(num_bobina="11856684", peso_bruto_kg=762),
                Bobina(num_bobina="11507031", peso_bruto_kg=768),
                # Solo 2 extraídas, documento dice 5
            ],
        )],
    )
