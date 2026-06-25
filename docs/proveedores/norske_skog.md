# Norske Skog — Delivery Note

## Identificación
- **Nombre en PDF**: Norske Skog / Norske Skog Golbey / Norske Skog Bruck
- **Tipo de documento**: Delivery Note / Weight List
- **Idioma**: inglés
- **Páginas típicas**: 1–2
- **PDF**: escaneado → modo visión (tabla multi-columna que PyMuPDF no desacopla bien)

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | `Delivery no` | `82479611` | |
| `orden_compra` | `Customer ref` | `16092` | |
| `num_bobina` | **Package no** | `4120236313521001` | **16 dígitos** — ya es el CB completo |
| `cb_proveedor` | — | `null` | el Package no ES el CB |
| `peso_bruto_kg` | `Weight` | `1352` | en **toneladas** → ×1000 |
| `ancho_mm` | `Width` | `860` | en mm |
| `longitud_m` | `Length` | `19500.0` | en metros |
| `diametro_mm` | `Diameter` | `1250` | en mm |

## Código de barras (CB almacén)

- **Dígitos**: 16
- **Fórmula**: `num_bobina` directamente (el Package no ya lo codifica todo)
- **Estructura interna**: `nb(8) + peso(4) + lote(4)`
- **Ejemplo**: `4120236313521001` → `41202363` (nb) + `1352` (peso) + `1001` (lote)

## Corrección automática `_corregir_norske`

GPT Vision puede absorber el primer dígito del campo `Weight` adyacente, generando **17 dígitos** en lugar de 16. La corrección toma los primeros 16.

Ejemplo: `41202363135210011` (17 díg.) → `4120236313521001` (16 díg.)

**Sufijo de lote**: dentro del mismo envío todas las bobinas comparten el mismo sufijo (últimos 4 dígitos). Si alguna difiere, la UI muestra una sugerencia de corrección (no se aplica automáticamente).

## Forzado de modo visión

Aunque Norske Skog tiene PDFs con texto seleccionable, la tabla usa **3 columnas paralelas por fila** (`Package no | Weight | Length`). PyMuPDF las extrae columna a columna (desacopladas), lo que hace que GPT asigne pesos incorrectos a cada bobina. Por eso el extractor **fuerza modo visión** para este proveedor.

## Muestra real (albarán 82479611)

```json
{
  "proveedor": "Norske Skog",
  "num_albaran": "82479611",
  "fecha": "2026-05-06",
  "ordenes": [{
    "orden_compra": "16092",
    "bobinas": [
      { "num_bobina": "4120236313521001", "peso_bruto_kg": 1352, "ancho_mm": 860, "longitud_m": 19500.0, "diametro_mm": 1250 },
      { "num_bobina": "4120236613481001", "peso_bruto_kg": 1348, "ancho_mm": 860, "longitud_m": 19500.0, "diametro_mm": 1250 }
    ]
  }]
}
```
