<#
  Build the Tracer Windows installer (NSIS .exe, per-user, no admin rights).

    powershell -ExecutionPolicy Bypass -File installer\build_all.ps1 [-SkipEngine] [-SkipModels] [-FfmpegDir <dir>]

  Steps:
    1. engine  -> installer\dist\engine\tracer-engine.exe (+ bin\ffmpeg.exe, bin\ffprobe.exe)
    2. models  -> installer\dist\models\ (CLIP fastembed cache)
    3. app     -> npx tauri build --config src-tauri\tauri.release.conf.json
  Output: app\src-tauri\target\release\bundle\nsis\Tracer_<version>_x64-setup.exe
#>
param(
  [switch]$SkipEngine,
  [switch]$SkipModels,
  [string]$FfmpegDir = ""
)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Installer = $PSScriptRoot
$Python = Join-Path $Root "engine\.venv\Scripts\python.exe"
$Cargo = Join-Path $env:USERPROFILE ".cargo\bin"
if ((Test-Path $Cargo) -and -not ($env:PATH -split ";" | Where-Object { $_ -eq $Cargo })) { $env:PATH = "$Cargo;$env:PATH" }

function Step($msg) { Write-Host "`n=== $msg ===" -ForegroundColor Cyan }

if (-not (Test-Path $Python)) { throw "Engine venv not found at $Python (create it and pip install -e engine[dev])." }

if (-not $SkipEngine) {
  Step "1/3 Freezing the engine (PyInstaller)"
  $engineArgs = @("$Installer\build_engine.py")
  if ($FfmpegDir) { $engineArgs += @("--ffmpeg-dir", $FfmpegDir) }
  & $Python @engineArgs
  if ($LASTEXITCODE -ne 0) { throw "build_engine.py failed ($LASTEXITCODE)" }
}
if (-not (Test-Path "$Installer\dist\engine\tracer-engine.exe")) { throw "installer\dist\engine\tracer-engine.exe is missing" }

if (-not $SkipModels) {
  Step "2/3 Copying CLIP models"
  & $Python "$Installer\copy_models.py"
  if ($LASTEXITCODE -ne 0) { throw "copy_models.py failed ($LASTEXITCODE)" }
}
if (-not (Test-Path "$Installer\dist\models")) { New-Item -ItemType Directory -Force "$Installer\dist\models" | Out-Null }

Step "3/3 Building the app + NSIS installer (Tauri)"
Push-Location (Join-Path $Root "app")
try {
  if (-not (Test-Path "node_modules")) { npm ci; if ($LASTEXITCODE -ne 0) { throw "npm ci failed" } }
  npx tauri build --config src-tauri/tauri.release.conf.json
  if ($LASTEXITCODE -ne 0) { throw "tauri build failed ($LASTEXITCODE)" }
} finally { Pop-Location }

$out = Get-ChildItem (Join-Path $Root "app\src-tauri\target\release\bundle\nsis") -Filter "*.exe" -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($out) { Write-Host "`nInstaller: $($out.FullName)  ($([math]::Round($out.Length / 1MB)) MB)" -ForegroundColor Green }
