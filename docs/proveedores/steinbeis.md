# Steinbeis Papier — Weight List (formato gigante)

## Identificación
- **Nombre en PDF**: STEINBEIS PAPIER GmbH
- **Tipo de documento**: Weight List / Packing List
- **Idioma**: alemán/inglés
- **Páginas**: **1 página de gran formato** (~64×90 cm — equivalente a A1)
- **PDF**: escaneado → modo visión con **división automática en tiras**

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de orden/entrega | `1351887` | |
| `orden_compra` | Línea de pedido / customer ref | `15283` | |
| `num_bobina` | **Reel No / Bobina** | `62613254031183` | **14 dígitos** = 10 (reel) + 4 (peso) |
| `cb_proveedor` | — | `null` | construido en Python |
| `peso_bruto_kg` | Gross Weight | `1183` | ya en kg — los últimos 4 dígitos del num_bobina coinciden |
| `ancho_mm` | — | `null` | no figura en el formato actual |
| `longitud_m` | Length | `22000.0` | en metros |
| `diametro_mm` | — | `null` | |

## Código de barras (CB almacén)

- **Dígitos**: 14
- **Fórmula**: CB = `num_bobina` (Packaging no.) tal cual — ya lleva el peso bruto en los 4 últimos (`6261325403` + `1183` = `62613254031183`). Solo si GPT da 10 dígitos se completa con `peso_bruto_kg.zfill(4)`.
- **Qué escanear**: el código grande, abajo a la derecha de la cartela.
- **Comprobación en la extracción** (`_error_fila`): si los 4 últimos dígitos no son el Gross(kg) de la fila, GPT la relee.

## Problema de extracción: página gigante

El PDF es una **única página de 64×90 cm** escaneada. A 300 DPI genera una imagen de 7604×10702 píxeles (58 MB PNG), que OpenAI comprime a ~57 DPI efectivos → GPT pierde bobinas en la parte inferior.

**Solución aplicada**: el extractor detecta páginas con altura > 4000 px a 300 DPI y las divide en **3 tiras horizontales a 150 DPI** con 30 pts de solape. Cada tira entra a OpenAI a **81 DPI efectivos** y GPT lee solo ~6 bobinas por imagen.

## Muestra real (albarán 1351887, 12 de 19 bobinas — pendiente nuevo test con fix)

```json
{
  "proveedor": "STEINBEIS PAPIER",
  "num_albaran": "1351887",
  "fecha": "2026-04-27",
  "ordenes": [{
    "orden_compra": "15283",
    "bobinas": [
      { "num_bobina": "62613254031183", "peso_bruto_kg": 1183, "longitud_m": 22000.0 },
      { "num_bobina": "62613256021179", "peso_bruto_kg": 1179, "longitud_m": 22000.0 }
    ]
  }]
}
```

## Estado

- **CB sin validar en almacén** (proveedor pendiente según `PROVEEDORES_PENDIENTES`).
- Extraer el JSON actualizado con el fix de tiras para confirmar las 19 bobinas.
