@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo Iniciando Extractor de Albaranes...
echo.

if not exist "venv\Scripts\python.exe" (
    echo ERROR: No se encontro el entorno virtual en venv\
    echo Ejecuta primero: python -m venv venv ^&^& venv\Scripts\pip install -r requirements.txt
    pause
    exit /b 1
)

if not exist ".env" (
    echo AVISO: No se encontro el archivo .env
    echo Copia .env.example a .env y rellena las claves antes de continuar.
    pause
    exit /b 1
)

echo Usando: venv\Scripts\python.exe
echo Servidor en: http://localhost:5000
echo Pulsa Ctrl+C para detener.
echo.

venv\Scripts\python.exe server.py
pause
