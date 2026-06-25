# Manual de Recepción de Albaranes de Bobinas de Papel

**Sistema**: Extractor Automático de Albaranes — Jomagar  
**Versión**: 2026-06-22  
**Uso**: referencia portátil para operarios de almacén y técnicos

---

## Índice

1. [Flujo de trabajo](#1-flujo-de-trabajo)
2. [Campos del sistema](#2-campos-del-sistema)
3. [Fabricantes y formatos de CB](#3-fabricantes-y-formatos-de-cb)
4. [Errores frecuentes de extracción](#4-errores-frecuentes-de-extracción)
5. [Escenarios especiales](#5-escenarios-especiales)
6. [Tabla rápida de referencia](#6-tabla-rápida-de-referencia)

---

## 1. Flujo de trabajo

```
PDF del proveedor
      │
      ▼
  /upload (Flask)
      │
      ├─ PDF con texto → envía texto a GPT
      └─ PDF escaneado → convierte a imagen(es) → envía a GPT Vision
                                    │
                                    ▼
                         Correcciones por proveedor
                         (Sappi IFRA, Norske sufijo,
                          Holmen 7 dígitos, etc.)
                                    │
                                    ▼
                         Validación de totales
                         (compara bobinas extraídas
                          vs fila Grand Total del doc.)
                                    │
                                    ▼
                         Interfaz web: tarjetas por OC
                                    │
                         ┌──────────┴──────────┐
                         ▼                     ▼
                   Escaneo CB             Subir a FileMaker
                   (cartela física)       (mapeo de campos)
```

---

## 2. Campos del sistema

| Campo | Tipo | Descripción |
|---|---|---|
| `proveedor` | str | Nombre del fabricante según el albarán |
| `num_albaran` | str | Número de albarán o packing list |
| `fecha` | str | YYYY-MM-DD |
| `orden_compra` | str | Referencia del cliente en el albarán |
| `num_bobina` | str | Identificador del rollo (varía por proveedor) |
| `peso_bruto_kg` | float | Peso bruto en kg (siempre en kg, nunca en toneladas) |
| `ancho_mm` | int\|null | Ancho del rollo en mm |
| `longitud_m` | float\|null | Longitud en metros |
| `diametro_mm` | int\|null | Diámetro en mm |
| `cb_proveedor` | str\|null | Código impreso por el proveedor usado para construir el CB |
| `codigo_cb` | str\|null | CB final de almacén (construido por el sistema) |

### Rangos normales de bobinas de papel

| Campo | Mínimo | Máximo típico | Señal de error |
|---|---|---|---|
| `peso_bruto_kg` | 400 kg | 2 000 kg | < 100 o > 9 999 |
| `longitud_m` | 5 000 m | 35 000 m | < 100 o > 50 000 |
| `ancho_mm` | 500 mm | 1 600 mm | < 200 o > 3 000 |

---

## 3. Fabricantes y formatos de CB

### 3.1 Sappi — Weight List

- **Idioma**: inglés  
- **PDF**: texto seleccionable  
- **num_bobina**: `Package No.` — 14 dígitos (reconstruido desde IFRA)  
- **cb_proveedor**: columna `IFRA/EUGROPA1` — 12 dígitos (fuente fiable)  
- **CB almacén**: 12 dígitos = IFRA directamente  
- **Corrección automática**: `Package No = "6" + IFRA[0:7] + "0" + IFRA[7] + sufijo_batch(4)`  
- **Ancho/Long/Diam**: null (no figuran en el weight list)

```
IFRA: 309086141080
 CB:  309086141080   (12 dígitos, igual al IFRA)
```

---

### 3.2 Burgo Sarego — Packing List (Italia)

- **Idioma**: italiano/inglés  
- **PDF**: texto seleccionable  
- **Campo albaran**: `CARICO/LOAD`  
- **Campo OC**: `RIF. CLIENTE / CUSTOMER REF`  
- **num_bobina**: columna `N.Rotolo` — 8 dígitos  
- **Peso en PDF**: toneladas con coma (`1,264` → 1 264 kg)  
- **CB almacén**: 12 dígitos = `num_bobina(8) + peso.zfill(4)`

```
N.Rotolo: 11609911   Peso: 1264 kg
CB: 11609911 + 1264 = 116099111264
```

---

### 3.3 Burgo Ardennes — Packing List (Bélgica)

- **Idioma**: francés/inglés  
- **PDF**: texto seleccionable (multi-página)  
- **Campo albaran**: `No.Chargement/LOAD` — 9 dígitos empezando por `0`  
- **Campo OC**: `REFERENCE CLIENT / CUSTOMER REF`  
- **num_bobina**: columna `N.Bobines` — 8 dígitos numéricos puros  
  > Los códigos `B16…` del PDF son barcodes del proveedor, NO el N.Bobines  
- **Peso en PDF**: columna `Net Kg` — ya en kg  
- **CB almacén**: 12 dígitos = `num_bobina(8) + peso.zfill(4)`

```
N.Bobines: 11507331   Peso: 768 kg
CB: 11507331 + 0768 = 115073310768
```

---

### 3.4 Norske Skog — Delivery Note

- **Idioma**: inglés  
- **PDF**: escaneado (modo visión forzado aunque tenga texto — tabla multi-columna)  
- **Campo albaran**: `Delivery no`  
- **Campo OC**: `Customer ref`  
- **num_bobina**: `Package no` — **16 dígitos** — ya es el CB completo  
- **Peso en PDF**: columna `Weight` en toneladas (`1.352` → 1 352 kg)  
- **CB almacén**: 16 dígitos = `num_bobina` directamente  
- **Estructura**: `Package no = nb(8) + peso(4) + lote(4)`

```
Package no: 4120236313521001
CB:         4120236313521001   (16 dígitos, igual al Package no)
```

> **Corrección automática**: si GPT lee 17 dígitos (absorbe primer dígito del Weight adyacente), se toman los primeros 16.  
> **Sufijo de lote** (últimos 4 díg.) constante por envío. Si alguna bobina difiere → aviso en UI.

---

### 3.5 Holmen — Loading Specification

- **Idioma**: inglés  
- **PDF**: escaneado  
- **Campo albaran**: `Delivery Note` — **7 dígitos**  
- **Campo OC**: `Purchase Order` — 4 dígitos (en óvalo azul, puede tener error OCR)  
- **num_bobina**: `Package Number` — 8 dígitos  
- **Peso**: `Gross Weight` — ya en kg  
- **Ancho/Diam**: cabecera del documento (comunes a todas las bobinas)  
- **CB almacén**: 16 dígitos = `num_bobina(8) + peso.zfill(4) + 4_internos`  
  > Los 4 últimos dígitos NO figuran en el albarán → escanear cartela física

```
Package Number: 71606461   Peso: 552 kg
Prefijo CB:  71606461 + 0552 = 716064610552   (12 dígitos verificables)
CB completo: 716064610552XXXX   (4 dígitos internos del proveedor)
```

> **Corrección automática**: Delivery Note > 7 dígitos → se trunca a 7.

---

### 3.6 Stora Enso — Packing List (neerlandés)

- **Idioma**: neerlandés  
- **PDF**: escaneado  
- **Campo OC**: `Bestelnummer`  
- **num_bobina**: `Rollnummer` — 8 dígitos  
- **Peso**: `Gewicht (KG)` — punto como miles: `1.064` → 1 064 kg  
- **Ancho**: `Breedte` — en mm (convertir si viene en cm: ×10)  
- **Longitud**: `Lengte (M)` — punto como miles: `27.996` → 27 996 m  
- **CB almacén**: 16 dígitos = `num_bobina(8) + peso.zfill(4) + 4_internos`

```
Rollnummer: 31401625   Peso: 1064 kg
Prefijo CB: 31401625 + 1064 = 314016251064   (12 dígitos verificables)
```

---

### 3.7 Smurfit Westrock — Albarán

- **Idioma**: español  
- **PDF**: texto seleccionable  
- **Campo albaran**: `Numero de envío`  
- **Campo OC**: `Su no. de pedido`  
- **num_bobina**: `Package nº` — **16 dígitos** — ya es el CB completo  
- **Peso**: `Cantidad t` — toneladas con punto como miles: `1.113` → 1 113 kg  
- **Longitud**: `Long. m` — notación europea: `26.114` → 26 114 m  
- **CB almacén**: 16 dígitos = `num_bobina` directamente

```
Package nº: 1476740211131069
CB:         1476740211131069   (16 dígitos)
```

---

### 3.8 UPM — Albarán / Delivery Note

- **Idioma**: español o inglés  
- **PDF**: texto seleccionable  
- **Campo albaran**: `Nº de albarán`  
- **Campo OC**: `Nº de expedición`  
- **num_bobina**: columna `Número de Bulto` — **últimos 8 dígitos** (el campo completo tiene ceros iniciales)  
  > **NO usar** la columna `Código UIC` — es un código diferente  
- **Peso**: `Peso Bruto` — toneladas con coma: `1,245` → 1 245 kg  
- **Longitud**: `Metros` — punto como miles: `23.726` → 23 726 m  
- **CB almacén**: 16 dígitos = `num_bobina(8) + peso.zfill(4) + 4_internos`

```
Número de Bulto: 0000000061513613  →  num_bobina: 61513613
Peso: 1245 kg
Prefijo CB: 61513613 + 1245 = 615136131245   (12 dígitos verificables)
```

---

### 3.9 Perlen Papier AG — Delivery Note

- **Idioma**: inglés/alemán  
- **PDF**: texto seleccionable  
- **num_bobina**: `Reel no.` — **10 dígitos** — ya es el CB completo  
- **CB almacén**: 10 dígitos = `num_bobina` directamente

```
Reel no.: 1445039235
CB:       1445039235   (10 dígitos)
```

---

### 3.10 Arctic Paper Grycksbo (G-Print) — Packing List

- **Idioma**: inglés  
- **PDF**: texto seleccionable  
- **num_bobina**: `Unit Code` — **14 dígitos** — ya es el CB completo  
- **CB almacén**: 14 dígitos = `num_bobina` directamente

```
Unit Code: 60021972021817
CB:        60021972021817   (14 dígitos)
```

---

### 3.11 Arctic Paper Kostrzyn — Packing List

- **Idioma**: inglés  
- **PDF**: texto seleccionable  
- **num_bobina**: `Unit Code / Reel No` — **9 dígitos**  
- **CB almacén**: 9 dígitos = `num_bobina` directamente  
- **Estado**: CB sin validar en almacén

```
Reel No: 311220875
CB:      311220875   (9 dígitos — misma longitud que Amber)
```

---

### 3.12 Steinbeis Papier — Weight List (formato gigante)

- **Idioma**: alemán/inglés  
- **PDF**: escaneado — **1 página de gran formato ~64×90 cm** (≈A1)  
  > El extractor divide automáticamente en 3 tiras para mejorar la lectura OCR  
- **num_bobina**: `Reel No` — **14 dígitos** = 10 (reel) + 4 (peso)  
- **CB almacén**: 14 dígitos = `num_bobina[:10] + peso.zfill(4)` = `num_bobina` directamente  
- **Estado**: CB sin validar en almacén

```
Reel No: 62613254031183   →   nb[:10] = 6261325403 + peso 1183
CB:      62613254031183   (14 dígitos, igual al num_bobina)
```

---

### 3.13 Lecta / Cartiere del Garda — Delivery Note

- **Idioma**: italiano/inglés  
- **PDF**: texto seleccionable  
- **num_bobina**: código central del CB de la cartela — **14 dígitos**  
- **CB almacén**: 14 dígitos = `num_bobina` directamente  
- **Estado**: CB sin validar en almacén

```
Código bobina: 50510500265333
CB:            50510500265333   (14 dígitos)
```

---

### 3.14 Papelera del Oria — Packing List

- **Idioma**: español  
- **PDF**: escaneado  
- **num_bobina**: columna `Código Pack` — formato `OF-lote-seq` (ej: `35278-1-0001`)  
- **cb_proveedor**: campo `Palet Número` (ej: `26/2302-0002`) — necesario para el CB  
- **Longitud**: columna `Metro Lineal` — frecuentemente ilegible → null aceptable  
- **CB almacén**: 20 dígitos — fórmula especial en desarrollo  
- **Estado**: caso especial, pendiente validación completa

---

### 3.15 Papelera Guipuzcoana de Zicuñaga — Albarán

- **Idioma**: español  
- **PDF**: texto seleccionable  
- **num_bobina**: `Nº REF` — **7 dígitos**  
- **CB almacén**: 8 dígitos = `"0" + num_bobina`

```
Nº REF: 8222321
CB:     08222321   (8 dígitos = "0" + 7 dígitos)
```

---

## 4. Errores frecuentes de extracción

### 4.1 Escenario A — Peso confundido con número de CB o reel

**Qué ocurre**: el sistema OCR/GPT asigna el número de cartela (reel number) al campo `peso_bruto_kg` y el peso real al campo `num_bobina`. Esto sucede cuando las columnas del PDF están juntas o el OCR pierde el encabezado.

**Señales de detección**:
- `peso_bruto_kg` > 9 999 → claramente no es un peso de bobina de papel
- `peso_bruto_kg` < 100 → demasiado ligero para una bobina
- `num_bobina` contiene solo 3–4 dígitos cuando se esperan 8–16
- El valor de `peso_bruto_kg` coincide en longitud con el `num_bobina` esperado para ese proveedor

**Cómo lo muestra la UI**:
- Aviso naranja en la bobina afectada: "Peso sospechoso: N kg (fuera de rango 100–9 999)"
- Aviso naranja: "Nº bobina: N díg. (se esperan X)"

**Acción**: verificar manualmente en el PDF original usando el botón **Ver PDF**. Corregir el valor antes de subir a FileMaker.

**Ejemplo**:
```
PDF columnas: [Package No]  [Gross Weight]
GPT lee:      peso=14 díg. (es el Package No)
              num_bobina=1183 (es el peso en gramos o kg)
```

---

### 4.2 Escenario B — Documento con doble código o doble peso por bobina

**Qué ocurre**: el albarán del proveedor incluye **dos identificadores distintos** por bobina (ej: código interno y código de cartela) o **dos pesos** (bruto y neto) y GPT elige el incorrecto.

**Casos conocidos**:
| Proveedor | Código correcto | Código a ignorar |
|---|---|---|
| UPM | Número de Bulto (últimos 8 dígitos) | Código UIC — NO usar |
| Sappi | IFRA/EUGROPA1 (12 díg., `cb_proveedor`) → reconstruye Package No | Package No OCR (puede ser erróneo) |
| Burgo Ardennes | N.Bobines (8 díg. numéricos) | Códigos `B16…` impresos (barcode del proveedor) |
| Steinbeis | Reel No (14 díg. que incluye peso) | Número de lote de fabricación (diferente) |

**Señales de detección**:
- Longitud de `num_bobina` incorrecta para el proveedor (aviso automático)
- `codigo_cb` construido no coincide con el patrón esperado
- Al escanear la cartela física, el pistola no reconoce el CB → el prefijo de 12 dígitos no bate

**Acción**: comparar con el PDF original y con la cartela física del rollo.

---

### 4.3 Otros errores comunes

| Error | Causa | Corrección automática |
|---|---|---|
| Norske Skog: Package No de 17 dígitos | GPT absorbe 1 dígito del Weight adyacente | Sí — trunca a 16 |
| Holmen: Delivery Note de 8+ dígitos | OCR lee Waybill adyacente | Sí — trunca a 7 |
| Burgo Ardennes: OC duplicada | GPT crea entrada separada por página | Sí — fusiona |
| Norske: sufijo de lote erróneo | OCR confunde dígito en imagen | Sugerencia en UI (no automática) |
| Oria: longitud = diámetro | GPT confunde columnas en scan ilegible | Sí — descarta longitud_m |
| Steinbeis: bobinas faltantes | PDF página gigante, imagen muy comprimida | Sí — división en 3 tiras |

---

## 5. Escenarios especiales

### 5.1 PDFs escaneados vs texto seleccionable

El sistema detecta automáticamente el tipo:
- Si el PDF tiene ≥ 200 caracteres de texto → modo texto (más rápido, sin errores OCR)
- Si tiene < 200 caracteres → modo visión (convierte a imágenes PNG a 300 DPI)
- **Norske Skog**: siempre modo visión aunque tenga texto (tabla multi-columna)

### 5.2 Páginas de gran formato (> A3)

Si una página supera 4 000 px de altura a 300 DPI, el extractor la divide en **3 tiras horizontales a 150 DPI** con 30 pts de solape. Esto mejora la resolución efectiva de 57 DPI a 81 DPI y permite que GPT lea cada sección con mayor precisión.

Fabricantes afectados conocidos: **Steinbeis** (página 64×90 cm).

### 5.3 Albaranes con múltiples órdenes de compra (OC)

Un solo albarán puede agrupar bobinas de varias OC. El sistema crea una tarjeta por OC en la interfaz. En FileMaker se insertará un registro por bobina con la OC correspondiente.

### 5.4 Totales del documento

Si el PDF incluye una fila de totales (`Grand Total`, `TOTALE`, etc.), el sistema la valida:
- Número de bultos declarado vs extraído
- Peso total declarado vs suma extraída (tolerancia ±5 kg)
- Si hay discrepancia → aviso naranja con el delta

Un delta negativo (ej: Δ -7 bobinas) indica que GPT no pudo extraer todas las filas del PDF.

---

## 6. Tabla rápida de referencia

| Fabricante | Dígitos num_bobina | CB almacén | Dígitos CB | Construido |
|---|---|---|---|---|
| Sappi | 14 | IFRA/EUGROPA1 | 12 | No (IFRA directo) |
| Burgo Sarego | 8 | nb + peso | 12 | Sí |
| Burgo Ardennes | 8 | nb + peso | 12 | Sí |
| Norske Skog | 16 | = num_bobina | 16 | No |
| Holmen | 8 | nb + peso + 4int | 16 | Parcial (4 escaner) |
| Stora Enso | 8 | nb + peso + 4int | 16 | Parcial (4 escaner) |
| Smurfit Westrock | 16 | = num_bobina | 16 | No |
| UPM | 8 | nb + peso + 4int | 16 | Parcial (4 escaner) |
| Perlen Papier | 10 | = num_bobina | 10 | No |
| Arctic Grycksbo | 14 | = num_bobina | 14 | No |
| Arctic Kostrzyn | 9 | = num_bobina | 9 | No (\*sin validar) |
| Steinbeis | 14 | = num_bobina | 14 | No (\*sin validar) |
| Lecta | 14 | = num_bobina | 14 | No (\*sin validar) |
| Oria | variable | fórmula especial | 20 | Sí (\*en desarrollo) |
| Zicuñaga | 7 | "0" + ref | 8 | Sí |

### Nota sobre los 4 dígitos internos (Holmen, Stora Enso, UPM)

Los 4 últimos dígitos del CB de 16 no figuran en ningún campo del albarán. Son internos del proveedor y se obtienen **escaneando la cartela física** en el momento de la recepción en almacén. El sistema verifica que los 12 primeros dígitos (prefijo) coincidan.

---

*Generado automáticamente desde los resultados de extracción del proyecto paper-reel-extractor.*  
*Última actualización: 2026-06-22*
