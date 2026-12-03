#!/bin/sh
# Penjadwal container offsite: pasang rclone (+ age bila perlu), lalu jalankan offsite.sh tiap OFFSITE_INTERVAL_SECONDS.
set -u
command -v rclone >/dev/null || apk add --no-cache rclone age >/dev/null
while true; do
  /bin/sh /scripts/offsite.sh || echo "offsite GAGAL $(date -u)" >&2
  sleep "${OFFSITE_INTERVAL_SECONDS:-21600}"
done
