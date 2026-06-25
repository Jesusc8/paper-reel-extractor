# Sappi — Weight List

## Identificación
- **Nombre en PDF**: Sappi Paper Holding GmbH / Sappi Galerie / Sappi Europe
- **Tipo de documento**: Weight List
- **Idioma**: inglés
- **Páginas típicas**: 1–2 (una tabla por envío)
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán / documento | `519328` | |
| `orden_compra` | Customer Order / referencia interna | `15251` | |
| `num_bobina` | **Package No.** | `63090861040242` | 14 dígitos — **reconstruido desde IFRA** |
| `cb_proveedor` | **IFRA/EUGROPA1** | `309086141080` | 12 dígitos — fuente fiable para el CB |
| `peso_bruto_kg` | Gross Weight (kg) | `1080` | ya en kg |
| `ancho_mm` | — | `null` | no figura en el weight list |
| `longitud_m` | Length (m) | `15591.0` | en metros, punto decimal |
| `diametro_mm` | — | `null` | no figura |

## Código de barras (CB almacén)

- **Dígitos**: 12
- **Fuente**: columna IFRA/EUGROPA1 (`cb_proveedor`) — el proveedor lo imprime directamente
- **Ejemplo**: `309086141080`

## Corrección automática `_corregir_sappi`

El OCR puede errar en el Package No (14 dígitos) pero lee bien el IFRA (12 dígitos, más corto).
El Package No se reconstruye desde el IFRA:

```
Package No = "6" + IFRA[0:7] + "0" + IFRA[7] + sufijo_batch(4 díg.)
```

Ejemplo:
```
IFRA       = "309086141080"
Package No = "6" + "3090861" + "0" + "4" + "1080"  →  "63090861041080"
```

El sufijo de batch (últimos 4 dígitos del Package No) se **autodetecta** desde las bobinas que ya son consistentes. Si ninguna es válida, se usa `"0242"` como fallback.

## Muestra real (albarán 519328)

```json
{
  "proveedor": "Sappi Paper Holding GmbH",
  "num_albaran": "519328",
  "fecha": "2026-04-23",
  "ordenes": [{
    "orden_compra": "15251",
    "bobinas": [
      { "num_bobina": "63090861040242", "cb_proveedor": "309086141080", "peso_bruto_kg": 1080, "longitud_m": 15591.0 },
      { "num_bobina": "63090862040242", "cb_proveedor": "309086241080", "peso_bruto_kg": 1083, "longitud_m": 15601.0 }
    ]
  }]
}
```

## Advertencias conocidas

- `ancho_mm`, `diametro_mm` siempre `null` — no están en el weight list de Sappi.
- El sufijo de batch es constante por envío; si el sistema devuelve `"0242"` revisar si el PDF tiene el Package No legible en alguna bobina.
