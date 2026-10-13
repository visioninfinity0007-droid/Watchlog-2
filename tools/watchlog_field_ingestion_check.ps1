# Read-only on-site connectivity diagnosis. No credentials or recorder mutations.
# Example: .\watchlog_field_ingestion_check.ps1 -RecorderHost 192.168.1.10 -RecorderPort 80
param(
  [Parameter(Mandatory=$true)][string]$RecorderHost,
  [ValidateRange(1,65535)][int]$RecorderPort = 80,
  [string]$SupabaseHost = 'oyvgubyxmjlijiczjona.supabase.co'
)
$ErrorActionPreference = 'Continue'
$report = [ordered]@{
  checked_at_utc = (Get-Date).ToUniversalTime().ToString('o')
  computer_name = $env:COMPUTERNAME
  recorder_host = $RecorderHost
  recorder_port = $RecorderPort
  recorder_dns = @()
  recorder_tcp_reachable = $false
  cloud_host = $SupabaseHost
  cloud_dns = @()
  cloud_tcp_443_reachable = $false
  cloud_https_status = 'unknown'
  watchlog_process_count = 0
  scheduled_task_status = 'not found'
  limitation = 'TCP and TLS connectivity alone do not prove captured images, event ingestion, correct credentials, or camera health.'
}
try { $report.recorder_dns = @([System.Net.Dns]::GetHostAddresses($RecorderHost) | ForEach-Object { $_.IPAddressToString }) } catch {}
try { $report.recorder_tcp_reachable = [bool](Test-NetConnection -ComputerName $RecorderHost -Port $RecorderPort -InformationLevel Quiet -WarningAction SilentlyContinue) } catch {}
try { $report.cloud_dns = @([System.Net.Dns]::GetHostAddresses($SupabaseHost) | ForEach-Object { $_.IPAddressToString }) } catch {}
try { $report.cloud_tcp_443_reachable = [bool](Test-NetConnection -ComputerName $SupabaseHost -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue) } catch {}
try {
  # An HTTP 401/403 still proves a successful outbound HTTPS response.
  $request = [System.Net.HttpWebRequest]::Create("https://$SupabaseHost/rest/v1/")
  $request.Method = 'GET'
  $request.Timeout = 10000
  $request.AllowAutoRedirect = $false
  $response = $request.GetResponse()
  $report.cloud_https_status = "HTTP $([int]$response.StatusCode)"
  $response.Close()
} catch [System.Net.WebException] {
  if ($_.Exception.Response) {
    $report.cloud_https_status = "HTTP $([int]$_.Exception.Response.StatusCode)"
    $_.Exception.Response.Close()
  } else {
    $report.cloud_https_status = $_.Exception.Status.ToString()
  }
} catch { $report.cloud_https_status = 'request failed' }
try { $report.watchlog_process_count = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'watchlog' }).Count } catch {}
try {
  $task = Get-ScheduledTask -TaskName 'WatchLog Agent' -ErrorAction Stop
  $report.scheduled_task_status = $task.State.ToString()
} catch {}
$report | ConvertTo-Json -Depth 6
