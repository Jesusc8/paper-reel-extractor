"""
validators.py — Lógica de validación y sugerencias de negocio.

Separado de app.py para facilitar mantenimiento y testing.
Importado por app.py en las rutas de Flask.
"""
from collections import Counter

from extractor import _LONGITUDES_ESPERADAS

# ── Proveedores pendientes ────────────────────────────────────────────────────
# Lógica de CB no validada. Se muestra aviso en la UI al cargar resultados.
PROVEEDORES_PENDIENTES: dict[str, str] = {
    "ORIA": "Fórmula de CB pendiente — no usar el CB Almacén generado hasta confirmar la lógica con la cartela física.",
}

# Umbral mínimo de bobinas que deben compartir el mismo prefijo Norske
# para que se considere un patrón dominante y se emita sugerencia de corrección.
NORSKE_PREFIX_THRESHOLD = 0.80


# ── Validación de totales ─────────────────────────────────────────────────────

def validar_totales(albaran) -> dict | None:
    """
    Cruza los totales del documento (fila Grand Total) con las sumas calculadas.
    Devuelve None si el documento no incluía fila de totales.

    Tolerancias:
      - Bultos: exacto (entero)
      - Peso:   ±5 kg (redondeos de conversión toneladas→kg)
      - Longitud: ±50 m (redondeos por bobina)
    """
    td = albaran.totales_documento
    if td is None:
        return None

    resultado: dict = {"todo_ok": True}

    if td.num_bultos is not None:
        calc = albaran.num_bobinas
        ok = calc == td.num_bultos
        resultado["bobinas"] = {"doc": td.num_bultos, "calculado": calc, "ok": ok}
        if not ok:
            resultado["todo_ok"] = False

    if td.peso_kg is not None:
        calc = int(round(albaran.peso_bruto_total_kg))
        doc  = int(round(td.peso_kg))
        ok   = abs(calc - doc) <= 5
        resultado["peso_kg"] = {"doc": doc, "calculado": calc, "ok": ok}
        if not ok:
            resultado["todo_ok"] = False

    if td.longitud_m is not None:
        calc = round(albaran.longitud_total_m, 1)
        doc  = round(td.longitud_m, 1)
        ok   = abs(calc - doc) <= 50
        resultado["longitud_m"] = {"doc": doc, "calculado": calc, "ok": ok}
        if not ok:
            resultado["todo_ok"] = False

    return resultado if len(resultado) > 1 else None


# ── Sugerencias Norske ────────────────────────────────────────────────────────

def sugerencias_norske(albaran) -> dict:
    """
    Detecta anomalías en el Package No de Norske Skog por OC:

    - Sufijo (últimos 4 dígitos): código de lote, debe ser igual para todas
      las bobinas del mismo envío. Si alguna difiere → error de OCR probable.

    - Prefijo (primeros 4 dígitos): se verifica solo si > NORSKE_PREFIX_THRESHOLD
      de las bobinas comparten el mismo valor, evitando falsos positivos en
      lotes legítimamente heterogéneos.

    Retorna {id(b): {'valor': '16-char-corrected', 'tipo': 'sufijo'|'prefijo'}}.
    No modifica los datos — solo propone; el responsable confirma en la UI.
    """
    if "NORSKE" not in albaran.proveedor.upper():
        return {}

    sugerencias: dict = {}
    for oc in albaran.ordenes:
        validas = [b for b in oc.bobinas if b.num_bobina and len(b.num_bobina) == 16]
        if len(validas) < 2:
            continue

        # Sufijo
        sufijo_modo, votos_suf = Counter(b.num_bobina[-4:] for b in validas).most_common(1)[0]
        if votos_suf < len(validas):
            for b in validas:
                if b.num_bobina[-4:] != sufijo_modo:
                    sugerencias[id(b)] = {"valor": b.num_bobina[:12] + sufijo_modo, "tipo": "sufijo"}

        # Prefijo (solo si patrón dominante)
        prefijo_modo, votos_pre = Counter(b.num_bobina[:4] for b in validas).most_common(1)[0]
        umbral = max(2, round(len(validas) * NORSKE_PREFIX_THRESHOLD))
        if votos_pre >= umbral and votos_pre < len(validas):
            for b in validas:
                if b.num_bobina[:4] != prefijo_modo and id(b) not in sugerencias:
                    sugerencias[id(b)] = {"valor": prefijo_modo + b.num_bobina[4:], "tipo": "prefijo"}

    return sugerencias


def aviso_norske(s: dict) -> str:
    """Texto del aviso para una anomalía detectada en Package No Norske."""
    tipo  = s.get("tipo", "sufijo")
    label = "Sufijo" if tipo == "sufijo" else "Prefijo"
    return f"{label} de lote dudoso — verificar número completo en el albarán"


# ── Aviso de longitud de bobina ───────────────────────────────────────────────

# Rangos normales de peso para una bobina de papel (kg).
# Fuera de este rango el OCR probablemente confundió columnas.
_PESO_MIN_KG = 100
_PESO_MAX_KG = 9_999


def aviso_bobina(b, proveedor: str) -> str | None:
    """
    Devuelve el primer aviso encontrado en la bobina:
      1. Peso fuera de rango (Escenario A: columnas peso/num_bobina intercambiadas)
      2. num_bobina con longitud incorrecta para el proveedor
    """
    # --- Escenario A: peso sospechoso ---
    if b.peso_bruto_kg is not None:
        peso = b.peso_bruto_kg
        if peso < _PESO_MIN_KG or peso > _PESO_MAX_KG:
            return (
                f"Peso sospechoso: {int(peso)} kg "
                f"(rango normal {_PESO_MIN_KG}–{_PESO_MAX_KG} kg) — "
                "posible confusión de columnas peso/nº bobina"
            )

    # --- num_bobina con longitud incorrecta ---
    if not b.num_bobina:
        return None
    prov = proveedor.upper()
    for key, esperada in _LONGITUDES_ESPERADAS.items():
        if key in prov:
            actual = len(b.num_bobina.replace("-", "").replace(" ", ""))
            if actual != esperada:
                return f"Nº bobina: {actual} díg. (se esperan {esperada})"
    return None


def aviso_doble_codigo(b, proveedor: str) -> str | None:
    """
    Escenario B: detecta cuando el num_bobina podría ser el código incorrecto
    en proveedores que incluyen múltiples identificadores por bobina.
    Devuelve un aviso informativo; no corrige automáticamente.
    """
    prov = proveedor.upper()

    # UPM: el num_bobina debe ser exactamente 8 dígitos (últimos del Número de Bulto).
    # Si tiene más de 8 puede ser que GPT cogió el Número de Bulto completo con ceros.
    if "UPM" in prov and b.num_bobina:
        digits = b.num_bobina.replace("0", "", 1) if b.num_bobina.startswith("0") else b.num_bobina
        nb_digits = len(b.num_bobina.lstrip("0"))
        if len(b.num_bobina) > 8 and b.num_bobina.startswith("0"):
            return (
                f"Nº Bulto completo detectado ({len(b.num_bobina)} díg.) — "
                f"usar solo los últimos 8: '{b.num_bobina[-8:]}'"
            )

    # Sappi: cb_proveedor (IFRA) debe ser 12 dígitos; si falta, el Package No no es fiable.
    if "SAPPI" in prov and not b.cb_proveedor:
        return "IFRA/EUGROPA1 no encontrado — Package No puede ser incorrecto"

    return None
