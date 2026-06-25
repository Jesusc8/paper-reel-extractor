@echo off
chcp 65001 >nul
setlocal

set APP_DIR=C:\JomagarApp\paper-reel-extractor
set APP_NAME=JomagarAlbaranes

echo ============================================================
echo  Actualizacion de Jomagar Extractor de Albaranes
echo ============================================================
echo.
echo [INFO] Deteniendo servicio...
nssm stop %APP_NAME%
timeout /t 2 /nobreak >nul

echo [INFO] Copiando nuevos archivos (se conserva .env y datos)...
xcopy /E /Y /Q ".\*" "%APP_DIR%\" /EXCLUDE:deploy_exclude.txt
echo [OK] Archivos actualizados.

echo [INFO] Actualizando dependencias Python...
python -m pip install -r "%APP_DIR%\requirements.txt" -q
echo [OK] Dependencias actualizadas.

echo [INFO] Iniciando servicio...
nssm start %APP_NAME%
timeout /t 3 /nobreak >nul

nssm status %APP_NAME%
echo.
echo [OK] Actualizacion completada.
pause
