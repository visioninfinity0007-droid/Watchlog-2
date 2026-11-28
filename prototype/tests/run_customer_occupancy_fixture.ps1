param([string]$PgBin='C:\Program Files\PostgreSQL\18\bin')
python (Join-Path $PSScriptRoot 'run_customer_occupancy_fixture.py') --pg-bin $PgBin
exit $LASTEXITCODE
