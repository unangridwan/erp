#!/bin/sh
# Salin backup ke penyimpanan luar server (S3/R2/B2/… lewat rclone), opsional terenkripsi age, dengan retensi.
#
# Yang dikirim dari BACKUP_DIR (bawaan /backups): dump harian erp-*.dump, base backup PITR base/base-*/ (yang sudah
# selesai) dan arsip WAL wal/. Berkas yang sedang ditulis (*.partial) dilewati.
#
# Variabel:
#   OFFSITE_REMOTE          wajib, tujuan rclone, mis. "offsite:erp-backup/produksi"
#   RCLONE_CONFIG_OFFSITE_* konfigurasi remote tanpa berkas, mis. _TYPE=s3 _PROVIDER=Cloudflare _ENDPOINT=…
#                           _ACCESS_KEY_ID=… _SECRET_ACCESS_KEY=… (lihat docs/operations.md)
#   OFFSITE_AGE_RECIPIENT   opsional, kunci publik age (age1…): setiap berkas dienkripsi sebelum keluar server
#   OFFSITE_RETENTION_DAYS  hapus salinan luar server lebih tua dari N hari (bawaan 30; 0 = tidak menghapus)
set -eu
src="${BACKUP_DIR:-/backups}"
remote="${OFFSITE_REMOTE:?OFFSITE_REMOTE wajib, mis. offsite:erp-backup/produksi}"
keep="${OFFSITE_RETENTION_DAYS:-30}"
recipient="${OFFSITE_AGE_RECIPIENT:-}"
sent="$src/.offsite-sent"
mkdir -p "$sent"

# Daftar berkas relatif terhadap $src yang siap dikirim.
list_files() {
  cd "$src"
  find . -maxdepth 1 -type f -name 'erp-*.dump'
  [ -d wal ] && find wal -type f ! -name '*.partial' ! -name '.*'
  [ -d base ] && find base -mindepth 2 -type f ! -path '*.partial/*'
  return 0
}

count=0
if [ -n "$recipient" ]; then
  # Enkripsi per berkas ke berkas sementara, unggah, lalu tandai terkirim (penanda kosong di .offsite-sent).
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  for rel in $(list_files); do
    rel="${rel#./}"
    [ -e "$sent/$rel" ] && continue
    age -r "$recipient" -o "$tmp/blob.age" "$src/$rel"
    rclone copyto --s3-no-check-bucket "$tmp/blob.age" "$remote/$rel.age"
    mkdir -p "$(dirname "$sent/$rel")"
    : >"$sent/$rel"
    count=$((count + 1))
  done
else
  # Tanpa enkripsi: rclone membandingkan ukuran/waktu sendiri, hanya yang baru/berubah yang dikirim.
  list_files | sed 's|^\./||' >"$sent/.files"
  rclone copy --s3-no-check-bucket --files-from-raw "$sent/.files" "$src" "$remote"
  count="$(wc -l <"$sent/.files" | tr -d ' ')"
fi

# Penanda untuk berkas lokal yang sudah dihapus retensi lokal tidak diperlukan lagi.
( cd "$sent" && find . -type f ! -name '.files' | while read -r m; do [ -e "$src/$m" ] || rm -f "$m"; done )

if [ "$keep" -gt 0 ]; then
  rclone delete --min-age "${keep}d" "$remote"
  rclone rmdirs --leave-root "$remote" 2>/dev/null || true
fi

date -u +%Y-%m-%dT%H:%M:%SZ >"$src/last-offsite-ok"
echo "offsite ok: $count berkas diperiksa/dikirim ke $remote$( [ -n "$recipient" ] && echo ' (terenkripsi age)')"
