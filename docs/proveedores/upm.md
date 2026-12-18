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
| `peso_bruto_kg` | `Peso Bruto` / `Peso Bruto kg` | `1245` | formato antiguo `1.245` (punto de miles) → 1245; formato EcoPrime ya en kg enteros (990) — **no multiplicar** |
| `ancho_mm` | — | `null` | no figura en el albarán estándar |
| `longitud_m` | `Metros` | `23729.0` | punto como miles: `23.726` → 23726.0 m |
| `diametro_mm` | — | `null` | no figura |

## Código de barras (CB almacén)

- **Dígitos**: 16 en todas las calidades (confirmado por el usuario, 2026-11-27)
- **Fórmula**: `num_bobina[:8] + peso.zfill(4)` + 4 dígitos de **nº de fabricante** (no están en el albarán: se aceptan tal cual y no se validan)
- **Cartela real** EcoPrime 72 H (Schongau): `7430432510031917` = `74304325` + `1003` + `1917` (`cartelas/upm-ecoprime.jpg`)
- `cartelas/upm.jpeg` (Star Silk H, Rauma) muestra impreso `11902814 1201` (12): según el usuario el código válido es igualmente de 16.
- El código amarillo de abajo y el "UPM internal" de la cartela EcoPrime (`24021137311557`) son el Código UIC/EUDR del albarán: no se escanean.
- Ejemplo: `61513613` + `1245` + `XXXX` = `615136131245XXXX`

## Formato EcoPrime ("Albarán de entrega", Schongau)

- Una sola columna "Nº de bulto / Código UIC / EUDR Reference No.": cada bobina en **dos líneas**, arriba el Nº de bulto (8 díg.), debajo el UIC/EUDR (14 díg.).
- No hay "Nº de albarán": se usa "Albaran nº" (`40430475_A1`). Fecha ya en `YYYY-MM-DD`.
- "Calidad" `UPM ECOPRIME 72 H` con "Gramaje" `55 G/M2`: el 72 no es el gramaje.
- Muestra: `albaranes_prueba/upm-ecoprime-1..3.jpg` (24 bobinas, 23.992 kg).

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
