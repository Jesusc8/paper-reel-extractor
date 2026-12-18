# ============================================================
#  AlbaranesJomagar - Build ejecutable para Windows
#  Ejecutar desde el PC de desarrollo (donde esta Python)
# ============================================================

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  ALBARANES JOMAGAR - BUILD EJECUTABLE"    -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""

# Usar siempre el Python del venv directamente (la activación no siempre
# actualiza el PATH en scripts de PowerShell)
$PYTHON = ".\venv\Scripts\python.exe"

if (-not (Test-Path $PYTHON)) {
    Write-Host "  [ERROR] No se encontro el venv. Ejecuta primero:" -ForegroundColor Red
    Write-Host "    python -m venv venv" -ForegroundColor Yellow
    Write-Host "    .\venv\Scripts\pip install -r requirements.txt" -ForegroundColor Yellow
    exit 1
}

# Instalar/actualizar pyinstaller
Write-Host "  Instalando PyInstaller..."
& $PYTHON -m pip install pyinstaller --quiet

# Limpiar build anterior
if (Test-Path ".\dist\AlbaranesJomagar") {
    Write-Host "  Limpiando build anterior..."
    Remove-Item ".\dist\AlbaranesJomagar" -Recurse -Force
}

# Version del build: la muestra el panel de administrador (/stats) para comprobar
# que el redespliegue ha entrado. Hash de git (+ "-mod" si hay cambios sin commitear) y fecha
# (try/catch: con ErrorActionPreference=Stop, un aviso de git en stderr no debe abortar el build)
try {
    $hash = (git rev-parse --short HEAD 2>$null)
    if (-not $hash) { $hash = "sin-git" }
    $cambios = git status --porcelain 2>$null
    if ($cambios) { $hash = "$hash-mod" }
} catch { $hash = "sin-git" }
$version = "$hash $(Get-Date -Format 'yyyy-MM-dd HH:mm')"
Set-Content -Path ".\version.txt" -Value $version -Encoding utf8
Write-Host "  Version: $version"

# Construir
Write-Host "  Construyendo ejecutable (puede tardar 2-3 minutos)..."
& $PYTHON -m PyInstaller AlbaranesJomagar.spec --clean --noconfirm

if ($LASTEXITCODE -ne 0) {
    Write-Host "  [ERROR] Fallo el build." -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "==========================================" -ForegroundColor Green
Write-Host "  BUILD COMPLETADO"                         -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Green
Write-Host "  Carpeta generada: .\dist\AlbaranesJomagar\"
Write-Host "  Contenido:"
Write-Host "    AlbaranesJomagar.exe"
Write-Host "    _internal\"
Write-Host ""
Write-Host "  Copia toda la carpeta 'AlbaranesJomagar' al servidor"
Write-Host "  y ejecuta instalar-servicio.ps1 como Administrador."
Write-Host ""
