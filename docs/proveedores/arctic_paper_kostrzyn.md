# Arctic Paper Kostrzyn — Packing List

## Identificación
- **Nombre en PDF**: Arctic Paper Kostrzyn S.A.
- **Tipo de documento**: Packing List / Delivery Note
- **Idioma**: inglés
- **Páginas típicas**: 1–2
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán | `443049-1` | puede incluir guión |
| `orden_compra` | Customer PO | `MAGSICDEPAP202604072-BELIN` | |
| `num_bobina` | **Unit Code / Reel No** | `311220875` | **9 dígitos** |
| `cb_proveedor` | — | `null` | el Unit Code ES el CB (9 díg.) |
| `peso_bruto_kg` | Gross Weight | `869` | ya en kg |
| `ancho_mm` | — | `null` | no figura consistentemente |
| `longitud_m` | Length | `12339.0` | en metros |
| `diametro_mm` | — | `null` | |

## Código de barras (CB almacén)

- **Dígitos**: 9
- **Fórmula**: `num_bobina` directamente (Unit Code = CB completo)
- **Ejemplo**: `311220875`

> Mismo formato de dígitos que **Amber** (9 dígitos). Verificar con el almacén si comparten el mismo lector.

## Muestra real (albarán 443049-1)

```json
{
  "proveedor": "Arctic Paper Kostrzyn S.A.",
  "num_albaran": "443049-1",
  "fecha": "2026-05-07",
  "ordenes": [{
    "orden_compra": "MAGSICDEPAP202604072-BELIN",
    "bobinas": [
      { "num_bobina": "311220875", "peso_bruto_kg": 869, "longitud_m": 12339.0 },
      { "num_bobina": "311220876", "peso_bruto_kg": 868, "longitud_m": 12339.0 }
    ]
  }]
}
```

## Estado

- **CB sin validar en almacén** — confirmar longitud 9 dígitos con la pistola escáner.
