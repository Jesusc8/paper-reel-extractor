import base64
import json
import math
import re
from pathlib import Path

import fitz
from openai import OpenAI

from modelos import AlbaranExtraido, Bobina, OrdenCompra, TotalesDocumento

# PROMPTs cargados desde ficheros externos para facilitar edición y versionado.
# En build PyInstaller los ficheros están en _internal/prompts/.
_PROMPT_PATH = Path(__file__).parent / "prompts" / "extractor.txt"
PROMPT = _PROMPT_PATH.read_text(encoding="utf-8").strip()

_PROMPT_TOOLS_PATH = Path(__file__).parent / "prompts" / "extractor_tools.txt"
PROMPT_TOOLS = _PROMPT_TOOLS_PATH.read_text(encoding="utf-8").strip()

_MIN_CHARS_TEXTO = 200  # Mínimo de chars para considerar que el PDF tiene texto seleccionable

# ── Tool definitions para OpenAI function calling ─────────────────────────────

_TOOLS: list[dict] = [
    {
        "type": "function",
        "function": {
            "name": "registrar_cabecera",
            "description": "Registra los datos de cabecera del albarán. Llamar siempre primero.",
            "parameters": {
                "type": "object",
                "properties": {
                    "proveedor":   {"type": "string", "description": "Nombre del fabricante"},
                    "num_albaran": {"type": "string", "description": "Número del albarán o packing list"},
                    "fecha":       {"type": "string", "description": "Fecha en formato YYYY-MM-DD"},
                },
                "required": ["proveedor", "num_albaran", "fecha"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "iniciar_orden_compra",
            "description": (
                "Inicia un nuevo grupo de bobinas para una línea de pedido. "
                "Llamar una vez por cada combinación única de orden_compra + producto + gramaje."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "orden_compra":      {"type": "string",  "description": "Referencia del cliente"},
                    "producto":          {"type": "string",  "description": "Nombre del producto"},
                    "gramaje_gm2":       {"type": "integer", "description": "Gramaje en g/m²"},
                    "ancho_mm":          {"type": "integer", "description": "Ancho en mm (constante para toda la línea)"},
                    "diametro_mm":       {"type": "integer", "description": "Diámetro en mm (constante para toda la línea)"},
                    "subtotal_bobinas":  {"type": "integer", "description": "Nº bobinas del subtotal del documento"},
                    "subtotal_peso_kg":  {"type": "number",  "description": "Peso total del subtotal en kg"},
                },
                "required": ["orden_compra"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "registrar_bobina",
            "description": (
                "Registra una bobina en la orden de compra activa. "
                "Llamar UNA VEZ POR CADA FILA de la tabla — nunca omitir filas."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "num_bobina":    {"type": "string",  "description": "Identificador del rollo"},
                    "peso_bruto_kg": {"type": "number",  "description": "Peso bruto en kg (ya convertido de toneladas)"},
                    "longitud_m":    {"type": "number",  "description": "Longitud en metros"},
                    "ancho_mm":      {"type": "integer", "description": "Ancho en mm (solo si varía respecto a la línea)"},
                    "diametro_mm":   {"type": "integer", "description": "Diámetro en mm (solo si varía respecto a la línea)"},
                    "cb_proveedor":  {"type": "string",  "description": "CB del proveedor impreso en el documento"},
                    "dudoso":        {"type": "boolean", "description": "true si algún campo no es legible con certeza"},
                },
                "required": ["num_bobina", "peso_bruto_kg", "dudoso"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "registrar_totales",
            "description": "Registra la fila Grand Total / Totales / Totaal del documento.",
            "parameters": {
                "type": "object",
                "properties": {
                    "num_bultos": {"type": "integer", "description": "Total de bobinas/bultos"},
                    "peso_kg":    {"type": "number",  "description": "Peso total en kg"},
                    "longitud_m": {"type": "number",  "description": "Longitud total en metros"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "finalizar",
            "description": "Indica que la extracción ha terminado. Llamar después de todas las bobinas.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
]

_MAX_ITER_TOOLS = 60  # máximo de turnos en el loop de tool calling


# ── Estado del extractor en modo tool calling ─────────────────────────────────

class _ExtractorState:
    """
    Acumula los resultados de cada tool call de GPT y los valida en tiempo real.
    Si un valor es incoherente (peso fuera de rango, num_bobina con dígitos incorrectos)
    devuelve un mensaje de error para que GPT se autocorrija antes de continuar.
    """

    _PESO_MIN = 100
    _PESO_MAX = 9_999

    def __init__(self) -> None:
        self.proveedor: str = ""
        self.num_albaran: str = ""
        self.fecha: str = ""
        self.totales: dict | None = None
        self._ordenes: list[dict] = []
        self._oc_actual: dict | None = None
        self.done: bool = False
        self._n: int = 0  # contador de bobinas registradas
        self._intentos_finalizar: int = 0
        self._num_bobinas_registradas: set[str] = set()

    # ── Dispatcher ──────────────────────────────────────────────────────────────

    def ejecutar(self, nombre: str, args: dict) -> str:
        match nombre:
            case "registrar_cabecera":
                return self._cabecera(**args)
            case "iniciar_orden_compra":
                return self._iniciar_oc(**args)
            case "registrar_bobina":
                return self._bobina(**args)
            case "registrar_totales":
                return self._totales(**args)
            case "finalizar":
                return self._finalizar()
            case _:
                return f"Error: función desconocida '{nombre}'"

    # ── Handlers ────────────────────────────────────────────────────────────────

    def _cabecera(self, proveedor: str, num_albaran: str, fecha: str) -> str:
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", fecha):
            return (
                f"Error: fecha '{fecha}' no está en formato YYYY-MM-DD. "
                "Ejemplo correcto: '2025-11-25'."
            )
        # PDF con varios documentos (ej: Sappi con varios weight lists):
        # la cabecera ya se registró → fusionar num_albaran y continuar con iniciar_orden_compra()
        if self.proveedor:
            if num_albaran not in self.num_albaran:
                self.num_albaran = f"{self.num_albaran}/{num_albaran}"
            return (
                f"OK — num_albaran actualizado a '{self.num_albaran}'. "
                "La cabecera principal ya está registrada. "
                "Continúa directamente con iniciar_orden_compra() para el siguiente grupo de bobinas."
            )
        self.proveedor    = proveedor
        self.num_albaran  = num_albaran
        self.fecha        = fecha
        return f"OK — {proveedor} · {num_albaran} · {fecha}"

    def _iniciar_oc(self, orden_compra: str, **kwargs) -> str:
        # Si ya existe una OC con la misma referencia y aún sin bobinas
        # (doble llamada por cabecera + sección de datos), reutilizarla.
        for oc in self._ordenes:
            if oc["orden_compra"] == orden_compra and not oc["bobinas"]:
                oc.update({k: v for k, v in kwargs.items() if v is not None})
                self._oc_actual = oc
                return f"OK — orden '{orden_compra}' reanudada"
        oc: dict = {"orden_compra": orden_compra, "bobinas": []}
        oc.update({k: v for k, v in kwargs.items() if v is not None})
        self._ordenes.append(oc)
        self._oc_actual = oc
        return f"OK — orden '{orden_compra}' iniciada"

    def _bobina(
        self,
        num_bobina: str | None,
        peso_bruto_kg: float | None,
        dudoso: bool = False,
        **kwargs,
    ) -> str:
        if self._oc_actual is None:
            return "Error: llama primero a iniciar_orden_compra()."

        errores: list[str] = []

        # ── Validación de peso (siempre, independiente de dudoso) ────────────
        if peso_bruto_kg is not None and peso_bruto_kg == 0:
            errores.append(
                "peso_bruto_kg=0 no es válido — las bobinas siempre tienen peso. "
                "Si no es legible, usa null en lugar de 0."
            )
        elif peso_bruto_kg is not None and not dudoso:
            if peso_bruto_kg < self._PESO_MIN or peso_bruto_kg > self._PESO_MAX:
                errores.append(
                    f"peso_bruto_kg={peso_bruto_kg} kg está fuera del rango normal "
                    f"({self._PESO_MIN}–{self._PESO_MAX} kg para bobinas de papel). "
                    "Posible confusión de columnas. Revisa la fila: "
                    "¿has puesto el número de bobina en el campo peso? "
                    "Corrige el valor o usa null + dudoso=true si no es legible."
                )

        # ── Validación: num_bobina fabricado (sin alfanuméricos o todo igual) ─
        if num_bobina is not None:
            alnum = "".join(c for c in num_bobina if c.isalnum())
            if not alnum or len(set(alnum)) <= 1:
                errores.append(
                    f"num_bobina='{num_bobina}' parece un valor fabricado (sin caracteres válidos o todos iguales). "
                    "Si la bobina no es legible, usa num_bobina=null y dudoso=true."
                )

        # ── Validación: num_bobina duplicado ─────────────────────────────────
        if num_bobina is not None and num_bobina in self._num_bobinas_registradas:
            errores.append(
                f"num_bobina='{num_bobina}' ya fue registrada — no registres la misma bobina dos veces. "
                "Verifica en el documento si es realmente otra fila diferente."
            )

        # ── Validación de longitud de num_bobina ──────────────────────────────
        if num_bobina is not None and self.proveedor and not dudoso:
            prov_up = self.proveedor.upper()
            for key, esperada in _LONGITUDES_ESPERADAS.items():
                if key in prov_up:
                    solo_dig = "".join(c for c in num_bobina if c.isdigit())
                    if len(solo_dig) != esperada:
                        errores.append(
                            f"num_bobina='{num_bobina}' tiene {len(solo_dig)} dígitos "
                            f"(se esperan exactamente {esperada} para {key}). "
                            "Verifica el número en el documento y corrige, "
                            "o usa null + dudoso=true si no es legible."
                        )
                    break

        if errores:
            return "Error: " + " | ".join(errores)

        bobina: dict = {
            "num_bobina":    num_bobina,
            "peso_bruto_kg": peso_bruto_kg,
            "dudoso":        dudoso,
        }
        bobina.update({k: v for k, v in kwargs.items() if v is not None})
        self._oc_actual["bobinas"].append(bobina)
        self._n += 1
        if num_bobina is not None:
            self._num_bobinas_registradas.add(num_bobina)
        peso_str = f"{int(peso_bruto_kg)} kg" if peso_bruto_kg is not None else "null kg"
        return f"OK #{self._n}: {num_bobina} / {peso_str}"

    def _finalizar(self) -> str:
        # Si ya conocemos el total del documento, exigir que el conteo cuadre.
        # Esto fuerza a GPT a buscar las bobinas restantes en lugar de terminar prematuramente.
        # Tras 2 intentos fallidos se acepta el resultado parcial para evitar que GPT fabrique datos.
        if self.totales and "num_bultos" in self.totales:
            esperadas = self.totales["num_bultos"]
            if self._n > esperadas:
                extra = self._n - esperadas
                return (
                    f"Error: hay {self._n} bobinas registradas pero registrar_totales() indicó {esperadas}. "
                    f"Hay {extra} bobina(s) de más. Si el documento realmente tiene {self._n} bobinas, "
                    f"llama a registrar_totales(num_bultos={self._n}) y luego finalizar() de nuevo. "
                    "Si hay duplicados, el sistema ya los habría bloqueado — revisa el total del documento."
                )
            if self._n < esperadas:
                self._intentos_finalizar += 1
                faltan = esperadas - self._n
                if self._intentos_finalizar >= 2:
                    self.done = True
                    print(f"  [TOOLS] Aceptando {self._n}/{esperadas} bobinas tras {self._intentos_finalizar} intentos")
                    return (
                        f"ADVERTENCIA: se finaliza con {self._n} de {esperadas} bobinas. "
                        f"Las {faltan} bobinas restantes no pudieron localizarse en el documento. "
                        "NO registres ceros ni valores inventados."
                    )
                return (
                    f"Error: solo hay {self._n} bobinas registradas pero el documento indica "
                    f"{esperadas} en total. Faltan {faltan} bobinas. "
                    "Revisa el documento — puede haber filas en la parte inferior de la tabla "
                    "o en páginas anteriores que no hayas procesado. "
                    "Registra las bobinas que faltan antes de llamar a finalizar()."
                )
        self.done = True
        return f"OK — extraccion finalizada ({self._n} bobinas registradas)"

    def _totales(self, **kwargs) -> str:
        self.totales = {k: v for k, v in kwargs.items() if v is not None}
        return f"OK — totales: {self.totales}"

    # ── Construcción del modelo Pydantic ─────────────────────────────────────

    def to_albaran(self) -> AlbaranExtraido:
        if not self.proveedor:
            raise ValueError("registrar_cabecera() no fue llamado por el modelo")
        if not self._ordenes:
            raise ValueError("No se registró ninguna orden de compra")
        return AlbaranExtraido(
            proveedor    = self.proveedor,
            num_albaran  = self.num_albaran,
            fecha        = self.fecha,
            totales_documento = TotalesDocumento(**self.totales) if self.totales else None,
            ordenes = [
                OrdenCompra(
                    orden_compra     = oc["orden_compra"],
                    producto         = oc.get("producto"),
                    gramaje_gm2      = oc.get("gramaje_gm2"),
                    ancho_mm         = oc.get("ancho_mm"),
                    diametro_mm      = oc.get("diametro_mm"),
                    subtotal_bobinas = oc.get("subtotal_bobinas"),
                    subtotal_peso_kg = oc.get("subtotal_peso_kg"),
                    bobinas = [
                        Bobina(
                            num_bobina    = b.get("num_bobina"),
                            peso_bruto_kg = b.get("peso_bruto_kg"),
                            ancho_mm      = b.get("ancho_mm"),
                            longitud_m    = b.get("longitud_m"),
                            diametro_mm   = b.get("diametro_mm"),
                            cb_proveedor  = b.get("cb_proveedor"),
                            dudoso        = b.get("dudoso", False),
                        )
                        for b in oc["bobinas"]
                    ],
                )
                for oc in self._ordenes
            ],
        )


def _extraer_texto(pdf_path: Path) -> str:
    """Extrae el texto seleccionable del PDF. Devuelve cadena vacía en PDFs escaneados."""
    doc = fitz.open(str(pdf_path))
    paginas = [page.get_text() for page in doc]
    doc.close()
    return "\n--- PÁGINA ---\n".join(paginas).strip()


# Umbral: si la altura renderizada a DPI_NORMAL supera este valor, la página es "gigante"
# y se divide en tiras. A4 a 300 DPI mide ~3508 px → umbral seguro en 4000 px.
_UMBRAL_GIGANTE_PX = 4000
_DPI_NORMAL        = 300   # PDF de 1 página: máxima calidad
_DPI_MULTI         = 200   # PDF de 2+ páginas: 55% menos datos, GPT-4o lo lee igual de bien
_DPI_GIGANTE       = 150   # páginas gigantes (ej. Steinbeis): se divide en tiras
_TIRA_MAX_PTS      = 900   # altura máxima de cada tira en puntos de página
_OVERLAP_PTS       = 30    # solape entre tiras para no cortar filas de tabla en el borde


def _pdf_a_imagenes(pdf_path: Path) -> list[str]:
    doc = fitz.open(str(pdf_path))
    n_paginas = len(doc)
    # PDFs multipágina → DPI reducido para evitar tiempos > 5 min en documentos de 10+ MB.
    # A 200 DPI GPT-4o Vision sigue leyendo tablas de albaranes con la misma precisión.
    dpi_base = _DPI_NORMAL if n_paginas == 1 else _DPI_MULTI
    print(f"  [VISION] {n_paginas} pagina(s) -> DPI base: {dpi_base}")

    imagenes = []
    for i_pag, page in enumerate(doc):
        h_pts    = page.rect.height
        h_px_std = h_pts * dpi_base / 72

        if h_px_std <= _UMBRAL_GIGANTE_PX:
            # Página normal
            pix = page.get_pixmap(dpi=dpi_base)
            kb  = len(pix.tobytes("png")) // 1024
            imagenes.append(base64.standard_b64encode(pix.tobytes("png")).decode())
            print(f"  [VISION] Pag {i_pag+1}/{n_paginas} -> {dpi_base} DPI, ~{kb} KB")
        else:
            # Página gigante: dividir en tiras horizontales a DPI reducido.
            # Beneficio: cada tira tiene mayor DPI efectivo en OpenAI Y GPT lee menos bobinas
            # por imagen → mejor precisión.
            n_tiras = math.ceil(h_pts / _TIRA_MAX_PTS)
            paso    = h_pts / n_tiras
            print(f"  [VISION] Pag {i_pag+1}/{n_paginas} gigante ({page.rect.width:.0f}x{h_pts:.0f} pts)"
                  f" -> {n_tiras} tiras a {_DPI_GIGANTE} DPI")
            for i in range(n_tiras):
                y0  = max(0.0, i * paso - _OVERLAP_PTS)
                y1  = min(h_pts, (i + 1) * paso + _OVERLAP_PTS)
                pix = page.get_pixmap(dpi=_DPI_GIGANTE, clip=fitz.Rect(0, y0, page.rect.width, y1))
                imagenes.append(base64.standard_b64encode(pix.tobytes("png")).decode())
    doc.close()
    return imagenes


def _aplicar_correcciones(albaran: AlbaranExtraido) -> AlbaranExtraido:
    """Aplica todas las correcciones por proveedor al albarán ya construido."""
    _corregir_sappi(albaran)
    _corregir_norske(albaran)
    _corregir_holmen(albaran)
    _corregir_burgo_ardennes(albaran)
    _corregir_oria(albaran)
    _validar_longitudes(albaran)
    return albaran


def _procesar_respuesta(raw: str) -> AlbaranExtraido:
    """Parsea el JSON de GPT (modo legacy) y aplica correcciones por proveedor."""
    albaran = AlbaranExtraido.model_validate(json.loads(raw))
    return _aplicar_correcciones(albaran)


def _contexto_fm(fm_lineas: dict) -> str:
    """Genera el bloque de contexto FM para añadir al prompt del LLM."""
    lineas = []
    for linea_id, spec in fm_lineas.items():
        partes = []
        if spec.get("Marca"): partes.append(f"tipo de papel \"{spec['Marca']}\"")
        if spec.get("Gr"):    partes.append(f"gramaje {spec['Gr']} g/m²")
        if spec.get("An"):    partes.append(f"ancho {spec['An']} mm")
        if spec.get("OC"):
            label = f"OC {spec['OC']} / Línea {spec.get('Linea', linea_id)}"
        else:
            label = f"Línea {linea_id}"
        lineas.append(f"  - {label}: {', '.join(partes)}")
    bloque = "\n".join(lineas)
    return (
        f"\n\n## CONTEXTO DEL PEDIDO (ERP)\n"
        f"Este albarán corresponde a la recepción de las siguientes líneas de pedido:\n"
        f"{bloque}\n"
        f"Usa estos datos como referencia para identificar y validar los valores extraídos "
        f"(producto, gramaje, ancho). Si el documento contiene datos que coincidan con estas "
        f"características, deben aparecer en el JSON de salida."
    )


def _preparar_messages(
    pdf_path: Path,
    prompt: str,
    fm_lineas: dict | None,
) -> tuple[list, bool]:
    """
    Prepara la lista de mensajes y devuelve (messages, tiene_texto).
    Común para el modo JSON legacy y el modo tool calling.
    """
    texto = _extraer_texto(pdf_path)
    tiene_texto = len(texto) >= _MIN_CHARS_TEXTO

    if tiene_texto and "Norske Skog" in texto:
        tiene_texto = False
        print("  [NORSKE] Tabla multi-columna detectada — forzando modo visión")

    contexto = _contexto_fm(fm_lineas) if fm_lineas else ""
    if fm_lineas:
        print(f"  [FM] Contexto recibido: {len(fm_lineas)} línea(s) de pedido")

    prompt_completo = prompt + contexto

    if tiene_texto:
        print(f"  [TEXTO] {len(texto)} caracteres extraídos")
        messages = [{"role": "user", "content": f"{prompt_completo}\n\nCONTENIDO DEL PDF:\n{texto}"}]
    else:
        print(f"  [VISION] PDF escaneado o layout especial")
        imagenes = _pdf_a_imagenes(pdf_path)
        content: list = [
            {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{img}", "detail": "high"}}
            for img in imagenes
        ]
        content.append({"type": "text", "text": prompt_completo})
        messages = [{"role": "user", "content": content}]

    return messages, tiene_texto


def extraer_albaran_con_tools(
    client: OpenAI,
    pdf_path: Path,
    *,
    fm_lineas: dict | None = None,
    _save_raw_to: Path | None = None,
) -> AlbaranExtraido:
    """
    Extrae el albarán usando OpenAI function calling (tool calling).

    En lugar de pedir un JSON libre, GPT llama a funciones específicas
    (registrar_cabecera, iniciar_orden_compra, registrar_bobina…) para cada dato.
    Cada llamada se valida en tiempo real: si el peso está fuera de rango o
    num_bobina tiene los dígitos incorrectos, GPT recibe el error y debe corregirse
    antes de que el dato sea aceptado.

    _save_raw_to guarda el log de tool calls como JSON (en lugar del JSON raw de GPT).
    """
    system_content = (
        "Eres un extractor de datos de albaranes de bobinas de papel.\n"
        "Usa las funciones disponibles para registrar los datos del documento.\n"
        "Si una función devuelve un error, corrígelo antes de continuar.\n"
        "Nunca omitas bobinas: si una fila no es legible, usa dudoso=true."
    )
    user_messages, _ = _preparar_messages(pdf_path, PROMPT_TOOLS, fm_lineas)
    messages: list = [{"role": "system", "content": system_content}] + user_messages

    estado = _ExtractorState()
    tool_calls_log: list[dict] = []

    for iteracion in range(_MAX_ITER_TOOLS):
        response = client.chat.completions.create(
            model="gpt-5.2",
            max_completion_tokens=8192,
            temperature=0,
            tools=_TOOLS,  # type: ignore[arg-type]
            tool_choice="required",
            messages=messages,  # type: ignore[arg-type]
        )

        msg = response.choices[0].message

        # Serializar el mensaje del asistente para añadirlo al historial
        asst: dict = {"role": "assistant", "content": msg.content}
        if msg.tool_calls:
            asst["tool_calls"] = [
                {
                    "id": tc.id,
                    "type": "function",
                    "function": {"name": tc.function.name, "arguments": tc.function.arguments},
                }
                for tc in msg.tool_calls
            ]
        messages.append(asst)

        if not msg.tool_calls:
            print(f"  [TOOLS] GPT no llamó funciones en iteración {iteracion + 1} — terminando")
            break

        tool_results: list[dict] = []
        for tc in msg.tool_calls:
            try:
                args = json.loads(tc.function.arguments)
            except json.JSONDecodeError:
                args = {}
            resultado = estado.ejecutar(tc.function.name, args)
            nivel = "WARN" if resultado.startswith("Error") else "TOOL"
            print(f"  [{nivel}] {tc.function.name}({list(args.keys())}) -> {resultado[:100]}")
            tool_calls_log.append({"fn": tc.function.name, "args": args, "result": resultado})
            tool_results.append({"role": "tool", "tool_call_id": tc.id, "content": resultado})

        messages.extend(tool_results)

        if estado.done:
            print(f"  [TOOLS] Completado en {iteracion + 1} iteración(es) — {estado._n} bobinas")
            break
    else:
        print(f"  [TOOLS] Límite de {_MAX_ITER_TOOLS} iteraciones alcanzado con {estado._n} bobinas")

    if _save_raw_to is not None:
        _save_raw_to.write_text(
            json.dumps(tool_calls_log, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

    return _aplicar_correcciones(estado.to_albaran())


def extraer_albaran(
    client: OpenAI,
    pdf_path: Path,
    *,
    fm_lineas: dict | None = None,
    _save_raw_to: Path | None = None,
) -> AlbaranExtraido:
    """Punto de entrada principal — usa tool calling para evitar alucinaciones."""
    return extraer_albaran_con_tools(
        client, pdf_path, fm_lineas=fm_lineas, _save_raw_to=_save_raw_to
    )


def _extraer_albaran_json(
    client: OpenAI,
    pdf_path: Path,
    *,
    fm_lineas: dict | None = None,
    _save_raw_to: Path | None = None,
) -> AlbaranExtraido:
    """Modo legacy: respuesta JSON en un solo turno. Útil para snapshot tests."""
    messages, _ = _preparar_messages(pdf_path, PROMPT, fm_lineas)
    response = client.chat.completions.create(
        model="gpt-5.2",
        max_completion_tokens=8192,
        temperature=0,
        response_format={"type": "json_object"},
        messages=messages,  # type: ignore[arg-type]
    )
    raw = (response.choices[0].message.content or "").strip()
    if _save_raw_to is not None:
        _save_raw_to.write_text(raw, encoding="utf-8")
    return _procesar_respuesta(raw)


# ── Correcciones por proveedor ────────────────────────────────────────────────

def _corregir_sappi(albaran: AlbaranExtraido) -> None:
    """
    Reconstruye el Package No (14 díg.) desde el IFRA/EUGROPA1 (cb_proveedor, 12 díg.),
    que se lee con mayor fiabilidad al ser más corto.

    Fórmula: Package No = "6" + IFRA[0:7] + "0" + IFRA[7] + sufijo_batch
    El sufijo (últimos 4 díg.) se autodetecta desde bobinas consistentes; fallback "0242".
    """
    if "SAPPI" not in albaran.proveedor.upper():
        return

    sufijo: str | None = None
    for b in albaran.todas_bobinas:
        cb, pkg = b.cb_proveedor, b.num_bobina
        if cb and len(cb) == 12 and pkg and len(pkg) == 14:
            if pkg[1:8] == cb[0:7] and pkg[9] == cb[7]:
                sufijo = pkg[10:14]
                break

    if sufijo is None:
        sufijo = "0242"
        print(f"  Sappi: sufijo no detectado, usando '{sufijo}' por defecto")

    corregidos = 0
    for b in albaran.todas_bobinas:
        cb = b.cb_proveedor
        if not cb or len(cb) != 12:
            continue
        correcto = "6" + cb[0:7] + "0" + cb[7] + sufijo
        if b.num_bobina != correcto:
            b.num_bobina = correcto
            corregidos += 1

    if corregidos:
        print(f"  Sappi: {corregidos} Package No(s) corregidos desde IFRA")


def _corregir_norske(albaran: AlbaranExtraido) -> None:
    """
    Norske Skog: normaliza cada Package No a exactamente 16 dígitos.
    GPT Vision absorbe a veces el primer dígito del Weight adyacente (~1.xxx t),
    produciendo 17 dígitos. Se toman los primeros 16.
    La detección de sufijo/prefijo dudoso se hace en app.py (requiere contexto de OC).
    """
    if "NORSKE" not in albaran.proveedor.upper():
        return

    corregidos = 0
    for b in albaran.todas_bobinas:
        if not b.num_bobina:
            continue
        solo = "".join(c for c in b.num_bobina if c.isdigit())
        if len(solo) == 17:
            original = b.num_bobina
            b.num_bobina = solo[:16]
            corregidos += 1
            print(f"    Norske: '{original}' -> '{b.num_bobina}'")
        elif len(solo) != 16:
            print(f"  AVISO NORSKE: '{b.num_bobina}' tiene {len(solo)} dígitos (esperados 16).")
        elif solo != b.num_bobina:
            b.num_bobina = solo
            corregidos += 1
    if corregidos:
        print(f"  Norske: {corregidos} Package No(s) normalizados a 16 dígitos")


def _corregir_holmen(albaran: AlbaranExtraido) -> None:
    """
    El scan HOLMEN confunde el Delivery Note (7 dígitos) con el Waybill adyacente,
    generando números de 8+ dígitos. Se conservan solo los 7 primeros.
    El Purchase Order (4 dígitos) puede tener OCR incorrecto (óvalo azul en el scan);
    no hay fórmula fiable — se avisa al usuario.
    """
    if "HOLMEN" not in albaran.proveedor.upper():
        return
    if len(albaran.num_albaran) > 7 and albaran.num_albaran.isdigit():
        original = albaran.num_albaran
        albaran.num_albaran = albaran.num_albaran[:7]
        print(f"  HOLMEN: Delivery Note corregido {original} -> {albaran.num_albaran}")
    for oc in albaran.ordenes:
        if len(oc.orden_compra) == 4 and not oc.orden_compra.isdigit():
            print(f"  HOLMEN: Purchase Order '{oc.orden_compra}' puede tener error de OCR")


def _corregir_burgo_ardennes(albaran: AlbaranExtraido) -> None:
    """
    Burgo Ardennes puede generar entradas duplicadas en 'ordenes' para el mismo OE/Poste
    cuando una sección multi-página hace que GPT cree dos entradas separadas.
    Esta función las fusiona en una sola entrada con todas sus bobinas.
    """
    if "ARDENNES" not in albaran.proveedor.upper():
        return

    visto: dict[str, int] = {}
    fusionadas: list = []
    duplicados = 0

    for oc in albaran.ordenes:
        key = oc.orden_compra.strip()
        if key in visto:
            fusionadas[visto[key]].bobinas.extend(oc.bobinas)
            duplicados += 1
        else:
            visto[key] = len(fusionadas)
            fusionadas.append(oc)

    if duplicados:
        albaran.ordenes = fusionadas
        print(f"  Burgo Ardennes: {duplicados} OE/Poste duplicado(s) fusionado(s) -> "
              f"{len(fusionadas)} línea(s)")


def _corregir_oria(albaran: AlbaranExtraido) -> None:
    """
    ORIA: la columna Metro Lineal suele quedar ilegible en el scan.
    GPT asigna el valor del Diámetro (ej: 125) a longitud_m por confusión de columnas.
    Si longitud_m == diametro_mm, se descarta.
    """
    if "ORIA" not in albaran.proveedor.upper():
        return
    limpiados = 0
    for b in albaran.todas_bobinas:
        if b.longitud_m is not None and b.diametro_mm is not None:
            if b.longitud_m == b.diametro_mm:
                b.longitud_m = None
                limpiados += 1
    if limpiados:
        print(f"  ORIA: {limpiados} longitud_m descartada(s) (confundida con diámetro)")


# ── Validación de longitudes de num_bobina ────────────────────────────────────

# Longitudes esperadas de num_bobina por proveedor (dígitos sin separadores).
# Fuente: Análisis relación Cartelas y Albarán de Proveedores de Papel (doc. interno).
_LONGITUDES_ESPERADAS: dict[str, int] = {
    "SAPPI":                          14,  # Package No.
    "NORSKE SKOG":                    16,  # Package no (codifica nb+peso+interno)
    "SMURFIT WESTROCK":               16,  # Package nº
    "BURGO SAREGO":                    8,  # N.Rotolo
    "BURGO ARDENNES":                  8,  # N.Bobines
    "HOLMEN":                          8,  # Package Number
    "STORA ENSO":                      8,  # Rollnummer
    "THE NAVIGATOR COMPANY":           8,  # Número de bobina
    "PERLEN":                         10,  # Reel no.
    "GRYCKSBO":                       14,  # Unit Code (G-Print / Arctic Paper Grycksbo)
    "AMBER":                           9,  # Unit Code
    "KOSTRZYN":                        9,  # Unit Code (Arctic Paper Kostrzyn)
    "PAPELERA GUIPUZCOANA DE ZICUÑAGA": 8, # Nº REF 7 díg. + "0" inicial = 8 díg.
    "PAPRESA":                         8,  # Nº bobina 8 díg. (CB = nb+peso+4 internos)
}


def _validar_longitudes(albaran: AlbaranExtraido) -> None:
    """Avisa por consola si algún num_bobina no tiene la longitud esperada tras correcciones."""
    esperada = _LONGITUDES_ESPERADAS.get(albaran.proveedor.upper())
    if not esperada:
        return
    errores = [
        f"    Bobina {i}: '{b.num_bobina}' ({len(b.num_bobina)} dígitos, esperados {esperada})"
        for i, b in enumerate(albaran.todas_bobinas, 1)
        if b.num_bobina and len(b.num_bobina.replace("-", "").replace(" ", "")) != esperada
    ]
    if errores:
        print(f"  AVISO: {len(errores)} bobina(s) con longitud incorrecta:")
        for e in errores:
            print(e)
