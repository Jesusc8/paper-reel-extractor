# Lecta — Delivery Note / Packing List

## Identificación
- **Nombre en PDF**: Lecta / Cartiere del Garda S.p.A. / Creator Coated / "GARDA CARTIERE" (albaranes desde 2026-12; sin la palabra Lecta)
- **Nombre normalizado**: `Cartiere del Garda (Lecta)` (`_normalizar_proveedor` en extractor.py), para que valgan todas las reglas de `LECTA`
- **Documento**: "LISTA DE PESOS" (mismo formato en Lecta y Garda)
- **Tipo de documento**: Delivery Note / Albarán
- **Idioma**: italiano/inglés
- **Páginas típicas**: 1–2
- **PDF**: texto seleccionable

## Campos extraídos

| Campo sistema | Campo en PDF | Ejemplo | Notas |
|---|---|---|---|
| `num_albaran` | Número de albarán | `480624990` | |
| `orden_compra` | Ref. Cli. | `15325` / `20063` | NO "Pedido - Posición" |
| `num_bobina` | **Bulto** / Contenido Bulto | `50510500265333` | **14 dígitos**; NO el Lote (10 díg.) |
| `cb_proveedor` | — | `null` | el código de bobina ES el CB (14 díg.) |
| `peso_bruto_kg` | Gross Weight | `1242` | ya en kg |
| `ancho_mm` | — | `null` | no figura consistentemente |
| `longitud_m` | Length | `11700.0` | en metros |
| `diametro_mm` | — | `null` | |

## Código de barras (CB almacén)

- **Dígitos**: 14
- **Fórmula**: `num_bobina` directamente (código central de la cartela = CB completo)
- **Ejemplo**: `50510500265333`

> En la cartela, escanear el código **"Numero de bobina"** (centro, 14 díg.). El **IFRA** de junto al peso (16 díg.) no sirve para identificar la bobina.

### IFRA de la cartela (analizado el 2026-12-17)

IFRA = 8 díg. desconocidos + **peso bruto (4)** + `1000`. Comprobado con la cartela
`cartelas/Garda_Creator.JPG`, que es de una bobina del albarán `Garda_cartiere.pdf`:

| Cartela | Numero de bobina | IFRA | Albarán (Bulto · Lote · Peso Bruto) |
|---|---|---|---|
| Garda_Creator.JPG | `50510500276526` | `34900682` `1362` `1000` | `50510500276526` · `0017816736` · 1.362 KG |
| Lecta.jpeg | `50510500266320` | `31121684` `1214` `1000` | (no está en ningún albarán de prueba) |

- El peso del IFRA = Peso Bruto del albarán (1362 = 1362).
- Los 8 primeros dígitos **no salen del albarán** (ni del Bulto, ni del Lote, ni del pedido).
- Los 4 últimos son `1000` en las dos cartelas.
- Tampoco se puede identificar la bobina por el peso, porque se repite dentro del mismo albarán (1362 kg aparece en `…276526` y en `…276527`).
- Por eso el CB es el "Numero de bobina" (= Bulto), y el peso se compara a ojo con el aviso verde.
- En el escaneo solo se admiten **exactamente 14 dígitos**. Cualquier código más largo (el IFRA u otro) da "✕ Código no válido" y no confirma nada (`smSoloLargoExacto` en app.js).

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
