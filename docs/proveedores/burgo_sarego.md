# Burgo Sarego — Packing List (Italia)

## Identificación
- **Nombre en PDF**: BURGO GROUP s.p.a. / Burgo Group s.p.a. — planta Sarego (Italia)
- **Tipo de documento**: Packing List
- **Idioma**: italiano/inglés bilingüe
- **Páginas típicas**: 2–3
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | `CARICO/LOAD` | `053616173` | |
| `orden_compra` | `RIF. CLIENTE / CUSTOMER REF` | `5525524` | |
| `num_bobina` | **N.Rotolo** | `11609911` | 8 dígitos numéricos |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | `P.Net` | `1264` | el PDF usa **toneladas** → ×1000 |
| `ancho_mm` | — | `null` | no figura consistentemente |
| `longitud_m` | — | `null` | no figura en este formato |
| `diametro_mm` | — | `null` | no figura |

## Código de barras (CB almacén)

- **Dígitos**: 12
- **Fórmula**: `num_bobina[:8] + peso_bruto_kg.zfill(4)`
- **Ejemplo**: `11609911` + `1264` → `116099111264`

> Si el peso tiene 3 dígitos se añade un `0` a la izquierda: peso `879` → `0879`.

## Notas de extracción

- La columna `P.Net` está en **toneladas** con coma decimal (ej: `1,264` → 1264 kg). El extractor multiplica × 1000.
- El PDF puede incluir una fila de total (`TOTALE`) — GPT la ignora.
- El `ancho_mm` aparece en cabecera pero no siempre en tabla; si GPT lo detecta se captura.

## Muestra real (albarán 053616173)

```json
{
  "proveedor": "BURGO SAREGO",
  "num_albaran": "053616173",
  "fecha": "2026-04-28",
  "ordenes": [{
    "orden_compra": "5525524",
    "bobinas": [
      { "num_bobina": "11609911", "peso_bruto_kg": 1264 },
      { "num_bobina": "11609921", "peso_bruto_kg": 1266 }
    ]
  }]
}
```
