#!/usr/bin/env bash
set -euo pipefail
# Usage: DATABASE_URL=postgres://... bash scripts/restore.sh backups/daily/chaosgram_....dump
: "${DATABASE_URL:?DATABASE_URL is required}"; FILE="${1:?Backup file path required}"
echo "WARNING: this overwrites data in the target database."
read -r -p "Type RESTORE to continue: " a; [ "$a" = "RESTORE" ] || exit 1
pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$FILE"
echo "Restore done. Run npm run migrate, then restart the API."
