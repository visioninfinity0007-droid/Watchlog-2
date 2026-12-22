#!/usr/bin/env bash
# Read-only aggregate cross-check. Input is site UUID and UTC hour start.
set -euo pipefail
[[ $# == 2 ]] || exit 64
src="$(docker exec watchlog-review-connector cat /app/selected_scan.py)"
docker exec watchlog-review-connector python -B /app/selected_scan.py export "$1" "$2" |
  docker exec -i watchlog-people-worker nice -n 15 python -B -c "$src" detect
