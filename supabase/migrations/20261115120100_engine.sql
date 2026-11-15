-- =============================================================================
-- NADIMu 2026 — Migration 2/3: indicators (CALC_V1) and follow-up rules
-- (RULE_V1_OP_2026). See docs/INDICATORS_CALC_V1.md and docs/RULES_V1.md.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Current state of every premise in an operation, derived from its visits.
-- Visits of premises merged into another premise count for the surviving one.
-- SECURITY INVOKER: callers only see what RLS lets them see.
-- -----------------------------------------------------------------------------
create or replace function app.premise_states(p_operation_id uuid)
returns table (
  premise_id              uuid,
  operation_id            uuid,
  code                    text,
  team                    int,
  address                 text,
  address_norm            text,
  latitude                double precision,
  longitude               double precision,
  accuracy_m              numeric,
  location_source         text,
  needs_review            boolean,
  review_note             text,
  revision                int,
  created_at              timestamptz,
  latest_status           text,
  last_visit_at           timestamptz,
  last_visit_id           uuid,
  visit_count             int,
  first_visit_at          timestamptz,
  ever_visited            boolean,
  ever_locked_or_refused  boolean,
  occupants               int,
  max_symptomatic         int,
  max_referred            int,
  max_samples             int,
  any_breeding            boolean,
  any_abate               boolean,
  any_pamphlet            boolean,
  staff_warning           boolean,
  staff_symptom           boolean
)
language sql
stable
set search_path = ''
as $$
  with p as (
    select * from app.premises where operation_id = p_operation_id
  ),
  v as (
    select v.*, coalesce(p.merged_into, p.id) as canonical_id
    from app.visits v
    join p on p.id = v.premise_id
    where v.operation_id = p_operation_id and not v.voided
  ),
  latest as (
    select distinct on (canonical_id) canonical_id, status_code, recorded_at, id
    from v
    order by canonical_id, recorded_at desc, id desc
  ),
  latest_visited as (
    select distinct on (canonical_id) canonical_id, occupants_screened
    from v
    where status_code = '1'
    order by canonical_id, recorded_at desc, id desc
  ),
  agg as (
    select canonical_id,
           count(*)::int                                                   as visit_count,
           min(recorded_at)                                                as first_visit_at,
           bool_or(status_code = '1')                                      as ever_visited,
           bool_or(status_code in ('2', '4'))                              as ever_24,
           max(symptomatic_count)::int                                     as max_symp,
           max(referred_count)::int                                        as max_ref,
           max(sample_count)::int                                          as max_samp,
           bool_or(breeding)                                               as any_b,
           bool_or(abate)                                                  as any_a,
           bool_or(pamphlet)                                               as any_r,
           bool_or(cardinality(warning_signs) > 0)                         as sw,
           bool_or(symptomatic_count > 0 or cardinality(symptoms) > 0)     as ss
    from v
    group by canonical_id
  )
  select p.id, p.operation_id, p.code, p.team, p.address, p.address_norm,
         p.latitude, p.longitude, p.accuracy_m, p.location_source,
         p.needs_review, p.review_note, p.revision, p.created_at,
         l.status_code, l.recorded_at, l.id,
         coalesce(a.visit_count, 0), a.first_visit_at,
         coalesce(a.ever_visited, false), coalesce(a.ever_24, false),
         coalesce(lv.occupants_screened, 0),
         coalesce(a.max_symp, 0), coalesce(a.max_ref, 0), coalesce(a.max_samp, 0),
         coalesce(a.any_b, false), coalesce(a.any_a, false), coalesce(a.any_r, false),
         coalesce(a.sw, false), coalesce(a.ss, false)
  from p
  left join latest l on l.canonical_id = p.id
  left join latest_visited lv on lv.canonical_id = p.id
  left join agg a on a.canonical_id = p.id
  where p.merged_into is null;
$$;

-- -----------------------------------------------------------------------------
-- CALC_V1 — every dashboard and report number comes from here.
--   lokaliti       premises in the operation, excluding Kod 6 lots never visited
--   dilawati       premises with at least one Kod 1 visit
--   tidak_dilawati lokaliti - dilawati (= berkunci + kosong + enggan + belum)
--   penduduk       occupants screened at the latest Kod 1 visit of each premise
--   bergejala / rujukan / sampel   per premise: the highest count across visits
--   takungan / abate / risalah     premises where it was recorded at least once
--   liputan_pct    round(100 * dilawati / lokaliti)
-- -----------------------------------------------------------------------------
create or replace function app.calc_kpi(p_operation_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with o as (
    select * from app.operations where id = p_operation_id
  ),
  sx as (
    select s.*, (coalesce(s.latest_status = '6', false) and not s.ever_visited) as excluded_lot
    from app.premise_states(p_operation_id) s
  ),
  teams as (
    select g as team
    from o, generate_series(1, greatest(o.team_count, coalesce((select max(team) from sx), 0))) g
  ),
  per_team as (
    select t.team,
           count(sx.premise_id) filter (where not sx.excluded_lot)                              as lokaliti,
           count(sx.premise_id) filter (where sx.ever_visited)                                  as dilawati,
           count(sx.premise_id) filter (where not sx.ever_visited and sx.latest_status = '2')   as berkunci,
           count(sx.premise_id) filter (where not sx.ever_visited and sx.latest_status = '3')   as kosong,
           count(sx.premise_id) filter (where not sx.ever_visited and sx.latest_status = '4')   as enggan,
           count(sx.premise_id) filter (where sx.latest_status is null)                         as belum,
           count(sx.premise_id) filter (where sx.excluded_lot)                                  as lot_kosong,
           coalesce(sum(sx.occupants) filter (where sx.ever_visited), 0)                        as penduduk,
           coalesce(sum(sx.max_symptomatic), 0)                                                 as bergejala,
           coalesce(sum(sx.max_referred), 0)                                                    as rujukan,
           coalesce(sum(sx.max_samples), 0)                                                     as sampel,
           count(sx.premise_id) filter (where sx.any_breeding)                                  as takungan,
           count(sx.premise_id) filter (where sx.any_abate)                                     as abate,
           count(sx.premise_id) filter (where sx.any_pamphlet)                                  as risalah,
           count(sx.premise_id) filter (where sx.needs_review)                                  as perlu_semakan
    from teams t
    left join sx on sx.team = t.team
    group by t.team
  ),
  team_rows as (
    select team, lokaliti, dilawati, lokaliti - dilawati as tidak_dilawati, berkunci, kosong, enggan,
           belum, lot_kosong, penduduk, bergejala, rujukan, sampel, takungan, abate, risalah, perlu_semakan,
           case when lokaliti > 0 then round(100.0 * dilawati / lokaliti)::int end as liputan_pct
    from per_team
  ),
  tot as (
    select sum(lokaliti)::int as lokaliti, sum(dilawati)::int as dilawati,
           sum(tidak_dilawati)::int as tidak_dilawati, sum(berkunci)::int as berkunci,
           sum(kosong)::int as kosong, sum(enggan)::int as enggan, sum(belum)::int as belum,
           sum(lot_kosong)::int as lot_kosong, sum(penduduk)::int as penduduk,
           sum(bergejala)::int as bergejala, sum(rujukan)::int as rujukan, sum(sampel)::int as sampel,
           sum(takungan)::int as takungan, sum(abate)::int as abate, sum(risalah)::int as risalah,
           sum(perlu_semakan)::int as perlu_semakan,
           count(*) filter (where lokaliti > 0 or dilawati > 0)::int as pasukan_aktif
    from team_rows
  ),
  vis as (
    select count(*) filter (where not voided)::int as lawatan_fizikal,
           count(*) filter (where not voided and visit_type = 'REVISIT')::int as lawatan_semula,
           max(recorded_at) as last_visit_at
    from app.visits
    where operation_id = p_operation_id
  ),
  resp as (
    select count(*)::int as respons,
           count(distinct coalesce(p.merged_into, p.id))::int as premis_respons,
           max(r.received_at) as last_response_at
    from app.responses r
    join app.premises p on p.id = r.premise_id
    where r.operation_id = p_operation_id
  ),
  ntc as (
    select count(*) filter (where status = 'ACTIVE' and expires_at > now())::int as notis_aktif,
           count(*) filter (where status = 'UNASSIGNED')::int as kad_stok
    from app.notices
    where operation_id = p_operation_id
  ),
  tk as (
    select count(*) filter (where task_status not in ('Selesai', 'Dibatalkan'))::int as aktif,
           count(*) filter (where task_status not in ('Selesai', 'Dibatalkan')
                            and coalesce(override_priority, rule_priority) = 'Segera')::int as segera,
           count(*) filter (where task_status not in ('Selesai', 'Dibatalkan')
                            and coalesce(override_priority, rule_priority) = 'Perlu semakan gejala')::int as gejala,
           count(*) filter (where task_status not in ('Selesai', 'Dibatalkan')
                            and coalesce(override_priority, rule_priority) = 'Perlu pengesahan')::int as pengesahan,
           count(*) filter (where task_status not in ('Selesai', 'Dibatalkan')
                            and coalesce(override_priority, rule_priority) = 'Susulan belum respons')::int as belum_respons,
           count(*) filter (where task_status not in ('Selesai', 'Dibatalkan')
                            and coalesce(override_priority, rule_priority) = 'Tiada gejala dilaporkan')::int as tiada_gejala,
           count(*) filter (where task_status = 'Selesai')::int as selesai,
           max(updated_at) as last_task_at
    from app.tasks
    where operation_id = p_operation_id
  )
  select jsonb_build_object(
    'calc_version', 'CALC_V1',
    'generated_at', now(),
    'team_count', (select team_count from o),
    'teams', coalesce((select jsonb_agg(to_jsonb(tr) order by tr.team) from team_rows tr), '[]'::jsonb),
    'totals', (select to_jsonb(tot) || jsonb_build_object(
                  'liputan_pct', case when tot.lokaliti > 0 then round(100.0 * tot.dilawati / tot.lokaliti)::int end,
                  'premis_unik', (select count(*) from sx)::int,
                  'lawatan_fizikal', vis.lawatan_fizikal,
                  'lawatan_semula', vis.lawatan_semula)
               from tot, vis),
    'qr', (select to_jsonb(resp) || to_jsonb(ntc) from resp, ntc),
    'tasks', (select to_jsonb(tk) from tk),
    'last_change_at', (select greatest(vis.last_visit_at, resp.last_response_at, tk.last_task_at) from vis, resp, tk)
  );
$$;

-- -----------------------------------------------------------------------------
-- RULE_V1_OP_2026 — creates or refreshes the follow-up task of a premise.
--   P1 Segera                  warning signs (sticky until a person closes the task)
--   P2 Perlu semakan gejala    symptoms (sticky), from QR or from the field visit
--   P3 Perlu pengesahan        QR response incomplete / contradictory
--   P4 Susulan belum respons   locked/refused, never visited, no response yet
--   P5 Tiada gejala dilaporkan responded without symptoms, or visited without symptoms
-- A task exists when the premise was ever Kod 2/4, has an active notice, has
-- QR responses, or symptoms/warning signs were found during a visit.
-- p_event = 'REVISIT_OK' closes the task automatically when a revisit found the
-- household (Kod 1) with no symptoms and no warning-sign history.
-- -----------------------------------------------------------------------------
create or replace function app.refresh_task(p_premise_id uuid, p_event text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_canon            uuid;
  v_prem             app.premises;
  v_op               app.operations;
  v_ids              uuid[];
  v_visit_count      int;
  v_ever_visited     boolean;
  v_ever_24          boolean;
  v_staff_warn       boolean;
  v_staff_symp       boolean;
  v_first_24_at      timestamptz;
  v_staff_flag_at    timestamptz;
  v_latest_status    text;
  v_notice           app.notices;
  r_cnt              int;
  r_warn             boolean;
  r_symp             boolean;
  r_incomplete       boolean;
  r_max_house        int;
  r_total_scr        int;
  r_last_at          timestamptz;
  r_flag_at          timestamptz;
  v_task             app.tasks;
  v_has_task         boolean;
  v_warn             boolean;
  v_symp             boolean;
  v_flag_at          timestamptz;
  v_wlist            text;
  v_slist            text;
  v_rank             int;
  v_prio             text;
  v_reason           text;
  v_anchor           timestamptz;
  v_anchor_src       text;
  v_status           text;
  v_note             text;
  v_task_id          uuid;
begin
  select coalesce(merged_into, id) into v_canon from app.premises where id = p_premise_id;
  if v_canon is null then
    return null;
  end if;
  select * into v_prem from app.premises where id = v_canon;
  select * into v_op from app.operations where id = v_prem.operation_id;
  select array_agg(id) into v_ids from app.premises where id = v_canon or merged_into = v_canon;

  select count(*)::int,
         coalesce(bool_or(status_code = '1'), false),
         coalesce(bool_or(status_code in ('2', '4')), false),
         coalesce(bool_or(cardinality(warning_signs) > 0), false),
         coalesce(bool_or(symptomatic_count > 0 or cardinality(symptoms) > 0), false),
         min(recorded_at) filter (where status_code in ('2', '4')),
         max(recorded_at) filter (where symptomatic_count > 0 or cardinality(symptoms) > 0
                                     or cardinality(warning_signs) > 0)
    into v_visit_count, v_ever_visited, v_ever_24, v_staff_warn, v_staff_symp, v_first_24_at, v_staff_flag_at
    from app.visits
   where premise_id = any (v_ids) and not voided;

  select status_code into v_latest_status
    from app.visits
   where premise_id = any (v_ids) and not voided
   order by recorded_at desc, id desc
   limit 1;

  select * into v_notice
    from app.notices
   where premise_id = any (v_ids) and status = 'ACTIVE'
   order by issued_at desc
   limit 1;

  select count(*)::int,
         coalesce(bool_or(cardinality(warning_signs) > 0), false),
         coalesce(bool_or(symptomatic_count > 0 or cardinality(symptoms) > 0), false),
         coalesce(bool_or(validation_status <> 'VALID'), false),
         coalesce(max(household_size), 0)::int,
         coalesce(sum(screened_count), 0)::int,
         max(received_at),
         max(received_at) filter (where symptomatic_count > 0 or cardinality(symptoms) > 0
                                     or cardinality(warning_signs) > 0)
    into r_cnt, r_warn, r_symp, r_incomplete, r_max_house, r_total_scr, r_last_at, r_flag_at
    from app.responses
   where premise_id = any (v_ids);

  select * into v_task from app.tasks where premise_id = v_canon;
  v_has_task := found;

  if not v_has_task
     and not (v_ever_24 or v_notice.id is not null or r_cnt > 0 or v_staff_warn or v_staff_symp) then
    return null;
  end if;

  v_warn := coalesce(v_task.has_warning_flag, false) or r_warn or v_staff_warn;
  v_symp := coalesce(v_task.has_symptom_flag, false) or r_symp or v_staff_symp;
  v_flag_at := greatest(r_flag_at, v_staff_flag_at);

  select string_agg(distinct x, ', ') into v_wlist
    from (select unnest(warning_signs) as x from app.responses where premise_id = any (v_ids)
          union all
          select unnest(warning_signs) from app.visits where premise_id = any (v_ids) and not voided) q;
  select string_agg(distinct x, ', ') into v_slist
    from (select unnest(symptoms) as x from app.responses where premise_id = any (v_ids)
          union all
          select unnest(symptoms) from app.visits where premise_id = any (v_ids) and not voided) q;

  if v_warn then
    v_rank := 1;
    v_prio := 'Segera';
    v_reason := coalesce('Tanda amaran dilaporkan (' || v_wlist || ')',
                         'Flag tanda amaran terdahulu aktif (belum ditutup petugas)')
      || case
           when v_staff_warn and r_warn then ' — dikesan petugas dan dilaporkan melalui QR.'
           when v_staff_warn then ' — dikesan petugas semasa lawatan.'
           when r_warn then ' — dilaporkan penduduk melalui QR.'
           else '.'
         end;
  elsif v_symp then
    v_rank := 2;
    v_prio := 'Perlu semakan gejala';
    v_reason := coalesce('Gejala dilaporkan (' || v_slist || ')',
                         'Flag gejala terdahulu aktif (respons negatif baharu tidak memadamnya)')
      || case
           when v_staff_symp and r_symp then ' — dikesan petugas dan dilaporkan melalui QR.'
           when v_staff_symp then ' — dikesan petugas semasa lawatan. Pastikan rujukan/sampel direkodkan.'
           when r_symp then ' — dilaporkan penduduk melalui QR.'
           else '.'
         end;
  elsif r_incomplete then
    v_rank := 3;
    v_prio := 'Perlu pengesahan';
    v_reason := 'Maklumat respons QR tidak lengkap atau bercanggah (disaring ' || r_total_scr
                || ', isi rumah ' || r_max_house || '). Perlu pengesahan petugas.';
  elsif r_cnt = 0 and not v_ever_visited then
    v_rank := 4;
    v_prio := 'Susulan belum respons';
    v_reason := case
      when v_latest_status = '4' then 'Premis Kod 4 (Enggan) semasa lawatan. Perlu semakan penyelia/PPKP.'
      when v_notice.id is not null then 'Notis QR aktif; menunggu maklum balas penduduk. Risiko belum diketahui.'
      else 'Premis berkunci (Kod 2) belum dikeluarkan notis QR. Risiko belum diketahui.'
    end;
  else
    v_rank := 5;
    v_prio := 'Tiada gejala dilaporkan';
    v_reason := case
      when r_cnt > 0 then
        'Tiada gejala dilaporkan bagi penghuni yang menghantar maklum balas ('
        || case
             when r_max_house > 0 and r_total_scr < r_max_house
               then r_total_scr || '/' || r_max_house || ' penghuni disaring; baki belum disaring'
             else r_total_scr || ' penghuni disaring'
           end || ').'
      else 'Premis telah dilawati dan disaring oleh petugas; tiada gejala dilaporkan.'
    end;
  end if;

  if v_notice.id is not null and v_notice.delivered_at is not null then
    v_anchor := v_notice.delivered_at;
    v_anchor_src := 'DELIVERED_AT';
  elsif v_notice.id is not null and not v_notice.is_stock_card then
    v_anchor := v_notice.issued_at;
    v_anchor_src := 'ISSUED_AT';
  elsif v_first_24_at is not null then
    v_anchor := v_first_24_at;
    v_anchor_src := 'VISIT_TIMESTAMP';
  end if;

  if not v_has_task then
    v_status := case when r_cnt > 0 or v_staff_warn or v_staff_symp then 'Perlu Disemak' else 'Baharu' end;
  else
    v_status := v_task.task_status;
    if r_last_at is not null
       and r_last_at > coalesce(v_task.last_response_at, '-infinity'::timestamptz)
       and v_status = 'Baharu' then
      v_status := 'Perlu Disemak';
    end if;
    if v_flag_at is not null
       and v_flag_at > coalesce(v_task.last_flag_evidence_at, '-infinity'::timestamptz)
       and v_status in ('Selesai', 'Dibatalkan') then
      v_status := 'Perlu Disemak';
      v_note := 'Dibuka semula secara automatik: laporan gejala/tanda amaran baharu diterima.';
    end if;
  end if;

  if p_event = 'REVISIT_OK' and not v_warn and not v_symp and v_status not in ('Selesai', 'Dibatalkan') then
    v_status := 'Selesai';
    v_note := 'Auto: lawatan semula berjaya (Kod 1) dan tiada gejala dilaporkan.';
  end if;

  insert into app.tasks as t (
    operation_id, premise_id, notice_id, team, rule_priority, rule_rank, priority_reason,
    has_warning_flag, has_symptom_flag, has_incomplete, response_count, last_response_at,
    last_flag_evidence_at, anchor_time, anchor_source, task_status, assigned_to,
    last_action_note, last_action_by_name, last_action_at)
  values (
    v_op.id, v_canon, v_notice.id, v_prem.team, v_prio, v_rank, v_reason,
    v_warn, v_symp, r_incomplete, r_cnt, r_last_at,
    v_flag_at, v_anchor, v_anchor_src, v_status, 'Pasukan ' || v_prem.team,
    v_note, case when v_note is not null then 'SISTEM' end, case when v_note is not null then now() end)
  on conflict (premise_id) do update set
    notice_id             = excluded.notice_id,
    team                  = excluded.team,
    rule_priority         = excluded.rule_priority,
    rule_rank             = excluded.rule_rank,
    priority_reason       = excluded.priority_reason,
    has_warning_flag      = excluded.has_warning_flag,
    has_symptom_flag      = excluded.has_symptom_flag,
    has_incomplete        = excluded.has_incomplete,
    response_count        = excluded.response_count,
    last_response_at      = excluded.last_response_at,
    last_flag_evidence_at = excluded.last_flag_evidence_at,
    anchor_time           = excluded.anchor_time,
    anchor_source         = excluded.anchor_source,
    task_status           = excluded.task_status,
    last_action_note      = coalesce(excluded.last_action_note, t.last_action_note),
    last_action_by_name   = case when excluded.last_action_note is not null then 'SISTEM' else t.last_action_by_name end,
    last_action_at        = case when excluded.last_action_note is not null then now() else t.last_action_at end,
    revision              = t.revision + 1,
    updated_at            = now()
  returning id into v_task_id;

  return v_task_id;
end;
$$;

-- Message shown to the resident after a QR submission
create or replace function app.resident_status_label(p_symptomatic int, p_warning boolean)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_warning then 'Tanda amaran direkodkan. Sila dapatkan rawatan segera di fasiliti kesihatan berhampiran — jangan tunggu lawatan petugas.'
    when coalesce(p_symptomatic, 0) > 0 then 'Gejala direkodkan. Petugas kesihatan akan menyemak dan menghubungi atau melawat premis anda.'
    else 'Tiada gejala dilaporkan. Terima kasih atas kerjasama anda.'
  end;
$$;

-- Standard result of save_visit (also used for idempotent replays)
create or replace function app.visit_result(p_visit_id uuid, p_replay boolean, p_warnings text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'ok', true,
    'replay', p_replay,
    'visit_id', v.id,
    'visit_type', v.visit_type,
    'status_code', v.status_code,
    'recorded_at', v.recorded_at,
    'premise_id', cp.id,
    'premise_code', cp.code,
    'needs_review', cp.needs_review,
    'review_note', cp.review_note,
    'notice_id', v.notice_id,
    'warnings', to_jsonb(coalesce(p_warnings, '{}'::text[]))
  )
  from app.visits v
  join app.premises p on p.id = v.premise_id
  join app.premises cp on cp.id = coalesce(p.merged_into, p.id)
  where v.id = p_visit_id;
$$;

-- Standard notice payload (token only when p_with_token)
create or replace function app.notice_payload(p_notice_id uuid, p_with_token boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', n.id,
    'code', n.code,
    'operation_id', n.operation_id,
    'premise_id', n.premise_id,
    'premise_code', p.code,
    'address', coalesce(n.short_address, p.address),
    'team', n.team,
    'is_stock_card', n.is_stock_card,
    'status', case when n.status = 'ACTIVE' and n.expires_at <= now() then 'EXPIRED' else n.status end,
    'issued_at', n.issued_at,
    'delivered_at', n.delivered_at,
    'delivered_by_name', n.delivered_by_name,
    'expires_at', n.expires_at,
    'locality', o.locality,
    'official_phone', o.official_phone,
    'token', case when p_with_token then t.token end
  )
  from app.notices n
  join app.operations o on o.id = n.operation_id
  left join app.premises p on p.id = n.premise_id
  left join app.notice_tokens t on t.notice_id = n.id
  where n.id = p_notice_id;
$$;
