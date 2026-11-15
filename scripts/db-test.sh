#!/usr/bin/env bash
# Applies the migrations to a throwaway local PostgreSQL database and runs the
# SQL tests. Requires a local PostgreSQL 15+ server (see docs/DEVELOPMENT.md).
#   PGHOST=/tmp PGPORT=54329 PGUSER=postgres scripts/db-test.sh
set -euo pipefail

export PGHOST="${PGHOST:-/tmp}"
export PGPORT="${PGPORT:-54329}"
export PGUSER="${PGUSER:-postgres}"
DB="${DB:-nadimu_test}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PSQL=(psql -X -q -v ON_ERROR_STOP=1)

"${PSQL[@]}" -d postgres -c "drop database if exists ${DB} with (force)" -c "create database ${DB}"
"${PSQL[@]}" -d "${DB}" -f "${ROOT}/scripts/supabase-local-stubs.sql"
for f in "${ROOT}"/supabase/migrations/*.sql; do
  echo "migrate: $(basename "$f")"
  "${PSQL[@]}" -d "${DB}" -f "$f"
done

if [[ "${1:-}" == "--migrate-only" ]]; then
  exit 0
fi

status=0
for t in "${ROOT}"/supabase/tests/*.sql; do
  echo "test:    $(basename "$t")"
  if ! "${PSQL[@]}" -d "${DB}" -f "$t"; then
    status=1
  fi
done
if [[ $status -eq 0 ]]; then
  echo "ALL SQL TESTS PASSED"
else
  echo "SQL TESTS FAILED"
fi
exit $status
