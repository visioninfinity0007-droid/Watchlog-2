# WatchLog - build the production Windows release (NSIS installer).
#
#   powershell -ExecutionPolicy Bypass -File tools\build_windows_release.ps1
#   ...\build_windows_release.ps1 -Code WL-XXXX-XXXX -PublisherUrl https://watchlog.example
#   ...\build_windows_release.ps1 -Lean
#   ...\build_windows_release.ps1 -SignPfx cert.pfx -SignPassword ****
#
# Production builds use the AI-enabled agent by default. All network/product
# URLs are build inputs; no temporary deployment hostname is embedded here.

param(
  [string]$Code = "",
  [string]$PublisherUrl = "https://watchlog.example",
  [switch]$Lean,
  [string]$SignPfx = "",
  [string]$SignPassword = ""
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$buildArgs = @()
if (-not $Lean) { $buildArgs += "-WithAI" }
Write-Host "Building the agent exe..." -ForegroundColor Cyan
& powershell -ExecutionPolicy Bypass -File "prototype\agent\build_exe.ps1" @buildArgs
if ($LASTEXITCODE -ne 0) { throw "agent build failed (exit $LASTEXITCODE)" }
$exe = Join-Path $root "prototype\dist\watchlog-agent.exe"
if (-not (Test-Path $exe)) { throw "agent exe not built at $exe" }

$stage = Join-Path $env:TEMP ("wl-nsis-" + [guid]::NewGuid().ToString('N').Substring(0,8))
New-Item -ItemType Directory -Force -Path $stage | Out-Null
try {
  $inst = Join-Path $root "prototype\installer"
  Copy-Item $exe (Join-Path $stage "watchlog-agent.exe")
  foreach ($f in @("run-agent.cmd","register-service.ps1","READ ME FIRST.txt","setup.ico")) {
    $src = Join-Path $inst $f
    if (-not (Test-Path $src)) { throw "installer payload missing: $src" }
    Copy-Item $src (Join-Path $stage $f)
  }
  Copy-Item (Join-Path $inst "nsis\watchlog.nsi") (Join-Path $stage "watchlog.nsi")

  $envFile = Join-Path $root ".env"
  if (-not (Test-Path $envFile)) { throw "build requires a .env with public SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY values" }
  $buildEnv = @{}
  Get-Content $envFile | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$') { $buildEnv[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'") }
  }
  $supaUrl = $buildEnv["SUPABASE_URL"]
  $pubKey = $buildEnv["SUPABASE_PUBLISHABLE_KEY"]
  if (-not $supaUrl) { throw "no SUPABASE_URL in .env" }
  if (-not $pubKey) { throw "no SUPABASE_PUBLISHABLE_KEY in .env" }
  @"
; WatchLog site defaults. Public values only - safe to ship.
[watchlog]
supabase_url = $supaUrl
supabase_publishable_key = $pubKey
enrollment_code = $Code
nvr_driver = auto
"@ | Set-Content -Path (Join-Path $stage "watchlog.defaults.ini") -Encoding UTF8

  $out = Join-Path $root "dist-installer"
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  $setup = Join-Path $out "WatchLog-Setup.exe"
  $makensis = (Get-Command makensis -ErrorAction SilentlyContinue).Source
  if (-not $makensis) {
    foreach ($p in @("$env:ProgramFiles\NSIS\makensis.exe","${env:ProgramFiles(x86)}\NSIS\makensis.exe")) {
      if (Test-Path $p) { $makensis = $p; break }
    }
  }
  if (-not $makensis) { throw "makensis not found. Install NSIS: choco install nsis -y" }

  Write-Host "Compiling installer with makensis..." -ForegroundColor Cyan
  Push-Location $stage
  try {
    & $makensis "/DICON=setup.ico" "/DPUBLISHER_URL=$PublisherUrl" "/DOUTFILE=$setup" "watchlog.nsi" | Out-Host
    $rc = $LASTEXITCODE
  } finally { Pop-Location }
  if ($rc -ne 0 -or -not (Test-Path $setup)) { throw "makensis failed (exit $rc)" }

  $hash = (Get-FileHash $setup -Algorithm SHA256).Hash
  Set-Content -Path "$setup.sha256" -Value "$hash  WatchLog-Setup.exe" -Encoding ascii
  $mb = [math]::Round((Get-Item $setup).Length / 1MB, 1)
  Write-Host "Built $setup ($mb MB)" -ForegroundColor Green
  Write-Host "SHA256 $hash" -ForegroundColor Green

  if ($SignPfx) {
    $signtool = (Get-Command signtool -ErrorAction SilentlyContinue).Source
    if (-not $signtool) { throw "SignPfx supplied but signtool is not available" }
    & $signtool sign /f $SignPfx /p $SignPassword /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 $setup
    if ($LASTEXITCODE -ne 0) { throw "signtool failed (exit $LASTEXITCODE)" }
    Write-Host "Signed installer." -ForegroundColor Green
  } else {
    Write-Host "Unsigned test/release candidate. Provide -SignPfx for a signed production artifact." -ForegroundColor Yellow
  }
} finally {
  if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
}
