# ============================================================
#  AlbaranesJomagar - Instalador de Servicio Windows
#  Ejecutar como ADMINISTRADOR en el servidor de Jomagar
# ============================================================
#  Requisitos en el servidor:
#    1. nssm.exe en la carpeta de la app o en el PATH
#    2. AlbaranesJomagar.exe y _internal\ en C:\JomagarApp\albaranes\
#    3. .env en C:\JomagarApp\albaranes\
# ============================================================

$ErrorActionPreference = "Stop"

$SERVICE_NAME  = "AlbaranesJomagar"
$SERVICE_LABEL = "Jomagar - Extractor de Albaranes"
$APP_DIR       = "C:\JomagarApp\paper-reel-extractor\dist\AlbaranesJomagar"
$EXE_PATH      = "$APP_DIR\AlbaranesJomagar.exe"
$LOG_DIR       = "C:\JomagarApp\paper-reel-extractor\logs"
$PORT          = "5000"

# Buscar nssm en la carpeta de la app o en el PATH
$NSSM = "$APP_DIR\nssm.exe"
if (-not (Test-Path $NSSM)) {
    $nssmCmd = Get-Command nssm -ErrorAction SilentlyContinue
    $NSSM = if ($nssmCmd) { $nssmCmd.Source } else { $null }
}
if (-not $NSSM) {
    Write-Host ""
    Write-Host "  [ERROR] No se encontro nssm.exe." -ForegroundColor Red
    Write-Host "  Coloca nssm.exe en $APP_DIR o en C:\Windows\System32\" -ForegroundColor Yellow
    exit 1
}

Write-Host ""
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  ALBARANES JOMAGAR - INSTALADOR SERVICIO" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Directorio : $APP_DIR"
Write-Host "  Ejecutable : $EXE_PATH"
Write-Host "  Puerto     : $PORT"
Write-Host "  NSSM       : $NSSM"
Write-Host ""

if (-not (Test-Path $EXE_PATH)) {
    Write-Host "  [ERROR] No se encontro el ejecutable:" -ForegroundColor Red
    Write-Host "          $EXE_PATH" -ForegroundColor Red
    Write-Host "  Ejecuta primero build.ps1 en el PC de desarrollo y copia" -ForegroundColor Yellow
    Write-Host "  la carpeta dist\AlbaranesJomagar\ aqui como $APP_DIR\" -ForegroundColor Yellow
    exit 1
}

if (-not (Test-Path "$APP_DIR\.env")) {
    Write-Host "  [AVISO] No se encontro .env en $APP_DIR" -ForegroundColor Yellow
    Write-Host "          El servicio no podra conectarse a FileMaker ni a OpenAI." -ForegroundColor Yellow
    Write-Host "  Continuar de todas formas? (S/N): " -ForegroundColor Yellow -NoNewline
    $resp = Read-Host
    if ($resp -ne "S" -and $resp -ne "s") { exit 0 }
}

New-Item -ItemType Directory -Force -Path $LOG_DIR | Out-Null

# Desinstalar version anterior
$existing = Get-Service -Name $SERVICE_NAME -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host "  Deteniendo servicio anterior..."
    & $NSSM stop   $SERVICE_NAME 2>$null
    Start-Sleep -Seconds 2
    & $NSSM remove $SERVICE_NAME confirm 2>$null
    Start-Sleep -Seconds 2
}

# Instalar con NSSM
Write-Host "  Instalando servicio '$SERVICE_NAME'..."
& $NSSM install $SERVICE_NAME $EXE_PATH
& $NSSM set $SERVICE_NAME AppDirectory      $APP_DIR
& $NSSM set $SERVICE_NAME DisplayName       $SERVICE_LABEL
& $NSSM set $SERVICE_NAME Description       "Extractor automatico de albaranes de bobinas de papel"
& $NSSM set $SERVICE_NAME Start             SERVICE_AUTO_START
& $NSSM set $SERVICE_NAME AppRestartDelay   5000
& $NSSM set $SERVICE_NAME AppStdout         "$LOG_DIR\output.log"
& $NSSM set $SERVICE_NAME AppStderr         "$LOG_DIR\error.log"
& $NSSM set $SERVICE_NAME AppRotateFiles    1
& $NSSM set $SERVICE_NAME AppRotateBytes    5242880

# Abrir puerto en firewall
Write-Host "  Abriendo puerto $PORT en el firewall..."
netsh advfirewall firewall delete rule name="$SERVICE_NAME" 2>$null
netsh advfirewall firewall add rule name="$SERVICE_NAME" dir=in action=allow protocol=TCP localport=$PORT | Out-Null

# Arrancar
Write-Host "  Iniciando servicio..."
& $NSSM start $SERVICE_NAME
Start-Sleep -Seconds 3

$svc = Get-Service -Name $SERVICE_NAME -ErrorAction SilentlyContinue
if ($svc -and $svc.Status -eq "Running") {
    Write-Host ""
    Write-Host "==========================================" -ForegroundColor Green
    Write-Host "  SERVICIO INSTALADO Y EN EJECUCION!"     -ForegroundColor Green
    Write-Host "==========================================" -ForegroundColor Green
    Write-Host "  Estado  : $($svc.Status)"
    Write-Host "  URL red : http://10.20.0.30:$PORT"
    Write-Host "  Logs    : $LOG_DIR"
    Write-Host "==========================================" -ForegroundColor Green
} else {
    Write-Host ""
    Write-Host "  [AVISO] El servicio se instalo pero no arranco." -ForegroundColor Yellow
    Write-Host "  Revisa los logs en: $LOG_DIR" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "  Comandos utiles:"
Write-Host "    Iniciar  : nssm start $SERVICE_NAME"
Write-Host "    Detener  : nssm stop $SERVICE_NAME"
Write-Host "    Reiniciar: nssm restart $SERVICE_NAME"
Write-Host "    Logs en vivo: Get-Content $LOG_DIR\output.log -Wait"
Write-Host ""
