# Protocolo de Test Manual — Extractor de Albaranes Jomagar

Ejecutar antes de cada despliegue en producción o tras cambios en:
- `prompts/extractor.txt` (cambio de PROMPT)
- `extractor.py` (correcciones por proveedor)
- `validators.py` (lógica de validación)
- `static/app.js` (flujo de UI, escaneo, FM)

**Duración estimada:** 30-45 minutos (todos los proveedores)  
**Entorno:** `http://localhost:5000` con Flask arrancado

---

## 0. Setup previo

- [ ] Flask arrancado (`python server.py` o servicio NSSM activo)
- [ ] Conexión a OpenAI verificada (cuenta con crédito)
- [ ] PDFs de prueba disponibles en `albaranes_prueba/`
- [ ] Navegador abierto en `http://localhost:5000`

---

## 1. Norske Skog · `Norske_16092.pdf`

**Características del albarán:** 18 bobinas, OC 16092, tabla con 3 grupos de columnas en paralelo.

### Extracción
- [ ] Subir PDF → extracción completa sin error
- [ ] **18 bobinas** extraídas (chip muestra "18 bobinas")
- [ ] Totales verificados: ✓ Bultos · ✓ Peso kg · ✓ Long. m (banner verde)
- [ ] Chip "todas verificadas" NO activo (0/18 al inicio)
- [ ] Ninguna bobina con badge "IA dudosa"
- [ ] Todos los Package No tienen **exactamente 16 dígitos**

### Validación de CB (sufijo de lote)
- [ ] Si hay bobinas con sufijo diferente → badge naranja "Sufijo de lote dudoso"
- [ ] Botón "Aceptar N sugerencias" visible cuando hay outliers
- [ ] Al aceptar → badge desaparece, bobina marcada como verificada

### Flujo completo
- [ ] "Verificar todas" → todas las bobinas en verde
- [ ] "Escaneo de llegada" se habilita
- [ ] Modal de escaneo abre con 18 bobinas listadas
- [ ] Campo input enfocado automáticamente
- [ ] Escanear un CB válido (16 dígitos del Package No) → coincidencia detectada
- [ ] Confirmar → fila verde en la tabla, "CB Escaneado" relleno
- [ ] Escanear el mismo CB dos veces → error "CB duplicado", botón Confirmar deshabilitado
- [ ] Aceptar (al completar todos) → modal cierra, tabla actualizada
- [ ] Botón "Subir a FileMaker" se habilita

---

## 2. Burgo Ardennes · `Burgo_16050.pdf`

**Características:** 2 líneas (OE/Poste 8962051/1 y 8962051/2), la línea 2 cruza de página.

### Extracción
- [ ] Subir PDF → sin error
- [ ] **2 tarjetas OC** separadas: "Línea · 8962051/1" y "Línea · 8962051/2"
- [ ] Línea 1: **17 bobinas**, 780 mm, Ø 120 mm
- [ ] Línea 2: **13 bobinas** (si GPT lee bien ambas páginas) — o chip naranja "6 / 13 bobinas ⚠ 7 pendientes"
- [ ] Totales: Bultos ✓ o ⚠ si faltan bobinas
- [ ] Resumen pie de tabla: "Extraídas: X bobinas | Subtotal documento: 13 bobinas"

### Si hay bobinas faltantes (línea 2 incompleta)
- [ ] Chip naranja "X / 13 bobinas ⚠ N pendientes" visible en encabezado
- [ ] Las bobinas pendientes aparecen como filas `? IA dudosa — revisar` con peso `≈ XXX` sugerido
- [ ] Al clicar ✏ en una fila `?` → modal de edición con peso pre-rellenado
- [ ] Rellenar Nº Bobina → bobina se convierte en registro normal, verificación habilitada

### Líneas detectadas
- [ ] Chip "2 líneas" en encabezado de la OC (si está en una sola OC) O 2 tarjetas separadas
- [ ] "Escaneo de llegada" abre selector de líneas cuando corresponde

---

## 3. Burgo Ardennes · `Burgo_15919.pdf`

**Características:** Variante de Burgo Ardennes — verificar que el formato alternativo funciona.

- [ ] Extracción sin error
- [ ] OE/Poste detectados correctamente (formato NNNNNNN/N)
- [ ] N.Bobines son exactamente **8 dígitos numéricos** (sin letras "B...")
- [ ] Peso en kg (no toneladas)

---

## 4. Sappi · `sappi_15251.pdf`

**Características:** Weight list con 2 columnas, CB IFRA/EUGROPA1 impreso.

- [ ] Subir PDF → sin error
- [ ] Todos los Package No tienen **14 dígitos**
- [ ] Columna "CB Proveedor" rellena con el IFRA (12 dígitos)
- [ ] En modal de escaneo: debajo del Package No aparece `IFRA: XXXXXXXXXXXX`
- [ ] Al escanear el IFRA físico (12 dígitos) → coincidencia exacta, botón Confirmar habilitado
- [ ] Al escanear código incorrecto → botón Confirmar deshabilitado

---

## 5. UPM · `upm_47105410.pdf`

**Características:** Número de Bulto con ceros a la izquierda — usar últimos 8 dígitos.

- [ ] Extracción sin error
- [ ] `num_bobina` son los **últimos 8 dígitos** del Número de Bulto (NO el Código UIC)
- [ ] Peso en kg (convertido desde toneladas con coma decimal)
- [ ] Longitud en metros correcta (punto como separador de miles)
- [ ] Totales verificados

---

## 6. Holmen · `holmen_OC3063.pdf` y `holmen_OC3045.pdf`

**Características:** Loading Specification, 2 OC distintas para verificar variantes.

- [ ] Delivery Note: exactamente **7 dígitos** (si GPT lee 8, la corrección trunca automáticamente)
- [ ] Package Number: **8 dígitos**
- [ ] Ancho, longitud y diámetro extraídos de la cabecera
- [ ] Aviso naranja "Fabricante con lógica de CB pendiente" visible
- [ ] Botón "Subir a FileMaker" habilitado sin requerir escaneo completo (bypass activo)

### También probar: `Holmen 16490.pdf`
- [ ] Mismas validaciones anteriores con OC 16490

---

## 7. Stora Enso · `storaenso_LM146489.pdf`

**Características:** Packing list en neerlandés, pesos con punto como separador de miles.

- [ ] `1.064` se interpreta como **1064 kg** (no como 1.064 t)
- [ ] `Lengte (M)`: `27.996` = **27996 metros** (no 27.996 m)
- [ ] Ancho extraído de columna "Breedte" en cm × 10 → mm
- [ ] Rollnummer: **8 dígitos**

---

## 8. Smurfit Westrock · `smurfit_2392909.pdf`

**Características:** Albarán español, Package nº de 16 dígitos.

- [ ] Package nº: **16 dígitos**
- [ ] Peso en toneladas con punto decimal: `1.113` → **1113 kg**
- [ ] Longitud con punto miles: `26.114` → **26114 m**
- [ ] Ancho ya en mm (columna "Ancho mm")

---

## 9. Oria · `Oria_48022.pdf`

- [ ] Aviso naranja "Fabricante con lógica de CB pendiente" visible
- [ ] Código Pack extraído (formato 35278-1-0001)
- [ ] Palet Número en columna cb_proveedor
- [ ] CB Almacén siempre vacío (—) — pendiente de implementación

---

## 10. Perlen Papier · `Perlen Papier AG.pdf`

- [ ] `num_bobina` = columna **Reel no.** (10 dígitos) — NO la columna IFRA No. (8 dígitos)
- [ ] Longitud extraída (Linear metres)
- [ ] Ancho de cabecera × 10 → mm

---

## 11. G-Print · `G Print.pdf`

- [ ] `num_bobina` = columna **Unit Code** (14 dígitos)
- [ ] NO usar columna Roll no. (6 dígitos)
- [ ] Peso = Gross(kg) ya en kg

---

## 12. Steinbeis · `Steinbeis_280174.pdf`

- [ ] Extracción sin error (aunque CB sin implementar)
- [ ] Packaging no. extraído
- [ ] Aviso de CB pendiente visible

---

## 13. Lecta (Creator) · `Lecta_48024990.pdf`

- [ ] Extracción sin error
- [ ] Aviso de CB pendiente visible

---

## Tests de UI transversales (cualquier albarán)

### Warnings y avisos
- [ ] Aviso amarillo "Revisión obligatoria" visible en todos los resultados
- [ ] Aviso naranja "Fabricante con lógica de CB pendiente" solo para ORIA, HOLMEN, LEIPA, LECTA, STEINBEIS

### Edición de bobinas
- [ ] Botón ✏ visible en hover sobre cualquier fila
- [ ] Modal de edición: todos los campos editables (Nº Bobina, Peso, Ancho, Long., Diám.)
- [ ] Guardar con Nº Bobina duplicado → error "ya existe en el albarán"
- [ ] Guardar correctamente → fila actualizada al instante, bobina auto-verificada
- [ ] Tras editar Nº Bobina → CB Almacén vuelve a "—" (requiere re-escaneo)

### Añadir bobina faltante
- [ ] Con "⚠ faltan N bobinas" → botón "+ Añadir bobina faltante" en pie de línea
- [ ] Formulario: Nº Bobina duplicado → error
- [ ] Formulario: posición especificada → bobina insertada en esa posición de la tabla
- [ ] Formulario: posición vacía → bobina al final

### Filtro y acciones de cabecera
- [ ] "Sólo con avisos" filtra filas sin badge
- [ ] "Mostrar todas" restaura la tabla completa
- [ ] "✓ Verificar todas" marca todos los círculos en verde
- [ ] "Aceptar N sugerencias" acepta todas y elimina badges

### Impresión
- [ ] Botón "Imprimir" → aviso amarillo NO aparece en la impresión
- [ ] Tabla visible con todos los datos

### Nuevo albarán
- [ ] Botón "← Nuevo" limpia todo y vuelve a la pantalla de carga

---

## Registro de ejecución

| Fecha | Versión | Ejecutado por | Resultado | Notas |
|---|---|---|---|---|
| | | | | |

---

## Cómo actualizar este protocolo

Cuando un fabricante cambia su formato de albarán:
1. Actualizar la sección correspondiente con el nuevo comportamiento esperado
2. Actualizar `prompts/extractor.txt` con la nueva regla
3. Actualizar el fixture en `tests/conftest.py` si afecta a correcciones Python
4. Ejecutar `pytest tests/` para confirmar que los tests automáticos pasan
5. Ejecutar este protocolo manual para el proveedor afectado
