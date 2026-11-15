#!/usr/bin/env bash
# Concurrency test: many devices saving visits at the same time.
# Run after scripts/db-test.sh --migrate-only (uses the same local database).
set -euo pipefail
export PGHOST="${PGHOST:-/tmp}" PGPORT="${PGPORT:-54329}" PGUSER="${PGUSER:-postgres}"
DB="${DB:-nadimu_test}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PSQL=(psql -X -q -t -A -v ON_ERROR_STOP=1 -d "$DB")

USER_ID=$("${PSQL[@]}" -c "
  insert into auth.users (id, email) values (gen_random_uuid(), 'load-' || gen_random_uuid() || '@test.my') returning id;" | head -1)
"${PSQL[@]}" -c "insert into app.staff_profiles (user_id, full_name, role) values ('$USER_ID', 'Ujian Beban', 'petugas');" >/dev/null
OP_ID=$("${PSQL[@]}" -c "
  insert into app.operations (code, locality, team_count) values ('OP-LOAD-' || upper(substr(md5(random()::text),1,6)), 'Kg Beban', 6) returning id;" | head -1)
# 40 fixed visit ids shared by every client to provoke idempotent replays
"${PSQL[@]}" -c "create table if not exists public._load_ids (n int primary key, id uuid not null);
                 truncate public._load_ids;
                 insert into public._load_ids select g, gen_random_uuid() from generate_series(1, 40) g;
                 grant select on public._load_ids to authenticated;" >/dev/null

PRELUDE="begin;
select set_config('request.jwt.claims', '{\"sub\":\"$USER_ID\",\"role\":\"authenticated\"}', true);
set local role authenticated;"

cat > "$WORK/new.sql" <<EOF
\set team random(1, 6)
\set house random(1, 400)
$PRELUDE
select public.save_visit(jsonb_build_object('visit_id', gen_random_uuid(), 'operation_id', '$OP_ID', 'team', :team,
  'address', 'No ' || :house || ' Jalan Beban', 'status_code', (array['1','1','1','2','3','4'])[1 + (random()*5)::int],
  'occupants_screened', 3, 'symptomatic_count', (random() < 0.1)::int));
commit;
EOF

cat > "$WORK/replay.sql" <<EOF
\set n random(1, 40)
$PRELUDE
select public.save_visit(jsonb_build_object('visit_id', (select id from public._load_ids where n = :n),
  'operation_id', '$OP_ID', 'team', 1, 'address', 'Replay ' || :n, 'status_code', '2'));
commit;
EOF

echo "== 10 clients x 60 new visits (random addresses -> duplicates) =="
pgbench -n -d "$DB" -c 10 -j 4 -t 60 -f "$WORK/new.sql" 2>&1 | grep -E "number of (transactions actually processed|failed)|tps =|latency average" || true
echo "== 10 clients x 30 replays of 40 shared visit ids =="
pgbench -n -d "$DB" -c 10 -j 4 -t 30 -f "$WORK/replay.sql" 2>&1 | grep -E "number of (transactions actually processed|failed)|tps =|latency average" || true

"${PSQL[@]}" -F ' | ' -c "
select 'visits' as metric, count(*)::text from app.visits where operation_id = '$OP_ID'
union all select 'replay visits (expect <= 40)', count(*)::text from app.visits v join public._load_ids l on l.id = v.id
union all select 'premises', count(*)::text from app.premises where operation_id = '$OP_ID'
union all select 'duplicate premise codes (expect 0)', (count(*) - count(distinct code))::text from app.premises where operation_id = '$OP_ID'
union all select 'premise_seq = premise count', ((select premise_seq from app.operations where id = '$OP_ID') >= (select count(*) from app.premises where operation_id = '$OP_ID'))::text
union all select 'premises flagged as probable duplicates', count(*)::text from app.premises where operation_id = '$OP_ID' and needs_review
union all select 'unflagged same-address pairs (expect 0)', count(*)::text from (
  select address_norm from app.premises where operation_id = '$OP_ID' and not needs_review
  group by address_norm having count(*) > 1) x
union all select 'tasks', count(*)::text from app.tasks where operation_id = '$OP_ID'
union all select 'kpi lokaliti', (app.calc_kpi('$OP_ID') -> 'totals' ->> 'lokaliti');"
"${PSQL[@]}" -c "drop table public._load_ids;" >/dev/null
