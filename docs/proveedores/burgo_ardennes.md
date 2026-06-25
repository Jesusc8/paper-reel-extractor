# Burgo Ardennes — Packing List (Bélgica)

## Identificación
- **Nombre en PDF**: BURGO ARDENNES — planta Harnoncourt (Bélgica)
- **Tipo de documento**: Packing List
- **Idioma**: francés/inglés bilingüe
- **Páginas típicas**: 2–4 (multi-página para pedidos grandes)
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | `No.Chargement/LOAD` | `089000898` | exactamente 9 dígitos empezando por `0` |
| `orden_compra` | `REFERENCE CLIENT / CUSTOMER REF` | `16050` | |
| `num_bobina` | **N.Bobines** | `11507331` | 8 dígitos numéricos puros |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | `Net Kg` | `768` | ya en kg |
| `ancho_mm` | — | `null` | no figura |
| `longitud_m` | — | `null` | no figura |
| `diametro_mm` | — | `null` | no figura |

## Código de barras (CB almacén)

- **Dígitos**: 12
- **Fórmula**: `num_bobina[:8] + peso_bruto_kg.zfill(4)`
- **Ejemplo**: `11507331` + `0768` → `115073310768`

## Corrección automática `_corregir_burgo_ardennes`

Para albaranes multi-página, GPT puede crear **dos entradas separadas** para el mismo OE/Poste (una por página). La corrección las **fusiona** conservando todas las bobinas.

Síntoma: 3 entradas en `ordenes` cuando debería haber 2, con dos entradas con el mismo `orden_compra`.

## Advertencia importante

El PDF imprime códigos `B16…` (barcodes del proveedor) en la columna de identificación. Estos **NO son** el N.Bobines. El N.Bobines es el número numérico de 8 dígitos que aparece en otra columna.

## Muestra real (albarán 089008098)

```json
{
  "proveedor": "BURGO ARDENNES",
  "num_albaran": "089008098",
  "fecha": "2026-04-30",
  "ordenes": [
    {
      "orden_compra": "8962051/1",
      "bobinas": [{ "num_bobina": "11856684", "peso_bruto_kg": 762 }]
    },
    {
      "orden_compra": "8962051/2",
      "bobinas": [
        { "num_bobina": "11507031", "peso_bruto_kg": 768 },
        { "num_bobina": "11507011", "peso_bruto_kg": 756 }
      ]
    }
  ]
}
```
