from __future__ import annotations
from pydantic import BaseModel


class TotalesDocumento(BaseModel):
    num_bultos: int | None = None
    peso_kg: float | None = None
    longitud_m: float | None = None


class Bobina(BaseModel):
    num_bobina: str | None = None      # None si la IA no pudo leerlo con certeza
    peso_bruto_kg: float | None = None  # None si la IA no pudo leerlo con certeza
    ancho_mm: int | None = None
    longitud_m: float | None = None
    diametro_mm: int | None = None
    cb_proveedor: str | None = None
    dudoso: bool = False


class OrdenCompra(BaseModel):
    orden_compra: str
    producto: str | None = None           # nombre del producto (papel) de esta línea
    gramaje_gm2: int | None = None        # gramaje en g/m²
    ancho_mm: int | None = None           # ancho del rollo — constante para toda la línea
    diametro_mm: int | None = None        # diámetro del núcleo — constante para toda la línea
    bobinas: list[Bobina]
    subtotal_bobinas: int | None = None    # del documento: fila de resumen de la línea
    subtotal_peso_kg: float | None = None  # del documento: kg totales de la línea

    @property
    def num_bobinas(self) -> int:
        return len(self.bobinas)

    @property
    def longitud_total_m(self) -> float:
        return sum(b.longitud_m for b in self.bobinas if b.longitud_m is not None)

    @property
    def peso_total_kg(self) -> float:
        return sum(b.peso_bruto_kg for b in self.bobinas if b.peso_bruto_kg is not None)


class AlbaranExtraido(BaseModel):
    proveedor: str
    num_albaran: str
    fecha: str
    totales_documento: TotalesDocumento | None = None
    ordenes: list[OrdenCompra]

    @property
    def todas_bobinas(self) -> list[Bobina]:
        return [b for o in self.ordenes for b in o.bobinas]

    @property
    def num_bobinas(self) -> int:
        return sum(o.num_bobinas for o in self.ordenes)

    @property
    def peso_bruto_total_kg(self) -> float:
        return sum(o.peso_total_kg for o in self.ordenes)

    @property
    def longitud_total_m(self) -> float:
        return sum(o.longitud_total_m for o in self.ordenes)
