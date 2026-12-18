# Papelera del Oria — Packing List

## Identificación
- **Nombre en PDF**: PAPELERA DEL ORIA S.A. / Papelera del Oria
- **Tipo de documento**: Packing List
- **Idioma**: español
- **Páginas típicas**: 1–2
- **PDF**: escaneado → modo visión

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán | `45000` | |
| `orden_compra` | Referencia de fabricación | `35278 1` | derivado del Código Pack |
| `num_bobina` | **Código Pack** | `35278-1-0001` | formato `OF-lote-secuencia` |
| `cb_proveedor` | **Palet Número** | `26/2302-0002` | necesario para construir el CB de 20 dígitos |
| `peso_bruto_kg` | `Peso Bruto` | `935` | ya en kg |
| `ancho_mm` | `Ancho` | `900` | en mm |
| `longitud_m` | `Metro Lineal` | `null` | frecuentemente ilegible en el scan |
| `diametro_mm` | `Diámetro` | `125` | en mm |

## Código de barras (CB almacén)

- **Dígitos**: 20
- **Fórmula** (a partir de Código Pack `35278-1-0001` y Palet Número `26/2302-0002`):

```
CB = [Pack_dígitos[:6]] + [OF con "/"→"0", 7 díg.] + [Bob/Pack zfill(2)] + [Nº Pack zfill(2)] + [Pack_seq[-3:]]
   = "352781" + "2602302" + "00" + "02" + "001"
   = "35278126023020001"  (ajustar según la fórmula definitiva)
```

> **Nota**: la fórmula exacta está **en desarrollo** — caso especial pendiente de validación completa con el almacén. Ojo: el ejemplo de arriba suma 17 dígitos, no 20, y la cartela real revisada el 2026-10-27 imprime `352780126/230204002` (18 dígitos + "/"; O.F. `35278-1`, palet `26/2302`, Nº PACK 7, peso 903). Hacen falta más cartelas con su albarán.

## Corrección automática `_corregir_oria`

La columna `Metro Lineal` suele quedar ilegible en el scan. GPT puede confundirla con `Diámetro` (ej: ambas = 125). Si `longitud_m == diametro_mm`, se descarta `longitud_m` y se deja `null`.

## Advertencia

- El campo `Palet Número` (guardado en `cb_proveedor`) es **distinto** para cada bobina incluso si el Código Pack comparte la OF.
- `longitud_m` casi siempre `null` en este proveedor — el scan lo corta.

## Muestra real (albarán 45000)

```json
{
  "proveedor": "PAPELERA DEL ORIA",
  "num_albaran": "45000",
  "fecha": "2026-04-16",
  "ordenes": [{
    "orden_compra": "35278 1",
    "bobinas": [
      { "num_bobina": "35278-1-0001", "peso_bruto_kg": 935, "ancho_mm": 900, "longitud_m": null, "diametro_mm": 125, "cb_proveedor": "26/2302-0002" },
      { "num_bobina": "35278-1-0002", "peso_bruto_kg": 935, "ancho_mm": 900, "longitud_m": null, "diametro_mm": 125, "cb_proveedor": "26/2302-0002" }
    ]
  }]
}
```
