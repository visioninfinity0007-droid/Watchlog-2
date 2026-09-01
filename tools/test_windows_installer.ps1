# WatchLog NSIS installer smoke test for a disposable Windows CI runner.
#
# The built installer normally launches the interactive recorder setup wizard.
# CI has no physical NVR, so WATCHLOG_INSTALLER_CI=1 skips only that wizard.
# Everything else is real: files are installed, the SYSTEM startup task is
# registered, and the product uninstaller removes both.

param([string]$SetupPath = "dist-installer\WatchLog-Setup.exe")

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$setup = Resolve-Path $SetupPath
$installDir = Join-Path $env:ProgramFiles "WatchLog"
$taskName = "WatchLog Agent"

Write-Host "Installing $setup silently..." -ForegroundColor Cyan
$env:WATCHLOG_INSTALLER_CI = "1"
try {
  $p = Start-Process -FilePath $setup -ArgumentList "/S" -Wait -PassThru
  if ($p.ExitCode -ne 0) { throw "installer exited $($p.ExitCode)" }

  foreach ($path in @(
    (Join-Path $installDir "watchlog-agent.exe"),
    (Join-Path $installDir "run-agent.cmd"),
    (Join-Path $installDir "register-service.ps1"),
    (Join-Path $installDir "uninstall.exe")
  )) {
    if (-not (Test-Path $path)) { throw "installer did not create $path" }
  }

  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
  if (-not $task) { throw "startup task was not registered" }
  Write-Host "Installed files and startup task verified (state: $($task.State))." -ForegroundColor Green

  try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}

  $uninstaller = Join-Path $installDir "uninstall.exe"
  Write-Host "Uninstalling silently..." -ForegroundColor Cyan
  $u = Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait -PassThru
  if ($u.ExitCode -ne 0) { throw "uninstaller exited $($u.ExitCode)" }
  Start-Sleep -Seconds 2

  if (Test-Path (Join-Path $installDir "watchlog-agent.exe")) {
    throw "agent executable remains after uninstall"
  }
  $left = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if ($left) { throw "startup task remains after uninstall" }

  Write-Host "NSIS install/uninstall smoke test PASSED." -ForegroundColor Green
} finally {
  Remove-Item Env:WATCHLOG_INSTALLER_CI -ErrorAction SilentlyContinue
  # Best-effort cleanup if an earlier assertion failed.
  try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
  try { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
}
