#!/usr/bin/env bash
set -euo pipefail
# Database backup: pg_dump custom format + retention (7 daily, 4 weekly).
# Media: in production media lives in Cloudinary (not this disk) — enable Cloudinary
# backup/versioning or periodically sync it separately. DB dump contains media URLs/keys.
: "${DATABASE_URL:?DATABASE_URL is required}"
command -v pg_dump >/dev/null || { echo "pg_dump not found — use Dockerfile.backup or install postgresql-client"; exit 1; }
DIR="${BACKUP_DIR:-backups}"; mkdir -p "$DIR/daily" "$DIR/weekly"
STAMP=$(date -u +%Y-%m-%d_%H%M%S); FILE="$DIR/daily/chaosgram_$STAMP.dump"
pg_dump "$DATABASE_URL" --format=custom --no-owner --file="$FILE"
[ "$(date -u +%u)" = "7" ] && cp "$FILE" "$DIR/weekly/" || true
ls -1t "$DIR/daily"/*.dump 2>/dev/null | tail -n +8 | xargs -r rm --
ls -1t "$DIR/weekly"/*.dump 2>/dev/null | tail -n +5 | xargs -r rm --
echo "Backup written: $FILE ($(du -h "$FILE" | cut -f1))"
# Off-site copy to PRIVATE S3-compatible storage (never a public repo/release):
if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  command -v aws >/dev/null || { echo "aws CLI missing; backup kept locally only"; exit 1; }
  aws s3 cp "$FILE" "s3://$BACKUP_S3_BUCKET/chaosgram/daily/" ${BACKUP_S3_ENDPOINT:+--endpoint-url "$BACKUP_S3_ENDPOINT"}
  echo "Uploaded to private bucket $BACKUP_S3_BUCKET"
fi
