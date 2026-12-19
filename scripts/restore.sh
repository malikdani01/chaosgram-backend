#!/usr/bin/env bash
set -euo pipefail
# Usage: DATABASE_URL_DIRECT='postgres://...' bash scripts/restore.sh backups/daily/chaosgram_....dump
# Neon: use the DIRECT (non-pooled) connection string (host without "-pooler"),
# copied exactly including ?sslmode=require... — pg_restore/libpq use those SSL
# params as-is. Single-quote it in a shell so the & does not break the command.
# pg_restore should be the same version as the server or newer.
# NEVER test a restore on the production database: restore into a new/throwaway
# Neon project or database first and check the data there.
URL="${DATABASE_URL_DIRECT:-${DATABASE_URL:-}}"
[ -n "$URL" ] || { echo "DATABASE_URL_DIRECT (preferred) or DATABASE_URL is required"; exit 1; }
FILE="${1:?Backup file path required}"
[ -f "$FILE" ] || { echo "Backup file not found: $FILE"; exit 1; }
case "$URL" in *-pooler.*) echo "WARNING: this looks like a Neon POOLED connection string. Restores should use the DIRECT (non-pooled) string — set DATABASE_URL_DIRECT." >&2;; esac
command -v pg_restore >/dev/null || { echo "pg_restore not found — install postgresql-client"; exit 1; }
echo "WARNING: this overwrites data in the target database."
read -r -p "Type RESTORE to continue: " a; [ "$a" = "RESTORE" ] || exit 1
pg_restore --clean --if-exists --no-owner --dbname="$URL" "$FILE"
echo "Restore done. Run npm run migrate, then restart the API."
