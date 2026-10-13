# Read-only on-site connectivity diagnosis. No credentials, no recorder or cloud changes.
#
# Run on the site PC (Windows PowerShell, as administrator so the WatchLog files are readable):
#   powershell -ExecutionPolicy Bypass -File .\watchlog_field_ingestion_check.ps1
#   powershell -ExecutionPolicy Bypass -File .\watchlog_field_ingestion_check.ps1 -RecorderHost 192.168.1.10
#
# Without -RecorderHost the recorder address(es) the Agent actually uses are read from
# C:\ProgramData\WatchLog\watchlog.ini (nvr_url) and recorders.json. Only addresses are read:
# the recorder password lives in a separate encrypted file and is never opened.
# Send the printed JSON (or the file it writes) to WatchLog support.
param(
  [string]$RecorderHost = '',
  # Comma-separated: an array does not survive powershell.exe -File (it arrives as one string).
  [string]$RecorderPorts = '80,443,8000,37777,554',
  [string]$SupabaseHost = 'oyvgubyxmjlijiczjona.supabase.co',
  [string]$DataDir = (Join-Path $env:ProgramData 'WatchLog')
)
$ErrorActionPreference = 'Continue'
$portList = @($RecorderPorts -split '[,; ]+' | Where-Object { $_ -match '^\d+$' } |
  ForEach-Object { [int]$_ } | Where-Object { $_ -ge 1 -and $_ -le 65535 })

function Get-HostFromUrl([string]$value) {
  $v = ($value -as [string]).Trim()
  if (-not $v) { return $null }
  if ($v -notmatch '^[a-z]+://') { $v = "http://$v" }
  try { return ([Uri]$v).Host } catch { return $null }
}

function Test-Tcp([string]$hostName, [int]$port, [int]$timeoutMs = 3000) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $async = $client.BeginConnect($hostName, $port, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne($timeoutMs)) { return 'timeout' }
    $client.EndConnect($async)
    return 'open'
  } catch { return 'refused_or_unreachable' } finally { $client.Close() }
}

$report = [ordered]@{
  checked_at_utc = (Get-Date).ToUniversalTime().ToString('o')
  computer_name = $env:COMPUTERNAME
  recorders = @()
  adapters = @()
  cloud_host = $SupabaseHost
  cloud_dns = @()
  cloud_tcp_443 = 'unknown'
  cloud_https_status = 'unknown'
  pc_clock_skew_seconds = $null
  winhttp_proxy = ''
  watchlog_process_count = 0
  scheduled_task_status = 'not found'
  agent_log_recent_errors = @()
  limitation = 'TCP and TLS connectivity alone do not prove captured images, event ingestion, correct credentials, or camera health.'
}

# --- Which recorder(s) the Agent uses -------------------------------------------------------
$targets = @()
if ($RecorderHost) { $targets += $RecorderHost }
else {
  $ini = Join-Path $DataDir 'watchlog.ini'
  if (Test-Path -LiteralPath $ini) {
    foreach ($line in Get-Content -LiteralPath $ini) {
      if ($line -match '^\s*nvr_url\s*=\s*(.+?)\s*$') { $h = Get-HostFromUrl $Matches[1]; if ($h) { $targets += $h } }
    }
  }
  $registry = Join-Path $DataDir 'recorders.json'
  if (Test-Path -LiteralPath $registry) {
    try {
      $json = Get-Content -LiteralPath $registry -Raw | ConvertFrom-Json
      foreach ($rec in @($json.recorders)) { $h = Get-HostFromUrl $rec.url; if ($h) { $targets += $h } }
    } catch {}
  }
}
$targets = @($targets | Select-Object -Unique)
if (-not $targets.Count) { $report.recorders = @(@{ error = 'no recorder address given and none found in WatchLog configuration' }) }

# --- This PC's networks (is the recorder on a network this PC is attached to?) --------------
$localNets = @()
try {
  foreach ($cfg in Get-NetIPConfiguration -ErrorAction Stop) {
    $ipv4 = @($cfg.IPv4Address | ForEach-Object { "$($_.IPAddress)/$($_.PrefixLength)" })
    $report.adapters += [ordered]@{
      name = $cfg.InterfaceAlias
      description = $cfg.InterfaceDescription
      status = [string]$cfg.NetAdapter.Status
      ipv4 = $ipv4
      gateway = @($cfg.IPv4DefaultGateway | ForEach-Object { $_.NextHop })
      network_profile = [string]$cfg.NetProfile.NetworkCategory
    }
    foreach ($a in $cfg.IPv4Address) { $localNets += [pscustomobject]@{ ip = $a.IPAddress; prefix = $a.PrefixLength } }
  }
} catch {}

function Test-SameSubnet([string]$ip, $net) {
  try {
    $a = ([Net.IPAddress]::Parse($ip)).GetAddressBytes(); $b = ([Net.IPAddress]::Parse($net.ip)).GetAddressBytes()
    [Array]::Reverse($a); [Array]::Reverse($b)
    $mask = if ($net.prefix -eq 0) { 0 } else { [uint32]([math]::Pow(2, 32) - [math]::Pow(2, 32 - $net.prefix)) }
    return (([BitConverter]::ToUInt32($a, 0) -band $mask) -eq ([BitConverter]::ToUInt32($b, 0) -band $mask))
  } catch { return $false }
}

foreach ($t in $targets) {
  $entry = [ordered]@{ host = $t; dns = @(); ping = 'unknown'; ports = [ordered]@{}; on_a_local_subnet = $false; route_interface = '' }
  try { $entry.dns = @([System.Net.Dns]::GetHostAddresses($t) | ForEach-Object { $_.IPAddressToString }) } catch {}
  $ip = @($entry.dns)[0]
  if ($ip) {
    $entry.on_a_local_subnet = [bool]($localNets | Where-Object { Test-SameSubnet $ip $_ })
    try { $entry.route_interface = (Find-NetRoute -RemoteIPAddress $ip -ErrorAction Stop | Select-Object -First 1).InterfaceAlias } catch {}
  }
  try { $entry.ping = if (Test-Connection -ComputerName $t -Count 2 -Quiet) { 'replies' } else { 'no_reply' } } catch {}
  foreach ($p in $portList) { $entry.ports["$p"] = Test-Tcp $t $p }
  $report.recorders += $entry
}

# --- Cloud path ------------------------------------------------------------------------------
try { $report.cloud_dns = @([System.Net.Dns]::GetHostAddresses($SupabaseHost) | ForEach-Object { $_.IPAddressToString }) } catch {}
$report.cloud_tcp_443 = Test-Tcp $SupabaseHost 443 8000
try {
  # An HTTP 401/403 still proves a successful outbound HTTPS (TLS) response.
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $request = [System.Net.HttpWebRequest]::Create("https://$SupabaseHost/rest/v1/")
  $request.Method = 'GET'; $request.Timeout = 15000; $request.AllowAutoRedirect = $false
  try { $response = $request.GetResponse() } catch [System.Net.WebException] { $response = $_.Exception.Response; if (-not $response) { throw } }
  $report.cloud_https_status = "HTTP $([int]$response.StatusCode)"
  $serverDate = $response.Headers['Date']
  if ($serverDate) {
    # TLS fails when the PC clock is far off; the server's Date header shows the skew.
    $report.pc_clock_skew_seconds = [int]((Get-Date).ToUniversalTime() - ([DateTime]::Parse($serverDate)).ToUniversalTime()).TotalSeconds
  }
  $response.Close()
} catch [System.Net.WebException] {
  $report.cloud_https_status = $_.Exception.Status.ToString() + ': ' + $_.Exception.Message
} catch { $report.cloud_https_status = 'request failed: ' + $_.Exception.Message }
try { $report.winhttp_proxy = ((netsh winhttp show proxy) -join ' ').Trim() } catch {}

# --- The Agent itself -----------------------------------------------------------------------
try { $report.watchlog_process_count = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'watchlog' }).Count } catch {}
try { $report.scheduled_task_status = (Get-ScheduledTask -TaskName 'WatchLog Agent' -ErrorAction Stop).State.ToString() } catch {}
$log = Join-Path $DataDir 'agent.log'
if (Test-Path -LiteralPath $log) {
  # The Agent redacts credentials before logging; only error lines are copied.
  $report.agent_log_recent_errors = @(Get-Content -LiteralPath $log -Tail 4000 |
    Where-Object { $_ -match '(?i)error|timed out|refused|unreachable|ssl|tls|certificate' } | Select-Object -Last 25)
}

$out = $report | ConvertTo-Json -Depth 6
$file = Join-Path $env:TEMP ("watchlog-field-check-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + ".json")
$out | Set-Content -LiteralPath $file -Encoding UTF8
$out
Write-Host "`nSaved to $file" -ForegroundColor Green
