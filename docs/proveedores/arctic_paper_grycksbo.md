# Arctic Paper Grycksbo (G-Print) — Packing List

## Identificación
- **Nombre en PDF**: Arctic Paper Grycksbo AB / G-Print
- **Tipo de documento**: Packing List / Delivery Note
- **Idioma**: inglés
- **Páginas típicas**: 1–2
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán | `440602-1` | puede incluir guión |
| `orden_compra` | Customer PO / referencia | `MAGSICDEPAP202603153 - BELIN` | referencia larga del cliente |
| `num_bobina` | **Unit Code** | `60021972021817` | **14 dígitos** |
| `cb_proveedor` | — | `null` | el Unit Code ES el CB (14 díg.) |
| `peso_bruto_kg` | Gross Weight | `1092` | ya en kg |
| `ancho_mm` | Width | `860` | en mm |
| `longitud_m` | Length | `13864.0` | en metros |
| `diametro_mm` | — | `null` | no figura habitualmente |

## Código de barras (CB almacén)

- **Dígitos**: 14
- **Fórmula**: `num_bobina` directamente (Unit Code = CB completo)
- **Ejemplo**: `60021972021817`

## Muestra real (albarán 440602-1)

```json
{
  "proveedor": "Arctic Paper Grycksbo",
  "num_albaran": "440602-1",
  "fecha": "2026-04-13",
  "ordenes": [{
    "orden_compra": "MAGSICDEPAP202603153 - BELIN",
    "bobinas": [
      { "num_bobina": "60021972021817", "peso_bruto_kg": 1092, "ancho_mm": 860, "longitud_m": 13864.0 },
      { "num_bobina": "60021973021817", "peso_bruto_kg": 1090, "ancho_mm": 860, "longitud_m": 13864.0 }
    ]
  }]
}
```
