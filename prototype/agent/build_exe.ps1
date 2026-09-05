# WatchLog - freeze the agent to a one-file Windows .exe.
#
#   Lean (diagnostics only; AI/analytics measurement pauses):
#     powershell -ExecutionPolicy Bypass -File agent\build_exe.ps1
#
#   Production build (bundles onnxruntime + numpy + PIL + tzdata + model):
#     powershell -ExecutionPolicy Bypass -File agent\build_exe.ps1 -WithAI
#
# imageio-ffmpeg is bundled in both variants because on-demand incident footage
# is retrieved in the recorder's native DAV container and must be converted to
# browser-playable MP4 locally. It is never used for continuous video upload.

param([switch]$WithAI)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$common = @(
    "--onefile","--name","watchlog-agent","--console","--clean","--noconfirm",
    "--distpath","dist","--workpath","build","--specpath","build",
    "--hidden-import","requests",
    "--hidden-import","zoneinfo",
    "--hidden-import","imageio_ffmpeg","--collect-all","imageio_ffmpeg",
    "--collect-all","tzdata",
    "--exclude-module","torch","--exclude-module","ultralytics",
    "--exclude-module","matplotlib","--exclude-module","tkinter",
    "--exclude-module","pandas","--exclude-module","scipy",
    "--exclude-module","pytest","--exclude-module","IPython"
)

$entry = "agent\release_agent.py"

if ($WithAI) {
    $model = Join-Path $root "models\yolov8n.onnx"
    if (-not (Test-Path $model)) {
        throw "AI build needs the model at prototype\models\yolov8n.onnx. Export it once:
  yolo export model=yolov8n.pt format=onnx
then copy it there."
    }
    Write-Host "Installing production dependencies (ONNX + incident-video runtime)..." -ForegroundColor Cyan
    python -m pip install --disable-pip-version-check --quiet pyinstaller requests onnxruntime numpy pillow tzdata imageio-ffmpeg
    $ai = @(
        "--hidden-import","numpy",
        "--hidden-import","onnxruntime","--collect-all","onnxruntime",
        "--hidden-import","PIL.Image",
        "--add-data","$model;."
    )
    Write-Host "Freezing WatchLog agent + Analytics Studio + incident evidence runtime..." -ForegroundColor Cyan
    python -m PyInstaller @common @ai $entry
} else {
    $lean = @("--exclude-module","onnxruntime","--exclude-module","numpy","--exclude-module","PIL")
    Write-Host "Installing lean build dependencies..." -ForegroundColor Cyan
    python -m pip install --disable-pip-version-check --quiet pyinstaller requests tzdata imageio-ffmpeg
    Write-Host "Freezing lean diagnostic build..." -ForegroundColor Cyan
    python -m PyInstaller @common @lean $entry
}

$exe = Join-Path $root "dist\watchlog-agent.exe"
if (-not (Test-Path $exe)) { throw "build produced no exe" }
$mb = [math]::Round((Get-Item $exe).Length / 1MB, 1)
Write-Host ""
Write-Host "Built $exe ($mb MB)" -ForegroundColor Green
if ($WithAI) {
    Write-Host "Verifying packaged on-site AI (running --selftest)..." -ForegroundColor Cyan
    & $exe --selftest
    if ($LASTEXITCODE -ne 0) { throw "AI self-test failed (exit $LASTEXITCODE)" }
    Write-Host "AI self-test PASSED." -ForegroundColor Green
} else {
    Write-Host "Lean build: local AI measurement pauses. Use -WithAI for release." -ForegroundColor Yellow
}
