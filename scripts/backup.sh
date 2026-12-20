#!/usr/bin/env bash
set -euo pipefail

# Manual logical backup for Flowday Postgres/Neon.
# Reads DATABASE_URL from environment or .env.local. Output: backups/flowday-YYYYmmdd-HHMMSS.sql.gz

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -z "${DATABASE_URL:-}" && -f .env.local ]]; then
  set -a
  # shellcheck disable=SC1091
  source ./.env.local
  set +a
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "DATABASE_URL is missing. Pull it with: vercel env pull .env.local" >&2
  exit 1
fi

mkdir -p backups
TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
OUTPUT="backups/flowday-${TIMESTAMP}.sql.gz"

echo "Writing ${OUTPUT}"
pg_dump --no-owner --no-privileges --dbname="$DATABASE_URL" | gzip -9 > "$OUTPUT"

sha256sum "$OUTPUT" | tee "${OUTPUT}.sha256"
ls -lh "$OUTPUT"
echo "Backup complete. Store the .gz and .sha256 in an encrypted external location."
