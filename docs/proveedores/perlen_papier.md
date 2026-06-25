# Perlen Papier AG — Packing List / Delivery Note

## Identificación
- **Nombre en PDF**: Perlen Papier AG
- **Tipo de documento**: Delivery Note / Packing List
- **Idioma**: inglés/alemán
- **Páginas típicas**: 1
- **PDF**: texto seleccionable o escaneado

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán/entrega | `80709553` | |
| `orden_compra` | Customer Order / referencia | `10935` | |
| `num_bobina` | **Reel no.** | `1445039235` | **10 dígitos** |
| `cb_proveedor` | — | `null` | el Reel no. ES el CB (10 díg.) |
| `peso_bruto_kg` | Gross Weight | `1184` | ya en kg |
| `ancho_mm` | Width | `860` | en mm |
| `longitud_m` | Length | `16960.0` | en metros |
| `diametro_mm` | Diameter | `1250` | en mm |

## Código de barras (CB almacén)

- **Dígitos**: 10
- **Fórmula**: `num_bobina` directamente (Reel no. = CB completo)
- **Ejemplo**: `1445039235`

## Muestra real (albarán 80709553)

```json
{
  "proveedor": "Perlen Papier AG",
  "num_albaran": "80709553",
  "fecha": "2025-06-25",
  "ordenes": [{
    "orden_compra": "10935",
    "bobinas": [
      { "num_bobina": "1445039235", "peso_bruto_kg": 1184, "ancho_mm": 860, "longitud_m": 16960.0, "diametro_mm": 1250 },
      { "num_bobina": "1445039237", "peso_bruto_kg": 1180, "ancho_mm": 860, "longitud_m": 16960.0, "diametro_mm": 1250 }
    ]
  }]
}
```
