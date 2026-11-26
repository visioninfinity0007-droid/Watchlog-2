param([string]$PgBin='C:\Program Files\PostgreSQL\18\bin')
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$temp=Join-Path ([IO.Path]::GetTempPath()) ('watchlog-customer-pg-'+[Guid]::NewGuid().ToString('N'))
$cluster=Join-Path $temp 'cluster'
$testdir=Join-Path $temp 'tests'
$port=55439
$started=$false
try{
 New-Item -ItemType Directory -Force $testdir,(Join-Path $temp 'supabase\migrations')|Out-Null
 Copy-Item (Join-Path $repo 'prototype\tests\customer_occupancy_v2_fixture.sql') $testdir
 foreach($f in @('0130_business_day_evidence_window.sql','0243_room_occupancy_truth.sql')){Copy-Item (Join-Path $repo ('prototype\supabase\migrations\'+$f)) (Join-Path $temp 'supabase\migrations')}
 $src=[IO.File]::ReadAllText((Join-Path $repo 'prototype\supabase\migrations\0129_office_reporting_context.sql'))
 $end=$src.IndexOf('CREATE OR REPLACE FUNCTION public.wl_office_brief')
 if($end -lt 0){throw 'Could not isolate canonical date resolver'}
 [IO.File]::WriteAllText((Join-Path $testdir 'business-date-fixture.sql'),$src.Substring(0,$end),(New-Object Text.UTF8Encoding($false)))
 $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$port)
 $listener.Start();$listener.Stop()
 & (Join-Path $PgBin 'initdb.exe') -D $cluster -U postgres -A trust --no-locale -E UTF8
 if($LASTEXITCODE){throw 'initdb failed'}
 & (Join-Path $PgBin 'pg_ctl.exe') -D $cluster -l (Join-Path $temp 'postgres.log') -o "-p $port -h 127.0.0.1" -w -t 15 start
 if($LASTEXITCODE){throw 'Isolated PostgreSQL start failed'}
 $started=$true
 & (Join-Path $PgBin 'psql.exe') -X -h 127.0.0.1 -p $port -U postgres -d postgres -v ON_ERROR_STOP=1 -f (Join-Path $testdir 'customer_occupancy_v2_fixture.sql')
 if($LASTEXITCODE){throw 'SQL fixture failed'}
 Write-Output 'ISOLATED CUSTOMER SQL FIXTURE PASSED'
}finally{
 if($started){& (Join-Path $PgBin 'pg_ctl.exe') -D $cluster -w -t 15 stop -m fast}
 if(Test-Path $temp){Remove-Item -LiteralPath $temp -Recurse -Force}
}