# paper-reel-extractor

Extractor automático de albaranes de bobinas de papel en PDF.
Utiliza GPT-5.2 (visión) para leer documentos escaneados e importar los datos
directamente a FileMaker Server vía Data API REST.
Incluye interfaz web Flask con flujo completo: extracción → verificación → escaneo CB → FM.

## Stack

- Python 3.12+ · venv en `venv/` · build con PyInstaller → `dist/AlbaranesJomagar/`
- `openai` >= 1.0 — GPT-5.2 vision, tool calling, `max_completion_tokens=8192`, `temperature=0`
- `pymupdf` (fitz) — conversión PDF → imagen PNG a 300 DPI
- `pydantic` v2 — validación del esquema de respuesta
- `python-dotenv` — variables de entorno desde `.env` (ver `.env.example`)
- `flask` 3.1+ — interfaz web con carga de PDF por arrastrar/soltar
- `waitress` — servidor WSGI de producción para Windows
- `requests` — cliente HTTP para FileMaker Data API REST
- `pillow`, `chardet`, `urllib3` — soporte de imágenes, codificaciones y HTTP
- `pytest` + `pytest-cov` — suite de tests (`tests/`)

## Estructura

```
paper-reel-extractor/
├── modelos.py           # Pydantic: Bobina, OrdenCompra, AlbaranExtraido, TotalesDocumento
├── extractor.py         # Lógica de extracción: tool calling GPT, correcciones por proveedor
├── validators.py        # Validación de totales, sugerencias Norske, avisos de bobina
├── app.py               # Flask: rutas /upload /fm/zones /fm/fields /fm/insert /fm/update /stats
├── fm_client.py         # FMClient — contexto de sesión FileMaker Data API
├── server.py            # Punto de entrada Waitress (producción / NSSM)
├── main.py              # CLI batch: procesa todos los PDFs de albaranes_prueba/
├── salida.py            # Exporta albaranes a JSON/CSV en resultados/ (usado por main.py)
├── mcp_server.py        # Servidor MCP: expone extracción, validación de CB y formatos de fabricantes
├── save_snapshots.py    # Genera snapshots GPT por proveedor en tests/snapshots/ (llama a OpenAI)
├── start.bat / update.bat  # Arranque local (venv + server.py) y actualización
├── tests/               # pytest: fórmulas CB, correcciones, modelos, validadores, snapshots
├── docs/                # MANUAL_BOBINAS.md y documentación por proveedor
├── ordenes_compra/      # oc_activas.csv
├── logs/                # extracciones.log (JSON-lines, rotación 5 MB)
├── prompts/
│   ├── extractor.txt    # PROMPT modo JSON legacy
│   └── extractor_tools.txt  # PROMPT modo tool calling (activo)
├── templates/
│   └── index.html       # SPA HTML (CSS/JS en static/)
├── static/
│   ├── app.css          # Estilos de la interfaz web
│   ├── sesion.js        # Sesión por recepción: localStorage (datos) + IndexedDB (PDF). Se carga antes que app.js
│   ├── app.js           # Lógica frontend: upload, escaneo, incidencias, ubicación, FM modal (~3100 líneas)
│   └── admin.js         # Panel de administrador (⚙ abajo a la derecha, solo modoAdmin). Se carga después de app.js
├── albaranes_prueba/    # PDFs de prueba (no incluidos en el build)
└── resultados/          # Salida de main.py
```

## Despliegue en servidor Windows

```
build.ps1              # Genera dist/AlbaranesJomagar/ en el PC de desarrollo (usa venv\Scripts\python.exe; aborta si no existe el venv)
instalar-servicio.ps1  # Instala y arranca como servicio Windows con NSSM (en el servidor)
```

- **Versión de la app** (desde la 1.2, 2026-12-18): `APP_VERSION` en `app.py`, a mano al publicar, + etiqueta git `vX.Y`. Se ve discreta en la pantalla (`#app-version`, esquina inferior izquierda, gris y casi transparente); no se muestran novedades en el sistema. `/stats` la da en `app_version` y el panel ⚙ la muestra como "Versión" (y el build aparte)
- `build.ps1` escribe `version.txt` (hash corto de git, `-mod` si hay cambios sin commitear, y fecha; ignorado en git) y el `.spec` lo mete en `_internal`: el panel de administrador lo muestra como "Build" para comprobar que el redespliegue ha entrado. Solo se lee dentro del .exe: sin build (`python app.py`), `/stats` da `dev (<static_v>)` aunque haya un `version.txt` viejo en la raíz
- `app.py`, `extractor.py` y `prompts/` van **dentro del .exe / `_internal`**: cualquier cambio de backend o de prompt exige `build.ps1` + redespliegue (copiar solo `static/` no basta).
- `templates/` también va dentro: `index.html` carga `sesion.js` antes que `app.js`. Si se copia solo `static/` sin reconstruir, `app.js` falla (`Sesion is not defined`) y el visor no funciona.
- Redespliegue: `nssm stop AlbaranesJomagar` → copiar `dist\AlbaranesJomagar\` encima de `C:\JomagarApp\paper-reel-extractor\dist\AlbaranesJomagar\` **sin borrar** `.env` ni `nssm.exe` (no salen del build) → `nssm start AlbaranesJomagar`.
- El `.env` del servidor está en la carpeta de la app (`$APP_DIR`), no en `C:\JomagarApp\albaranes\` como dice el comentario de `instalar-servicio.ps1`.
- En producción poner explícitamente `FM_LAYOUT_OC` y `FM_LAYOUT_ZONAS`: si faltan, `app.py` usa por defecto los layouts **DEV**.

## Variables de entorno (.env)

```
OPENAI_API_KEY=sk-proj-...

# FileMaker Data API
FM_SERVER=https://10.20.0.30
FM_DATABASE=ERP_JOMAGAR
FM_USER=admin
FM_PASSWORD=...
FM_LAYOUT_OC=Lineas_Orden_Compra DEV
FM_LAYOUT_RECEPCION=Respuesta_IA_json
FM_LAYOUT_ZONAS=Movimientos_Stock_Zonas_DEV   # zonas/filas de almacén (campos Zona, Fila, Localizacion)
MODO_PRUEBAS=1   # muestra ⚡ y "✓ Verificar todas" a todos (solo desarrollo; ausente o 0 → solo con ?admin=1 en la URL)
```

## Uso

```bash
# Interfaz web (recomendado)
python app.py          # arranca en http://localhost:5000

# Procesar todos los PDFs en albaranes_prueba/ (CLI)
python main.py
```

## Rutas Flask

| Método | Ruta | Descripción |
|---|---|---|
| `GET` | `/` | Interfaz web (SPA) |
| `POST` | `/upload` | Recibe 1–10 archivos PDF/JPG/PNG (campo `pdf`, multi), endereza las fotos, los une en un solo PDF en orden, extrae albarán, devuelve JSON (+ `pdf_guardar` en base64 para el contenedor) |
| `GET` | `/fm/zones` | Zonas y filas de almacén desde `FM_LAYOUT_ZONAS` → `{zones:[{zona, filas:[{fila, localizacion}]}]}` |
| `GET` | `/fm/fields` | Devuelve lista de campos del layout `FM_LAYOUT_OC` |
| `POST` | `/fm/insert` | Inserta registros nuevos en FileMaker (uno por bobina) |
| `POST` | `/fm/update` | **Sin uso desde 2026-11-04** (la web guarda con el script FM `recepcion_oc_completada`; se conserva como marcha atrás). Actualiza `json_Recepcion` en registros existentes de `Respuesta_IA_json` |
| `GET` | `/stats` | Métricas de extracciones (contadores en memoria, por proveedor) + `version`, `layouts` {oc, zonas, recepcion} (solo nombres) y `modo_pruebas`, para el panel de administrador |

### POST /fm/update — cuerpo esperado
```json
{
  "id_recepcion": "<_ID_RecepcionMaterial>",
  "lineas": [
    { "lineas_oc_id": "...", "num_oc": 123, "linea_oc": 1, "json_recepcion": "..." }
  ]
}
```
Busca en `Respuesta_IA_json` por `_ID_RecepcionMaterial` + `Num_OC` + `Linea_OC` y actualiza `json_Recepcion`.
Si el registro no existe **no lo crea**: lo devuelve en `errors` ("registro no encontrado").
Respuesta: `{updated, records:[{lineas_oc_id, record_id}], errors, id_recepcion}`.

**Las bobinas NO se guardan como filas individuales en modo actualización**: todas las bobinas de una línea de OC van
dentro del JSON del campo `json_Recepcion` (un registro por línea de OC). El JSON (`_buildLineaJson` en app.js) contiene
`linea_fm, proveedor, num_albaran, fecha, orden_compra, num_bobinas, longitud_total_m, peso_total_kg, bobinas[]`;
cada bobina incluye `codigo_cb`, `ubicacion` (texto, p. ej. "Zona G10 - Fila 2") e `id_zona` (= `__ID_Movimiento_Zona` de FM, resuelto con `zonaIdDeLoc` desde `/fm/zones`; si la ubicación no está en FM se omite y la consola avisa); los campos que empiezan por `_` (incl. `_incidencia`) se descartan al montar el JSON (ver §Próximos pasos, punto 9). Las líneas FM sin OC vinculada en el albarán se
marcan "Sin coincidencia — no se guardará" en el modal y se omiten. Crear filas de bobina/stock a partir del JSON es
responsabilidad del script FM `recepcion_completada` (no está en este repo).

### POST /fm/insert
Solo modo inserción (sin contexto FM): `create_record` en `FM_LAYOUT_OC` (`Lineas_Orden_Compra DEV`), **un registro por bobina**.

## Flujo completo

### 1. Extracción del albarán
- `/upload` acepta PDF, JPG o PNG; hasta 10 archivos (hojas) se unen en un único PDF en el orden recibido (`_MAX_PAGINAS_ARCHIVOS`). Las imágenes se convierten a PDF via PyMuPDF
- **Fotos enderezadas** (`orientar_imagen` en extractor.py, antes de convertir): EXIF + GPT elige entre las 4 versiones giradas la que se lee derecha (~1 s, detail low). Una foto tumbada hacía leer filas cruzadas (Holmen 13107804: 23/41 pesos mal; enderezada 0/41). Preguntar "cuántos grados" confunde 90↔270: no usarlo
- `index()` pasa `static_v` (mtime de app.js/app.css) a la plantilla para invalidar caché del navegador/Web Viewer
- **Sesión por recepción** (`static/sesion.js`, objeto `Sesion`; 2026-11-16): clave `albaran_scan_data:<id_recepcion>[:<id_articulo>]` según la URL (`sessionKey()`); sin contexto FM, clave genérica `albaran_scan_data`. Datos en `localStorage`, **PDF unido en IndexedDB** (`albaranes_jomagar`/`pdf`) con la misma clave: "Recuperar" devuelve también el PDF. Se conservan las 8 más recientes (`Sesion.MAX`, índice `albaran_scan_index`; la poda borra también su PDF; los PDF huérfanos se limpian al cargar)
  - "Recuperar" solo ofrece la sesión de la misma recepción/artículo; el aviso muestra progreso (`escaneadas X/Y`) y fecha. `lastData` no se fija hasta pulsar "Recuperar"
  - **Escaneos a medias de otros camiones** (`avisoOtrosEscaneos`, `Sesion.listar`, recuadro verde `.otros-escaneos`, 2026-12-18): en la pantalla de subida se listan las demás sesiones guardadas en el dispositivo **no enviadas a FM**, solo con fabricante + fecha/hora del último guardado, y la nota "para seguir con él, abre su recepción en el ERP". Solo informa: no se pueden recuperar desde otra recepción
  - **Aviso de datos que no cuadran** (`_avisoDatosURL`, banner ámbar): (a) el albarán guardado es de otra recepción/artículo → se avisa y **no** hay botón Recuperar, solo Descartar; (b) ningún gramaje/ancho de las líneas de la URL (`fmLineas`; ancho en cm o mm) coincide con el papel del albarán → se avisa pero se puede recuperar (puede haber varios papeles). Solo se evalúa con lo que llega en la URL al cargar, no con `recibirDatos` posteriores
  - `lastData._ctx` = recepción/artículo del análisis: si FM cambia de recepción sin recargar (`recibirDatos`/`lineas`), no se guarda la sesión ni se envía a FM (`_ctxConflicto`)
  - Tras guardar en FM la sesión **no se borra**: se marca `_enviado_fm` (FM no confirma si su script terminó bien). El aviso dice "ya enviada" (botón "Ver") y reenviar pide **dos clics** (no `confirm()`: el Web Viewer no lo muestra bien)
  - "Analizar" analiza directamente (sin confirmación) y sustituye la sesión guardada. "Empezar de nuevo" sin albarán abierto solo quita las hojas (no borra la sesión guardada); `accion:'reset'` de FM sí la borra
  - Sin PDF (IndexedDB no disponible o `/upload` sin `pdf_guardar`) el modal de guardado lo avisa (`#fm-sin-pdf`); un análisis sin PDF borra el PDF anterior de esa recepción
  - Pruebas: `tests/test_sesion_navegador.py` (28 escenarios; `garda_solo_admite_14_digitos` simula la pistola dígito a dígito en Edge/Chrome headless con `tests/web/harness.html` + `mock_fm.js`, FM y `/upload` simulados; se salta si no hay navegador)
- Guardado de la sesión: `saveSession()` guarda `lastData` completo (sin nodos DOM) al extraer, tras cada acción del escaneo y, con `saveSessionSoon()`, 300 ms después de cualquier click/change/input y al ocultar la página. "Recuperar" restaura CB, ubicaciones, incidencias y ediciones
- Intenta extraer texto del PDF; si hay menos de 200 chars (papel escaneado), usa GPT Vision
- GPT usa **tool calling**: llama a `registrar_cabecera`, `iniciar_orden_compra`, `registrar_bobina`, `registrar_totales`, `finalizar` bobina a bobina
- Cada tool call se valida en tiempo real (peso fuera de rango, num_bobina con dígitos incorrectos → GPT recibe el error y se autocorrige antes de continuar)
- Se aplican correcciones por proveedor y se devuelve JSON estructurado al cliente

### Pantalla de subida (varias hojas)
- `selectedFiles[]` acumula hojas en orden (`addFiles`, `renderFileList`); `input[file]` es `multiple`. Lista numerada con ✕ por hoja (sin reordenar), casilla punteada "+ Añadir otra hoja" (`#add-page-btn`), botón único "Analizar albarán →" y enlace pequeño "Empezar de nuevo"
- `setFile(f)` = `addFiles([f])`: `recibirArchivo` (FM) **añade** hoja, no reemplaza
- Soltar un archivo en cualquier punto de la ventana se intercepta (`window` dragover/drop): en la pantalla de subida se añade como hoja; en otras pantallas se ignora (evita que el navegador abra el PDF y se pierda la interfaz)
- El clic en el fondo del drop zone solo abre el selector si no hay hojas y no viene de un `button`
- Escala de textos de la zona de subida con `--dz-fs` (clamp .8–.92rem); icono, "Analizar" (420px) y "Empezar de nuevo" de tamaño fijo
- Aviso amarillo de la Fototeca (`#go-warning`) oculto en FM Windows

### 2. Verificación en el visor web
- Se muestran tarjetas por línea de pedido con tabla de bobinas
- La barra superior ya **no tiene los botones "JSON" ni "← Nuevo"** (quitados el 2026-10-27). Para empezar otro albarán: FM envía `accion:'reset'` o se recarga la página y se pulsa "Descartar" en el aviso de sesión anterior. El visor JSON (`openModal`) sigue en el código y se puede invocar desde la consola del navegador para depurar
- Bobinas con avisos (dígitos incorrectos, lectura dudosa) se marcan en naranja
- El usuario puede editar num_bobina, peso y otros campos directamente en la tabla
- Validación de totales en tiempo real (bobinas extraídas vs. subtotal del documento)
- **Clasificación en líneas FM** (`matchFMLineas`, ver §4): cada tarjeta muestra un `<select>` con aspecto de chip (`.fm-linea-sel`) con la línea FM vinculada o "FM sin vincular"; permite asignar/corregir a mano

### 3. Escaneo de llegada (modal de escaneo)
- El bobinero abre el modal y escanea con pistola Bluetooth cada cartela física
- El input detecta automáticamente cuándo se han introducido los dígitos esperados y dispara la validación
- El sistema calcula el CB esperado por proveedor (fórmula en `getExpectedCB()` en app.js) y compara con lo escaneado
- Coincidencia exacta → auto-confirma sin botón + flash visual en la fila
- **Feedback del escaneo en un vistazo** (un solo aviso a la vez, color + frase corta): **verde grande** `✓` + código + **peso del albarán en grande** (`.sm-ok-peso`, para compararlo a ojo con la cartela; todos los proveedores) + `Nº X del albarán · ubicación` (`smFlashOk`); **rojo grande** `✕ Código no válido / Ya escaneada / Código incompleto` + motivo en una línea (`smError(titulo, detalle)`; la zona de escaneo también se pone roja); **tarjeta ámbar** `¿Es esta bobina?` con código y peso para comparar (`smShowMatch`). La tarjeta roja no tiene botón Confirmar. Los motivos cortos salen de `smValidation().short`
- **Pila de escaneadas** (`smRenderPila`, `#sm-pila`): lista con la **última escaneada arriba**; cada fila = posición en el albarán, código, kg y ubicación. Con varias líneas/OC, un bloque por línea (orden del albarán) y dentro la más reciente primero. El orden de escaneo es `_scan_seq` (`smMarcarEscaneada`, persistido). **No se marca el "fuera de orden"**: las bobinas del camión llegan en desorden respecto al albarán (decidido el 2026-10-26); solo se muestra su posición
- Si los últimos 4 dígitos son internos del fabricante (Holmen/LEIPA/PAPRESA/UPM), se aceptan tal cual vienen en la cartela y se guardan con el resto del código (16 dígitos). Stora Publipress no lleva internos (12)
- **Peso distinto**: si el nº de bobina coincide y solo difiere el peso del código, tarjeta ámbar "⚖ Peso distinto" con el peso de la cartela editable y Confirmar (ver §Lógica del código de barras)
- **Qué código escanear**: bajo el formato (`#sm-format-hint`) sale una línea 📍 con la etiqueta buena de cada proveedor (`smGetEtiquetaHint`)
- Registro de incidencias: kilos de más/menos, no recibida, otro. Se guarda en `bobina._incidencia` = `{tipo, cb_afectado, peso_declarado, peso_real, diferencia, es_faltante, notas, timestamp}` (`es_faltante` si `no_recibida` o |diferencia| > 100 kg). **Aún no se envía a FM** (aplazado, ver §Próximos pasos, punto 9)
- Contador de progreso X/Y en tiempo real (chip de la cabecera y contador grande entre el recuadro de escaneo y el aviso de resultado)
- Feedback sonoro (Web Audio API): `smBeepOk()` al confirmar CB, `smBeepError()` al fallar validación
- **Ubicación de almacén**: un único desplegable "Zona G10 - Fila 2" (`#sm-zona-sel`, optgroup por zona) cargado desde `/fm/zones` (`smFetchZones`, `smPopulateZonaSelects`). Solo se ofrecen las zonas que empiezan por `SM_ZONAS_PREFIJOS` = PB, Guillotina, Provisional, M600, K16, K32 (sin distinguir mayúsculas; `smZonasVisibles`); vale para el desplegable por defecto, el de cada bobina en "Ver lista" (`smUbicOptionsHtml`) y el de "Editar bobina" (`#er-ubic-sel`, `_erFillUbicSelects`: un solo "Zona - Fila"; conserva como opción la ubicación actual de la bobina aunque no sea de las permitidas, para no borrarla al guardar). `_smZonesData` sigue completo para `id_zona`. La zona por defecto (`smDefaultZona`) se aplica a cada bobina confirmada y puede editarse por bobina. Se guarda en `bobina.ubicacion` (campo solo del frontend, no está en `modelos.py`)
- "Ver lista" del modal: tabla con columnas CB Bobina (IFRA en Sappi, Nº Bobina en el resto), Peso, Ancho, CB Escaneado, Ubicación. La ubicación de cada bobina ya escaneada se cambia con un `<select>` (`smUbicSelectHtml`, opciones agrupadas por zona)
- **Ordenar y filtrar** (lista del escaneo y tabla principal): clic en cabecera → ▲ asc → ▼ desc → orden del albarán (`sortBy`, `nextSort`; vacíos siempre al final). Selector "Ubicación: todas / Sin ubicación / …" (`fillUbicFilter`); en la tabla principal va junto a "Sólo con avisos" en un bloque `.oc-filtros`. Se ordena **dentro de cada grupo** (línea u OC), sin mezclar. En la tabla principal el estado va en `oc._sort` / `oc._ubicFiltro`
- **Guardado continuo**: `smBobinas` son copias (`smCopia`) con la bobina real en `_src` (no enumerable); `smPersist()` vuelca CB, ubicación, incidencia y `_scan_done` en el albarán y llama a `saveSession()` tras cada confirmación, incidencia o cambio de ubicación. ✕ y "Aceptar" hacen lo mismo (`smClose`); reabrir continúa donde se dejó. El botón global muestra "▶ Continuar escaneo (X/Y)" (`updateGlobalScanBtn`)
- Botón ⚡ (`smConfirmAll`, **solo administradores o `MODO_PRUEBAS=1`**): confirma todas las pendientes con el CB que espera `getExpectedCB()` (internos simulados con `0000`), validado con `smValidation` + duplicados, y asigna `smDefaultZona`. Avisa en `#sm-error` de rechazadas, sin fórmula o sin zona. Igual que "✓ Verificar todas" de la tabla principal: ambos dependen de `modoAdmin` (app.js) = `window.MODO_PRUEBAS` o `?admin=1` en la URL. FM añade `&admin=1|0` a `$$g_url` en los dos scripts que la calculan (OC y `escanear_albaran_cliente`). Solo oculta botones, no es seguridad: la URL se puede editar a mano
- **Panel de administrador** (`static/admin.js`, 2026-12-18; solo con `modoAdmin`): botón ⚙ abajo a la derecha (en todas las pantallas) → panel lateral **de solo lectura** (no toca `lastData` ni llama a FM, porque `?admin=1` se escribe a mano). Secciones: Servidor (`/stats`; banner rojo si algún layout contiene `DEV` sin `MODO_PRUEBAS`), Contexto FM (ids, modo, `FileMaker`, clave de sesión, `fmLineas`), Vínculo tarjetas ↔ líneas FM (matriz con nota y ✓/✕ de gramaje/ancho/marca por celda, vía `_puntuarLineaFM`), CB esperado por bobina (`getExpectedCB`; avisa de las que no tienen fórmula) y JSON (albarán completo y "Lo que recibiría FM" = `_montarParamGuardado`, el mismo montaje que `_doGuardarRecepcion`). ⚡ y "✓ Verificar todas" siguen en su sitio. Pruebas: escenarios `admin_*` de `harness.html` y `tests/test_stats.py`
- Modales: escaneo por OC (`openScanModal`), escaneo global (`openGlobalScanModal`, también disparable desde FM con `accion:'scan'`), editar fila (`openEditRowModal`), añadir bobina manual (`openAddBobinaModal`), incidencia
- Al aceptar, los `codigo_cb` y `ubicacion` escaneados se guardan en el estado local (JS) y se incluyen en el JSON que va a FM

### 4. Guardar en FileMaker
- **Modo actualización** (contexto FM activo; desde 2026-11-04, **sin probar en real**): `FileMaker.PerformScript('recepcion_oc_completada', {id_recepcion, lineas:[{lineas_oc_id, num_oc, linea_oc, json}]})` (`FM_SCRIPT_OC`, en `_doGuardarRecepcion`). El script FM escribe `json` en los registros ya existentes de `Respuesta_IA_json`, vinculados por `_ID_RecepcionMaterial` + `Num_OC` + `Linea_OC`, y llama a `recepcion_completada`. Un registro por línea de OC; las bobinas van dentro de `json_Recepcion`. Solo funciona dentro de FM; la web no recibe confirmación: los errores los muestra el script
- **Modo inserción** (sin contexto FM): llama a `/fm/insert` con mapeo de campos via tabla UI (guardado en `localStorage`, clave `fm_field_mapping_v1`); un registro por bobina en `Lineas_Orden_Compra DEV`
- **Vínculo tarjeta ↔ línea FM** (`matchFMLineas()`, guarda `oc._lineaFM_id`). Las líneas FM mandan; se compara la **especificación del papel, NO el nº de OC** (la referencia del albarán no coincide con la OC de FM):
  - gramaje (`Gr`) igual · ancho (`An`) igual en mm o en cm (94 = 940) · calidad (`Marca` vs `producto`, sin mayúsculas/espacios/signos). Cualquiera que no coincida (si ambos lados lo tienen) → incompatible
  - gana la línea con más discriminantes coincidentes; empate → sin vincular. **Sin asignación por posición**
  - 1 línea FM + 1 tarjeta → se vinculan directamente
  - tarjetas que caen en la misma línea FM **se unen** (bobinas, subtotales y totales sumados): `_buildLineaJson` solo envía la primera orden por línea FM
  - asignación manual desde el selector: `oc._lineaFM_manual` (`''` = desvincular) se respeta en cada re-render; elegir una línea ya usada ("(unir)") une las tarjetas (no se pueden volver a separar)
  - sin vínculo → "Sin coincidencia — no se guardará"
- Orden al guardar: `guardar_albaran_pdf` → `recepcion_oc_completada` → (desde el script FM) `recepcion_completada`. La web ya no llama directamente a `recepcion_completada`

## Integración con FileMaker (Web Viewer)

El sistema está diseñado para correr dentro de un Web Viewer de FileMaker.
FM inyecta datos y dispara acciones via JavaScript:

```javascript
// FM envía el PDF como base64 (FileMaker Go / Windows CEF no permite input[file])
recibirArchivo(nombre, base64)

// FM envía contexto de la recepción y líneas de OC pendientes
recibirDatos(jsonStr)  // { id_recepcion, LineaId: { An, Gr, Marca, OC, Linea } }

// FM dispara acciones concretas
receiveFMData(jsonStr)  // { accion: 'scan'|'reset'|'info'|'lineas', ... }
```

En FM Pro para Windows (CEF) `input[file]` no abre el diálogo: el botón de selección (y "+ Añadir otra hoja")
llama a `FileMaker.PerformScript('seleccionar_albaran', id_recepcion)` (`FM_SCRIPT_SELECCIONAR` en app.js; detección
`_esFMWindows()` = `typeof FileMaker !== 'undefined'` + UA Windows), que devuelve el archivo con `recibirArchivo`.
En FM Go (iPad) y navegadores el `input[file]` nativo funciona y no se intercepta.

Requisitos en FileMaker (replicar en cada archivo: DEV y producción):
- Script `seleccionar_albaran`: `Insert File [Insert; Never compress; Target: Recepcion_Material::g_AlbaranTmp]` (sin "Specify source file" → muestra el diálogo) → `GetContainerAttribute(…;"filename")` → `Base64Encode` → `Perform JavaScript in Web Viewer ["ia"; "recibirArchivo"; $nombre; $b64]` → vaciar el campo
- `g_AlbaranTmp`: contenedor global **colocado en el layout `Escanear_Albaran_IA`** (fuera de la zona visible, sin entrada en Browse). `Insert File` exige que el campo esté en el layout; si no → error 102 silencioso
- Web Viewer con Object Name `ia` y "Allow JavaScript to perform FileMaker scripts" marcado
- Web Address = `$$g_url`, calculada **una sola vez** en el script de recepción antes de `Go to Layout`:
  `"http://10.20.0.30:5000/?t=" & Get(CurrentTimeUTCMilliseconds) & "&lineas=" & GetAsURLEncoded($$g_lineas)`.
  Si la URL lleva `Get(CurrentTimeUTCMilliseconds)` directamente, cada refresco del layout (p. ej. `Insert File`) recarga el visor y pierde el estado. Entrar siempre por el script (las `$$` se vacían al cerrar FM → visor en blanco)
- Depuración: DevTools del Web Viewer → consola: `FM_SCRIPT_SELECCIONAR`, `typeof FileMaker`, `FileMaker.PerformScript('seleccionar_albaran','')`; Tools > Script Debugger en FM

**Albarán desde el contenedor `Albaran_PDF`** (decidido el 2026-10-29): en el ERP el bobinero hace la foto en el contenedor si el albarán es de 1 hoja, o lo deja vacío si son varias (las sube en el visor). Si ya está lleno, decide en el ERP: continuar con ese archivo (botón que abre el visor) o borrarlo y volver a subirlo.
- Al cargar, `pedirAlbaranContenedor` (app.js) espera hasta 5 s al objeto `FileMaker` y llama al script **`cargar_albaran_guardado`** (`FM_SCRIPT_CONTENEDOR`, parámetro `id_recepcion`; carpeta ALMACEN › RECEPCION_MERCANCIA). La web lo pide (y no lo empuja FM tras `Go to Layout`) para que el visor ya esté cargado cuando llegue.
- El script FM: si el contenedor está vacío → `Exit Script`; si no, `GetContainerAttribute(…;"filename")` + `Base64Encode` → `Perform JavaScript in Web Viewer ["ia"; "recibirArchivo"; $nombre; $b64]`. Si el script no existe, FM da error de script no encontrado (en la consola del visor queda un aviso).
- Entra como hoja 1 y **no se analiza solo**: el bobinero pulsa "Analizar" (puede añadir más hojas antes).
- **PDF unido → contenedor** (decidido el 2026-10-29): `/upload` devuelve además `pdf_guardar = {nombre: "albaran_<num>.pdf", b64}`: las hojas en orden, fotos ya enderezadas y reducidas a 200 DPI (`_imagen_para_guardar` en app.py, JPEG q80; 2 fotos de 5,5 MB → ~1 MB, A4). Un PDF único subido tal cual se devuelve sin tocar. La web lo guarda en `_pdfAlbaran` (**fuera de `lastData`**: no cabe en localStorage) y, al pulsar Guardar en FM con éxito, llama a **`guardar_albaran_pdf`** (`FM_SCRIPT_GUARDAR_PDF`, parámetro JSON `{id_recepcion, nombre, b64}`) **antes** de `recepcion_completada`. El script **sustituye** lo que haya en `Albaran_PDF` (decisión del usuario: la foto se reemplaza por el PDF). Tras "Recuperar" una sesión no hay PDF y el contenedor no se toca (aviso en consola)
- Script FM `guardar_albaran_pdf`: `$p = Get(ScriptParameter)` → `Set Field [Recepcion_Material::Albaran_PDF ; Base64Decode ( JSONGetElement ( $p ; "b64" ) ; JSONGetElement ( $p ; "nombre" ) )]` → `Commit Records`. Debe estar en el registro de la recepción (el visor se abre desde ahí)
- `recibirArchivo` deduce el tipo por el contenido (`%PDF`, JPEG `FFD8`, PNG `89 50`) si el nombre no trae extensión válida, porque `/upload` filtra por extensión.

**Modo cliente — material de clientes** (capa `Recepcionar_Material_Cliente_ipad_IA`, 2026-11-03). Sin OC: el artículo elegido (`UB_GCodigoArticulo` + `UB_GDescripcionArticulo`) es la única línea.
- URL: `…/?t=…&id_recepcion=<__RecepcionMaterial_ID>&id_articulo=<UB_GCodigoArticulo>&articulo=<GetAsURLEncoded(UB_GDescripcionArticulo)>`. `id_articulo` activa el modo (`fmArticuloId` en app.js)
- `fmLineas = {id_articulo: {Gr, An, Desc}}`; Gr/An salen de la descripción (`_specDeDescripcion`: `90 gr`, `860 mm`). **La marca no se usa** (decisión del usuario). 1 artículo + 1 tarjeta → vínculo directo; el modal avisa si gramaje/ancho del albarán no cuadran
- Guardar **no usa `/fm/update`**: `guardar_albaran_pdf` y luego `FileMaker.PerformScript('recepcion_cliente_completada', {id_recepcion, json})` (`FM_SCRIPT_CLIENTE`). El script valida, escribe `json` en `Recepcion_Material::json_Recepcion` del registro abierto y llama al script FM **`Generar_Lineas_Recepcion_Cliente_IA`** (creado por el usuario, separado de `Generar_Lineas_Recepcion_IA`, que es el del flujo de OC), que crea las líneas y los movimientos de stock en las ubicaciones. JSON = `_buildLineaJson` sin `linea_fm` + `id_articulo`, `articulo`
- Probado en real por el usuario el 2026-11-04: funciona. Scripts FM: `escanear_albaran_cliente` (botón "Escanear Alb." de esa capa; calcula `$$g_url`) y los anteriores. El flujo de OC pasó a script FM ese mismo día (ver §4)

El visor se llama "ia" en FM. FM llama `Perform JavaScript in Web Viewer [ "ia"; "función"; args ]`.
Al guardar, la web llama a `recepcion_oc_completada` (OC) o `recepcion_cliente_completada` (cliente).

## Modelos de datos (modelos.py)

### Bobina
| Campo | Tipo | Descripción |
|---|---|---|
| `num_bobina` | str \| None | Identificador del rollo |
| `peso_bruto_kg` | float \| None | Peso en kg: bruto en general, pero **neto en Burgo y Navigator** (el que lleva la cartela / se factura) |
| `ancho_mm` | int \| None | Ancho en mm |
| `longitud_m` | float \| None | Longitud en metros |
| `diametro_mm` | int \| None | Diámetro en mm |
| `cb_proveedor` | str \| None | CB impreso en el PDF (Sappi IFRA, ORIA Palet Número…) |
| `dudoso` | bool | true si la IA no leyó algún campo con certeza |

### OrdenCompra
| Campo | Tipo | Descripción |
|---|---|---|
| `orden_compra` | str | Referencia del cliente |
| `producto` | str \| None | Nombre del papel |
| `gramaje_gm2` | int \| None | Gramaje en g/m² |
| `ancho_mm` | int \| None | Ancho constante de la línea |
| `diametro_mm` | int \| None | Diámetro constante de la línea |
| `bobinas` | list[Bobina] | Rollos de esta OC |
| `subtotal_bobinas` | int \| None | Total declarado en el documento |
| `subtotal_peso_kg` | float \| None | Peso total declarado en el documento |

### AlbaranExtraido
| Campo | Tipo | Descripción |
|---|---|---|
| `proveedor` | str | Nombre del fabricante |
| `num_albaran` | str | Número del albarán o packing list |
| `fecha` | str | YYYY-MM-DD |
| `ordenes` | list[OrdenCompra] | Agrupación por OC |
| `totales_documento` | TotalesDocumento \| None | Fila Grand Total del documento |

## Lógica del código de barras (codigo_cb)

El `codigo_cb` **se calcula en el frontend** (función `getExpectedCB()` en app.js) para validar cada escaneo en tiempo real. El backend Python siempre devuelve `codigo_cb: null` — el valor real se asigna cuando el bobinero escanea la cartela física en el modal de escaneo.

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
| **LECTA / Cartiere del Garda** | 14 | `num_bobina` exacto (14 díg.) = columna Bulto = código "Numero de bobina" de la cartela |
| **Steinbeis** | 14 | `num_bobina` Packaging no. exacto (14 díg., ya lleva el peso bruto); si solo hay 10 díg., `nb[:10] + peso.zfill(4)` |
| **Stora Enso** | 12 / 16 | Depende del `producto` (`productoDeBobina`, 2026-11-06). Publipress y otros: `nb[:8] + peso.zfill(4)` exacto (12). Newspress: lo mismo + 4 díg. finales sin validar, confirmado por el usuario (16; cartela `42155074 0870 1209`; basta nº de bobina + peso). Un camión trae un solo producto. El peso es el único en kg del albarán |
| **UPM** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. de **nº de fabricante** (escaneados, sin validar). Confirmado por el usuario el 2026-11-27 para todas las calidades (cartela EcoPrime `74304325 1003 1917`). `num_bobina` = últimos 8 dígitos del Nº de bulto |
| **HOLMEN** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |
| **LEIPA** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |
| **ORIA** | 20 | caso especial — ver nota |
| **Papelera Guipuzcoana de Zicuñaga** | 8 | `"0" + Nº REF (7 díg.)` — exacto |
| **PAPRESA** | 16 | prefijo: `nb[:8] + peso.zfill(4)` + 4 díg. internos (escaneados) |

> **Nota Norske**: el Package No de 16 dígitos del albarán ya es el CB completo (nb(8)+peso(4)+interno(4)).
> **Nota Holmen/LEIPA/PAPRESA/UPM**: los 4 últimos dígitos son internos del proveedor (Holmen: cartela `71709324-0554-1072` = nb + **bruto** 554 + interno 1072). El escaneo espera el código **completo de 16** (`smGetExpectedDigits` = `totalDigits`) y lo guarda entero en `codigo_cb`; solo se validan los 12 primeros. Antes se disparaba a los 12 y los internos llegaban como un escaneo erróneo.
> **Peso distinto** (`validarCB`, `peso:[ini,fin]` en `getExpectedCB`): en Burgo, Steinbeis, UPM, Stora, Holmen, LEIPA y PAPRESA el código lleva el peso extraído por GPT. Si coincide el nº de bobina y solo difiere el peso, la tarjeta ámbar "⚖ Peso distinto" muestra albarán vs cartela con una casilla `#sm-m-peso` (por defecto el peso de la cartela, editable) y permite confirmar: se guarda ese peso en `peso_bruto_kg` y el original en `_peso_albaran` (no va a FM).
> **CB a mano**: en ✏ Editar bobina (tabla principal) el campo "CB de la cartela" (`#er-cb`) se valida con `validarCB`; si solo difiere el peso, botón "Usar X kg". Cuenta como escaneada (`_scan_done`, `_cb_manual`).
> **Qué código escanear** (almacén, 2026-10-29; `smGetEtiquetaHint`, se muestra bajo el formato en `#sm-format-hint`): Norske → etiquetas de la derecha, una debajo de otra; Lecta/Garda → el "Numero de bobina" del centro (14 díg.; corregido el 2026-12-17: el IFRA de junto al peso tiene 16 díg. y no sale en el albarán; solo se admiten **exactamente 14 dígitos**: cualquier código más largo, IFRA incluido, da "✕ Código no válido" — `smSoloLargoExacto`: desde el dígito 14 `smOnInput` espera 200 ms por si la pistola sigue enviando, para dar un solo error y no cortar el código en 14 + resto); Navigator → el grande de arriba ("Reel numbers"; cambiado el 2026-10-30); Stora → los de la derecha, uno encima de otro; Burgo → uno de los 3 primeros, etiqueta "CUSTOMER BARCODE" (no el MILL); Steinbeis → el grande de abajo a la derecha.
> **Nota peso 3 dígitos**: si el peso tiene solo 3 dígitos, se añade un 0 a la izquierda antes de concatenar.
> **Nota ORIA**: CB de 20 dígitos = Orden de Fabricación + número interno. Caso especial pendiente.

## Flujo de extracción (extractor.py)

1. PyMuPDF intenta extraer texto seleccionable del PDF.
2. Si el texto extraído es menor de 200 caracteres (PDF escaneado) **o** contiene "Norske Skog" (tabla multi-columna), convierte cada página a PNG y envía las imágenes a GPT-5.2.
3. GPT-5.2 usa **tool calling** para registrar datos bobina a bobina con validación en tiempo real.
4. Se aplican correcciones automáticas por proveedor.
5. `_fusionar_lineas_iguales`: une las órdenes con la misma **OC + producto + gramaje + ancho** (suma bobinas y subtotales). GPT puede partir una línea (p. ej. un Weight list de Sappi por página); separar de más es inocuo, mezclar no.
6. Se validan longitudes de `num_bobina` y se avisa si hay anomalías.

### Imágenes enviadas a GPT (`_pdf_a_imagenes` → `[(rótulo, png_b64)]`)
- OpenAI reduce cada imagen a ~768 px de ancho: un A4 entero llega con filas diminutas y GPT se salta filas (Burgo_16050: 7 bobinas al pie de la pág. 1). Por eso **toda página se envía en tiras horizontales** con solape de 30 pt:
  - página normal → `_TIRAS_PAGINA_NORMAL = 2` tiras a 300 DPI (1 página) o 200 DPI (multipágina)
  - página gigante (>4000 px de alto) → tiras de `_TIRA_MAX_PTS` = 900 pt a 150 DPI
- Cada imagen va precedida del rótulo `[Página N de M — tira K de T]` y el prompt recibe una nota: la cabecera de la tira 1 aplica a las tiras siguientes de la MISMA página; fila repetida en el solape → registrarla una vez.

### Barreras en `_ExtractorState` (contra mezclar papeles en una línea)
GPT tiende a abrir todas las cabeceras al principio y registrar luego todo bajo la última. Defensas:
- `_iniciar_oc` reutiliza una orden vacía con la misma OC **solo si es compatible** (producto, gramaje, ancho y subtotal_bobinas no chocan); si no, abre otra (antes sobrescribía 80 g → 70 g o subtotal 8 → 3)
- **No se abre una orden nueva mientras la actual siga vacía** → error pidiendo procesar en orden; si GPT repite la misma llamada se acepta (`_rechazos_apertura`)
- **Subtotal lleno**: si la orden actual ya tiene `subtotal_bobinas` bobinas, `registrar_bobina` se rechaza indicando las órdenes con bobinas pendientes; si GPT reintenta la misma bobina se acepta (`_rechazos_subtotal`, por si el subtotal estaba mal leído)
- `finalizar()` con bobinas de menos: el error nombra las órdenes incompletas ("'8962051/2' declara 13 y tiene 6"); tras 2 intentos acepta el parcial

### Prueba en batch contra OpenAI (2026-10-09)
21 PDFs de `albaranes_prueba/`: agrupación correcta en todos; totales OK salvo **Steinbeis_280174**, cuyo descuadre (peso/longitud, bobinas `NO_LEGIBLE`) se debe a que a ese PDF le **falta una hoja** con el resto de albaranes: no es un fallo de lectura. Al subirlo completo (varias hojas) debería cuadrar; sin verificar. Fusiones automáticas: Alb.Sappi (6→2), sappi_15251 (3→1), Holmen_3683 (4→2). `tests/snapshots/` regenerado el 2026-10-22 (21 PDFs); `raw_gpt.json` es el log de tool calls y `test_snapshots.py` lo reproduce contra `_ExtractorState` sin llamar a la API.

## FileMaker Data API (fm_client.py)

`FMClient` se usa como context manager (`with FMClient() as fm:`):
- `login()` — POST `/fmi/data/v1/databases/{db}/sessions` con Basic Auth
- `logout()` — DELETE sesión en `__exit__`
- `layout_fields(layout)` — GET metadatos del layout → lista de campos
- `create_record(layout, field_data)` — POST nuevo registro, devuelve `recordId`
- `find_records(layout, criteria)` — POST `_find` con criterios, devuelve lista de registros
- `get_all_records(layout, limit=1000)` — GET registros del layout (usado por `/fm/zones`)
- `update_record(layout, record_id, field_data)` — PATCH registro existente

El servidor local usa certificado autofirmado → `verify=False` (urllib3 warnings suprimidos).

## Proveedores soportados

### Sappi — `Weight list`
- `num_bobina` = columna **Package No.** (14 dígitos)
- `cb_proveedor` = columna **IFRA/EUGROPA1** (12 dígitos) — el proveedor lo imprime
- **Corrección automática** (`_corregir_sappi`): reconstruye el Package No desde
  el IFRA usando la fórmula `"6" + IFRA[0:7] + "0" + IFRA[7] + sufijo_batch`.
  El sufijo (4 dígitos) se autodetecta desde bobinas consistentes o usa `0242` como fallback.
- Un PDF puede traer **varios Weight list** (uno por página, cada uno con su `No.`): `num_albaran` se une con `/`. Cada Weight list abre su propia orden con su cabecera: `producto` = 2ª línea de `Signum`, `gramaje_gm2` = `g/m²`, `ancho_mm` = `Dimension` CM × 10. Los que coinciden se fusionan después (Alb.Sappi: 70 g/940 mm ×2 + 90 g/860 mm)
- `longitud_m` = valor RM de `Sheets/RM` (punto como miles); diámetro → `null`

### Burgo Sarego — `BURGO GROUP`, planta Italia
- `num_albaran` = campo `CARICO/LOAD`
- `orden_compra` = campo `RIF. CLIENTE / CUSTOMER REF`
- `num_bobina` = columna **N.Rotolo** (8 dígitos numéricos)
- `peso_bruto_kg` = columna `P.Net` en **toneladas → × 1000**
- `cb_proveedor` = null → se construye en JS

### Burgo Ardennes — `BURGO ARDENNES`, planta Bélgica
- `num_albaran` = campo `No.Chargement/LOAD` (exactamente 9 dígitos empezando por `0`)
- `orden_compra` = campo `REFERENCE CLIENT / CUSTOMER REF`
- `num_bobina` = columna **N.Bobines** (8 dígitos numéricos puros, sin prefijo `B`)
  > Los códigos `B16...` impresos en el PDF son barcodes del proveedor, NO el N.Bobines.
- `peso_bruto_kg` = columna `Net Kg` (ya en kg)
- `cb_proveedor` = null → se construye en JS
- Cada sección `NNNNNNN/N` es una línea con su `Format CM` (ancho). Una sección puede **empezar al pie de la página 1 y seguir en la 2** (Burgo_16050: 8962051/2 = 7 + 6 bobinas). El `Grand Total` de la página 1 es parcial: el total real es el de la última página.

### Norske Skog
- `num_albaran` = campo `Delivery no`
- `orden_compra` = campo `Customer ref`
- `num_bobina` = campo **Package no** (exactamente 16 dígitos — se usa directamente como CB de almacén)
- `peso_bruto_kg` = columna `Weight` en **toneladas → × 1000**
- `cb_proveedor` = null → se construye en JS
- **`_corregir_norske`**: (1) normaliza 17→16 dígitos si GPT absorbe un dígito del Weight adyacente; (2) detecta el sufijo de lote mayoritario (últimos 4 dígitos) dentro de cada OC y corrige outliers.

### UPM — `UPM Sales Oy`, documento "albarán" / "delivery note"
- **Dos formatos**: (A) "Albarán" (Smart H, Jämsänkoski): Nº de bulto de 16 díg. con ceros, Código UIC en columna aparte, peso `1.245`. (B) "Albarán de entrega" (EcoPrime 72 H, Schongau; `albaranes_prueba/upm-ecoprime-1..3.jpg`): Nº de bulto de 8 díg. con el Código UIC/EUDR (14 díg.) **en la línea de debajo**, "Peso Bruto kg" ya en kg, sin "Nº de albarán" (se usa "Albaran nº" `40430475_A1`). En EcoPrime el `72` de la calidad no es el gramaje (55 g)
- El código amarillo "For Transport Use" y el "UPM internal" de la cartela EcoPrime = Código UIC/EUDR del albarán (no se usa)
- `num_albaran` = campo `Nº de albarán`
- `orden_compra` = campo `Nº de expedición`
- `num_bobina` = columna **Número de Bulto**, últimos 8 dígitos. Ej: "0000000012345678" → `"12345678"`. NO usar Código UIC.
- `peso_bruto_kg` = columna `Peso Bruto` en **toneladas → × 1000** (formato europeo con coma: `1,245` → 1245 kg)
- `longitud_m` = columna `Metros` (punto como miles: `23.726` → 23726.0 m)

### HOLMEN — documento `Loading Specification`
- `num_albaran` = campo `Delivery Note` (**8 dígitos**; `_corregir_holmen` recorta a 8 si OCR lo pega al Waybill. Hasta el 2026-10-27 recortaba a 7, mal)
- `orden_compra` = campo `Purchase Order` (4 dígitos)
- `num_bobina` = columna **Package Number** (8 dígitos)
- `peso_bruto_kg` = columna `Gross Weight` (ya en kg, entero)
- `peso_neto_kg` = columna `Net Weight`, **solo para comprobar la fila** (`_error_fila`): bruto − neto = 4 kg (`_HOLMEN_DIF_BRUTO_NETO`); si no, se rechaza una vez. No se guarda. Ojo: no detecta un desplazamiento de fila entera (bruto y neto de la vecina); eso lo evita enderezar la foto
- `ancho_mm` = campo `Width` de la cabecera (convertir cm → mm si aplica)
- `longitud_m` = columna `Length` por bobina en metros
- Una página por producto/gramaje (Holmen_3683: TRND 2.0 80 g + TRND 1.6 70 g). Páginas gigantes → 3 tiras cada una
- Totales: `peso_kg` = suma de `Total Gross Weight`. **Nunca** el `Net Weight` (bruto − 4 kg/bobina). El sello "MERCANCÍA RECIBIDA" suele tapar el bruto → GPT no pasa `peso_kg` (antes daba un falso descuadre de 68–156 kg)

### Stora Enso — documento `Packing list` (cabecera en neerlandés)
- `num_albaran` = número de entrega visible en el documento
- `orden_compra` = campo `Bestelnummer`
- `num_bobina` = columna **Rollnummer** (8 dígitos)
- `peso_bruto_kg` = columna `Gewicht (KG)` — notación europea con punto como miles (`1.064` → 1064 kg; **no** multiplicar)
- `ancho_mm` = columna `Breedte` convertida a mm (si está en cm × 10). OBLIGATORIO.
- `longitud_m` = columna `Lengte (M)` — punto como miles (`27.996` → 27996.0 m). OBLIGATORIO.

### Smurfit Westrock — documento `Albarán`
- `num_albaran` = campo `Numero de envío`
- `orden_compra` = columna `Su no. de pedido` (referencia del cliente)
- `num_bobina` = columna **Package nº** (16 dígitos)
- `peso_bruto_kg` = columna `Cantidad t` en **toneladas → × 1000** (`1.113` → 1113 kg)
- `ancho_mm` = columna `Ancho mm` — ya en mm
- `longitud_m` = columna `Long. m` — formato europeo (`26.114` → 26114.0 m)

### ORIA — documento `Packing list`
- `num_bobina` = columna **Código Pack** (ej: `35278-1-0001`) — NO confundir con `Pallet Número`
- `peso_bruto_kg` = columna `Peso Bruto` (ya en kg)
- `diametro_mm` = columna `Diámetro` (en mm)
- `longitud_m` = columna `Metro Lineal` — puede aparecer cortada en el escaneo → `null` aceptable
- `cb_proveedor` = almacena el **Palet Número** completo (ej: `26/2302-0002`) para construir el CB.
- **Corrección automática** (`_corregir_oria`): descarta `longitud_m` si coincide con `diametro_mm`.
- **Código de barras cartela**: 20 dígitos: `[Pack[:6]] + [OF con "/"→"0", 7 díg.] + [Bob/Pack zfill(2)] + [Nº Pack zfill(2)] + [Pack seq[-3:]]`

### The Navigator Company — documento `GUIA REMESSA MERCADORIAS / PACKING LIST`
- `num_albaran` = `Nº ALBARAN` (ej: `GR R26/089083`); `orden_compra` = `Vossa Ref. / Your Ref.`; producto/gramaje/ancho/diámetro del texto del artículo (`OFFSET STANDARD 90.0g 860x1200` → 90 g, 860 mm, Ø 1200); `subtotal_bobinas` = `Quant.`
- `num_bobina` = columna **Embalagem Nº / Pack Nº** (8 dígitos, 1 bobina por pack). El `(1)` de delante son empalmes, no parte del número
- `peso_bruto_kg` = **`Peso Liquido / Net Wgt`** (neto, es el que se factura; decidido el 2026-10-30). El "Peso bruto" de la cartela es en realidad ese neto (comprobado en 3 cartelas: 854/860/862 = Peso Liquido del albarán). Totales: `peso_kg` = neto del `TOTAL (Kgs)`. Igual que Burgo, el campo se llama `peso_bruto_kg` aunque guarde el neto; el resto de proveedores sigue con el bruto hasta decidirlo
- Un PDF puede traer varios albaranes (`num_albaran` unido con `/`); los totales se suman
- `albaran_GR_R26_096033.pdf` (2026-10-30, el de las cartelas de `cartelas/Cartelas Navigator.pdf`): 19/19 bobinas con su neto y total 16.348 kg cuadra. `Albaran-navigator.pdf` (probado aún con el bruto): 27/27 bobinas correctas (2 albaranes; al primero, `GR R26/089083`, solo le viene la página 1 de 3 → 18 de 29, descuadre esperado)
- **CB** = `num_bobina` (8 díg.) = código **grande de arriba** de la cartela ("Reel numbers"), confirmado por el usuario: Reel number = Pack Nº. El código no lleva peso → el aviso verde del escaneo (`smFlashOk`, `.sm-ok-peso`) muestra el peso del albarán en grande para compararlo a ojo con el "Peso bruto" de la cartela (se muestra en todos los proveedores). Con el neto, ambos coinciden al kilo; el aviso 📍 lo indica: "(es el neto del albarán)"
- Descartado (2026-10-30): el GS1-128 de abajo del todo (`00` + SSCC + `3300` + peso neto, 30 díg.; nº de bobina en [11,19), peso en [24,30), comprobado en 4 cartelas). Lleva el peso, pero el grande es el que ve cualquiera sin conocer el sistema

### Pendientes de validar / incorporar
- **LECTA (Creator) / Cartiere del Garda** — mismo albarán ("LISTA DE PESOS") y misma cartela. CB 14 díg. = num_bobina (columna Bulto; no el Lote de 10). Los albaranes nuevos solo dicen "GARDA CARTIERE": `_normalizar_proveedor` (extractor.py) los renombra a `Cartiere del Garda (Lecta)` para que apliquen todas las reglas de `LECTA`. Sección propia en el prompt (2026-12-17). `Lecta_48024990.pdf` (6) y `Garda_cartiere.pdf` (16/16, 22.058 kg) extraen bien. Falta probar el escaneo con la pistola
- **STEINBEIS Papier** — CB 14 díg.: nb[:10] + peso(4). Sección en el prompt (Transport no., Your order no., Packaging no. 14 díg., tabla de 2 columnas). `_error_fila`: los 4 últimos dígitos del Packaging no. deben ser el Gross(kg) de la fila. `Steinbeis_280174.pdf` está incompleto (falta una hoja); falta validarlo con el albarán completo
- **LEIPA** — CB 16 díg.: nb[:8] + peso(4) + interno(4). Sección en el prompt deducida de la **cartela** (`num_bobina` = últimos 8 díg. del Nº de bobina, p. ej. 2540253247 → 40253247); sin albarán de prueba: revisar en cuanto llegue uno

## Próximos pasos

1. **Script FM `recepcion_completada`** — confirmado por el usuario (2026-10-29): crea las bobinas / movimientos de stock a partir de `json_Recepcion`. La app no escribe filas de bobina en modo actualización ni en `Movimientos_Stock_Zonas_DEV` (solo se lee).
2. **Desplegar y probar en real** (cambios del 2026-10-27/30, sin desplegar ni commitear; 115 tests OK): `build.ps1` + redespliegue NSSM (hay cambios de backend y de prompt: copiar solo `static/` no basta). Probar:
   - foto tumbada (`[ORIENT]` en consola) y escaneo Holmen de 16 dígitos (confirmar con la pistola real que envía los 16 seguidos)
   - tarjeta "⚖ Peso distinto", CB a mano en ✏, UPM de 16
   - Navigator: escanear el código grande de arriba y ver que el peso del aviso verde = "Peso bruto" de la cartela (neto del albarán)
   - `cargar_albaran_guardado` (foto del contenedor como hoja 1, sin analizar sola)
   - **crear en FM el script `guardar_albaran_pdf`** (DEV y producción) y comprobar que el contenedor queda con el PDF de todas las hojas
3. **Stora Newspress** — sin albarán de prueba: al llegar uno, comprobar que `producto` sale con "NEWSPRESS" (si no, la app espera 12 dígitos en vez de 16).
   **Navigator** — volver a probar `Albaran-navigator.pdf` con el neto y la suma de totales de varios albaranes (no se ha ejecutado con el prompt nuevo). Si llegan las páginas 2 y 3 de `GR R26/089083`, probarlo completo.
4. **Neto o bruto por proveedor** — decidido solo para Navigator (neto, 2026-10-30). Para el resto "ya veremos": revisar con cada cartela cuál de los dos pesos lleva y cuál se factura. Burgo ya guarda el neto (`P.Net` / `Net Kg`). Decidir también si se renombra `peso_bruto_kg` (hoy engaña en Burgo y Navigator).
5. **Nuevos proveedores** — LEIPA (sección del prompt deducida de la cartela) y Steinbeis (PDF de prueba con una hoja menos) cuando lleguen albaranes reales completos.
6. **ORIA** — la cartela tiene 18 dígitos (`352780126/230204002`) y la doc decía 20; hacen falta más cartelas con su albarán antes de escribir la fórmula (`PROVEEDORES_PENDIENTES` en validators.py).
7. **`ubicacion` en backend** — hoy solo existe en el frontend; si FM la necesita validada o tipada, añadirla a `Bobina` (modelos.py).

### Descartado

- **PDF unido al contenedor por la Data API** — se hizo por el lado FM (`guardar_albaran_pdf`, 2026-10-29; ver §Integración con FileMaker). Por si se retoma: `POST /layouts/{capa}/records/{recordId}/containers/Albaran_PDF/1` (multipart `upload`); `Albaran_PDF` está en las capas **no DEV** `Recepcionar_Material_ipad_IA` y `Recepcionar_Material_Cliente_ipad_IA` (no en `Respuesta_IA_json`).

### Aplazados (decididos el 2026-10-23: se verán más adelante, no se hacen por ahora)

9. **Incidencias a FM** — `_buildLineaJson` (app.js) descarta las claves que empiezan por `_`, así que `_incidencia` (y `_incident`) **no llegan** a `json_Recepcion`, aunque el resto del documento diga lo contrario. Para enviarlas: decidir con el script FM `recepcion_completada` el nombre y formato del campo (p. ej. `incidencia`) y exponerlo en `_buildLineaJson`.
11. **Varios albaranes en la misma recepción** (decidido el 2026-11-16: se deja pendiente hasta que ocurra en la práctica). La sesión se guarda por recepción (`Sesion.clave`), así que analizar un segundo albarán en la misma recepción **sobrescribe sin aviso** el escaneo del primero (el de otras recepciones se conserva, hasta 8). Si llega a pasar: (a) añadir el nº de albarán a la clave y que el banner liste varias sesiones, o (b) mantener una sola y avisar (sin bloquear) antes de sobrescribir un escaneo con progreso.
10. **Análisis en PC → escaneo en iPad** — la sesión (`localStorage`) es por dispositivo, así que lo analizado en el PC no se ve en el iPad. Flujo deseado: analizar el albarán en el PC con la IA y que el iPad solo abra la recepción y empiece a escanear. Requiere guardar el resultado del análisis (y, si se quiere, el progreso del escaneo) en el servidor o en FM, asociado a `id_recepcion`, y cargarlo al abrir la recepción en vez de volver a llamar a GPT. Cambio de backend: planificar antes de tocar. Hoy también se usa un solo dispositivo para todo el flujo, que sí funciona.
