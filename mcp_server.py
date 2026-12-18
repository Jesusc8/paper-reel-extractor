"""
mcp_server.py — MCP server para detección de bobinas de papel.

Expone las herramientas del extractor de albaranes como tools MCP,
permitiendo que Claude Desktop, Claude Code o cualquier cliente MCP
pueda procesar PDFs, validar CBs y consultar formatos de fabricantes.

Uso:
    python mcp_server.py                  # STDIO (Claude Desktop)
    python mcp_server.py --transport sse  # SSE (acceso desde red)

Configuración en Claude Desktop (claude_desktop_config.json):
    {
      "mcpServers": {
        "bobinas": {
          "command": "C:/python-projects/paper-reel-extractor/venv/Scripts/python.exe",
          "args": ["C:/python-projects/paper-reel-extractor/mcp_server.py"],
          "env": {
            "OPENAI_API_KEY": "sk-proj-..."
          }
        }
      }
    }
"""
import base64
import json
import os
import tempfile
from pathlib import Path

from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP

load_dotenv()

mcp = FastMCP("Bobinas de Papel — Jomagar")

# ── Información de fabricantes (sin importar OpenAI al arrancar) ───────────────

_FABRICANTES: dict[str, dict] = {
    "SAPPI": {
        "documento": "Weight List",
        "cb_digitos": 12,
        "nb_digitos": 14,
        "cb_fuente": "IFRA/EUGROPA1 (cb_proveedor)",
        "formula_cb": "= cb_proveedor directamente (IFRA 12 díg.)",
        "peso_formato": "kg directo",
        "estado": "validado",
    },
    "BURGO SAREGO": {
        "documento": "Packing List (Italia)",
        "cb_digitos": 12,
        "nb_digitos": 8,
        "cb_fuente": "num_bobina + peso",
        "formula_cb": "num_bobina[:8] + str(int(peso)).zfill(4)",
        "peso_formato": "toneladas × 1000",
        "estado": "validado",
    },
    "BURGO ARDENNES": {
        "documento": "Packing List (Bélgica)",
        "cb_digitos": 12,
        "nb_digitos": 8,
        "cb_fuente": "num_bobina + peso",
        "formula_cb": "num_bobina[:8] + str(int(peso)).zfill(4)",
        "peso_formato": "kg directo (Net Kg)",
        "estado": "validado",
    },
    "NORSKE SKOG": {
        "documento": "Delivery Note",
        "cb_digitos": 16,
        "nb_digitos": 16,
        "cb_fuente": "Package no = CB completo",
        "formula_cb": "= num_bobina directamente",
        "peso_formato": "toneladas × 1000",
        "estado": "validado",
    },
    "HOLMEN": {
        "documento": "Loading Specification",
        "cb_digitos": 16,
        "nb_digitos": 8,
        "cb_fuente": "num_bobina + peso + 4 internos (escanear cartela)",
        "formula_cb": "num_bobina[:8] + str(int(peso)).zfill(4) + XXXX",
        "peso_formato": "kg directo",
        "estado": "CB pendiente almacen",
    },
    "STORA ENSO": {
        "documento": "Packing List (neerlandés)",
        "cb_digitos": 12,
        "nb_digitos": 8,
        "cb_fuente": "Rollnummer + peso kg",
        "formula_cb": "num_bobina[:8] + str(int(peso)).zfill(4) (Newspress: + 4 dígitos, 16 en total)",
        "peso_formato": "kg (punto como miles)",
        "estado": "CB pendiente almacen",
    },
    "SMURFIT WESTROCK": {
        "documento": "Albarán",
        "cb_digitos": 16,
        "nb_digitos": 16,
        "cb_fuente": "Package nº = CB completo",
        "formula_cb": "= num_bobina directamente",
        "peso_formato": "toneladas × 1000 (punto como miles)",
        "estado": "validado",
    },
    "UPM": {
        "documento": "Albarán / Delivery Note",
        "cb_digitos": 16,
        "nb_digitos": 8,
        "cb_fuente": "Nº de bulto (últimos 8 díg.) + peso + 4 díg. nº de fabricante",
        "formula_cb": "num_bobina[:8] + str(int(peso)).zfill(4) + XXXX",
        "peso_formato": "kg (punto como miles en el formato antiguo)",
        "estado": "validado (cartela EcoPrime 74304325 1003 1917)",
        "nota": "NO usar Código UIC — es diferente al Número de Bulto",
    },
    "PERLEN": {
        "documento": "Delivery Note",
        "cb_digitos": 10,
        "nb_digitos": 10,
        "cb_fuente": "Reel no. = CB completo",
        "formula_cb": "= num_bobina directamente",
        "peso_formato": "kg directo",
        "estado": "validado",
    },
    "GRYCKSBO": {
        "documento": "Packing List",
        "cb_digitos": 14,
        "nb_digitos": 14,
        "cb_fuente": "Unit Code = CB completo",
        "formula_cb": "= num_bobina directamente",
        "peso_formato": "kg directo",
        "estado": "validado",
    },
    "KOSTRZYN": {
        "documento": "Packing List",
        "cb_digitos": 9,
        "nb_digitos": 9,
        "cb_fuente": "Unit Code = CB completo",
        "formula_cb": "= num_bobina directamente",
        "peso_formato": "kg directo",
        "estado": "sin validar en almacén",
    },
    "STEINBEIS": {
        "documento": "Weight List (página gigante ~64x90 cm)",
        "cb_digitos": 14,
        "nb_digitos": 14,
        "cb_fuente": "Reel No (10 nb + 4 peso) = CB completo",
        "formula_cb": "num_bobina[:10] + str(int(peso)).zfill(4)",
        "peso_formato": "kg directo",
        "estado": "sin validar en almacén",
        "nota": "PDF se divide en 3 tiras automáticamente para mejorar OCR",
    },
    "LECTA": {
        "documento": "Delivery Note",
        "cb_digitos": 14,
        "nb_digitos": 14,
        "cb_fuente": "Código CB central de cartela = CB completo",
        "formula_cb": "= num_bobina directamente",
        "peso_formato": "kg directo",
        "estado": "sin validar en almacén",
    },
    "ORIA": {
        "documento": "Packing List",
        "cb_digitos": 20,
        "nb_digitos": "variable (formato OF-lote-seq)",
        "cb_fuente": "Código Pack + Palet Número (fórmula especial)",
        "formula_cb": "en desarrollo — ver codigo_cb en modelos.py",
        "peso_formato": "kg directo",
        "estado": "en desarrollo",
    },
    "ZICUNAGA": {
        "documento": "Albarán",
        "cb_digitos": 8,
        "nb_digitos": 7,
        "cb_fuente": 'Nº REF con prefijo "0"',
        "formula_cb": '"0" + num_bobina',
        "peso_formato": "kg directo",
        "estado": "validado",
    },
}


# ── Tools ──────────────────────────────────────────────────────────────────────

@mcp.tool()
def listar_fabricantes() -> str:
    """Lista todos los fabricantes soportados con el formato de su CB almacén."""
    lineas = ["# Fabricantes soportados\n"]
    for nombre, info in _FABRICANTES.items():
        lineas.append(
            f"**{nombre}** — {info['documento']}\n"
            f"  CB: {info['cb_digitos']} dígitos | num_bobina: {info['nb_digitos']} dígitos\n"
            f"  Fórmula: {info['formula_cb']}\n"
            f"  Estado: {info['estado']}\n"
        )
    return "\n".join(lineas)


@mcp.tool()
def info_fabricante(nombre: str) -> str:
    """
    Devuelve el formato completo de albarán para un fabricante dado.
    Pasa el nombre del fabricante o parte de él (ej: 'sappi', 'norske', 'burgo').
    """
    nombre_up = nombre.upper()
    coincidencias = {k: v for k, v in _FABRICANTES.items() if nombre_up in k}
    if not coincidencias:
        return f"Fabricante '{nombre}' no encontrado. Fabricantes disponibles: {', '.join(_FABRICANTES.keys())}"

    resultado = []
    for fab, info in coincidencias.items():
        resultado.append(f"## {fab}\n")
        for k, v in info.items():
            resultado.append(f"- **{k}**: {v}")
    return "\n".join(resultado)


@mcp.tool()
def construir_cb(proveedor: str, num_bobina: str, peso_kg: float) -> str:
    """
    Construye el código de barras de almacén para una bobina.
    Para proveedores con 4 dígitos internos (Holmen, UPM) devuelve el prefijo de 12.

    Args:
        proveedor: nombre o clave del fabricante (ej: 'Sappi', 'Norske Skog', 'Holmen')
        num_bobina: número de bobina extraído del albarán
        peso_kg: peso bruto en kg
    """
    prov = proveedor.upper()
    peso_str = str(int(round(peso_kg))).zfill(4)

    # CB = num_bobina directamente
    if any(k in prov for k in ["NORSKE", "SMURFIT", "WESTROCK", "PERLEN", "GRYCKSBO", "KOSTRZYN", "LECTA"]):
        return f"CB (completo): {num_bobina}"

    # Stora Enso: CB = nb[:8] + peso, 12 dígitos exactos
    if "STORA" in prov:
        return f"CB (12 díg. en Publipress): {num_bobina[:8] + peso_str}  ← Newspress lleva 4 dígitos más (16)"

    # CB = nb[:8] + peso — prefijo de 12 (los 4 finales son internos / nº de fabricante)
    if any(k in prov for k in ["HOLMEN", "UPM"]):
        prefijo = num_bobina[:8] + peso_str
        return f"CB prefijo (12 díg.): {prefijo}\nCB completo (16 díg.): {prefijo}XXXX  ← últimos 4 dígitos de la cartela física"

    # Sappi: CB = IFRA (cb_proveedor)
    if "SAPPI" in prov:
        return "CB = columna IFRA/EUGROPA1 (cb_proveedor). Pasa el IFRA de 12 dígitos como num_bobina para calcular."

    # Burgo Sarego / Ardennes: nb[:8] + peso
    if any(k in prov for k in ["BURGO", "ARDENNES", "SAREGO"]):
        cb = num_bobina[:8] + peso_str
        return f"CB (12 díg.): {cb}"

    # Steinbeis: num_bobina[:10] + peso
    if "STEINBEIS" in prov:
        cb = num_bobina[:10] + peso_str
        return f"CB (14 díg.): {cb}  (= num_bobina si ya incluye el peso)"

    # Zicuñaga: "0" + num_bobina
    if any(k in prov for k in ["ZICUNAGA", "ZICUÑAGA", "GUIPUZCOANA"]):
        cb = "0" + num_bobina
        return f"CB (8 díg.): {cb}"

    return f"Fórmula de CB no definida para '{proveedor}'. Consulta el manual docs/MANUAL_BOBINAS.md"


@mcp.tool()
def validar_peso_bobina(peso_kg: float, proveedor: str = "") -> str:
    """
    Valida si un peso es coherente para una bobina de papel (rango 100–9999 kg).
    Detecta el Escenario A: peso confundido con número de cartela o viceversa.

    Args:
        peso_kg: valor del campo peso_bruto_kg extraído
        proveedor: nombre del fabricante (opcional, para contexto)
    """
    if peso_kg < 100:
        return (
            f"AVISO: peso {peso_kg} kg demasiado bajo para una bobina de papel.\n"
            "Posible Escenario A: OCR puede haber intercambiado el peso con otro campo.\n"
            "Verificar en el PDF original."
        )
    if peso_kg > 9_999:
        digitos = len(str(int(peso_kg)))
        return (
            f"AVISO: peso {int(peso_kg)} ({digitos} dígitos) fuera de rango para una bobina de papel.\n"
            "Posible Escenario A: el campo peso contiene el número de bobina o CB.\n"
            f"Verificar en el PDF original{f' ({proveedor})' if proveedor else ''}."
        )
    return f"Peso {peso_kg} kg dentro del rango normal (100–9 999 kg). OK."


@mcp.tool()
def extraer_albaran_pdf(ruta_pdf: str) -> str:
    """
    Extrae el albarán completo de un PDF y devuelve el JSON con todas las bobinas.
    Requiere OPENAI_API_KEY en el entorno.

    Args:
        ruta_pdf: ruta absoluta al fichero PDF en el servidor
    """
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        return "Error: OPENAI_API_KEY no configurada en el entorno del servidor MCP."

    pdf_path = Path(ruta_pdf)
    if not pdf_path.exists():
        return f"Error: fichero no encontrado: {ruta_pdf}"
    if not pdf_path.suffix.lower() == ".pdf":
        return f"Error: el fichero debe ser un PDF: {ruta_pdf}"

    try:
        from openai import OpenAI
        from extractor import extraer_albaran
        from validators import validar_totales

        client = OpenAI(api_key=api_key)
        albaran = extraer_albaran(client, pdf_path)
        validacion = validar_totales(albaran)

        resultado = albaran.model_dump()
        # Añadir propiedades calculadas para que el JSON sea completo
        resultado["num_bobinas"]         = albaran.num_bobinas
        resultado["peso_bruto_total_kg"] = albaran.peso_bruto_total_kg
        resultado["longitud_total_m"]    = albaran.longitud_total_m
        resultado["validacion_totales"]  = validacion

        return json.dumps(resultado, indent=2, ensure_ascii=False)

    except Exception as exc:
        return f"Error durante la extracción: {exc}"


@mcp.tool()
def extraer_albaran_base64(pdf_base64: str, nombre_fichero: str = "albaran.pdf") -> str:
    """
    Extrae el albarán de un PDF codificado en base64.
    Útil cuando el PDF no está disponible en el sistema de ficheros del servidor.

    Args:
        pdf_base64: contenido del PDF codificado en base64
        nombre_fichero: nombre descriptivo (solo para logs)
    """
    api_key = os.environ.get("OPENAI_API_KEY")
    if not api_key:
        return "Error: OPENAI_API_KEY no configurada."

    try:
        pdf_bytes = base64.b64decode(pdf_base64)
    except Exception:
        return "Error: el contenido base64 no es válido."

    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
        tmp.write(pdf_bytes)
        tmp_path = Path(tmp.name)

    try:
        from openai import OpenAI
        from extractor import extraer_albaran
        from validators import validar_totales

        client = OpenAI(api_key=api_key)
        albaran = extraer_albaran(client, tmp_path)
        validacion = validar_totales(albaran)

        resultado = albaran.model_dump()
        resultado["num_bobinas"]         = albaran.num_bobinas
        resultado["peso_bruto_total_kg"] = albaran.peso_bruto_total_kg
        resultado["longitud_total_m"]    = albaran.longitud_total_m
        resultado["validacion_totales"]  = validacion

        return json.dumps(resultado, indent=2, ensure_ascii=False)

    except Exception as exc:
        return f"Error durante la extracción: {exc}"
    finally:
        tmp_path.unlink(missing_ok=True)


# ── Punto de entrada ───────────────────────────────────────────────────────────

if __name__ == "__main__":
    import sys
    transport = "sse" if "--transport" in sys.argv and "sse" in sys.argv else "stdio"
    mcp.run(transport=transport)
