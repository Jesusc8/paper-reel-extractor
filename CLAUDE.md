# paper-reel-extractor

Extractor automático de albaranes de bobinas de papel en PDF.
Utiliza GPT-5.2 (visión) para leer documentos escaneados e importar los datos
directamente a FileMaker Server vía Data API REST.
Incluye interfaz web Flask con flujo completo: extracción → verificación → escaneo CB → FM.

## Stack

- Python 3.12+ · venv en `venv/` · build con PyInstaller → `dist/AlbaranesJomagar/`
- `openai` >= 1.0 — GPT-5.2 vision, JSON mode, `max_completion_tokens=8192`, `temperature=0`
- `pymupdf` (fitz) — conversión PDF → imagen PNG a 300 DPI
- `pydantic` v2 — validación del esquema de respuesta
- `python-dotenv` — variables de entorno desde `.env` (ver `.env.example`)
- `flask` 3.1+ — interfaz web con carga de PDF por arrastrar/soltar
- `waitress` — servidor WSGI de producción para Windows
- `requests` — cliente HTTP para FileMaker Data API REST

## Estructura

```
paper-reel-extractor/
├── modelos.py           # Pydantic: Bobina, OrdenCompra, AlbaranExtraido, TotalesDocumento
├── extractor.py         # Lógica de extracción OCR + correcciones por proveedor
├── validators.py        # Validación de totales, sugerencias Norske, avisos de bobina
├── app.py               # Flask: rutas /upload /fm/fields /fm/insert
├── fm_client.py         # FMClient — contexto de sesión FileMaker Data API
├── server.py            # Punto de entrada Waitress (producción / NSSM)
├── main.py              # CLI batch: procesa todos los PDFs de albaranes_prueba/
├── prompts/
│   └── extractor.txt    # PROMPT de extracción (editar aquí, sin tocar Python)
├── templates/
│   └── index.html       # SPA HTML (CSS/JS en static/)
├── static/
│   ├── app.css          # Estilos de la interfaz web
│   └── app.js           # Lógica frontend: upload, escaneo, FM modal
├── albaranes_prueba/    # PDFs de prueba (no incluidos en el build)
└── resultados/          # Salida de main.py
```

## Despliegue en servidor Windows

```
build.ps1              # Genera dist/AlbaranesJomagar/ en el PC de desarrollo
instalar-servicio.ps1  # Instala y arranca como servicio Windows con NSSM (en el servidor)
```

## Variables de entorno (.env)

```
OPENAI_API_KEY=sk-proj-...

# FileMaker Data API
FM_SERVER=https://10.20.0.30
FM_DATABASE=ERP_JOMAGAR
FM_USER=admin
FM_PASSWORD=...
FM_LAYOUT_OC=Lineas_Orden_Compra DEV
```

## Uso

```bash
# Interfaz web (recomendado)
python app.py          # arranca en http://localhost:5000

# Procesar todos los PDFs en albaranes_prueba/ (CLI)
python main.py

# Probar solo Sappi
python test_sappi.py
```

## Rutas Flask

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/` | Interfaz web (SPA) |
| `POST` | `/upload` | Recibe PDF, extrae albarán, devuelve JSON |
| `GET` | `/fm/fields` | Devuelve lista de campos del layout `FM_LAYOUT_OC` |
| `POST` | `/fm/insert` | Inserta registros en FileMaker (uno por bobina) |

### POST /fm/insert — cuerpo esperado
```json
{
  "records": [
    { "NombreCampoFM1": "valor1", "NombreCampoFM2": 1234 },
    ...
  ]
}
```
Devuelve `{ "inserted": N, "record_ids": [...], "errors": [...] }`.

## Flujo de la interfaz web

1. El usuario arrastra un PDF o lo selecciona con el explorador.
2. Se envía a `/upload` → extracción GPT-4o Vision → tarjetas por Orden de Compra.
3. **Ver JSON** — modal oscuro con syntax highlight, copiar y descargar.
4. **Subir a FileMaker** — modal claro con tabla de mapeo de campos:
   - La primera vez carga `/fm/fields` y muestra dropdowns para mapear
     cada dato del albarán al campo FM correspondiente.
   - El mapeo se guarda en `localStorage` (`fm_field_mapping_v1`).
   - Llama a `/fm/insert` y muestra los record IDs resultantes.

## Modelos de datos

### Bobina
| Campo | Tipo | Descripción |
|---|---|---|
| `num_bobina` | str | Identificador del rollo (Package No, N.Rotolo, N.Bobines…) |
| `peso_bruto_kg` | float | Peso bruto en kg |
| `ancho_mm` | int \| None | Ancho del rollo en mm (null si no figura en el documento) |
| `longitud_m` | float \| None | Longitud del rollo en metros (null si no figura) |
| `diametro_mm` | int \| None | Diámetro del rollo en mm (null si no figura) |
| `cb_proveedor` | str \| None | CB tal como lo muestra el proveedor en el PDF. `None` → se construye en Python |

### OrdenCompra
| Campo | Tipo | Descripción |
|---|---|---|
| `orden_compra` | str | Referencia del cliente en el albarán |
| `bobinas` | list[Bobina] | Rollos de esta OC |
| `num_bobinas` | int (prop.) | Total de bobinas |
| `longitud_total_m` | float (prop.) | Suma de longitudes en metros |
| `peso_total_kg` | float (prop.) | Suma de pesos brutos en kg |

### AlbaranExtraido
| Campo | Tipo | Descripción |
|---|---|---|
| `proveedor` | str | Nombre del fabricante |
| `num_albaran` | str | Número del albarán o packing list |
| `fecha` | str | YYYY-MM-DD |
| `ordenes` | list[OrdenCompra] | Agrupación por OC (normalmente una, puede ser varias) |
| `todas_bobinas` | list[Bobina] (prop.) | Todas las bobinas de todas las OC |
| `num_bobinas` | int (prop.) | Total global |
| `longitud_total_m` | float (prop.) | Total global en metros |
| `peso_bruto_total_kg` | float (prop.) | Total global en kg |

## Lógica del código de barras (codigo_cb)

El `codigo_cb` se captura escaneando la cartela física en el modal de llegada.
El sistema valida que los dígitos conocidos del albarán coincidan con el prefijo del CB escaneado.
Fuente: *Análisis relación Cartelas y Albarán de Proveedores de Papel* (documento interno).

| Proveedor | Dígitos | Fórmula / validación en escaneo |
|---|---|---|
| **Sappi** | 12 | `cb_proveedor` exacto (IFRA/EUGROPA1, 12 díg.) |
| **Burgo Sarego / Ardennes** | 12 | `nb[:8] + peso.zfill(4)` — exacto |
| **Smurfit Westrock** | 16 | `num_bobina` Package No exacto (16 díg.) |
| **Norske Skog** | 16 | `num_bobina` Package No exacto — ya codifica nb(8)+peso(4)+interno(4) |
| **The Navigator Company** | 8 | `num_bobina` exacto (8 díg.) |
| **Perlen Papier** | 10 | `num_bobina` Reel no. exacto (10 díg.) |
| **G-Print / Arctic Paper Grycksbo** | 14 | `num_bobina` Unit Code exacto (14 díg.) |
| **Arctic Paper Kostrzyn** | 16 | `cb_proveedor` IFRA exacto (16 díg.) — fórmula: `"119" + nb[4:] + peso.zfill(4) + "5002"` |
| **Amber** | 9 | `num_bobina` Unit Code exacto (9 díg.) |
| **LECTA** | 14 | `num_bobina` exacto (14 díg.) |
| **Steinbeis** | 14 | `nb[:10] + peso.zfill(4)` — exacto |
| **Stora Enso** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |
| **UPM** | 16 | prefijo: `num_bobina[:8] + peso.zfill(4)` + 4 díg. internos. `num_bobina` = últimos 8 dígitos del Número de Bulto (NO el Código UIC) |
| **HOLMEN** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |
| **LEIPA** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |
| **ORIA** | 20 | caso especial — pendiente de definición (ver nota) |
| **Papelera Guipuzcoana de Zicuñaga** | 8 | `"0" + Nº REF (7 díg.)` — exacto |
| **PAPRESA** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |

> **Nota Norske**: el Package No de 16 dígitos del albarán ya es el CB completo (nb(8)+peso(4)+interno(4)).
> **Nota Stora/UPM/Holmen/LEIPA**: los 4 últimos dígitos son internos del proveedor, no están en el albarán. Se capturan escaneando la cartela física.
> **Nota peso 3 dígitos**: si el peso tiene solo 3 dígitos, se añade un 0 a la izquierda antes de concatenar.
> **Nota ORIA**: CB de 20 dígitos = Orden de Fabricación + número interno. Caso especial pendiente.

## Flujo de extracción

1. PyMuPDF intenta extraer texto seleccionable del PDF.
2. Si el texto extraído es menor de 200 caracteres (PDF escaneado),
   convierte cada página a PNG a 300 DPI y envía las imágenes a GPT-4o.
3. GPT-4o responde con JSON agrupado por OC según el PROMPT de `extractor.py`.
4. Se aplican correcciones automáticas por proveedor.
5. Se validan longitudes de `num_bobina` y se avisa si hay anomalías.

## FileMaker Data API (fm_client.py)

`FMClient` se usa como context manager (`with FMClient() as fm:`):
- `login()` — POST `/fmi/data/v1/databases/{db}/sessions` con Basic Auth
- `logout()` — DELETE sesión en `__exit__`
- `layout_fields(layout)` — GET metadatos del layout → lista de campos
- `create_record(layout, field_data)` — POST nuevo registro, devuelve `recordId`

El servidor local usa certificado autofirmado → `verify=False` (urllib3 warnings suprimidos).

## Proveedores soportados

### Sappi — `Weight list`
- `num_bobina` = columna **Package No.** (14 dígitos)
- `cb_proveedor` = columna **IFRA/EUGROPA1** (12 dígitos) — el proveedor lo imprime
- **Corrección automática** (`_corregir_sappi`): reconstruye el Package No desde
  el IFRA usando la fórmula `"6" + IFRA[0:7] + "0" + IFRA[7] + sufijo_batch`.
  El sufijo (4 dígitos) se autodetecta desde bobinas consistentes o usa `0242` como fallback.
- Longitud/ancho/diámetro: no figuran en el weight list → `null`

### Burgo Sarego — `BURGO GROUP`, planta Italia
- `num_albaran` = campo `CARICO/LOAD`
- `orden_compra` = campo `RIF. CLIENTE / CUSTOMER REF`
- `num_bobina` = columna **N.Rotolo** (8 dígitos numéricos)
- `peso_bruto_kg` = columna `P.Net` en **toneladas → × 1000**
- `cb_proveedor` = null → se construye en Python

### Burgo Ardennes — `BURGO ARDENNES`, planta Bélgica
- `num_albaran` = campo `No.Chargement/LOAD` (exactamente 9 dígitos empezando por `0`)
- `orden_compra` = campo `REFERENCE CLIENT / CUSTOMER REF`
- `num_bobina` = columna **N.Bobines** (8 dígitos numéricos puros, sin prefijo `B`)
  > Los códigos `B16...` impresos en el PDF son barcodes del proveedor, NO el N.Bobines.
- `peso_bruto_kg` = columna `Net Kg` (ya en kg)
- `cb_proveedor` = null → se construye en Python

### Norske Skog
- `num_albaran` = campo `Delivery no`
- `orden_compra` = campo `Customer ref`
- `num_bobina` = campo **Package no** (exactamente 16 dígitos — se usa directamente como CB de almacén)
- `peso_bruto_kg` = columna `Weight` en **toneladas → × 1000**
- `cb_proveedor` = null → se construye en Python
- **`_corregir_norske`**: dos pasos: (1) normaliza 17→16 dígitos si GPT absorbe un dígito del Weight adyacente; (2) detecta el sufijo de lote mayoritario (últimos 4 dígitos) dentro de cada OC y corrige los outliers — dentro de un mismo envío todas las bobinas comparten el mismo sufijo de lote.

### UPM — `UPM Sales Oy`, documento "albarán" / "delivery note"
- `num_albaran` = campo `Nº de albarán`
- `orden_compra` = campo `Nº de expedición`
- `num_bobina` = columna **Número de Bulto**, últimos 8 dígitos (los primeros son ceros a la izquierda). Ej: "0000000012345678" → `"12345678"`. NO usar Código UIC.
- `peso_bruto_kg` = columna `Peso Bruto` en **toneladas → × 1000**
  (formato europeo con coma decimal: `1,245` → 1245 kg)
- `longitud_m` = columna `Metros` (punto como miles: `23.726` → 23726.0 m)
- `cb_proveedor` = null → se construye en Python

### HOLMEN — documento `Loading Specification`
- `num_albaran` = campo `Delivery Note` (7 dígitos; `_corregir_holmen` trunca si OCR lee más)
- `orden_compra` = campo `Purchase Order` (4 dígitos, ej: 3063)
- `num_bobina` = columna **Package Number** (8 dígitos)
- `peso_bruto_kg` = columna `Gross Weight` (ya en kg, entero)
- `ancho_mm` = campo `Width` de la cabecera (convertir cm → mm si aplica)
- `longitud_m` = columna `Length` por bobina en metros
- `diametro_mm` = campo `Diameter` de la cabecera si aparece
- `cb_proveedor` = null → se construye en Python

### Stora Enso — documento `Packing list` (cabecera en neerlandés)
- `num_albaran` = número de entrega visible en el documento
- `orden_compra` = campo `Bestelnummer`
- `num_bobina` = columna **Rollnummer** (8 dígitos)
- `peso_bruto_kg` = columna `Gewicht (KG)` — notación europea con punto como miles
  (`1.064` → 1064 kg; **no** multiplicar)
- `ancho_mm` = columna `Breedte` convertida a mm (si está en cm × 10). OBLIGATORIO.
- `longitud_m` = columna `Lengte (M)` — punto como miles (`27.996` → 27996.0 m). OBLIGATORIO.
- `cb_proveedor` = null → se construye en Python

### Smurfit Westrock — documento `Albarán`
- `num_albaran` = campo `Numero de envío`
- `orden_compra` = columna `Su no. de pedido` (referencia del cliente)
- `num_bobina` = columna **Package nº** (16 dígitos)
- `peso_bruto_kg` = columna `Cantidad t` en **toneladas → × 1000** (`1.113` → 1113 kg)
- `ancho_mm` = columna `Ancho mm` — ya en mm
- `longitud_m` = columna `Long. m` — formato europeo (`26.114` → 26114.0 m)
- `cb_proveedor` = null → se construye en Python

### ORIA — documento `Packing list`
- `num_bobina` = columna **Código Pack** (ej: `35278-1-0001`) — NO confundir con `Pallet Número`
- `peso_bruto_kg` = columna `Peso Bruto` (ya en kg)
- `diametro_mm` = columna `Diámetro` (en mm)
- `longitud_m` = columna `Metro Lineal` — puede aparecer cortada en el escaneo → `null` aceptable
- `cb_proveedor` = null → se construye en Python
- **Corrección automática** (`_corregir_oria`): descarta `longitud_m` si coincide con `diametro_mm`
  (GPT confunde columnas cuando Metro Lineal no es legible).
- **Código de barras cartela**: 20 dígitos construidos en `_codigo_cb`:
  `[Código Pack dígitos[:6]] + [OF con "/"→"0", 7 díg.] + [Bob/Pack zfill(2)] + [Nº Pack zfill(2)] + [Código Pack seq[-3:]]`
  Ejemplo: `35278-1-0001` + Palet Número `26/2302-0002` → `35278126023020101001`
- `cb_proveedor` almacena el **Palet Número** completo (ej: `26/2302-0002`) para construir el CB.

### The Navigator Company
- `num_albaran` = número de albarán o packing list
- `orden_compra` = referencia del pedido del cliente
- `num_bobina` = columna **Número de bobina** (8 dígitos)
- `peso_bruto_kg` = columna de peso bruto (ya en kg)
- `cb_proveedor` = null → se construye en Python
- **Código de barras cartela**: 8 dígitos = `num_bobina` directamente

### Pendientes de incorporar (sin PDF de prueba)
- **LECTA (Creator)** — CB 14 díg.: num_bobina (14 díg.); usar código del CB central de la cartela
- **STEINBEIS Papier** — CB 14 díg.: num_bobina (10 díg.) + peso (4 díg.)
- **LEIPA** — CB 16 díg.: num_bobina[:8] + peso(4) + interno(4)

## Salida

Por cada albarán procesado se generan dos archivos en `resultados/{num_albaran}/`:

**`albaran_{num_albaran}.json`**
```json
{
  "proveedor": "Smurfit Westrock",
  "num_albaran": "2392909",
  "fecha": "2025-11-25",
  "num_bobinas": 20,
  "longitud_total_m": 505.1,
  "peso_bruto_total_kg": 22732,
  "ordenes": [
    {
      "orden_compra": "Po-841",
      "num_bobinas": 20,
      "longitud_total_m": 505.1,
      "peso_total_kg": 22732,
      "bobinas": [
        {
          "num_bobina": "1476740211131069",
          "peso_bruto_kg": 1113,
          "ancho_mm": 820,
          "longitud_m": 26.114,
          "diametro_mm": null,
          "cb_proveedor": null,
          "codigo_cb": "147674021113"
        }
      ]
    }
  ]
}
```

**`bobinas_{num_albaran}.csv`**
```
proveedor,num_albaran,fecha,orden_compra,num_bobina,peso_bruto_kg,ancho_mm,longitud_m,diametro_mm,cb_proveedor,codigo_cb
Smurfit Westrock,2392909,2025-11-25,Po-841,1476740211131069,1113,820,26.114,,,147674021113
```

## Próximos pasos

1. **Generación de etiquetas** — convertir los `codigo_cb` en barcodes
   imprimibles (Code 128) para la pistola escáner del almacén.
2. **Nuevos proveedores** — LECTA, STEINBEIS, LEIPA cuando lleguen PDFs de prueba.
3. **Configuración persistente del mapeo FM** — actualmente en `localStorage`;
   considerar mover a `.env` o un JSON de configuración del servidor.
4. **UPM / HOLMEN / Stora Enso** — los 4 dígitos internos del CB de 16 no figuran en
   el albarán. Confirmar con el almacén si la pistola acepta búsqueda por prefijo de 12.
