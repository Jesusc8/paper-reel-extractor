# Stora Enso — Packing List (neerlandés)

## Identificación
- **Nombre en PDF**: Stora Enso Langerbrugge N.V. / STORA ENSO
- **Tipo de documento**: Packing List (cabecera en neerlandés)
- **Idioma**: neerlandés
- **Páginas típicas**: 1–2
- **PDF**: escaneado → modo visión

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de entrega | `746459` | |
| `orden_compra` | `Bestelnummer` | `LMES600035 1` | referencia del pedido del cliente |
| `num_bobina` | **Rollnummer** | `31401625` | 8 dígitos |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | `Gewicht (KG)` | `1064` | notación europea con punto como miles: `1.064` → 1064 |
| `ancho_mm` | `Breedte` | `720` | en mm (convertir si viene en cm: ×10). **Obligatorio** |
| `longitud_m` | `Lengte (M)` | `27996.0` | punto como miles: `27.996` → 27996.0 m. **Obligatorio** |
| `diametro_mm` | `Diameter` | `1250` | en mm si aparece |

## Código de barras (CB almacén)

- **Dígitos**: depende del papel (`producto`)
  - **Publipress**: 12 exactos = `num_bobina[:8] + peso.zfill(4)`
  - **Newspress**: 16 = lo anterior + 4 dígitos finales (cartela `42155074 0870 1209`). No están en el albarán ni como dato en la cartela: no se validan, solo se guardan con el código
  - Otro papel: se trata como Publipress
  - Un camión trae un solo producto: el albarán ya viene con su nombre
- El peso de la cartela es el único del albarán expresado en kg (`Gewicht (KG)`).
- **Ejemplo**: `31401625` + `1064` = `314016251064`

## Notas de extracción

- La notación europea usa **punto como separador de miles** (no de decimales): `27.996` = 27996 m, `1.064` = 1064 kg. GPT debe interpretarlo correctamente con el contexto del PROMPT.
- `Breedte` puede venir en cm en algunos documentos; si es así se multiplica por 10 para obtener mm.

## Muestra real (albarán 746459)

```json
{
  "proveedor": "Stora Enso Langerbrugge N.V.",
  "num_albaran": "746459",
  "fecha": "2026-04-30",
  "ordenes": [{
    "orden_compra": "LMES600035 1",
    "bobinas": [
      { "num_bobina": "31401625", "peso_bruto_kg": 1064, "ancho_mm": 720, "longitud_m": 27996.0, "diametro_mm": 1250 },
      { "num_bobina": "31401635", "peso_bruto_kg": 1058, "ancho_mm": 720, "longitud_m": 27974.0, "diametro_mm": 1250 }
    ]
  }]
}
```
