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

# Activar venv si existe
if (Test-Path ".\venv\Scripts\Activate.ps1") {
    Write-Host "  Activando entorno virtual..."
    & ".\venv\Scripts\Activate.ps1"
}

# Instalar/actualizar pyinstaller
Write-Host "  Instalando PyInstaller..."
pip install pyinstaller --quiet

# Limpiar build anterior
if (Test-Path ".\dist\AlbaranesJomagar") {
    Write-Host "  Limpiando build anterior..."
    Remove-Item ".\dist\AlbaranesJomagar" -Recurse -Force
}

# Construir
Write-Host "  Construyendo ejecutable (puede tardar 2-3 minutos)..."
pyinstaller AlbaranesJomagar.spec --clean --noconfirm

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
