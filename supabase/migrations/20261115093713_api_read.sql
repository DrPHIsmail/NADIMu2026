-- =============================================================================
-- NADIMu 2026 — Migration 3/4: public API part 1 — reference data, staff
-- administration, operations and read functions (SECURITY INVOKER, RLS applies).
-- Grants for every API function are in migration 4/4.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Reference data and profile
-- -----------------------------------------------------------------------------
create or replace function public.get_reference()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'symptoms', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label) order by sort_order), '[]'::jsonb)
                 from app.ref_symptoms where not is_warning),
    'warning_signs', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label) order by sort_order), '[]'::jsonb)
                      from app.ref_symptoms where is_warning),
    'visit_status', jsonb_build_array(
      jsonb_build_object('code', '1', 'label', 'Dilawati'),
      jsonb_build_object('code', '2', 'label', 'Berkunci'),
      jsonb_build_object('code', '3', 'label', 'Kosong'),
      jsonb_build_object('code', '4', 'label', 'Enggan'),
      jsonb_build_object('code', '6', 'label', 'Tanah/Lot Kosong')),
    'field_actions', jsonb_build_array(
      'Pendidikan Kesihatan', 'Pendidikan Kesihatan & Abate', 'Rujuk Klinik Kesihatan',
      'Ambil Sampel & Rujuk Klinik', 'Notis / Kad Lawatan Ditinggalkan', 'Tiada Tindakan (Kosong/Lot Kosong)'),
    'task_statuses', jsonb_build_array(
      'Baharu', 'Perlu Disemak', 'Ditugaskan', 'Dihubungi', 'Lawatan Dijadualkan', 'Selesai', 'Dibatalkan'),
    'priorities', jsonb_build_array(
      'Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan'),
    'rule_version', 'RULE_V1_OP_2026',
    'calc_version', 'CALC_V1'
  );
$$;

create or replace function public.my_profile()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', sp.user_id, 'email', sp.email, 'full_name', sp.full_name,
    'role', sp.role, 'facility', sp.facility, 'active', sp.active)
  from app.staff_profiles sp
  where sp.user_id = (select auth.uid());
$$;

-- -----------------------------------------------------------------------------
-- Staff administration
-- -----------------------------------------------------------------------------
create or replace function public.admin_list_staff()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_staff(array['admin']);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', sp.user_id, 'email', coalesce(u.email, sp.email), 'full_name', sp.full_name,
      'role', sp.role, 'facility', sp.facility, 'active', sp.active, 'created_at', sp.created_at)
      order by sp.active desc, sp.role, sp.full_name)
    from app.staff_profiles sp
    left join auth.users u on u.id = sp.user_id), '[]'::jsonb);
end;
$$;

create or replace function public.admin_upsert_staff(
  p_email text, p_full_name text, p_role text, p_facility text default null, p_active boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  app.staff_profiles;
  v_uid    uuid;
  v_email  text;
  v_row    app.staff_profiles;
begin
  v_actor := app.require_staff(array['admin']);
  select id, email into v_uid, v_email from auth.users where lower(email) = lower(btrim(p_email));
  if v_uid is null then
    perform app.err('AUTH_USER_NOT_FOUND',
      'Akaun log masuk dengan e-mel ini belum wujud. Cipta pengguna di Supabase (Authentication → Users → Add user) dahulu.');
  end if;
  if p_role not in ('admin', 'penyelia', 'petugas') then
    perform app.err('INVALID_ROLE', 'Peranan mesti admin, penyelia atau petugas.');
  end if;
  if length(btrim(coalesce(p_full_name, ''))) < 2 then
    perform app.err('INVALID_FULL_NAME', 'Nama penuh petugas diperlukan.');
  end if;
  if exists (select 1 from app.staff_profiles where user_id = v_uid and role = 'admin' and active)
     and (p_role <> 'admin' or not coalesce(p_active, true))
     and not exists (select 1 from app.staff_profiles where role = 'admin' and active and user_id <> v_uid) then
    perform app.err('LAST_ADMIN', 'Tidak boleh membuang pentadbir aktif yang terakhir.');
  end if;

  insert into app.staff_profiles (user_id, email, full_name, role, facility, active)
  values (v_uid, v_email, btrim(p_full_name), p_role, nullif(btrim(p_facility), ''), coalesce(p_active, true))
  on conflict (user_id) do update set
    email = excluded.email, full_name = excluded.full_name, role = excluded.role,
    facility = excluded.facility, active = excluded.active, updated_at = now()
  returning * into v_row;

  perform app.audit(v_actor.user_id, v_actor.full_name, 'UPSERT_STAFF', 'staff_profile', v_uid::text, null,
                    jsonb_build_object('email', v_email, 'role', p_role, 'active', coalesce(p_active, true)));
  return to_jsonb(v_row);
end;
$$;

-- First administrator. Not exposed to the API: run once from the SQL editor:
--   select app.bootstrap_first_admin('email@moh.gov.my', 'Nama Penuh');
create or replace function app.bootstrap_first_admin(p_email text, p_full_name text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
  v_email text;
begin
  if exists (select 1 from app.staff_profiles where role = 'admin' and active) then
    raise exception 'An active admin already exists; use admin_upsert_staff from the app.';
  end if;
  select id, email into v_uid, v_email from auth.users where lower(email) = lower(btrim(p_email));
  if v_uid is null then
    raise exception 'No auth user with email %. Create it first in Authentication → Users.', p_email;
  end if;
  insert into app.staff_profiles (user_id, email, full_name, role, active)
  values (v_uid, v_email, coalesce(nullif(btrim(p_full_name), ''), v_email), 'admin', true)
  on conflict (user_id) do update set role = 'admin', active = true, updated_at = now();
  perform app.audit(null, 'BOOTSTRAP', 'BOOTSTRAP_FIRST_ADMIN', 'staff_profile', v_uid::text, null,
                    jsonb_build_object('email', v_email));
  return 'Admin created for ' || v_email;
end;
$$;

-- -----------------------------------------------------------------------------
-- Operations
-- -----------------------------------------------------------------------------
create or replace function public.list_operations()
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', o.id, 'code', o.code, 'locality', o.locality, 'op_date', o.op_date,
      'status', o.status, 'is_demo', o.is_demo, 'team_count', o.team_count, 'created_at', o.created_at)
      order by o.is_demo, coalesce(o.op_date, o.created_at::date) desc, o.created_at desc)
    from app.operations o), '[]'::jsonb);
end;
$$;

create or replace function public.save_operation(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor     app.staff_profiles;
  v_id        uuid;
  v_op        app.operations;
  v_code      text;
  v_slug      text;
  v_loc       text;
  v_date      date;
  v_teams     int;
  v_max_team  int;
  v_lat       numeric;
  v_lng       numeric;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  v_id := app.j_uuid(p, 'id');
  v_loc := app.j_text(p, 'locality', 120);
  if v_loc is null then
    perform app.err('LOCALITY_REQUIRED', 'Nama lokaliti wajib diisi.');
  end if;
  begin
    v_date := nullif(btrim(p ->> 'op_date'), '')::date;
  exception when others then
    perform app.err('INVALID_OP_DATE', 'Tarikh operasi tidak sah (format YYYY-MM-DD).');
  end;
  v_teams := app.j_int(p, 'team_count', 1, 20, false, 6);
  v_lat := app.j_num(p, 'assembly_lat', -90, 90);
  v_lng := app.j_num(p, 'assembly_lng', -180, 180);
  if (v_lat is null) <> (v_lng is null) then
    perform app.err('INVALID_ASSEMBLY_COORDS', 'Latitud dan longitud titik berkumpul mesti diisi bersama.');
  end if;

  if v_id is null then
    v_code := upper(coalesce(app.j_text(p, 'code', 40), ''));
    if v_code = '' then
      v_slug := upper(left(regexp_replace(regexp_replace(lower(v_loc),
        '\m(kampung|kampong|kg|taman|tmn|jalan|jln|lorong|bandar|felda|desa|pangsapuri|flat|blok|batu)\M', '', 'g'),
        '[^a-z0-9]', '', 'g'), 4));
      if v_slug = '' then
        v_slug := 'LOK';
      end if;
      v_code := 'OP-' || v_slug || '-' || to_char(coalesce(v_date, (now() at time zone 'Asia/Kuala_Lumpur')::date), 'YYYYMMDD');
      if exists (select 1 from app.operations where code = v_code) then
        v_code := v_code || '-' || upper(substr(md5(gen_random_uuid()::text), 1, 3));
      end if;
    end if;
    if v_code !~ '^[A-Z0-9][A-Z0-9-]{2,39}$' then
      perform app.err('INVALID_CODE', 'ID operasi hanya boleh mengandungi huruf besar, nombor dan sengkang (3-40 aksara).');
    end if;
    if exists (select 1 from app.operations where code = v_code) then
      perform app.err('CODE_EXISTS', 'ID operasi ' || v_code || ' telah wujud.');
    end if;

    insert into app.operations (
      code, locality, op_date, assembly_time, start_time, end_time, assembly_point, assembly_lat, assembly_lng,
      coordinator_name, official_phone, recipient_type, recipient_name, access_notes, referral_facilities,
      team_count, required_staff, unresponded_hours, token_ttl_hours, status, is_demo, created_by)
    values (
      v_code, v_loc, v_date, app.j_text(p, 'assembly_time', 40), app.j_text(p, 'start_time', 40),
      app.j_text(p, 'end_time', 40), app.j_text(p, 'assembly_point', 160), v_lat, v_lng,
      app.j_text(p, 'coordinator_name', 120), app.j_text(p, 'official_phone', 80),
      app.j_text(p, 'recipient_type', 120), app.j_text(p, 'recipient_name', 160),
      app.j_text(p, 'access_notes', 400),
      coalesce(app.j_text(p, 'referral_facilities', 300),
               'Jabatan Kecemasan Hospital Slim River atau Klinik Kesihatan Tanjong Malim'),
      v_teams, app.j_int(p, 'required_staff', 0, 500, false, 16),
      app.j_int(p, 'unresponded_hours', 1, 240, false, 24), app.j_int(p, 'token_ttl_hours', 1, 720, false, 72),
      'AKTIF', app.j_bool(p, 'is_demo', false), v_actor.user_id)
    returning * into v_op;

    perform app.audit(v_actor.user_id, v_actor.full_name, 'CREATE_OPERATION', 'operation', v_op.id::text, v_op.id,
                      jsonb_build_object('code', v_op.code, 'locality', v_op.locality, 'is_demo', v_op.is_demo));
  else
    select * into v_op from app.operations where id = v_id for update;
    if not found then
      perform app.err('OPERATION_NOT_FOUND', 'Operasi tidak ditemui.');
    end if;
    if v_op.status = 'DISAHKAN' then
      perform app.err('OPERATION_LOCKED', 'Operasi ini telah disahkan dan dikunci.');
    end if;
    if nullif(p ->> 'revision', '') is not null and (p ->> 'revision')::int <> v_op.revision then
      perform app.err('CONFLICT', 'Maklumat operasi telah dikemas kini oleh pengguna lain. Sila muat semula.');
    end if;
    select coalesce(max(team), 0) into v_max_team from app.premises where operation_id = v_id;
    if v_teams < v_max_team then
      perform app.err('TEAM_COUNT_TOO_LOW', 'Bilangan pasukan tidak boleh kurang daripada ' || v_max_team || ' (pasukan sedang digunakan).');
    end if;

    update app.operations set
      locality = v_loc,
      op_date = v_date,
      assembly_time = app.j_text(p, 'assembly_time', 40),
      start_time = app.j_text(p, 'start_time', 40),
      end_time = app.j_text(p, 'end_time', 40),
      assembly_point = app.j_text(p, 'assembly_point', 160),
      assembly_lat = v_lat,
      assembly_lng = v_lng,
      coordinator_name = app.j_text(p, 'coordinator_name', 120),
      official_phone = app.j_text(p, 'official_phone', 80),
      recipient_type = app.j_text(p, 'recipient_type', 120),
      recipient_name = app.j_text(p, 'recipient_name', 160),
      access_notes = app.j_text(p, 'access_notes', 400),
      referral_facilities = coalesce(app.j_text(p, 'referral_facilities', 300), referral_facilities),
      team_count = v_teams,
      required_staff = app.j_int(p, 'required_staff', 0, 500, false, required_staff),
      unresponded_hours = app.j_int(p, 'unresponded_hours', 1, 240, false, unresponded_hours),
      token_ttl_hours = app.j_int(p, 'token_ttl_hours', 1, 720, false, token_ttl_hours),
      revision = revision + 1,
      updated_at = now()
    where id = v_id
    returning * into v_op;

    perform app.audit(v_actor.user_id, v_actor.full_name, 'UPDATE_OPERATION', 'operation', v_op.id::text, v_op.id,
                      jsonb_build_object('locality', v_op.locality, 'team_count', v_op.team_count));
  end if;
  return to_jsonb(v_op);
end;
$$;

create or replace function public.set_operation_status(p_operation_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_op    app.operations;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  if p_status not in ('DRAF', 'AKTIF', 'SELESAI') then
    perform app.err('INVALID_STATUS', 'Status mesti DRAF, AKTIF atau SELESAI. Gunakan Pengesahan Bahagian D untuk DISAHKAN.');
  end if;
  v_op := app.get_writable_operation(p_operation_id);
  update app.operations set status = p_status, revision = revision + 1, updated_at = now()
   where id = p_operation_id returning * into v_op;
  perform app.audit(v_actor.user_id, v_actor.full_name, 'SET_OPERATION_STATUS', 'operation', v_op.id::text, v_op.id,
                    jsonb_build_object('status', p_status));
  return to_jsonb(v_op);
end;
$$;

create or replace function public.verify_operation(
  p_operation_id uuid, p_officer_name text, p_officer_role text, p_verified_date text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_op    app.operations;
  v_kpi   jsonb;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  select * into v_op from app.operations where id = p_operation_id for update;
  if not found then
    perform app.err('OPERATION_NOT_FOUND', 'Operasi tidak ditemui.');
  end if;
  if v_op.status = 'DISAHKAN' then
    perform app.err('ALREADY_VERIFIED', 'Operasi ini telah disahkan.');
  end if;
  if length(btrim(coalesce(p_officer_name, ''))) < 3 then
    perform app.err('OFFICER_REQUIRED', 'Nama pegawai pengesah diperlukan.');
  end if;

  v_kpi := app.calc_kpi(p_operation_id);
  insert into app.report_snapshots (operation_id, kind, calc_version, data, note, created_by, created_by_name)
  values (p_operation_id, 'VERIFIED', 'CALC_V1', v_kpi,
          'Disahkan oleh ' || btrim(p_officer_name) || coalesce(' (' || nullif(btrim(p_officer_role), '') || ')', ''),
          v_actor.user_id, v_actor.full_name);

  update app.operations set
    status = 'DISAHKAN', verified_name = btrim(p_officer_name), verified_role = nullif(btrim(p_officer_role), ''),
    verified_date = coalesce(nullif(btrim(p_verified_date), ''), to_char(now() at time zone 'Asia/Kuala_Lumpur', 'DD/MM/YYYY')),
    verified_by = v_actor.user_id, verified_at = now(), revision = revision + 1, updated_at = now()
  where id = p_operation_id;

  perform app.audit(v_actor.user_id, v_actor.full_name, 'VERIFY_OPERATION', 'operation', p_operation_id::text, p_operation_id,
                    jsonb_build_object('officer', btrim(p_officer_name), 'totals', v_kpi -> 'totals'));
  return jsonb_build_object('ok', true, 'snapshot', v_kpi);
end;
$$;

create or replace function public.reopen_operation(p_operation_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_op    app.operations;
begin
  v_actor := app.require_staff(array['admin']);
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    perform app.err('REASON_REQUIRED', 'Sebab membuka semula operasi diperlukan.');
  end if;
  update app.operations set status = 'SELESAI', revision = revision + 1, updated_at = now()
   where id = p_operation_id and status = 'DISAHKAN'
  returning * into v_op;
  if v_op.id is null then
    perform app.err('NOT_VERIFIED', 'Operasi tidak dalam status DISAHKAN.');
  end if;
  perform app.audit(v_actor.user_id, v_actor.full_name, 'REOPEN_OPERATION', 'operation', p_operation_id::text, p_operation_id,
                    jsonb_build_object('reason', btrim(p_reason)));
  return to_jsonb(v_op);
end;
$$;

-- -----------------------------------------------------------------------------
-- Read API (SECURITY INVOKER — RLS applies)
-- -----------------------------------------------------------------------------
create or replace function public.get_dashboard(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_op app.operations;
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  select * into v_op from app.operations where id = p_operation_id;
  if not found then
    perform app.err('OPERATION_NOT_FOUND', 'Operasi tidak ditemui.');
  end if;
  return jsonb_build_object(
    'operation', to_jsonb(v_op),
    'kpi', app.calc_kpi(p_operation_id),
    'alerts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'kind', a.kind, 'message', a.message, 'created_at', a.created_at,
        'premise_id', a.premise_id, 'premise_code', p.code) order by a.created_at desc)
      from (select * from app.alerts
             where operation_id = p_operation_id and acknowledged_at is null
             order by created_at desc limit 20) a
      left join app.premises p on p.id = a.premise_id), '[]'::jsonb),
    'server_time', now()
  );
end;
$$;

create or replace function public.list_premises(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.premise_id, 'code', s.code, 'team', s.team, 'address', s.address, 'address_norm', s.address_norm,
      'latitude', s.latitude, 'longitude', s.longitude, 'accuracy_m', s.accuracy_m, 'location_source', s.location_source,
      'needs_review', s.needs_review, 'review_note', s.review_note, 'revision', s.revision,
      'latest_status', s.latest_status, 'last_visit_at', s.last_visit_at, 'visit_count', s.visit_count,
      'ever_visited', s.ever_visited, 'occupants', s.occupants, 'max_symptomatic', s.max_symptomatic,
      'notice', (select jsonb_build_object(
                   'id', n.id, 'code', n.code, 'delivered_at', n.delivered_at, 'expires_at', n.expires_at,
                   'status', case when n.expires_at <= now() then 'EXPIRED' else n.status end)
                 from app.notices n
                 where n.premise_id = s.premise_id and n.status = 'ACTIVE'
                 order by n.issued_at desc limit 1),
      'task', (select jsonb_build_object('id', t.id, 'status', t.task_status,
                                         'priority', coalesce(t.override_priority, t.rule_priority))
               from app.tasks t where t.premise_id = s.premise_id)
      ) order by s.code)
    from app.premise_states(p_operation_id) s), '[]'::jsonb);
end;
$$;

create or replace function public.find_similar_premises(p_operation_id uuid, p_address text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_norm text;
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  select app.normalize_address(p_address, o.locality) into v_norm from app.operations o where o.id = p_operation_id;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.premise_id, 'code', s.code, 'team', s.team, 'address', s.address,
      'latest_status', s.latest_status, 'visit_count', s.visit_count, 'last_visit_at', s.last_visit_at) order by s.code)
    from app.premise_states(p_operation_id) s
    where s.address_norm = v_norm), '[]'::jsonb);
end;
$$;

create or replace function public.list_visits(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(q.row order by q.recorded_at, q.id)
    from (
      select v.id, v.recorded_at, jsonb_build_object(
        'id', v.id,
        'bil', coalesce(v.legacy_bil, row_number() over (order by v.recorded_at, v.id)),
        'premise_id', cp.id, 'premise_code', cp.code, 'address', p.address, 'team', v.team,
        'status_code', v.status_code, 'visit_type', v.visit_type,
        'occupants_screened', v.occupants_screened, 'symptomatic_count', v.symptomatic_count,
        'referred_count', v.referred_count, 'sample_count', v.sample_count,
        'symptoms', to_jsonb(v.symptoms), 'warning_signs', to_jsonb(v.warning_signs),
        'breeding', v.breeding, 'abate', v.abate, 'pamphlet', v.pamphlet, 'field_action', v.field_action,
        'latitude', v.latitude, 'longitude', v.longitude, 'accuracy_m', v.accuracy_m,
        'location_source', v.location_source, 'location_captured_at', v.location_captured_at,
        'recorded_at', v.recorded_at, 'recorded_by_name', v.recorded_by_name,
        'voided', v.voided, 'void_reason', v.void_reason, 'notice_code', n.code,
        'head_name', c.head_name, 'head_phone', c.head_phone, 'patient_note', c.patient_note
      ) as row
      from app.visits v
      join app.premises p on p.id = v.premise_id
      join app.premises cp on cp.id = coalesce(p.merged_into, p.id)
      left join app.visit_contacts c on c.visit_id = v.id
      left join app.notices n on n.id = v.notice_id
      where v.operation_id = p_operation_id
    ) q), '[]'::jsonb);
end;
$$;

create or replace function public.list_tasks(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(q.row order by q.is_open desc, q.rank, q.hrs desc nulls last)
    from (
      select
        t.task_status not in ('Selesai', 'Dibatalkan') as is_open,
        case coalesce(t.override_priority, t.rule_priority)
          when 'Segera' then 1 when 'Perlu semakan gejala' then 2 when 'Perlu pengesahan' then 3
          when 'Susulan belum respons' then 4 else 5 end as rank,
        h.hrs,
        jsonb_build_object(
          'id', t.id, 'revision', t.revision, 'premise_id', t.premise_id, 'premise_code', p.code,
          'address', p.address, 'team', t.team, 'latitude', p.latitude, 'longitude', p.longitude,
          'rule_priority', t.rule_priority, 'priority', coalesce(t.override_priority, t.rule_priority),
          'reason', t.priority_reason || case
             when t.rule_rank = 4 and h.hrs is not null then
               ' (' || to_char(h.hrs, 'FM999990.0') || ' jam sejak '
               || case t.anchor_source when 'DELIVERED_AT' then 'notis diserahkan'
                                       when 'ISSUED_AT' then 'notis dijana'
                                       else 'lawatan pertama' end
               || '; ambang ' || o.unresponded_hours || 'j'
               || case when h.hrs >= o.unresponded_hours then ' — MELEBIHI AMBANG' else '' end || ')'
             else '' end,
          'hours_elapsed', h.hrs,
          'overdue', coalesce(t.rule_rank = 4 and h.hrs >= o.unresponded_hours, false),
          'anchor_source', t.anchor_source, 'anchor_time', t.anchor_time,
          'status', t.task_status, 'is_open', t.task_status not in ('Selesai', 'Dibatalkan'),
          'assigned_to', t.assigned_to,
          'override_priority', t.override_priority, 'override_reason', t.override_reason,
          'override_by_name', t.override_by_name, 'override_at', t.override_at,
          'last_action_note', t.last_action_note, 'last_action_by_name', t.last_action_by_name,
          'last_action_at', t.last_action_at,
          'has_warning', t.has_warning_flag, 'has_symptom', t.has_symptom_flag,
          'response_count', t.response_count, 'rule_version', t.rule_version, 'updated_at', t.updated_at,
          'latest_status', (select v.status_code from app.visits v
                             join app.premises vp on vp.id = v.premise_id
                            where coalesce(vp.merged_into, vp.id) = t.premise_id and not v.voided
                            order by v.recorded_at desc limit 1),
          'notice', (select jsonb_build_object('id', n.id, 'code', n.code, 'delivered_at', n.delivered_at,
                                               'expires_at', n.expires_at,
                                               'status', case when n.expires_at <= now() then 'EXPIRED' else n.status end)
                       from app.notices n
                      where n.premise_id = t.premise_id and n.status = 'ACTIVE'
                      order by n.issued_at desc limit 1),
          'latest_response', (select jsonb_build_object(
                                 'received_at', r.received_at, 'requested_slot', r.requested_slot,
                                 'symptoms', to_jsonb(r.symptoms), 'warning_signs', to_jsonb(r.warning_signs),
                                 'symptomatic_count', r.symptomatic_count, 'household_size', r.household_size,
                                 'screened_count', r.screened_count, 'validation_status', r.validation_status,
                                 'contact_phone', rc.contact_phone, 'resident_note', rc.resident_note)
                                from app.responses r
                                join app.premises rp on rp.id = r.premise_id
                                left join app.response_contacts rc on rc.response_id = r.id
                               where coalesce(rp.merged_into, rp.id) = t.premise_id
                               order by r.received_at desc limit 1)
        ) as row
      from app.tasks t
      join app.premises p on p.id = t.premise_id
      join app.operations o on o.id = t.operation_id
      cross join lateral (
        select case when t.anchor_time is not null
                    then round((extract(epoch from (now() - t.anchor_time)) / 3600.0)::numeric, 1) end as hrs
      ) h
      where t.operation_id = p_operation_id and p.merged_into is null
    ) q), '[]'::jsonb);
end;
$$;

create or replace function public.list_notices(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', n.id, 'code', n.code, 'premise_id', n.premise_id, 'premise_code', p.code,
      'address', coalesce(n.short_address, p.address), 'team', n.team, 'is_stock_card', n.is_stock_card,
      'status', case when n.status = 'ACTIVE' and n.expires_at <= now() then 'EXPIRED' else n.status end,
      'issued_at', n.issued_at, 'issued_by_name', n.issued_by_name, 'delivered_at', n.delivered_at,
      'delivered_by_name', n.delivered_by_name, 'expires_at', n.expires_at, 'revoked_at', n.revoked_at,
      'token_preview', n.token_preview) order by n.issued_at desc)
    from app.notices n
    left join app.premises p on p.id = n.premise_id
    where n.operation_id = p_operation_id), '[]'::jsonb);
end;
$$;

create or replace function public.list_roster(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return (
    select jsonb_build_object(
      'required_staff', o.required_staff,
      'confirmed', (select count(*) from app.operation_staff s where s.operation_id = o.id and s.confirmation = 'Disahkan'),
      'total', (select count(*) from app.operation_staff s where s.operation_id = o.id),
      'remaining', greatest(o.required_staff - (select count(*) from app.operation_staff s
                                                where s.operation_id = o.id and s.confirmation = 'Disahkan'), 0),
      'rows', coalesce((select jsonb_agg(jsonb_build_object(
                  'id', s.id, 'full_name', s.full_name, 'position', s.position, 'facility', s.facility,
                  'team', s.team, 'confirmation', s.confirmation, 'user_id', s.user_id) order by s.team, s.full_name)
                from app.operation_staff s where s.operation_id = o.id), '[]'::jsonb))
    from app.operations o
    where o.id = p_operation_id);
end;
$$;

create or replace function public.list_snapshots(p_operation_id uuid)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'calc_version', s.calc_version,
                                        'data', s.data, 'note', s.note, 'created_by_name', s.created_by_name,
                                        'created_at', s.created_at) order by s.created_at desc)
    from app.report_snapshots s
    where s.operation_id = p_operation_id), '[]'::jsonb);
end;
$$;

create or replace function public.list_audit(p_operation_id uuid, p_limit int default 200)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.has_role(array['admin', 'penyelia']) then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', a.at, 'actor_name', a.actor_name, 'action', a.action,
                                        'entity', a.entity, 'entity_id', a.entity_id, 'details', a.details)
                     order by a.at desc)
    from (select * from app.audit_log
           where operation_id = p_operation_id
           order by at desc
           limit least(greatest(coalesce(p_limit, 200), 1), 1000)) a), '[]'::jsonb);
end;
$$;
