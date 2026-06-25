# Holmen — Loading Specification

## Identificación
- **Nombre en PDF**: Holmen Paper / Holmen
- **Tipo de documento**: Loading Specification
- **Idioma**: inglés
- **Páginas típicas**: 1–2
- **PDF**: escaneado → modo visión

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | `Delivery Note` | `1291378` | **7 dígitos** — ver corrección |
| `orden_compra` | `Purchase Order` | `3683` | 4 dígitos |
| `num_bobina` | **Package Number** | `71606461` | 8 dígitos |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | `Gross Weight` | `552` | ya en kg (entero) |
| `ancho_mm` | `Width` (cabecera) | `860` | en mm, común a todas las bobinas del envío |
| `longitud_m` | `Length` | `7897.0` | en metros por bobina |
| `diametro_mm` | `Diameter` (cabecera) | `1250` | en mm, si aparece |

## Código de barras (CB almacén)

- **Dígitos**: 16
- **Fórmula**: `num_bobina[:8] + peso.zfill(4) + 4_dígitos_internos`
- Los **4 últimos dígitos** son internos del proveedor y **no figuran en el albarán** → se capturan escaneando la cartela física en almacén.
- **Prefijo verificable**: `71606461` + `0552` = `716064610552` (12 dígitos)

## Corrección automática `_corregir_holmen`

El scan puede leer el `Delivery Note` junto al `Waybill` adyacente, generando 8+ dígitos. La corrección conserva solo los **7 primeros**.

Ejemplo: `12917839` (8 díg.) → `1291378` (7 díg.)

El `Purchase Order` (4 dígitos) aparece en un óvalo azul que el OCR puede leer mal — se avisa al usuario en la UI pero no se corrige automáticamente.

## Muestra real (albarán 1291378)

```json
{
  "proveedor": "HOLMEN",
  "num_albaran": "1291378",
  "fecha": "2024-05-06",
  "ordenes": [{
    "orden_compra": "3683",
    "bobinas": [
      { "num_bobina": "71606461", "peso_bruto_kg": 552, "ancho_mm": 860, "longitud_m": 7897.0, "diametro_mm": 1250 },
      { "num_bobina": "71606462", "peso_bruto_kg": 552, "ancho_mm": 860, "longitud_m": 7906.0, "diametro_mm": 1250 }
    ]
  }]
}
```
