# Papelera Guipuzcoana de Zicuñaga — Albarán

## Identificación
- **Nombre en PDF**: PAPELERA GUIPUZCOANA DE ZICUÑAGA, S.A.U.
- **Tipo de documento**: Albarán de entrega
- **Idioma**: español
- **Páginas típicas**: 1
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Nº Albarán | `2607VA06719` | puede incluir letras |
| `orden_compra` | Referencia pedido cliente | `2607VP02719/10000` | |
| `num_bobina` | **Nº REF** | `8222321` | **7 dígitos** numéricos |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | Peso Bruto | `879` | ya en kg |
| `ancho_mm` | — | `null` | no figura habitualmente |
| `longitud_m` | — | `null` | no figura |
| `diametro_mm` | — | `null` | |

## Código de barras (CB almacén)

- **Dígitos**: 8
- **Fórmula**: `"0" + num_bobina` (Nº REF de 7 dígitos con prefijo `0`)
- **Ejemplo**: `"0"` + `"8222321"` = `"08222321"`

## Muestra real (albarán 2607VA06719)

```json
{
  "proveedor": "PAPELERA GUIPUZCOANA DE ZICUÑAGA, S.A.U.",
  "num_albaran": "2607VA06719",
  "fecha": "2026-06-02",
  "ordenes": [{
    "orden_compra": "2607VP02719/10000",
    "bobinas": [
      { "num_bobina": "8222321", "peso_bruto_kg": 879 },
      { "num_bobina": "8222322", "peso_bruto_kg": 882 },
      { "num_bobina": "8222323", "peso_bruto_kg": 877 }
    ]
  }]
}
```
