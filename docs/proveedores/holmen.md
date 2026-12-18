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
| `num_albaran` | `Delivery Note` | `12913782` | **8 dígitos** — ver corrección |
| `orden_compra` | `Purchase Order` | `3683` | 4 dígitos |
| `num_bobina` | **Package Number** | `71606461` | 8 dígitos |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | `Gross Weight` | `552` | ya en kg (entero) |
| *(solo comprobación)* | `Net Weight` | `548` | GPT lo pasa como `peso_neto_kg`; bruto − neto debe ser 4 kg, si no la fila se rechaza una vez. No se guarda |
| `ancho_mm` | `Width` (cabecera) | `860` | en mm, común a todas las bobinas del envío |
| `longitud_m` | `Length` | `7897.0` | en metros por bobina |
| `diametro_mm` | `Diameter` (cabecera) | `1250` | en mm, si aparece |

## Código de barras (CB almacén)

- **Dígitos**: 16
- **Fórmula**: `num_bobina[:8] + peso.zfill(4) + 4_dígitos_internos`
- Los **4 últimos dígitos** son internos del proveedor y **no figuran en el albarán** → se capturan escaneando la cartela física en almacén y se guardan con el resto del código.
- **Prefijo verificable**: `71606461` + `0552` = `716064610552` (12 dígitos)
- **Cartela real**: `71709324-0554-1072` ↔ Holmen 16490, Package `71709324`, Gross **554** (Net 550): el peso del código es el **bruto**.

## Corrección automática `_corregir_holmen`

El scan puede leer el `Delivery Note` junto al `Waybill` adyacente (10 dígitos), generando más de 8 dígitos. La corrección conserva solo los **8 primeros**. (Hasta el 2026-10-27 recortaba a 7 y perdía el último dígito.)

Ejemplo: `130726623000436779` → `13072662`

## Fotos tumbadas

En la prueba real del 2026-10-26 el albarán llegó como dos fotos apaisadas, con el texto girado 90° y sin EXIF: GPT desplazaba filas enteras (23 de 41 pesos mal; el bruto y el neto venían juntos de la fila vecina, así que la comprobación de 4 kg no lo detecta). `orientar_imagen` (extractor.py) las endereza antes de extraer: 0 de 41 fallos.

El `Purchase Order` (4 dígitos) aparece en un óvalo azul que el OCR puede leer mal — se avisa al usuario en la UI pero no se corrige automáticamente.

## Muestra real (albarán 12913782)

```json
{
  "proveedor": "HOLMEN",
  "num_albaran": "12913782",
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
