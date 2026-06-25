# Smurfit Westrock — Albarán

## Identificación
- **Nombre en PDF**: Smurfit Westrock Paper Services B.V.
- **Tipo de documento**: Albarán
- **Idioma**: español
- **Páginas típicas**: 1–2
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | `Numero de envío` | `2392909` | |
| `orden_compra` | `Su no. de pedido` | `Po-841` | referencia del cliente |
| `num_bobina` | **Package nº** | `1476740211131069` | **16 dígitos** |
| `cb_proveedor` | — | `null` | el Package nº ES el CB (16 díg.) |
| `peso_bruto_kg` | `Cantidad t` | `1113` | en **toneladas** → ×1000 (punto como miles: `1.113`) |
| `ancho_mm` | `Ancho mm` | `820` | ya en mm |
| `longitud_m` | `Long. m` | `26114.0` | notación europea: `26.114` → 26114.0 m |
| `diametro_mm` | — | `null` | no figura |

## Código de barras (CB almacén)

- **Dígitos**: 16
- **Fórmula**: `num_bobina` directamente (Package nº = CB completo)
- **Ejemplo**: `1476740211131069`

## Notas de extracción

- Notación europea: punto como separador de miles, coma como decimal.
  - `1.113` t = 1113 kg
  - `26.114` m = 26114 m
- El Package nº de 16 dígitos ya es el CB de almacén completo (no requiere construcción).

## Muestra real (albarán 2392909)

```json
{
  "proveedor": "Smurfit Westrock Paper Services B.V.",
  "num_albaran": "2392909",
  "fecha": "2025-11-25",
  "ordenes": [{
    "orden_compra": "Po-841",
    "bobinas": [
      { "num_bobina": "1476740211131069", "peso_bruto_kg": 1113, "ancho_mm": 820, "longitud_m": 26114.0 },
      { "num_bobina": "1476740811171069", "peso_bruto_kg": 1117, "ancho_mm": 820, "longitud_m": 26114.0 }
    ]
  }]
}
```
