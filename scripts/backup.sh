#!/usr/bin/env bash
set -euo pipefail
# Database backup: pg_dump custom format + retention (7 daily, 4 weekly).
# Media: in production media lives in Cloudinary (not this disk) — enable Cloudinary
# backup/versioning or periodically sync it separately. DB dump contains media URLs/keys.
#
# Neon: back up over the DIRECT (non-pooled) connection string, not the pooled one
# the API uses. Neon console -> your project -> Connect -> turn pooled connection OFF
# (the host then has no "-pooler" in it). Set it as DATABASE_URL_DIRECT; it is
# preferred here, and DATABASE_URL is only a fallback.
# The SSL params in the string (?sslmode=require&channel_binding=require) are passed
# straight through to pg_dump/libpq — copy the string exactly, and in a shell always
# wrap it in SINGLE quotes, or the & will break the command.
# pg_dump must be the same version as the server or newer, or it will refuse to dump
# ("server version mismatch"): check with `pg_dump --version` against the Postgres
# version shown in the Neon console, and install a newer postgresql-client if needed.
URL="${DATABASE_URL_DIRECT:-${DATABASE_URL:-}}"
[ -n "$URL" ] || { echo "DATABASE_URL_DIRECT (preferred) or DATABASE_URL is required"; exit 1; }
case "$URL" in *-pooler.*) echo "WARNING: this looks like a Neon POOLED connection string. Backups should use the DIRECT (non-pooled) string — set DATABASE_URL_DIRECT." >&2;; esac
command -v pg_dump >/dev/null || { echo "pg_dump not found — use Dockerfile.backup or install postgresql-client"; exit 1; }
DIR="${BACKUP_DIR:-backups}"; mkdir -p "$DIR/daily" "$DIR/weekly"
STAMP=$(date -u +%Y-%m-%d_%H%M%S); FILE="$DIR/daily/chaosgram_$STAMP.dump"
pg_dump "$URL" --format=custom --no-owner --file="$FILE"
[ "$(date -u +%u)" = "7" ] && cp "$FILE" "$DIR/weekly/" || true
# Keep the newest $2 dumps in $1. Done with nullglob, not `ls *.dump`: an empty
# directory (e.g. weekly/ on any day but Sunday) makes ls exit non-zero, and with
# `set -euo pipefail` that killed the script before the upload step.
prune() {
  local dir="$1" keep="$2" files=()
  shopt -s nullglob; files=("$dir"/*.dump); shopt -u nullglob
  [ "${#files[@]}" -le "$keep" ] && return 0
  # Filenames are chaosgram_YYYY-MM-DD_HHMMSS.dump, so name order = age order.
  printf '%s\n' "${files[@]}" | sort | head -n "$(( ${#files[@]} - keep ))" | while IFS= read -r f; do rm -f -- "$f"; done
}
prune "$DIR/daily" 7
prune "$DIR/weekly" 4
echo "Backup written: $FILE ($(du -h "$FILE" | cut -f1))"
# Off-site copy to PRIVATE S3-compatible storage (never a public repo/release):
if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  command -v aws >/dev/null || { echo "aws CLI missing; backup kept locally only"; exit 1; }
  aws_args=(); [ -n "${BACKUP_S3_ENDPOINT:-}" ] && aws_args+=(--endpoint-url "$BACKUP_S3_ENDPOINT")
  aws s3 cp "$FILE" "s3://$BACKUP_S3_BUCKET/chaosgram/daily/" "${aws_args[@]}"
  echo "Uploaded to private bucket $BACKUP_S3_BUCKET"
fi
