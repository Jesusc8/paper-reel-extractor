# UPM — Albarán / Delivery Note

## Identificación
- **Nombre en PDF**: UPM Sales Oy
- **Tipo de documento**: Albarán / Delivery Note
- **Idioma**: español o inglés
- **Páginas típicas**: 1–2
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | `Nº de albarán` | `47105410` | |
| `orden_compra` | `Nº de expedición` | `40047775 A1` | |
| `num_bobina` | **Número de Bulto** (últimos 8 dígitos) | `61513613` | Ver nota crítica abajo |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | `Peso Bruto` | `1245` | en **toneladas** con coma decimal: `1,245` → 1245 kg |
| `ancho_mm` | — | `null` | no figura en el albarán estándar |
| `longitud_m` | `Metros` | `23729.0` | punto como miles: `23.726` → 23726.0 m |
| `diametro_mm` | — | `null` | no figura |

## Código de barras (CB almacén)

- **Dígitos**: 16
- **Fórmula**: `num_bobina[:8] + peso.zfill(4) + 4_dígitos_internos`
- Los **4 últimos dígitos** no figuran en el albarán → se capturan escaneando la cartela.
- **Prefijo verificable**: `61513613` + `1245` = `615136131245` (12 dígitos)

## Nota crítica: Número de Bulto vs Código UIC

El albarán UPM incluye dos columnas de identificación:

| Columna | Descripción | Ejemplo |
|---|---|---|
| **Número de Bulto** | Código completo (16 dígitos con ceros a la izquierda) | `0000000061513613` |
| **Código UIC** | Código diferente — **NO usar** | `3180061513613X` |

El `num_bobina` debe ser los **últimos 8 dígitos** del Número de Bulto, sin los ceros iniciales:
`"0000000061513613"` → `"61513613"`

## Muestra real (albarán 47105410)

```json
{
  "proveedor": "UPM Sales Oy",
  "num_albaran": "47105410",
  "fecha": "2026-05-10",
  "ordenes": [{
    "orden_compra": "40047775 A1",
    "bobinas": [
      { "num_bobina": "61513613", "peso_bruto_kg": 1245, "longitud_m": 23729.0 },
      { "num_bobina": "61513619", "peso_bruto_kg": 1247, "longitud_m": 23729.0 }
    ]
  }]
}
```
