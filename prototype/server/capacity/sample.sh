#!/bin/bash
# Admin > Capacity (0230): record the server's CPU, memory, swap and disk, and what WatchLog's containers use.
# Runs on the WatchLog server every 10 minutes from root's crontab:
#   */10 * * * * /opt/watchlog-local/capacity/sample.sh >> /opt/watchlog-local/logs/capacity.log 2>&1
# Prints nothing secret; writes one row through public.wl_platform_record_server_sample.
set -euo pipefail

cores=$(nproc)
# Whole-machine CPU busy % over 5 seconds, from /proc/stat.
read -r _ u1 n1 s1 i1 w1 q1 sq1 st1 _ < /proc/stat
sleep 5
read -r _ u2 n2 s2 i2 w2 q2 sq2 st2 _ < /proc/stat
idle=$(( (i2 + w2) - (i1 + w1) ))
total=$(( (u2+n2+s2+i2+w2+q2+sq2+st2) - (u1+n1+s1+i1+w1+q1+sq1+st1) ))
busy=$(awk -v i="$idle" -v t="$total" 'BEGIN{ if (t>0) printf "%.1f", 100*(t-i)/t; else print 0 }')
load15=$(awk '{print $3}' /proc/loadavg)
mem_total=$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo)
mem_avail=$(awk '/^MemAvailable:/{print int($2/1024)}' /proc/meminfo)
swap_used=$(awk '/^SwapTotal:/{t=$2} /^SwapFree:/{f=$2} END{print int((t-f)/1024)}' /proc/meminfo)
read -r disk_total disk_free < <(df -B1 --output=size,avail / | tail -1 | awk '{printf "%.1f %.1f\n", $1/1073741824, $2/1073741824}')

# WatchLog containers: the local Supabase stack, people worker, connector, clip finisher, report runner, portal.
stats=$(docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' \
  | grep -E '^(watchlog-local-|watchlog-people-worker|watchlog-review-connector|watchlog-clip-finisher|realtime-dev\.watchlog|jrnhfklw01a27mz9xm145fz2|u10fp0bsvkwjmj8kpty5zk40)' || true)
to_mb='function mb(v){ n=v+0; if (v ~ /GiB/) return n*1024; if (v ~ /MiB/) return n; if (v ~ /KiB/) return n/1024; if (v ~ /kB/) return n/1000; if (v ~ /MB/) return n; if (v ~ /GB/) return n*1000; return n/1048576 }'
wl_cpu=$(printf '%s\n' "$stats" | awk '{gsub("%","",$2); s+=$2} END{printf "%.1f", s+0}')
wl_mem=$(printf '%s\n' "$stats" | awk "$to_mb"'{s+=mb($3)} END{printf "%d", s+0}')
pw_cpu=$(printf '%s\n' "$stats" | awk '$1=="watchlog-people-worker"{gsub("%","",$2); print $2+0}')
pw_lim=$(docker inspect watchlog-people-worker --format '{{.HostConfig.NanoCpus}}' 2>/dev/null | awk '{ if ($1>0) printf "%.2f", $1/1e9; else print "" }')

json=$(jq -nc --argjson cores "$cores" --arg busy "$busy" --arg load15 "$load15" \
  --arg mt "$mem_total" --arg ma "$mem_avail" --arg su "$swap_used" --arg dt "$disk_total" --arg df "$disk_free" \
  --arg wc "$wl_cpu" --arg wm "$wl_mem" --arg pc "${pw_cpu:-}" --arg pl "${pw_lim:-}" \
  '{cpu_cores:$cores, cpu_busy_pct:$busy, load15:$load15, mem_total_mb:$mt, mem_available_mb:$ma, swap_used_mb:$su,
    disk_total_gb:$dt, disk_free_gb:$df, watchlog_cpu_pct:$wc, watchlog_mem_mb:$wm,
    people_worker_cpu_pct:(if $pc=="" then null else $pc end), people_worker_cpu_limit:(if $pl=="" then null else $pl end)}')

# psql fills in :'j' only for commands read from stdin, not from -c.
echo "select public.wl_platform_record_server_sample(:'j'::jsonb);" \
  | docker exec -i watchlog-local-db psql -U supabase_admin -d postgres -X -q -v ON_ERROR_STOP=1 -v j="$json" >/dev/null
echo "$(date -u +%FT%TZ) sampled cpu=${busy}% mem_avail=${mem_avail}MB disk_free=${disk_free}GB watchlog_mem=${wl_mem}MB"
