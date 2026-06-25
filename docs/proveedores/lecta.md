# Lecta — Delivery Note / Packing List

## Identificación
- **Nombre en PDF**: Lecta / Cartiere del Garda S.p.A. / Creator Coated
- **Tipo de documento**: Delivery Note / Albarán
- **Idioma**: italiano/inglés
- **Páginas típicas**: 1–2
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán | `480624990` | |
| `orden_compra` | Customer PO / referencia | `15402077-20` | |
| `num_bobina` | **Código CB central** | `50510500265333` | **14 dígitos** |
| `cb_proveedor` | — | `null` | el código de bobina ES el CB (14 díg.) |
| `peso_bruto_kg` | Gross Weight | `1242` | ya en kg |
| `ancho_mm` | — | `null` | no figura consistentemente |
| `longitud_m` | Length | `11700.0` | en metros |
| `diametro_mm` | — | `null` | |

## Código de barras (CB almacén)

- **Dígitos**: 14
- **Fórmula**: `num_bobina` directamente (código central de la cartela = CB completo)
- **Ejemplo**: `50510500265333`

> Usar el **código del CB central de la cartela física**, no el código de lote secundario que también puede aparecer en el PDF.

## Muestra real (albarán 480624990)

```json
{
  "proveedor": "Lecta (Cartiere del Garda S.p.A.)",
  "num_albaran": "480624990",
  "fecha": "2026-04-14",
  "ordenes": [{
    "orden_compra": "15402077-20",
    "bobinas": [
      { "num_bobina": "50510500265333", "peso_bruto_kg": 1242, "longitud_m": 11700.0 },
      { "num_bobina": "50510500265334", "peso_bruto_kg": 1240, "longitud_m": 11700.0 }
    ]
  }]
}
```

## Estado

- **CB sin validar en almacén** (proveedor pendiente según `PROVEEDORES_PENDIENTES`).
