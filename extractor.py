import base64
import io
import json
import math
import re
from pathlib import Path

import fitz
from openai import OpenAI
from PIL import Image, ImageOps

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
                    "peso_neto_kg":  {"type": "number",  "description": "Solo HOLMEN: columna Net Weight de la MISMA fila (para comprobarla; no se guarda)"},
                    "longitud_m":    {"type": "number",  "description": "Longitud en metros"},
                    "ancho_mm":      {"type": "integer", "description": "Ancho en mm (solo si varía respecto a la línea)"},
                    "diametro_mm":   {"type": "integer", "description": "Diámetro en mm (solo si varía respecto a la línea)"},
                    "cb_proveedor":  {"type": "string",  "description": "CB impreso en el documento que coincide con la cartela (Sappi: IFRA/EUGROPA1, 12 dígitos, obligatorio)"},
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

# HOLMEN: Gross Weight − Net Weight en cada fila (Holmen 16490 y 13107804: siempre 4 kg)
_HOLMEN_DIF_BRUTO_NETO = 4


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
        self._rechazos_subtotal: set[tuple] = set()  # (orden, num_bobina) rechazadas por subtotal lleno
        self._rechazos_apertura: set[tuple] = set()  # aperturas de orden rechazadas (orden previa vacía)
        self._rechazos_fila: set[tuple] = set()      # bobinas rechazadas por peso incoherente con su fila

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
        proveedor = _normalizar_proveedor(proveedor)
        self.proveedor    = proveedor
        self.num_albaran  = num_albaran
        self.fecha        = fecha
        return f"OK — {proveedor} · {num_albaran} · {fecha}"

    def _iniciar_oc(self, orden_compra: str, **kwargs) -> str:
        # Si ya existe una OC con la misma referencia y aún sin bobinas
        # (doble llamada por cabecera + sección de datos), reutilizarla — pero SOLO si
        # las especificaciones del papel no chocan: si GPT abre la OC 3683 a 80 g y luego
        # a 70 g, son dos líneas distintas y reutilizar sobrescribiría el gramaje,
        # mezclando ambos papeles en una sola línea (Holmen_3683).
        def _compatible(oc: dict) -> bool:
            # subtotal distinto = otra sección del documento (p. ej. otro Weight list de Sappi
            # con el mismo papel): reutilizar sobrescribiría el subtotal (8 → 3).
            for campo in ("producto", "gramaje_gm2", "ancho_mm", "subtotal_bobinas"):
                a, b = oc.get(campo), kwargs.get(campo)
                if a is not None and b is not None and str(a).strip().upper() != str(b).strip().upper():
                    return False
            return True

        for oc in self._ordenes:
            if oc["orden_compra"] == orden_compra and not oc["bobinas"] and _compatible(oc):
                oc.update({k: v for k, v in kwargs.items() if v is not None})
                self._oc_actual = oc
                return f"OK — orden '{orden_compra}' reanudada"

        # No abrir una orden nueva mientras la actual siga VACÍA: GPT tiende a abrir todas
        # las cabeceras al principio y luego registra todas las bobinas bajo la última
        # abierta, mezclando papeles (Norske: 80 g y 90 g; Holmen_3683: 80 g y 70 g).
        # Si GPT repite exactamente la misma llamada, se acepta (la orden actual no tenía filas).
        prev = self._oc_actual
        if prev is not None and not prev["bobinas"]:
            clave = (id(prev), orden_compra, json.dumps(kwargs, sort_keys=True, default=str))
            if clave not in self._rechazos_apertura:
                self._rechazos_apertura.add(clave)
                return (
                    f"Error: la orden actual '{prev['orden_compra']}' ({prev.get('producto') or '?'}, "
                    f"{prev.get('gramaje_gm2') or '?'} g, {prev.get('ancho_mm') or '?'} mm) aún no tiene "
                    "bobinas. Procesa el documento EN ORDEN: registra primero con registrar_bobina() "
                    "las filas de la sección de esa orden, y llama a iniciar_orden_compra() para la "
                    "siguiente sección solo cuando llegues a ella. Si la orden actual de verdad no "
                    "tiene filas, repite esta misma llamada y se aceptará."
                )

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

        # Solo sirve para comprobar la fila (Holmen): no forma parte de la bobina
        peso_neto_kg = kwargs.pop("peso_neto_kg", None)

        # La orden actual ya tiene todas las bobinas que declara su subtotal: lo más
        # probable es que GPT haya abierto varias órdenes seguidas y esté registrando
        # bajo la equivocada (Holmen_3683: 39 bobinas en la línea de 70 g que declara 17).
        oc_act = self._oc_actual
        sub = oc_act.get("subtotal_bobinas")
        clave_rechazo = (id(oc_act), num_bobina)
        if sub and len(oc_act["bobinas"]) >= sub and clave_rechazo not in self._rechazos_subtotal:
            # Si GPT reintenta la MISMA bobina en la misma orden, se acepta (subtotal mal leído)
            self._rechazos_subtotal.add(clave_rechazo)
            vacias = [
                f"'{o['orden_compra']}' ({o.get('producto') or '?'}, {o.get('gramaje_gm2') or '?'} g, "
                f"{o.get('ancho_mm') or '?'} mm) con {len(o['bobinas'])} de {o.get('subtotal_bobinas') or '?'}"
                for o in self._ordenes
                if o is not oc_act and (not o.get("subtotal_bobinas") or len(o["bobinas"]) < o["subtotal_bobinas"])
            ]
            return (
                f"Error: la orden actual '{oc_act['orden_compra']}' ({oc_act.get('producto') or '?'}, "
                f"{oc_act.get('gramaje_gm2') or '?'} g) ya tiene sus {sub} bobinas declaradas. "
                "Esta bobina pertenece probablemente a OTRA línea: llama a iniciar_orden_compra() "
                "con el producto/gramaje/ancho de la sección donde está esta fila y vuelve a "
                "registrarla. "
                + (f"Órdenes con bobinas pendientes: {'; '.join(vacias)}. " if vacias else "")
                + "Solo si estás seguro de que pertenece a esta orden (subtotal mal leído), "
                "vuelve a registrarla igual y se aceptará."
            )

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

        # ── Validación del CB impreso por el proveedor (el que se escanea en cartela) ─
        if self.proveedor and not dudoso:
            prov_up = self.proveedor.upper()
            for key, (esperada, obligatorio) in _CB_PROVEEDOR_ESPERADO.items():
                if key not in prov_up:
                    continue
                cb = kwargs.get("cb_proveedor")
                solo_dig = "".join(c for c in cb if c.isdigit()) if cb else ""
                if not solo_dig:
                    if obligatorio:
                        errores.append(
                            f"cb_proveedor falta: en {key} es el CB de la cartela y es obligatorio "
                            f"({esperada} dígitos, columna IFRA). Léelo del documento, "
                            "o usa null + dudoso=true si no es legible."
                        )
                elif len(solo_dig) != esperada:
                    errores.append(
                        f"cb_proveedor='{cb}' tiene {len(solo_dig)} dígitos "
                        f"(se esperan exactamente {esperada} para {key}). "
                        "Verifica el código en el documento y corrige, "
                        "o usa null + dudoso=true si no es legible."
                    )
                break

        if errores:
            return "Error: " + " | ".join(errores)

        # ── Coherencia del peso con su propia fila (contra leer el peso de la fila vecina) ─
        # En una foto torcida GPT tomaba el peso de la fila de al lado o el neto como bruto
        # (Holmen 13107804: 23 de 41). Se rechaza una vez; si GPT repite la MISMA llamada,
        # se acepta (puede que el documento sea así).
        error_fila = self._error_fila(num_bobina, peso_bruto_kg, peso_neto_kg, dudoso)
        if error_fila:
            clave = (num_bobina, peso_bruto_kg, peso_neto_kg)
            if clave not in self._rechazos_fila:
                self._rechazos_fila.add(clave)
                return "Error: " + error_fila + (
                    " Si después de revisarla la fila es exactamente así, repite la misma llamada y se aceptará.")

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

    def _error_fila(self, num_bobina, peso_bruto_kg, peso_neto_kg, dudoso) -> str | None:
        """Devuelve el motivo si el peso no cuadra con otro dato de la MISMA fila."""
        if dudoso or peso_bruto_kg is None or not self.proveedor:
            return None
        prov = self.proveedor.upper()
        # HOLMEN: Gross Weight = Net Weight + 4 kg en todas las filas
        if "HOLMEN" in prov and peso_neto_kg is not None:
            dif = round(peso_bruto_kg - peso_neto_kg)
            if dif != _HOLMEN_DIF_BRUTO_NETO:
                return (
                    f"bobina {num_bobina}: Gross Weight {peso_bruto_kg:g} y Net Weight {peso_neto_kg:g} "
                    f"difieren {dif} kg, y en HOLMEN el bruto es SIEMPRE el neto + "
                    f"{_HOLMEN_DIF_BRUTO_NETO} kg en la misma fila. Probablemente has leído uno de los "
                    "dos de otra fila o has puesto el neto como bruto. Vuelve a leer, en la fila de "
                    f"ese Package Number, las columnas Gross Weight y Net Weight."
                )
        # STEINBEIS: los 4 últimos dígitos del Packaging no. son el Gross(kg) de su fila
        if "STEINBEIS" in prov and num_bobina:
            nb = "".join(c for c in num_bobina if c.isdigit())
            peso4 = str(round(peso_bruto_kg)).zfill(4)
            if len(nb) == 14 and nb[-4:] != peso4:
                return (
                    f"bobina {num_bobina}: en STEINBEIS los 4 últimos dígitos del Packaging no. "
                    f"({nb[-4:]}) son el Gross(kg) de la misma fila, pero has pasado "
                    f"peso_bruto_kg={peso_bruto_kg:g}. Probablemente el peso es de otra fila o el "
                    "número está mal leído: vuelve a leer esa fila."
                )
        return None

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
                # Señalar qué órdenes no llegan a su subtotal declarado: orienta a GPT
                # (p. ej. una sección que empieza al pie de una página y sigue en la siguiente).
                incompletas = [
                    f"'{oc['orden_compra']}' declara {oc['subtotal_bobinas']} y tiene {len(oc['bobinas'])}"
                    for oc in self._ordenes
                    if oc.get("subtotal_bobinas") and len(oc["bobinas"]) < oc["subtotal_bobinas"]
                ]
                pista = (
                    f" Órdenes incompletas: {'; '.join(incompletas)}. Busca sus filas en TODAS las "
                    "páginas: una sección puede empezar al pie de una página (tras notas o "
                    "certificaciones) y continuar en la siguiente."
                    if incompletas else ""
                )
                return (
                    f"Error: solo hay {self._n} bobinas registradas pero el documento indica "
                    f"{esperadas} en total. Faltan {faltan} bobinas.{pista} "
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
# Páginas normales también se envían en tiras: OpenAI reduce cada imagen a ~768 px de
# ancho, así que un A4 entero llega con filas diminutas y GPT se salta algunas
# (ej. Burgo_16050: 7 bobinas al pie de la página 1). En 2 tiras cada fila llega ~2× mayor.
_TIRAS_PAGINA_NORMAL = 2


# Giro horario que aplica cada candidata A-D enviada a GPT en orientar_imagen().
_GIROS_CANDIDATAS = (0, 90, 180, 270)
_PROMPT_ORIENTACION = (
    "Te envío la misma foto de un documento girada de 4 formas (A, B, C, D). "
    "¿En cuál se lee el texto derecho, de izquierda a derecha, sin estar boca abajo? "
    "Responde solo con la letra."
)


def orientar_imagen(client: OpenAI, data: bytes) -> bytes:
    """Endereza la foto de un albarán antes de convertirla a PDF.

    Una foto tumbada hace que GPT lea las filas en diagonal: en el Holmen 13107804 (foto
    apaisada, sin EXIF) 23 de 41 pesos salieron de la fila vecina o eran el neto; con la
    misma foto enderezada, 0 fallos.
    1) Se aplica la orientación EXIF si la hay.
    2) GPT elige, entre las 4 versiones giradas, la que se lee derecha. Preguntarle
       "cuántos grados girar" confunde horario/antihorario (90 ↔ 270); elegir la legible
       acertó 8/8. Miniaturas en detail=low: ~2k tokens y ~1 s por foto.
    Devuelve los bytes originales si no hay que girar o si algo falla; si gira, un JPEG.
    """
    try:
        original = Image.open(io.BytesIO(data))
        girada_exif = original.getexif().get(0x0112, 1) != 1   # 0x0112 = etiqueta Orientation
        im = ImageOps.exif_transpose(original)

        content: list = [{"type": "text", "text": _PROMPT_ORIENTACION}]
        for letra, giro in zip("ABCD", _GIROS_CANDIDATAS):
            t = im.rotate(-giro, expand=True)   # PIL rota en sentido antihorario
            t.thumbnail((768, 768))
            buf = io.BytesIO()
            t.convert("RGB").save(buf, "JPEG", quality=80)
            content.append({"type": "text", "text": f"{letra}:"})
            content.append({"type": "image_url", "image_url": {
                "url": "data:image/jpeg;base64," + base64.standard_b64encode(buf.getvalue()).decode(),
                "detail": "low"}})
        resp = client.chat.completions.create(
            model="gpt-5.2",
            max_completion_tokens=20,
            temperature=0,
            messages=[{"role": "user", "content": content}],  # type: ignore[arg-type]
        )
        m = re.search(r"\b([ABCD])\b", (resp.choices[0].message.content or "").upper())
        giro = _GIROS_CANDIDATAS["ABCD".index(m.group(1))] if m else 0
        if not m:
            print(f"  [ORIENT] Respuesta no reconocida: {resp.choices[0].message.content!r} — sin girar")
    except Exception as e:
        print(f"  [ORIENT] No se pudo detectar la orientación ({e}) — sin girar")
        return data

    if giro == 0 and not girada_exif:
        print("  [ORIENT] Imagen derecha")
        return data
    print(f"  [ORIENT] Girada {giro}° en sentido horario" + (" (tras aplicar EXIF)" if girada_exif else ""))
    buf = io.BytesIO()
    im.rotate(-giro, expand=True).convert("RGB").save(buf, "JPEG", quality=92)
    return buf.getvalue()


def _pdf_a_imagenes(pdf_path: Path) -> list[tuple[str, str]]:
    """Devuelve [(rótulo, png_base64)]: el rótulo indica página y tira para que GPT
    sepa a qué cabecera pertenece cada fila cuando una página se divide en tiras."""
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
            # Página normal → _TIRAS_PAGINA_NORMAL tiras horizontales con solape
            n_tiras = _TIRAS_PAGINA_NORMAL
            paso    = h_pts / n_tiras
            kb      = 0
            for i in range(n_tiras):
                y0  = max(0.0, i * paso - _OVERLAP_PTS)
                y1  = min(h_pts, (i + 1) * paso + _OVERLAP_PTS)
                png = page.get_pixmap(dpi=dpi_base, clip=fitz.Rect(0, y0, page.rect.width, y1)).tobytes("png")
                kb += len(png) // 1024
                imagenes.append((f"Página {i_pag+1} de {n_paginas} — tira {i+1} de {n_tiras}",
                                 base64.standard_b64encode(png).decode()))
            print(f"  [VISION] Pag {i_pag+1}/{n_paginas} -> {n_tiras} tiras a {dpi_base} DPI, ~{kb} KB")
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
                imagenes.append((f"Página {i_pag+1} de {n_paginas} — tira {i+1} de {n_tiras}",
                                 base64.standard_b64encode(pix.tobytes("png")).decode()))
    doc.close()
    return imagenes


def _normalizar_proveedor(proveedor: str) -> str:
    """Unifica nombres de proveedor que comparten formato de albarán y de cartela.

    Cartiere del Garda fabrica los Creator de Lecta: mismo albarán ("LISTA DE PESOS") y
    misma cartela (CB = Bulto de 14 díg.). Sus albaranes nuevos ya no dicen "Lecta", y toda
    la lógica (CB en app.js, longitudes, MCP) busca "LECTA" en el nombre: se le añade aquí.
    """
    p = (proveedor or "").upper()
    if "GARDA" in p and "LECTA" not in p:
        return "Cartiere del Garda (Lecta)"
    return proveedor


def _aplicar_correcciones(albaran: AlbaranExtraido) -> AlbaranExtraido:
    """Aplica todas las correcciones por proveedor al albarán ya construido."""
    albaran.proveedor = _normalizar_proveedor(albaran.proveedor)
    _corregir_sappi(albaran)
    _corregir_norske(albaran)
    _corregir_holmen(albaran)
    _corregir_burgo_ardennes(albaran)
    _corregir_oria(albaran)
    _fusionar_lineas_iguales(albaran)
    _validar_longitudes(albaran)
    return albaran


def _fusionar_lineas_iguales(albaran: AlbaranExtraido) -> None:
    """
    Une en una sola línea las órdenes con los mismos discriminantes:
    orden_compra + producto + gramaje_gm2 + ancho_mm.

    Caso típico: Sappi emite un weight list por paquete de envío (Nº 528996, 528997…);
    GPT abre una orden por documento aunque sean la misma línea de pedido, y en la
    interfaz la línea aparece partida (y una de las mitades queda sin vincular a FM).
    """
    def _norm(s: str | None) -> str:
        return " ".join((s or "").upper().split())

    fusionadas: dict[tuple, OrdenCompra] = {}
    resultado: list[OrdenCompra] = []
    for oc in albaran.ordenes:
        clave = (_norm(oc.orden_compra), _norm(oc.producto), oc.gramaje_gm2, oc.ancho_mm)
        base = fusionadas.get(clave)
        if base is None:
            fusionadas[clave] = oc
            resultado.append(oc)
            continue
        base.bobinas.extend(oc.bobinas)
        # Subtotales del documento: se suman solo si ambos los declaran
        base.subtotal_bobinas = (
            base.subtotal_bobinas + oc.subtotal_bobinas
            if base.subtotal_bobinas is not None and oc.subtotal_bobinas is not None else None
        )
        base.subtotal_peso_kg = (
            base.subtotal_peso_kg + oc.subtotal_peso_kg
            if base.subtotal_peso_kg is not None and oc.subtotal_peso_kg is not None else None
        )
        base.diametro_mm = base.diametro_mm or oc.diametro_mm
        print(f"  Líneas fusionadas: OC {oc.orden_compra} · {oc.gramaje_gm2} g/m² · "
              f"{oc.ancho_mm} mm (+{len(oc.bobinas)} bobinas)")

    albaran.ordenes = resultado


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
        # Cada imagen va precedida de su rótulo (página/tira). Las tiras de una misma página
        # solapan unos 30 pt: una fila puede verse repetida en el borde — regístrala una vez.
        content: list = []
        for rotulo, img in imagenes:
            content.append({"type": "text", "text": f"[{rotulo}]"})
            content.append({"type": "image_url", "image_url": {"url": f"data:image/png;base64,{img}", "detail": "high"}})
        content.append({"type": "text", "text": (
            "NOTA SOBRE LAS IMÁGENES: cada página del PDF se envía dividida en tiras horizontales, "
            "rotuladas [Página N de M — tira K de T]. Las tiras de una misma página son trozos "
            "consecutivos de esa página: la cabecera (producto, gramaje, ancho) de la tira 1 se "
            "aplica a las filas de las tiras siguientes DE LA MISMA PÁGINA. Una página nueva puede "
            "tener otra cabecera. Las tiras solapan ligeramente: si una fila aparece en el borde de "
            "dos tiras, regístrala una sola vez.\n\n" + prompt_completo)})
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
    El Delivery Note de HOLMEN tiene 8 dígitos (13072662, 13107804). Si el scan lo pega
    con el Waybill adyacente (3000436779) salen más: se conservan solo los 8 primeros.
    (Antes se recortaba a 7 y se perdía el último dígito.)
    El Purchase Order (4 dígitos) puede tener OCR incorrecto (óvalo azul en el scan);
    no hay fórmula fiable — se avisa al usuario.
    """
    if "HOLMEN" not in albaran.proveedor.upper():
        return
    if len(albaran.num_albaran) > 8 and albaran.num_albaran.isdigit():
        original = albaran.num_albaran
        albaran.num_albaran = albaran.num_albaran[:8]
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
    "UPM":                             8,  # últimos 8 díg. del Número de Bulto
    "LECTA":                          14,  # num_bobina = CB completo
    "NAVIGATOR":                       8,  # Embalagem Nº / Pack Nº (1 bobina por pack)
    "PERLEN":                         10,  # Reel no.
    "GRYCKSBO":                       14,  # Unit Code (G-Print / Arctic Paper Grycksbo)
    "AMBER":                           9,  # Unit Code
    "KOSTRZYN":                        9,  # Unit Code (Arctic Paper Kostrzyn)
    "PAPELERA GUIPUZCOANA DE ZICUÑAGA": 8, # Nº REF 7 díg. + "0" inicial = 8 díg.
    "PAPRESA":                         8,  # Nº bobina 8 díg. (CB = nb+peso+4 internos)
    "STEINBEIS":                      14,  # Packaging no. (10 + peso bruto 4)
    "LEIPA":                           8,  # últimos 8 díg. del Nº de bobina (CB = nb+peso+4 internos)
}


# CB impreso en el albarán que se compara con la cartela: clave → (dígitos, obligatorio).
# Sappi: IFRA/EUGROPA1, es el CB real de la cartela. Kostrzyn: IFRA 16 díg. "si figura"
# (el frontend lo calcula si falta, por eso no es obligatorio).
_CB_PROVEEDOR_ESPERADO: dict[str, tuple[int, bool]] = {
    "SAPPI":    (12, True),
    "KOSTRZYN": (16, False),
}


def _validar_longitudes(albaran: AlbaranExtraido) -> None:
    """Avisa por consola si algún num_bobina no tiene la longitud esperada tras correcciones."""
    prov = albaran.proveedor.upper()
    esperada = next((n for key, n in _LONGITUDES_ESPERADAS.items() if key in prov), None)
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
