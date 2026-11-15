-- =============================================================================
-- NADIMu 2026 — e-ACD Denggi, PKD Muallim
-- Migration 1/3: core schema, row level security, helper functions
--
-- Design (see docs/ARCHITECTURE.md):
--   * All data lives in the private schema `app`, which the Data API does NOT
--     expose. Nothing in `app` is reachable through /rest/v1/<table>.
--   * The only API is a set of functions in `public` (RPC, migration 3/3).
--     Writes are SECURITY DEFINER and check the caller's staff role explicitly;
--     reads are SECURITY INVOKER so Row Level Security applies to them.
--   * Signed-in staff get SELECT (filtered by RLS) on selected `app` tables so
--     Supabase Realtime can stream changes to the dashboard.
--   * Personal data (names, phone numbers, free-text notes) is kept in separate
--     tables with stricter policies than the operational data.
-- =============================================================================

-- New functions in `public` must never be callable by default.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated;
alter default privileges in schema app revoke execute on functions from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Reference data
-- -----------------------------------------------------------------------------
create table app.ref_symptoms (
  code        text primary key,
  label       text not null,
  is_warning  boolean not null default false,
  sort_order  int not null default 0
);

insert into app.ref_symptoms (code, label, is_warning, sort_order) values
  ('Demam panas mengejut',                  'Demam panas mengejut',                                        false, 1),
  ('Sakit kepala teruk',                    'Sakit kepala teruk',                                          false, 2),
  ('Sakit di belakang mata',                'Sakit di belakang mata',                                      false, 3),
  ('Sakit sendi/tulang/otot',               'Sakit sendi / tulang / otot',                                 false, 4),
  ('Ruam bintik merah',                     'Ruam bintik merah',                                           false, 5),
  ('Loya/muntah',                           'Loya / kurang selera makan',                                  false, 6),
  ('Sakit perut teruk',                     'Sakit perut teruk atau pedih ulu hati berterusan',            true, 11),
  ('Pendarahan gusi/hidung',                'Pendarahan gusi, hidung, muntah darah atau najis hitam',      true, 12),
  ('Muntah berterusan / tidak boleh minum', 'Muntah berterusan (3 kali atau lebih) / tidak boleh minum',   true, 13),
  ('Lesu melampau / sukar dikejutkan',      'Badan terlalu lemah, lesu melampau, gelisah atau pening',     true, 14);

-- -----------------------------------------------------------------------------
-- Staff accounts (one row per Supabase Auth user who may use the staff app)
-- -----------------------------------------------------------------------------
create table app.staff_profiles (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text not null check (length(btrim(full_name)) between 2 and 120),
  role        text not null default 'petugas' check (role in ('admin', 'penyelia', 'petugas')),
  facility    text check (length(facility) <= 80),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- Operations (one ACD operation per locality/date)
-- -----------------------------------------------------------------------------
create table app.operations (
  id                   uuid primary key default gen_random_uuid(),
  code                 text not null unique check (code ~ '^[A-Z0-9][A-Z0-9-]{2,39}$'),
  locality             text not null check (length(btrim(locality)) between 2 and 120),
  op_date              date,
  assembly_time        text check (length(assembly_time) <= 40),
  start_time           text check (length(start_time) <= 40),
  end_time             text check (length(end_time) <= 40),
  assembly_point       text check (length(assembly_point) <= 160),
  assembly_lat         double precision check (assembly_lat between -90 and 90),
  assembly_lng         double precision check (assembly_lng between -180 and 180),
  coordinator_name     text check (length(coordinator_name) <= 120),
  official_phone       text check (length(official_phone) <= 80),
  recipient_type       text check (length(recipient_type) <= 120),
  recipient_name       text check (length(recipient_name) <= 160),
  access_notes         text check (length(access_notes) <= 400),
  referral_facilities  text not null default 'Jabatan Kecemasan Hospital Slim River atau Klinik Kesihatan Tanjong Malim'
                       check (length(referral_facilities) <= 300),
  team_count           int not null default 6 check (team_count between 1 and 20),
  required_staff       int not null default 16 check (required_staff between 0 and 500),
  unresponded_hours    int not null default 24 check (unresponded_hours between 1 and 240),
  token_ttl_hours      int not null default 72 check (token_ttl_hours between 1 and 720),
  status               text not null default 'AKTIF' check (status in ('DRAF', 'AKTIF', 'SELESAI', 'DISAHKAN')),
  is_demo              boolean not null default false,
  premise_seq          int not null default 0,
  verified_name        text,
  verified_role        text,
  verified_date        text,
  verified_by          uuid,
  verified_at          timestamptz,
  revision             int not null default 1,
  created_by           uuid,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  check ((assembly_lat is null) = (assembly_lng is null))
);

-- Roster (Pencalonan Petugas) per operation
create table app.operation_staff (
  id            uuid primary key default gen_random_uuid(),
  operation_id  uuid not null references app.operations(id) on delete cascade,
  user_id       uuid references app.staff_profiles(user_id) on delete set null,
  full_name     text not null check (length(btrim(full_name)) between 2 and 120),
  position      text check (length(position) <= 80),
  facility      text check (length(facility) <= 80),
  team          int not null default 1 check (team between 1 and 20),
  confirmation  text not null default 'Disahkan' check (confirmation in ('Disahkan', 'Belum Disahkan')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index operation_staff_op_idx on app.operation_staff (operation_id);
create unique index operation_staff_user_once on app.operation_staff (operation_id, user_id) where user_id is not null;

-- -----------------------------------------------------------------------------
-- Premise registry (one row per physical premise in an operation)
-- -----------------------------------------------------------------------------
create table app.premises (
  id                    uuid primary key default gen_random_uuid(),
  operation_id          uuid not null references app.operations(id) on delete cascade,
  code                  text not null,
  team                  int not null check (team between 1 and 20),
  address               text not null check (length(btrim(address)) between 1 and 200),
  address_norm          text not null,
  latitude              double precision check (latitude between -90 and 90),
  longitude             double precision check (longitude between -180 and 180),
  accuracy_m            numeric check (accuracy_m >= 0),
  location_source       text check (location_source in ('Peranti', 'Input manual', 'Pin peta')),
  location_captured_at  timestamptz,
  location_captured_by  uuid,
  merged_into           uuid references app.premises(id),
  needs_review          boolean not null default false,
  review_note           text,
  legacy_record_id      text,
  revision              int not null default 1,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (operation_id, code),
  check (merged_into is null or merged_into <> id),
  check ((latitude is null) = (longitude is null))
);
create index premises_op_norm_idx on app.premises (operation_id, address_norm);
create index premises_merged_idx on app.premises (merged_into);

-- -----------------------------------------------------------------------------
-- Visits (Lampiran 1) — append-only; corrections are made by voiding.
-- -----------------------------------------------------------------------------
create table app.visits (
  id                    uuid primary key,          -- generated by the device: idempotency key
  operation_id          uuid not null references app.operations(id) on delete cascade,
  premise_id            uuid not null references app.premises(id) on delete cascade,
  team                  int not null check (team between 1 and 20),
  status_code           text not null check (status_code in ('1', '2', '3', '4', '6')),
  visit_type            text not null check (visit_type in ('INITIAL', 'REVISIT')),
  occupants_screened    int not null default 0 check (occupants_screened between 0 and 60),
  symptomatic_count     int not null default 0 check (symptomatic_count between 0 and 60),
  referred_count        int not null default 0 check (referred_count between 0 and 60),
  sample_count          int not null default 0 check (sample_count between 0 and 60),
  symptoms              text[] not null default '{}',
  warning_signs         text[] not null default '{}',
  breeding              boolean not null default false,
  abate                 boolean not null default false,
  pamphlet              boolean not null default false,
  field_action          text check (length(field_action) <= 120),
  notice_id             uuid,
  latitude              double precision check (latitude between -90 and 90),
  longitude             double precision check (longitude between -180 and 180),
  accuracy_m            numeric check (accuracy_m >= 0),
  location_source       text,
  location_captured_at  timestamptz,
  client_recorded_at    timestamptz,
  recorded_by           uuid,
  recorded_by_name      text,
  recorded_at           timestamptz not null default clock_timestamp(),
  voided                boolean not null default false,
  void_reason           text,
  voided_by             uuid,
  voided_at             timestamptz,
  legacy_record_id      text,
  legacy_bil            int,
  check (referred_count <= symptomatic_count),
  check (sample_count <= symptomatic_count),
  check ((latitude is null) = (longitude is null))
);
create index visits_op_time_idx on app.visits (operation_id, recorded_at);
create index visits_premise_idx on app.visits (premise_id);

-- Personal data captured during a visit
create table app.visit_contacts (
  visit_id      uuid primary key references app.visits(id) on delete cascade,
  head_name     text check (length(head_name) <= 120),
  head_phone    text check (length(head_phone) <= 40),
  patient_note  text check (length(patient_note) <= 300),
  recorded_by   uuid
);

-- -----------------------------------------------------------------------------
-- QR notices (Notis Susulan) and their secret tokens
-- -----------------------------------------------------------------------------
create table app.notices (
  id                 uuid primary key default gen_random_uuid(),
  code               text not null unique,
  operation_id       uuid not null references app.operations(id) on delete cascade,
  premise_id         uuid references app.premises(id) on delete set null,
  team               int check (team between 1 and 20),
  short_address      text,
  is_stock_card      boolean not null default false,
  status             text not null check (status in ('UNASSIGNED', 'ACTIVE', 'REVOKED')),
  token_preview      text,
  issued_at          timestamptz not null default clock_timestamp(),
  issued_by          uuid,
  issued_by_name     text,
  delivered_at       timestamptz,
  delivered_by       uuid,
  delivered_by_name  text,
  expires_at         timestamptz not null,
  revoked_at         timestamptz,
  revoked_by         uuid,
  revoke_reason      text,
  updated_at         timestamptz not null default now(),
  check (status <> 'ACTIVE' or premise_id is not null)
);
create index notices_op_idx on app.notices (operation_id);
create index notices_premise_idx on app.notices (premise_id);

alter table app.visits
  add constraint visits_notice_fk foreign key (notice_id) references app.notices(id) on delete set null;

-- Tokens are readable only through SECURITY DEFINER functions (no RLS policy).
create table app.notice_tokens (
  notice_id  uuid primary key references app.notices(id) on delete cascade,
  token      text not null unique
);

-- -----------------------------------------------------------------------------
-- Resident self-reports from the QR portal
-- -----------------------------------------------------------------------------
create table app.responses (
  id                   uuid primary key,          -- request_id generated by the resident's browser
  notice_id            uuid not null references app.notices(id) on delete cascade,
  operation_id         uuid not null references app.operations(id) on delete cascade,
  premise_id           uuid not null references app.premises(id) on delete cascade,
  submitted_at_client  timestamptz,
  received_at          timestamptz not null default clock_timestamp(),
  confirmed_premise    boolean not null,
  household_size       int check (household_size between 0 and 60),
  screened_count       int check (screened_count between 0 and 60),
  symptomatic_count    int not null default 0 check (symptomatic_count between 0 and 60),
  symptoms             text[] not null default '{}',
  warning_signs        text[] not null default '{}',
  requested_slot       text check (length(requested_slot) <= 80),
  validation_status    text not null check (validation_status in ('VALID', 'INCOMPLETE'))
);
create index responses_premise_idx on app.responses (premise_id);
create index responses_notice_time_idx on app.responses (notice_id, received_at);

create table app.response_contacts (
  response_id    uuid primary key references app.responses(id) on delete cascade,
  contact_phone  text check (length(contact_phone) <= 40),
  resident_note  text check (length(resident_note) <= 300)
);

-- -----------------------------------------------------------------------------
-- Follow-up tasks (Senarai Susulan) — one per premise, maintained by the engine
-- -----------------------------------------------------------------------------
create table app.tasks (
  id                     uuid primary key default gen_random_uuid(),
  operation_id           uuid not null references app.operations(id) on delete cascade,
  premise_id             uuid not null unique references app.premises(id) on delete cascade,
  notice_id              uuid references app.notices(id) on delete set null,
  team                   int,
  rule_priority          text not null,
  rule_rank              int not null,
  priority_reason        text not null,
  rule_version           text not null default 'RULE_V1_OP_2026',
  has_warning_flag       boolean not null default false,
  has_symptom_flag       boolean not null default false,
  has_incomplete         boolean not null default false,
  response_count         int not null default 0,
  last_response_at       timestamptz,
  last_flag_evidence_at  timestamptz,
  anchor_time            timestamptz,
  anchor_source          text,
  task_status            text not null default 'Baharu' check (task_status in
                           ('Baharu', 'Perlu Disemak', 'Ditugaskan', 'Dihubungi', 'Lawatan Dijadualkan', 'Selesai', 'Dibatalkan')),
  assigned_to            text,
  override_priority      text check (override_priority in
                           ('Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan')),
  override_reason        text,
  override_by            uuid,
  override_by_name       text,
  override_at            timestamptz,
  last_action_note       text,
  last_action_by_name    text,
  last_action_at         timestamptz,
  revision               int not null default 1,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index tasks_op_idx on app.tasks (operation_id);

-- Urgent alerts pushed to every open dashboard (Realtime)
create table app.alerts (
  id                    uuid primary key default gen_random_uuid(),
  operation_id          uuid not null references app.operations(id) on delete cascade,
  premise_id            uuid references app.premises(id) on delete cascade,
  kind                  text not null check (kind in ('P1_QR', 'P1_PETUGAS')),
  message               text not null,
  created_at            timestamptz not null default clock_timestamp(),
  acknowledged_by       uuid,
  acknowledged_by_name  text,
  acknowledged_at       timestamptz
);
create index alerts_op_time_idx on app.alerts (operation_id, created_at);

-- Frozen report snapshots (Bahagian D verification, pilot official figures)
create table app.report_snapshots (
  id               uuid primary key default gen_random_uuid(),
  operation_id     uuid not null references app.operations(id) on delete cascade,
  kind             text not null check (kind in ('VERIFIED', 'PILOT_OFFICIAL')),
  calc_version     text not null,
  data             jsonb not null,
  note             text,
  created_by       uuid,
  created_by_name  text,
  created_at       timestamptz not null default now()
);
create index report_snapshots_op_idx on app.report_snapshots (operation_id, created_at);

-- Audit trail written by the API functions (never edited by users)
create table app.audit_log (
  id            bigint generated always as identity primary key,
  at            timestamptz not null default clock_timestamp(),
  actor         uuid,
  actor_name    text,
  action        text not null,
  entity        text,
  entity_id     text,
  operation_id  uuid,
  details       jsonb not null default '{}'::jsonb
);
create index audit_log_op_time_idx on app.audit_log (operation_id, at);

-- -----------------------------------------------------------------------------
-- Helper functions
-- -----------------------------------------------------------------------------

-- Raise an API error: message = stable code, hint = message for the user (Malay).
create or replace function app.err(p_code text, p_msg text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = p_code, hint = p_msg;
end;
$$;

create or replace function app.is_active_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.staff_profiles
    where user_id = (select auth.uid()) and active
  );
$$;

create or replace function app.has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.staff_profiles
    where user_id = (select auth.uid()) and active and role = any (p_roles)
  );
$$;

-- Team of the current user in an operation's roster (null when not on the roster)
create or replace function app.user_team(p_operation_id uuid)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select os.team
  from app.operation_staff os
  where os.operation_id = p_operation_id and os.user_id = (select auth.uid())
  limit 1;
$$;

-- Returns the caller's active profile or raises NOT_AUTHORIZED.
create or replace function app.require_staff(p_roles text[] default array['admin', 'penyelia', 'petugas'])
returns app.staff_profiles
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v app.staff_profiles;
begin
  select * into v
  from app.staff_profiles
  where user_id = (select auth.uid()) and active and role = any (p_roles);
  if not found then
    perform app.err('NOT_AUTHORIZED',
      'Akses ditolak: akaun petugas aktif dengan peranan yang sesuai diperlukan.');
  end if;
  return v;
end;
$$;

create or replace function app.audit(
  p_actor uuid, p_actor_name text, p_action text, p_entity text,
  p_entity_id text, p_operation_id uuid, p_details jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into app.audit_log (actor, actor_name, action, entity, entity_id, operation_id, details)
  values (p_actor, coalesce(p_actor_name, 'SISTEM'), p_action, p_entity, p_entity_id,
          p_operation_id, coalesce(p_details, '{}'::jsonb));
$$;

-- Loads an operation that may still be edited, or raises an error.
create or replace function app.get_writable_operation(p_operation_id uuid)
returns app.operations
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  o app.operations;
begin
  select * into o from app.operations where id = p_operation_id;
  if not found then
    perform app.err('OPERATION_NOT_FOUND', 'Operasi tidak ditemui.');
  end if;
  if o.status = 'DISAHKAN' then
    perform app.err('OPERATION_LOCKED',
      'Operasi ini telah disahkan (Bahagian D) dan dikunci. Minta pentadbir membuka semula jika perlu pindaan.');
  end if;
  return o;
end;
$$;

-- JSON input helpers with friendly validation errors ---------------------------
create or replace function app.j_text(p jsonb, k text, maxlen int default 200)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v text := nullif(btrim(p ->> k), '');
begin
  if v is not null and length(v) > maxlen then
    perform app.err('INVALID_' || upper(k), 'Medan ' || k || ' terlalu panjang (maksimum ' || maxlen || ' aksara).');
  end if;
  return v;
end;
$$;

create or replace function app.j_int(p jsonb, k text, lo int, hi int, required boolean default false, dflt int default null)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v text := nullif(btrim(p ->> k), '');
  n int;
begin
  if v is null then
    if required then
      perform app.err('INVALID_' || upper(k), 'Medan ' || k || ' diperlukan.');
    end if;
    return dflt;
  end if;
  begin
    n := v::int;
  exception when others then
    perform app.err('INVALID_' || upper(k), 'Nilai ' || k || ' mesti nombor bulat.');
  end;
  if n < lo or n > hi then
    perform app.err('INVALID_' || upper(k), 'Nilai ' || k || ' mesti antara ' || lo || ' dan ' || hi || '.');
  end if;
  return n;
end;
$$;

create or replace function app.j_num(p jsonb, k text, lo numeric, hi numeric)
returns numeric
language plpgsql
set search_path = ''
as $$
declare
  v text := nullif(btrim(p ->> k), '');
  n numeric;
begin
  if v is null then
    return null;
  end if;
  begin
    n := v::numeric;
  exception when others then
    perform app.err('INVALID_' || upper(k), 'Nilai ' || k || ' mesti nombor.');
  end;
  if n < lo or n > hi then
    perform app.err('INVALID_' || upper(k), 'Nilai ' || k || ' di luar julat yang sah.');
  end if;
  return n;
end;
$$;

create or replace function app.j_uuid(p jsonb, k text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v text := nullif(btrim(p ->> k), '');
begin
  if v is null then
    return null;
  end if;
  begin
    return v::uuid;
  exception when others then
    perform app.err('INVALID_' || upper(k), 'Nilai ' || k || ' bukan ID yang sah.');
  end;
end;
$$;

create or replace function app.j_bool(p jsonb, k text, dflt boolean default false)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v text := nullif(btrim(p ->> k), '');
begin
  if v is null then
    return dflt;
  end if;
  begin
    return v::boolean;
  exception when others then
    perform app.err('INVALID_' || upper(k), 'Nilai ' || k || ' mesti benar/palsu.');
  end;
end;
$$;

-- Keeps a phone number only if it looks like one (8-15 digits).
create or replace function app.clean_phone(p_raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_raw is null then null
    when length(regexp_replace(p_raw, '[^0-9]', '', 'g')) between 8 and 15
      then left(regexp_replace(btrim(p_raw), '[^0-9+ -]', '', 'g'), 40)
    else null
  end;
$$;

-- Random URL-safe token (144 bits) and short human codes
create or replace function app.gen_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
$$;

create or replace function app.gen_code(p_prefix text)
returns text
language sql
volatile
set search_path = ''
as $$
  select p_prefix || '-' || to_char(now() at time zone 'Asia/Kuala_Lumpur', 'YYMMDD') || '-'
         || upper(substr(md5(gen_random_uuid()::text), 1, 6));
$$;

-- Normalised address used to detect probable duplicate premises.
-- "No 6 L" and "No 6L kg ketoyong" both become "6l".
create or replace function app.normalize_address(p_address text, p_locality text default null)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  s text := lower(coalesce(p_address, ''));
  w text;
  out_text text;
begin
  s := regexp_replace(s, '[^a-z0-9]+', ' ', 'g');
  s := regexp_replace(s,
    '\m(kampung|kampong|kg|jalan|jln|lorong|lrg|taman|tmn|no|nombor|num|lot|rumah|blok|blk|persiaran|psn|lebuh)\M',
    ' ', 'g');
  if p_locality is not null then
    foreach w in array regexp_split_to_array(lower(regexp_replace(p_locality, '[^A-Za-z0-9]+', ' ', 'g')), ' ')
    loop
      if length(w) >= 3 then
        s := regexp_replace(s, '\m' || w || '\M', ' ', 'g');
      end if;
    end loop;
  end if;
  out_text := regexp_replace(s, '\s+', '', 'g');
  if out_text = '' then
    out_text := regexp_replace(lower(coalesce(p_address, '')), '[^a-z0-9]', '', 'g');
  end if;
  return out_text;
end;
$$;

-- Next human premise code for an operation, e.g. PRM-KT-001.
-- The UPDATE row-locks the operation, which serialises premise creation per operation.
create or replace function app.next_premise_code(p_operation_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_seq int;
  v_code text;
  v_slug text;
begin
  update app.operations
     set premise_seq = premise_seq + 1
   where id = p_operation_id
  returning premise_seq, code into v_seq, v_code;
  v_slug := case
    when v_code ~ '^OP-[A-Z0-9]+-' then split_part(v_code, '-', 2)
    else left(regexp_replace(v_code, '[^A-Z0-9]', '', 'g'), 6)
  end;
  return 'PRM-' || v_slug || '-' || lpad(v_seq::text, 3, '0');
end;
$$;

-- -----------------------------------------------------------------------------
-- Row level security
-- -----------------------------------------------------------------------------
alter table app.ref_symptoms       enable row level security;
alter table app.staff_profiles     enable row level security;
alter table app.operations         enable row level security;
alter table app.operation_staff    enable row level security;
alter table app.premises           enable row level security;
alter table app.visits             enable row level security;
alter table app.visit_contacts     enable row level security;
alter table app.notices            enable row level security;
alter table app.notice_tokens      enable row level security;
alter table app.responses          enable row level security;
alter table app.response_contacts  enable row level security;
alter table app.tasks              enable row level security;
alter table app.alerts             enable row level security;
alter table app.report_snapshots   enable row level security;
alter table app.audit_log          enable row level security;

-- Only SELECT policies exist: every write goes through the API functions.
create policy staff_read on app.ref_symptoms     for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.operations       for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.operation_staff  for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.premises         for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.visits           for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.notices          for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.responses        for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.tasks            for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.alerts           for select to authenticated using ((select app.is_active_staff()));
create policy staff_read on app.report_snapshots for select to authenticated using ((select app.is_active_staff()));

create policy self_or_supervisor_read on app.staff_profiles for select to authenticated
  using (user_id = (select auth.uid()) or (select app.has_role(array['admin', 'penyelia'])));

-- Personal data: supervisors, the recorder, or staff rostered to the same team.
create policy contact_read on app.visit_contacts for select to authenticated
  using (
    (select app.has_role(array['admin', 'penyelia']))
    or (recorded_by = (select auth.uid()) and (select app.is_active_staff()))
    or exists (
      select 1 from app.visits v
      where v.id = visit_contacts.visit_id
        and v.team = app.user_team(v.operation_id)
        and (select app.is_active_staff())
    )
  );

create policy contact_read on app.response_contacts for select to authenticated
  using (
    (select app.has_role(array['admin', 'penyelia']))
    or exists (
      select 1 from app.responses r
      join app.premises p on p.id = r.premise_id
      where r.id = response_contacts.response_id
        and p.team = app.user_team(r.operation_id)
        and (select app.is_active_staff())
    )
  );

create policy supervisor_read on app.audit_log for select to authenticated
  using ((select app.has_role(array['admin', 'penyelia'])));

-- app.notice_tokens: RLS enabled and no policy -> no direct access at all.

-- Table privileges: read-only for signed-in users (rows filtered by RLS above),
-- nothing for anonymous users.
revoke all on all tables in schema app from public, anon, authenticated;
grant select on
  app.ref_symptoms, app.staff_profiles, app.operations, app.operation_staff, app.premises,
  app.visits, app.visit_contacts, app.notices, app.responses, app.response_contacts,
  app.tasks, app.alerts, app.report_snapshots, app.audit_log
to authenticated;
