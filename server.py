"""
Servidor de producción para Windows — usa Waitress (WSGI).
Lanzado por NSSM como servicio de Windows.
"""
import os
import sys
from pathlib import Path

# Asegura que el directorio del script esté en el path
sys.path.insert(0, str(Path(__file__).parent))

from waitress import serve
from app import app

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", 5000))
THREADS = int(os.environ.get("THREADS", 4))

if __name__ == "__main__":
    print(f"Iniciando Jomagar Albaranes en http://{HOST}:{PORT}")
    print(f"Accesible en la red local en http://[IP-SERVIDOR]:{PORT}")
    serve(app, host=HOST, port=PORT, threads=THREADS)
