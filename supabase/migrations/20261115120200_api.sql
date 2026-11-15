-- =============================================================================
-- NADIMu 2026 — Migration 3/3: public API (RPC), grants, Realtime publication
-- Every function here is reachable at /rest/v1/rpc/<name> ONLY for the roles
-- granted at the bottom of this file.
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

-- -----------------------------------------------------------------------------
-- Field visits
-- -----------------------------------------------------------------------------
create or replace function public.save_visit(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor       app.staff_profiles;
  v_op          app.operations;
  v_visit_id    uuid;
  v_premise_id  uuid;
  v_prem        app.premises;
  v_new_premise boolean := false;
  v_address     text;
  v_norm        text;
  v_dups        text[];
  v_confirm_new boolean;
  v_team        int;
  v_status      text;
  v_type        text;
  v_occ         int;
  v_symp        int;
  v_ref         int;
  v_samp        int;
  v_symptoms    text[];
  v_warnings    text[];
  v_bad         text[];
  v_lat         numeric;
  v_lng         numeric;
  v_acc         numeric;
  v_src         text;
  v_loc_at      timestamptz;
  v_client_at   timestamptz;
  v_stock_id    uuid;
  v_notice      app.notices;
  v_warn_out    text[] := '{}';
  v_inserted    uuid;
  v_contact     jsonb;
begin
  v_actor := app.require_staff();

  v_visit_id := app.j_uuid(p, 'visit_id');
  if v_visit_id is null then
    perform app.err('INVALID_VISIT_ID', 'visit_id diperlukan.');
  end if;
  -- Two devices (or a retry) sending the same visit at the same moment are
  -- serialised here, so the second one always sees the first one's result.
  perform pg_advisory_xact_lock(hashtextextended('visit:' || v_visit_id::text, 0));
  -- Idempotent replay (double tap, offline outbox retry)
  if exists (select 1 from app.visits where id = v_visit_id) then
    return app.visit_result(v_visit_id, true, '{}');
  end if;

  v_op := app.get_writable_operation(app.j_uuid(p, 'operation_id'));
  v_team := app.j_int(p, 'team', 1, v_op.team_count, true);
  v_status := nullif(btrim(p ->> 'status_code'), '');
  if v_status is null or v_status not in ('1', '2', '3', '4', '6') then
    perform app.err('INVALID_STATUS_CODE', 'Kod status lawatan mesti 1, 2, 3, 4 atau 6.');
  end if;

  v_occ := app.j_int(p, 'occupants_screened', 0, 60, false, 0);
  v_symp := app.j_int(p, 'symptomatic_count', 0, 60, false, 0);
  v_ref := app.j_int(p, 'referred_count', 0, 60, false, 0);
  v_samp := app.j_int(p, 'sample_count', 0, 60, false, 0);

  if jsonb_typeof(coalesce(p -> 'symptoms', '[]'::jsonb)) <> 'array'
     or jsonb_typeof(coalesce(p -> 'warning_signs', '[]'::jsonb)) <> 'array' then
    perform app.err('INVALID_SYMPTOMS', 'Senarai gejala tidak sah.');
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_symptoms
    from jsonb_array_elements_text(coalesce(p -> 'symptoms', '[]'::jsonb)) x;
  select coalesce(array_agg(distinct x), '{}') into v_warnings
    from jsonb_array_elements_text(coalesce(p -> 'warning_signs', '[]'::jsonb)) x;
  select array_agg(x) into v_bad
    from unnest(v_symptoms) x
   where x not in (select code from app.ref_symptoms where not is_warning);
  if v_bad is not null then
    perform app.err('INVALID_SYMPTOMS', 'Gejala tidak dikenali: ' || array_to_string(v_bad, ', '));
  end if;
  select array_agg(x) into v_bad
    from unnest(v_warnings) x
   where x not in (select code from app.ref_symptoms where is_warning);
  if v_bad is not null then
    perform app.err('INVALID_WARNING_SIGNS', 'Tanda amaran tidak dikenali: ' || array_to_string(v_bad, ', '));
  end if;

  -- Only a household that was actually met (Kod 1) can have screening findings.
  if v_status <> '1' then
    v_occ := 0; v_symp := 0; v_ref := 0; v_samp := 0; v_symptoms := '{}'; v_warnings := '{}';
  end if;
  if cardinality(v_symptoms) + cardinality(v_warnings) > 0 and v_symp = 0 then
    v_symp := 1;
  end if;
  if v_ref > v_symp then
    perform app.err('REFERRED_EXCEEDS_SYMPTOMATIC', 'Bilangan dirujuk tidak boleh melebihi bilangan kes bergejala.');
  end if;
  if v_samp > v_symp then
    perform app.err('SAMPLES_EXCEED_SYMPTOMATIC', 'Bilangan sampel tidak boleh melebihi bilangan kes bergejala.');
  end if;

  v_lat := app.j_num(p, 'latitude', -90, 90);
  v_lng := app.j_num(p, 'longitude', -180, 180);
  if (v_lat is null) <> (v_lng is null) then
    perform app.err('INVALID_COORDINATES', 'Latitud dan longitud mesti diisi bersama.');
  end if;
  if v_lat is not null and abs(v_lat) < 0.00001 and abs(v_lng) < 0.00001 then
    perform app.err('INVALID_COORDINATES', 'Koordinat 0,0 ditolak sebagai pengganti kegagalan lokasi.');
  end if;
  v_acc := app.j_num(p, 'accuracy_m', 0, 100000);
  v_src := app.j_text(p, 'location_source', 20);
  if v_lat is not null and coalesce(v_src, '') not in ('Peranti', 'Input manual', 'Pin peta') then
    v_src := 'Input manual';
  end if;
  begin
    v_loc_at := nullif(btrim(p ->> 'location_captured_at'), '')::timestamptz;
    v_client_at := nullif(btrim(p ->> 'client_recorded_at'), '')::timestamptz;
  exception when others then
    perform app.err('INVALID_TIMESTAMP', 'Format masa tidak sah.');
  end;

  -- Resolve or create the premise
  v_premise_id := app.j_uuid(p, 'premise_id');
  if v_premise_id is not null then
    select * into v_prem from app.premises where id = v_premise_id;
    if found then
      if v_prem.operation_id <> v_op.id then
        perform app.err('PREMISE_OTHER_OPERATION', 'Premis ini milik operasi lain.');
      end if;
      if v_prem.merged_into is not null then
        select * into v_prem from app.premises where id = v_prem.merged_into;
      end if;
    end if;
  end if;

  if v_prem.id is null then
    v_address := app.j_text(p, 'address', 200);
    if v_address is null then
      perform app.err('ADDRESS_REQUIRED', 'Alamat / No. Rumah wajib diisi untuk premis baharu.');
    end if;
    v_norm := app.normalize_address(v_address, v_op.locality);
    v_confirm_new := app.j_bool(p, 'confirm_new', false);
    -- lock the operation row so concurrent creations see each other
    perform 1 from app.operations where id = v_op.id for update;
    select array_agg(code order by code) into v_dups
      from app.premises
     where operation_id = v_op.id and merged_into is null and address_norm = v_norm;

    insert into app.premises (id, operation_id, code, team, address, address_norm, needs_review, review_note, created_by)
    values (coalesce(v_premise_id, gen_random_uuid()), v_op.id, app.next_premise_code(v_op.id), v_team,
            v_address, v_norm,
            v_dups is not null and not v_confirm_new,
            case
              when v_dups is not null and not v_confirm_new then 'Kemungkinan pendua alamat: ' || array_to_string(v_dups, ', ')
              when v_dups is not null then 'Disahkan petugas sebagai premis berbeza daripada: ' || array_to_string(v_dups, ', ')
            end,
            v_actor.user_id)
    on conflict (id) do nothing
    returning * into v_prem;
    if v_prem.id is null then
      select * into v_prem from app.premises where id = v_premise_id;
    end if;
    v_new_premise := true;
  end if;

  select case when exists (
           select 1 from app.visits v
             join app.premises pp on pp.id = v.premise_id
            where coalesce(pp.merged_into, pp.id) = v_prem.id and not v.voided)
         then 'REVISIT' else 'INITIAL' end
    into v_type;

  insert into app.visits (
    id, operation_id, premise_id, team, status_code, visit_type, occupants_screened, symptomatic_count,
    referred_count, sample_count, symptoms, warning_signs, breeding, abate, pamphlet, field_action,
    latitude, longitude, accuracy_m, location_source, location_captured_at, client_recorded_at,
    recorded_by, recorded_by_name)
  values (
    v_visit_id, v_op.id, v_prem.id, v_team, v_status, v_type, v_occ, v_symp,
    v_ref, v_samp, v_symptoms, v_warnings,
    app.j_bool(p, 'breeding', false), app.j_bool(p, 'abate', false), app.j_bool(p, 'pamphlet', false),
    app.j_text(p, 'field_action', 120),
    v_lat, v_lng, case when v_lat is not null then v_acc end, case when v_lat is not null then v_src end,
    case when v_lat is not null then coalesce(v_loc_at, now()) end, v_client_at,
    v_actor.user_id, v_actor.full_name)
  on conflict (id) do nothing
  returning id into v_inserted;
  if v_inserted is null then
    return app.visit_result(v_visit_id, true, '{}');
  end if;

  v_contact := p -> 'contact';
  if jsonb_typeof(v_contact) = 'object'
     and (nullif(btrim(v_contact ->> 'head_name'), '') is not null
          or nullif(btrim(v_contact ->> 'head_phone'), '') is not null
          or nullif(btrim(v_contact ->> 'patient_note'), '') is not null) then
    insert into app.visit_contacts (visit_id, head_name, head_phone, patient_note, recorded_by)
    values (v_visit_id, app.j_text(v_contact, 'head_name', 120), app.j_text(v_contact, 'head_phone', 40),
            app.j_text(v_contact, 'patient_note', 300), v_actor.user_id);
  end if;

  -- Premise location: a device fix replaces a worse one; manual input only fills a gap.
  if v_lat is not null and (
       v_prem.latitude is null
       or (v_src = 'Peranti' and (v_prem.accuracy_m is null or coalesce(v_acc, 999999) <= v_prem.accuracy_m))) then
    update app.premises set
      latitude = v_lat, longitude = v_lng, accuracy_m = v_acc, location_source = v_src,
      location_captured_at = coalesce(v_loc_at, now()), location_captured_by = v_actor.user_id,
      revision = revision + 1, updated_at = now()
    where id = v_prem.id;
  end if;

  -- Link a pre-printed stock card left at this premise
  v_stock_id := app.j_uuid(p, 'stock_notice_id');
  if v_stock_id is not null then
    update app.notices set
      premise_id = v_prem.id, team = v_prem.team, short_address = left(v_prem.address, 60), status = 'ACTIVE',
      delivered_at = now(), delivered_by = v_actor.user_id, delivered_by_name = v_actor.full_name,
      expires_at = now() + make_interval(hours => v_op.token_ttl_hours), updated_at = now()
    where id = v_stock_id and operation_id = v_op.id and status = 'UNASSIGNED'
    returning * into v_notice;
    if v_notice.id is null then
      v_warn_out := v_warn_out || 'STOCK_CARD_UNAVAILABLE'::text;
    else
      update app.visits set notice_id = v_notice.id where id = v_visit_id;
    end if;
  end if;

  perform app.refresh_task(v_prem.id,
    case when v_type = 'REVISIT' and v_status = '1' and v_symp = 0 and cardinality(v_warnings) = 0
         then 'REVISIT_OK' end);

  if cardinality(v_warnings) > 0 then
    insert into app.alerts (operation_id, premise_id, kind, message)
    values (v_op.id, v_prem.id, 'P1_PETUGAS',
            'Tanda amaran dikesan petugas di ' || v_prem.code || ' (' || v_prem.address || '): '
            || array_to_string(v_warnings, ', ') || '. Pastikan rujukan segera.');
  end if;

  perform app.audit(v_actor.user_id, v_actor.full_name, 'SAVE_VISIT', 'visit', v_visit_id::text, v_op.id,
    jsonb_build_object('premise', v_prem.code, 'status', v_status, 'visit_type', v_type,
                       'new_premise', v_new_premise, 'warnings', to_jsonb(v_warn_out)));

  return app.visit_result(v_visit_id, false, v_warn_out);
end;
$$;

create or replace function public.void_visit(p_visit_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_visit app.visits;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  select * into v_visit from app.visits where id = p_visit_id for update;
  if not found then
    perform app.err('VISIT_NOT_FOUND', 'Rekod lawatan tidak ditemui.');
  end if;
  perform app.get_writable_operation(v_visit.operation_id);
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    perform app.err('REASON_REQUIRED', 'Sebab pembatalan rekod diperlukan (sekurang-kurangnya 5 aksara).');
  end if;
  if v_visit.voided then
    return jsonb_build_object('ok', true, 'already_voided', true);
  end if;
  update app.visits set voided = true, void_reason = btrim(p_reason), voided_by = v_actor.user_id, voided_at = now()
   where id = p_visit_id;
  perform app.refresh_task(v_visit.premise_id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'VOID_VISIT', 'visit', p_visit_id::text, v_visit.operation_id,
                    jsonb_build_object('reason', btrim(p_reason)));
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.update_premise(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_prem  app.premises;
  v_op    app.operations;
  v_addr  text;
  v_team  int;
  v_lat   numeric;
  v_lng   numeric;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  select * into v_prem from app.premises where id = app.j_uuid(p, 'premise_id') for update;
  if not found then
    perform app.err('PREMISE_NOT_FOUND', 'Premis tidak ditemui.');
  end if;
  v_op := app.get_writable_operation(v_prem.operation_id);
  if nullif(p ->> 'revision', '') is not null and (p ->> 'revision')::int <> v_prem.revision then
    perform app.err('CONFLICT', 'Premis ini telah dikemas kini oleh pengguna lain. Sila muat semula.');
  end if;
  v_addr := coalesce(app.j_text(p, 'address', 200), v_prem.address);
  v_team := app.j_int(p, 'team', 1, v_op.team_count, false, v_prem.team);
  v_lat := app.j_num(p, 'latitude', -90, 90);
  v_lng := app.j_num(p, 'longitude', -180, 180);
  if (v_lat is null) <> (v_lng is null) then
    perform app.err('INVALID_COORDINATES', 'Latitud dan longitud mesti diisi bersama.');
  end if;

  update app.premises set
    address = v_addr,
    address_norm = app.normalize_address(v_addr, v_op.locality),
    team = v_team,
    latitude = coalesce(v_lat, latitude),
    longitude = coalesce(v_lng, longitude),
    accuracy_m = case when v_lat is not null then app.j_num(p, 'accuracy_m', 0, 100000) else accuracy_m end,
    location_source = case when v_lat is not null then coalesce(app.j_text(p, 'location_source', 20), 'Input manual')
                           else location_source end,
    location_captured_at = case when v_lat is not null then now() else location_captured_at end,
    location_captured_by = case when v_lat is not null then v_actor.user_id else location_captured_by end,
    needs_review = app.j_bool(p, 'needs_review', needs_review),
    review_note = coalesce(app.j_text(p, 'review_note', 300), review_note),
    revision = revision + 1,
    updated_at = now()
  where id = v_prem.id
  returning * into v_prem;

  perform app.refresh_task(v_prem.id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'UPDATE_PREMISE', 'premise', v_prem.id::text, v_prem.operation_id,
                    jsonb_build_object('code', v_prem.code, 'address', v_prem.address, 'team', v_prem.team));
  return to_jsonb(v_prem);
end;
$$;

create or replace function public.merge_premises(p_keep_id uuid, p_duplicate_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_keep  app.premises;
  v_dup   app.premises;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  if p_keep_id = p_duplicate_id then
    perform app.err('INVALID_MERGE', 'Premis yang sama tidak boleh digabungkan.');
  end if;
  select * into v_keep from app.premises where id = p_keep_id for update;
  select * into v_dup from app.premises where id = p_duplicate_id for update;
  if v_keep.id is null or v_dup.id is null then
    perform app.err('PREMISE_NOT_FOUND', 'Premis tidak ditemui.');
  end if;
  if v_keep.operation_id <> v_dup.operation_id then
    perform app.err('INVALID_MERGE', 'Premis mesti dalam operasi yang sama.');
  end if;
  if v_keep.merged_into is not null or v_dup.merged_into is not null then
    perform app.err('INVALID_MERGE', 'Salah satu premis telah digabungkan sebelum ini.');
  end if;
  perform app.get_writable_operation(v_keep.operation_id);
  if length(btrim(coalesce(p_reason, ''))) < 5 then
    perform app.err('REASON_REQUIRED', 'Sebab penggabungan diperlukan.');
  end if;

  update app.premises set merged_into = v_keep.id, updated_at = now(), revision = revision + 1
   where id = v_dup.id or merged_into = v_dup.id;
  update app.premises set needs_review = false,
         review_note = 'Digabung dengan ' || v_dup.code || ': ' || btrim(p_reason),
         revision = revision + 1, updated_at = now()
   where id = v_keep.id;
  update app.tasks set task_status = 'Dibatalkan',
         last_action_note = 'Digabung ke ' || v_keep.code || ': ' || btrim(p_reason),
         last_action_by_name = v_actor.full_name, last_action_at = now(),
         revision = revision + 1, updated_at = now()
   where premise_id = v_dup.id;
  perform app.refresh_task(v_keep.id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'MERGE_PREMISES', 'premise', v_keep.id::text, v_keep.operation_id,
                    jsonb_build_object('keep', v_keep.code, 'duplicate', v_dup.code, 'reason', btrim(p_reason)));
  return jsonb_build_object('ok', true, 'keep', v_keep.code, 'merged', v_dup.code);
end;
$$;

-- -----------------------------------------------------------------------------
-- QR notices
-- -----------------------------------------------------------------------------
create or replace function app.create_notice(
  p_op app.operations, p_prem app.premises, p_actor app.staff_profiles,
  p_stock boolean, p_team int, p_delivered boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := app.gen_token();
  v_id    uuid;
  i       int;
begin
  for i in 1..5 loop
    begin
      insert into app.notices (
        code, operation_id, premise_id, team, short_address, is_stock_card, status, token_preview,
        issued_by, issued_by_name, delivered_at, delivered_by, delivered_by_name, expires_at)
      values (
        app.gen_code(case when p_stock then 'STK' else 'NTC' end), p_op.id, p_prem.id,
        coalesce(p_prem.team, p_team), left(p_prem.address, 60), p_stock,
        case when p_stock then 'UNASSIGNED' else 'ACTIVE' end, right(v_token, 6),
        p_actor.user_id, p_actor.full_name,
        case when p_delivered then now() end,
        case when p_delivered then p_actor.user_id end,
        case when p_delivered then p_actor.full_name end,
        -- stock cards keep for 30 days on the shelf; the clock restarts when linked
        case when p_stock then now() + interval '30 days'
             else now() + make_interval(hours => p_op.token_ttl_hours) end)
      returning id into v_id;
      exit;
    exception when unique_violation then
      if i = 5 then
        raise;
      end if;
    end;
  end loop;
  insert into app.notice_tokens (notice_id, token) values (v_id, v_token);
  return v_id;
end;
$$;

create or replace function public.issue_notice(
  p_premise_id uuid, p_mark_delivered boolean default true, p_regenerate boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  app.staff_profiles;
  v_prem   app.premises;
  v_op     app.operations;
  v_notice app.notices;
  v_latest text;
  v_id     uuid;
begin
  v_actor := app.require_staff();
  select * into v_prem from app.premises where id = p_premise_id;
  if not found then
    perform app.err('PREMISE_NOT_FOUND', 'Premis tidak ditemui.');
  end if;
  if v_prem.merged_into is not null then
    select * into v_prem from app.premises where id = v_prem.merged_into;
  end if;
  v_op := app.get_writable_operation(v_prem.operation_id);

  select v.status_code into v_latest
    from app.visits v join app.premises pp on pp.id = v.premise_id
   where coalesce(pp.merged_into, pp.id) = v_prem.id and not v.voided
   order by v.recorded_at desc limit 1;
  if v_latest = '6' then
    perform app.err('NOTICE_NOT_APPLICABLE', 'Premis Kod 6 (Tanah/Lot Kosong) tidak memerlukan notis QR penduduk.');
  end if;

  if not coalesce(p_regenerate, false) then
    select * into v_notice from app.notices
     where premise_id = v_prem.id and status = 'ACTIVE' and expires_at > now()
     order by issued_at desc limit 1;
    if found then
      if coalesce(p_mark_delivered, false) and v_notice.delivered_at is null then
        update app.notices set delivered_at = now(), delivered_by = v_actor.user_id,
               delivered_by_name = v_actor.full_name, updated_at = now()
         where id = v_notice.id;
        perform app.refresh_task(v_prem.id);
      end if;
      return app.notice_payload(v_notice.id, true) || jsonb_build_object('reused', true);
    end if;
  else
    update app.notices set status = 'REVOKED', revoked_at = now(), revoked_by = v_actor.user_id,
           revoke_reason = 'Digantikan dengan notis baharu', updated_at = now()
     where premise_id = v_prem.id and status = 'ACTIVE';
  end if;

  v_id := app.create_notice(v_op, v_prem, v_actor, false, v_prem.team, coalesce(p_mark_delivered, false));
  perform app.refresh_task(v_prem.id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'ISSUE_NOTICE', 'notice', v_id::text, v_op.id,
                    jsonb_build_object('premise', v_prem.code, 'delivered', coalesce(p_mark_delivered, false),
                                       'regenerate', coalesce(p_regenerate, false)));
  return app.notice_payload(v_id, true) || jsonb_build_object('reused', false);
end;
$$;

create or replace function public.generate_stock_cards(p_operation_id uuid, p_count int default 6, p_team int default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_op    app.operations;
  v_ids   uuid[] := '{}';
  v_empty app.premises;
  i       int;
begin
  v_actor := app.require_staff();
  v_op := app.get_writable_operation(p_operation_id);
  if p_count is null or p_count < 1 or p_count > 30 then
    perform app.err('INVALID_COUNT', 'Bilangan kad stok mesti antara 1 dan 30.');
  end if;
  if p_team is not null and (p_team < 1 or p_team > v_op.team_count) then
    perform app.err('INVALID_TEAM', 'Pasukan tidak sah.');
  end if;
  for i in 1..p_count loop
    v_ids := v_ids || app.create_notice(v_op, v_empty, v_actor, true, p_team, false);
  end loop;
  perform app.audit(v_actor.user_id, v_actor.full_name, 'GENERATE_STOCK_CARDS', 'operation', v_op.id::text, v_op.id,
                    jsonb_build_object('count', p_count, 'team', p_team));
  return (select jsonb_agg(app.notice_payload(x, true) order by ord)
            from unnest(v_ids) with ordinality as u(x, ord));
end;
$$;

create or replace function public.link_stock_card(p_notice_id uuid, p_premise_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  app.staff_profiles;
  v_prem   app.premises;
  v_op     app.operations;
  v_notice app.notices;
begin
  v_actor := app.require_staff();
  select * into v_prem from app.premises where id = p_premise_id;
  if not found then
    perform app.err('PREMISE_NOT_FOUND', 'Premis tidak ditemui.');
  end if;
  if v_prem.merged_into is not null then
    select * into v_prem from app.premises where id = v_prem.merged_into;
  end if;
  v_op := app.get_writable_operation(v_prem.operation_id);
  update app.notices set
    premise_id = v_prem.id, team = v_prem.team, short_address = left(v_prem.address, 60), status = 'ACTIVE',
    delivered_at = now(), delivered_by = v_actor.user_id, delivered_by_name = v_actor.full_name,
    expires_at = now() + make_interval(hours => v_op.token_ttl_hours), updated_at = now()
  where id = p_notice_id and operation_id = v_op.id and status = 'UNASSIGNED'
  returning * into v_notice;
  if v_notice.id is null then
    perform app.err('STOCK_CARD_UNAVAILABLE', 'Kad stok ini tiada, telah dipautkan, dibatalkan, atau milik operasi lain.');
  end if;
  perform app.refresh_task(v_prem.id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'LINK_STOCK_CARD', 'notice', p_notice_id::text, v_op.id,
                    jsonb_build_object('notice', v_notice.code, 'premise', v_prem.code));
  return app.notice_payload(p_notice_id, true);
end;
$$;

create or replace function public.set_notice_delivered(p_notice_id uuid, p_delivered boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  app.staff_profiles;
  v_notice app.notices;
begin
  v_actor := app.require_staff();
  select * into v_notice from app.notices where id = p_notice_id for update;
  if not found or v_notice.status <> 'ACTIVE' then
    perform app.err('NOTICE_NOT_ACTIVE', 'Notis tidak aktif.');
  end if;
  perform app.get_writable_operation(v_notice.operation_id);
  update app.notices set
    delivered_at = case when p_delivered then coalesce(delivered_at, now()) end,
    delivered_by = case when p_delivered then coalesce(delivered_by, v_actor.user_id) end,
    delivered_by_name = case when p_delivered then coalesce(delivered_by_name, v_actor.full_name) end,
    updated_at = now()
  where id = p_notice_id;
  perform app.refresh_task(v_notice.premise_id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'SET_NOTICE_DELIVERED', 'notice', p_notice_id::text,
                    v_notice.operation_id, jsonb_build_object('delivered', p_delivered));
  return app.notice_payload(p_notice_id, false);
end;
$$;

create or replace function public.revoke_notice(p_notice_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  app.staff_profiles;
  v_notice app.notices;
begin
  v_actor := app.require_staff();
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    perform app.err('REASON_REQUIRED', 'Sebab pembatalan notis diperlukan.');
  end if;
  select * into v_notice from app.notices where id = p_notice_id for update;
  if not found then
    perform app.err('NOTICE_NOT_FOUND', 'Notis tidak ditemui.');
  end if;
  perform app.get_writable_operation(v_notice.operation_id);
  update app.notices set status = 'REVOKED', revoked_at = now(), revoked_by = v_actor.user_id,
         revoke_reason = btrim(p_reason), updated_at = now()
   where id = p_notice_id and status <> 'REVOKED';
  if v_notice.premise_id is not null then
    perform app.refresh_task(v_notice.premise_id);
  end if;
  perform app.audit(v_actor.user_id, v_actor.full_name, 'REVOKE_NOTICE', 'notice', p_notice_id::text,
                    v_notice.operation_id, jsonb_build_object('reason', btrim(p_reason)));
  return app.notice_payload(p_notice_id, false);
end;
$$;

-- Token of an existing notice (to show or reprint its QR)
create or replace function public.get_notice_token(p_notice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice app.notices;
begin
  perform app.require_staff();
  select * into v_notice from app.notices where id = p_notice_id;
  if not found then
    perform app.err('NOTICE_NOT_FOUND', 'Notis tidak ditemui.');
  end if;
  if v_notice.status = 'REVOKED' then
    perform app.err('NOTICE_REVOKED', 'Notis ini telah dibatalkan; jana notis baharu.');
  end if;
  return app.notice_payload(p_notice_id, true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Follow-up tasks and alerts
-- -----------------------------------------------------------------------------
create or replace function public.update_task(
  p_task_id uuid, p_expected_revision int, p_status text default null,
  p_override_priority text default null, p_note text default null, p_assigned_to text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_task  app.tasks;
  v_note  text := nullif(btrim(p_note), '');
  v_ov    text;
begin
  v_actor := app.require_staff();
  select * into v_task from app.tasks where id = p_task_id for update;
  if not found then
    perform app.err('TASK_NOT_FOUND', 'Tugasan susulan tidak ditemui.');
  end if;
  if p_expected_revision is not null and p_expected_revision <> v_task.revision then
    perform app.err('CONFLICT',
      'Tugasan ini telah dikemas kini (oleh petugas lain atau oleh sistem). Sila muat semula dan semak semula.');
  end if;
  if v_note is not null and length(v_note) > 500 then
    perform app.err('NOTE_TOO_LONG', 'Catatan maksimum 500 aksara.');
  end if;
  if p_status is not null and p_status not in
     ('Baharu', 'Perlu Disemak', 'Ditugaskan', 'Dihubungi', 'Lawatan Dijadualkan', 'Selesai', 'Dibatalkan') then
    perform app.err('INVALID_STATUS', 'Status tugasan tidak sah.');
  end if;
  if p_status in ('Selesai', 'Dibatalkan') and v_note is null then
    perform app.err('NOTE_REQUIRED', 'Sila rekod tindakan sebenar petugas sebelum menandakan tugasan ' || p_status || '.');
  end if;

  if p_override_priority is not null then
    v_ov := nullif(btrim(p_override_priority), '');
    if v_ov is not null and v_ov not in
       ('Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan') then
      perform app.err('INVALID_PRIORITY', 'Keutamaan override tidak sah.');
    end if;
    if v_ov is distinct from v_task.override_priority then
      if v_note is null then
        perform app.err('NOTE_REQUIRED', 'Sebab override keutamaan wajib dinyatakan.');
      end if;
      update app.tasks set
        override_priority = v_ov,
        override_reason = case when v_ov is null then null else v_note end,
        override_by = case when v_ov is null then null else v_actor.user_id end,
        override_by_name = case when v_ov is null then null else v_actor.full_name end,
        override_at = case when v_ov is null then null else now() end
      where id = p_task_id;
    end if;
  end if;

  update app.tasks set
    task_status = coalesce(p_status, task_status),
    assigned_to = coalesce(nullif(btrim(p_assigned_to), ''), assigned_to),
    last_action_note = coalesce(v_note, last_action_note),
    last_action_by_name = case when v_note is not null then v_actor.full_name else last_action_by_name end,
    last_action_at = case when v_note is not null then now() else last_action_at end,
    revision = revision + 1,
    updated_at = now()
  where id = p_task_id
  returning * into v_task;

  perform app.audit(v_actor.user_id, v_actor.full_name, 'UPDATE_TASK', 'task', p_task_id::text, v_task.operation_id,
                    jsonb_build_object('status', p_status, 'override', p_override_priority, 'note', v_note));
  return to_jsonb(v_task);
end;
$$;

create or replace function public.ack_alert(p_alert_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_alert app.alerts;
begin
  v_actor := app.require_staff();
  update app.alerts set acknowledged_by = v_actor.user_id, acknowledged_by_name = v_actor.full_name,
         acknowledged_at = now()
   where id = p_alert_id and acknowledged_at is null
  returning * into v_alert;
  if v_alert.id is not null then
    perform app.audit(v_actor.user_id, v_actor.full_name, 'ACK_ALERT', 'alert', p_alert_id::text, v_alert.operation_id, '{}');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Roster (Pencalonan Petugas)
-- -----------------------------------------------------------------------------
create or replace function public.roster_save(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_op    app.operations;
  v_id    uuid := app.j_uuid(p, 'id');
  v_row   app.operation_staff;
  v_name  text := app.j_text(p, 'full_name', 120);
  v_conf  text := coalesce(app.j_text(p, 'confirmation', 20), 'Disahkan');
  v_user  uuid := app.j_uuid(p, 'user_id');
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  if v_id is not null then
    select * into v_row from app.operation_staff where id = v_id;
    if not found then
      perform app.err('ROSTER_NOT_FOUND', 'Rekod petugas tidak ditemui.');
    end if;
    v_op := app.get_writable_operation(v_row.operation_id);
  else
    v_op := app.get_writable_operation(app.j_uuid(p, 'operation_id'));
  end if;
  if v_name is null or length(v_name) < 2 then
    perform app.err('INVALID_FULL_NAME', 'Nama penuh petugas diperlukan.');
  end if;
  if v_conf not in ('Disahkan', 'Belum Disahkan') then
    perform app.err('INVALID_CONFIRMATION', 'Status pengesahan tidak sah.');
  end if;
  if v_user is not null and not exists (select 1 from app.staff_profiles where user_id = v_user) then
    perform app.err('INVALID_USER', 'Akaun petugas tidak wujud.');
  end if;

  if v_id is null then
    insert into app.operation_staff (operation_id, user_id, full_name, position, facility, team, confirmation)
    values (v_op.id, v_user, upper(v_name), upper(app.j_text(p, 'position', 80)), upper(app.j_text(p, 'facility', 80)),
            app.j_int(p, 'team', 1, v_op.team_count, false, 1), v_conf)
    returning * into v_row;
  else
    update app.operation_staff set
      user_id = v_user, full_name = upper(v_name), position = upper(app.j_text(p, 'position', 80)),
      facility = upper(app.j_text(p, 'facility', 80)), team = app.j_int(p, 'team', 1, v_op.team_count, false, team),
      confirmation = v_conf, updated_at = now()
    where id = v_id
    returning * into v_row;
  end if;
  perform app.audit(v_actor.user_id, v_actor.full_name, 'ROSTER_SAVE', 'operation_staff', v_row.id::text, v_op.id,
                    jsonb_build_object('name', v_row.full_name, 'team', v_row.team, 'confirmation', v_row.confirmation));
  return to_jsonb(v_row);
end;
$$;

create or replace function public.roster_delete(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
  v_row   app.operation_staff;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  select * into v_row from app.operation_staff where id = p_id;
  if not found then
    return jsonb_build_object('ok', true, 'already_deleted', true);
  end if;
  perform app.get_writable_operation(v_row.operation_id);
  delete from app.operation_staff where id = p_id;
  perform app.audit(v_actor.user_id, v_actor.full_name, 'ROSTER_DELETE', 'operation_staff', p_id::text,
                    v_row.operation_id, jsonb_build_object('name', v_row.full_name));
  return jsonb_build_object('ok', true);
end;
$$;

-- -----------------------------------------------------------------------------
-- Resident portal (anonymous). Only notice-level data is returned.
-- -----------------------------------------------------------------------------
create or replace function public.portal_verify(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_notice app.notices;
  v_op     app.operations;
  v_prem   app.premises;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{16,64}$' then
    return jsonb_build_object('valid', false, 'reason', 'INVALID_FORMAT',
                              'message', 'Pautan atau kod notis tidak sah.');
  end if;
  select n.* into v_notice
    from app.notice_tokens t join app.notices n on n.id = t.notice_id
   where t.token = p_token;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'NOT_FOUND',
                              'message', 'Notis tidak ditemui dalam sistem.');
  end if;
  select * into v_op from app.operations where id = v_notice.operation_id;
  if v_notice.status = 'REVOKED' then
    return jsonb_build_object('valid', false, 'reason', 'REVOKED', 'official_phone', v_op.official_phone,
      'message', 'Notis ini telah dibatalkan atau digantikan dengan notis baharu.');
  end if;
  if v_notice.status = 'UNASSIGNED' then
    return jsonb_build_object('valid', false, 'reason', 'UNASSIGNED_STOCK', 'official_phone', v_op.official_phone,
      'message', 'Kad notis ini belum dipautkan kepada mana-mana premis oleh petugas.');
  end if;
  if v_notice.expires_at <= now() then
    return jsonb_build_object('valid', false, 'reason', 'EXPIRED', 'official_phone', v_op.official_phone,
      'message', 'Tempoh sah pautan notis ini telah tamat.');
  end if;
  select * into v_prem from app.premises where id = v_notice.premise_id;
  return jsonb_build_object(
    'valid', true,
    'notice_code', v_notice.code,
    'premise_code', v_prem.code,
    'locality', v_op.locality,
    'official_phone', v_op.official_phone,
    'referral_facilities', v_op.referral_facilities,
    'expires_at', v_notice.expires_at,
    'is_demo', v_op.is_demo);
end;
$$;

create or replace function public.portal_submit(p_token text, p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_check     jsonb;
  v_notice    app.notices;
  v_op        app.operations;
  v_rid       uuid;
  v_existing  app.responses;
  v_recent    int;
  v_total     int;
  v_confirmed boolean;
  v_house     int;
  v_scr       int;
  v_symp      int;
  v_symptoms  text[];
  v_warnings  text[];
  v_phone     text;
  v_note      text;
  v_slot      text;
  v_valid     text;
  v_client_at timestamptz;
  v_inserted  uuid;
begin
  v_check := public.portal_verify(p_token);
  if not coalesce((v_check ->> 'valid')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', v_check ->> 'reason', 'message', v_check ->> 'message',
                              'official_phone', v_check ->> 'official_phone');
  end if;
  select n.* into v_notice
    from app.notice_tokens t join app.notices n on n.id = t.notice_id
   where t.token = p_token;
  select * into v_op from app.operations where id = v_notice.operation_id;

  begin
    v_rid := nullif(btrim(p ->> 'request_id'), '')::uuid;
  exception when others then
    v_rid := null;
  end;
  if v_rid is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_REQUEST', 'message', 'Permintaan tidak sah. Sila muat semula halaman.');
  end if;

  select * into v_existing from app.responses where id = v_rid;
  if found then
    if v_existing.notice_id <> v_notice.id then
      return jsonb_build_object('ok', false, 'code', 'INVALID_REQUEST', 'message', 'Permintaan tidak sah.');
    end if;
    return jsonb_build_object('ok', true, 'replay', true, 'response_id', v_existing.id,
      'received_at', v_existing.received_at,
      'status_label', app.resident_status_label(v_existing.symptomatic_count, cardinality(v_existing.warning_signs) > 0));
  end if;

  select count(*) filter (where received_at > now() - interval '1 hour'), count(*)
    into v_recent, v_total
    from app.responses where notice_id = v_notice.id;
  if v_recent >= 6 or v_total >= 30 then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED',
      'message', 'Terlalu banyak penghantaran bagi notis ini. Sila hubungi talian rasmi ' || coalesce(v_op.official_phone, 'PKD') || '.');
  end if;

  begin
    v_confirmed := coalesce((p ->> 'confirmed_premise')::boolean, false);
  exception when others then
    v_confirmed := false;
  end;
  begin
    v_house := least(greatest(nullif(btrim(p ->> 'household_size'), '')::int, 0), 60);
    v_scr := least(greatest(nullif(btrim(p ->> 'screened_count'), '')::int, 0), 60);
    v_symp := least(greatest(coalesce(nullif(btrim(p ->> 'symptomatic_count'), '')::int, 0), 0), 60);
  exception when others then
    return jsonb_build_object('ok', false, 'code', 'INVALID_NUMBER', 'message', 'Sila masukkan nombor yang sah.');
  end;
  begin
    v_client_at := nullif(btrim(p ->> 'submitted_at'), '')::timestamptz;
  exception when others then
    v_client_at := null;
  end;

  select coalesce(array_agg(distinct x), '{}') into v_symptoms
    from jsonb_array_elements_text(case when jsonb_typeof(p -> 'symptoms') = 'array' then p -> 'symptoms' else '[]'::jsonb end) x
   where x in (select code from app.ref_symptoms where not is_warning);
  select coalesce(array_agg(distinct x), '{}') into v_warnings
    from jsonb_array_elements_text(case when jsonb_typeof(p -> 'warning_signs') = 'array' then p -> 'warning_signs' else '[]'::jsonb end) x
   where x in (select code from app.ref_symptoms where is_warning);
  if cardinality(v_symptoms) + cardinality(v_warnings) > 0 and v_symp = 0 then
    v_symp := 1;
  end if;

  v_phone := app.clean_phone(p ->> 'contact_phone');
  v_note := left(nullif(btrim(p ->> 'resident_note'), ''), 300);
  v_slot := left(nullif(btrim(p ->> 'requested_slot'), ''), 80);
  v_valid := case
    when not v_confirmed or coalesce(v_scr, 0) <= 0 or (coalesce(v_house, 0) > 0 and v_scr > v_house) then 'INCOMPLETE'
    else 'VALID' end;

  insert into app.responses (
    id, notice_id, operation_id, premise_id, submitted_at_client, confirmed_premise, household_size,
    screened_count, symptomatic_count, symptoms, warning_signs, requested_slot, validation_status)
  values (
    v_rid, v_notice.id, v_op.id, v_notice.premise_id, v_client_at, v_confirmed, v_house,
    v_scr, v_symp, v_symptoms, v_warnings, v_slot, v_valid)
  on conflict (id) do nothing
  returning id into v_inserted;
  if v_inserted is null then
    select * into v_existing from app.responses where id = v_rid;
    return jsonb_build_object('ok', true, 'replay', true, 'response_id', v_existing.id,
      'received_at', v_existing.received_at,
      'status_label', app.resident_status_label(v_existing.symptomatic_count, cardinality(v_existing.warning_signs) > 0));
  end if;

  if v_phone is not null or v_note is not null then
    insert into app.response_contacts (response_id, contact_phone, resident_note) values (v_rid, v_phone, v_note);
  end if;

  perform app.refresh_task(v_notice.premise_id);

  if cardinality(v_warnings) > 0 then
    insert into app.alerts (operation_id, premise_id, kind, message)
    select v_op.id, v_notice.premise_id, 'P1_QR',
           'Respons QR dengan tanda amaran: ' || p.code || ' (' || p.address || ') — '
           || array_to_string(v_warnings, ', ') || '.'
      from app.premises p where p.id = v_notice.premise_id;
  end if;

  perform app.audit(null, 'PENDUDUK_QR', 'PORTAL_SUBMIT', 'response', v_rid::text, v_op.id,
    jsonb_build_object('notice', v_notice.code, 'warning', cardinality(v_warnings) > 0, 'symptomatic', v_symp,
                       'validation', v_valid));

  return jsonb_build_object('ok', true, 'replay', false, 'response_id', v_rid,
                            'received_at', (select received_at from app.responses where id = v_rid),
                            'status_label', app.resident_status_label(v_symp, cardinality(v_warnings) > 0));
end;
$$;

-- -----------------------------------------------------------------------------
-- Demo data (Mod Demo): creates a separate operation flagged is_demo
-- -----------------------------------------------------------------------------
create or replace function public.seed_demo_operation()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor  app.staff_profiles;
  v_op     app.operations;
  v_res    jsonb;
  v_prem   jsonb := '{}'::jsonb;
  v_n      jsonb;
  v_stock  jsonb;
  r        record;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  insert into app.operations (code, locality, op_date, assembly_time, start_time, end_time, assembly_point,
                              coordinator_name, official_phone, recipient_type, recipient_name, access_notes,
                              team_count, required_staff, status, is_demo, created_by)
  values ('OP-DEMO-' || to_char(now() at time zone 'Asia/Kuala_Lumpur', 'YYMMDD-HH24MISS'),
          'Taman Demo Simulasi', (now() at time zone 'Asia/Kuala_Lumpur')::date,
          '5.00 petang', '5.30 petang', '7.30 malam', 'Dewan Orang Ramai Taman Demo',
          'Pegawai Epidemiologi (Demo)', '05-0000000', 'Pengerusi Persatuan Penduduk / KRT', 'Wakil Komuniti (Demo)',
          'Data simulasi untuk latihan dan demonstrasi sahaja.', 6, 12, 'AKTIF', true, v_actor.user_id)
  returning * into v_op;

  for r in
    select * from (values
      (1, 'No 1 Jalan Demo 1', '1', 4, 0, '{}'::text[], '{}'::text[], 0, false, false, true,  'Pendidikan Kesihatan'),
      (1, 'No 2 Jalan Demo 1', '1', 3, 1, '{Demam panas mengejut}'::text[], '{}'::text[], 1, false, false, true, 'Rujuk Klinik Kesihatan'),
      (2, 'No 3 Jalan Demo 2', '2', 0, 0, '{}', '{}', 0, false, false, false, 'Notis / Kad Lawatan Ditinggalkan'),
      (2, 'No 4 Jalan Demo 2', '2', 0, 0, '{}', '{}', 0, false, false, false, 'Notis / Kad Lawatan Ditinggalkan'),
      (3, 'No 5 Jalan Demo 3', '1', 5, 0, '{}', '{}', 0, true,  true,  true,  'Pendidikan Kesihatan & Abate'),
      (3, 'No 6 Jalan Demo 3', '3', 0, 0, '{}', '{}', 0, false, false, false, 'Tiada Tindakan (Kosong/Lot Kosong)'),
      (4, 'No 7 Jalan Demo 4', '4', 0, 0, '{}', '{}', 0, false, false, false, 'Notis / Kad Lawatan Ditinggalkan'),
      (4, 'No 8 Jalan Demo 4', '2', 0, 0, '{}', '{}', 0, false, false, false, 'Notis / Kad Lawatan Ditinggalkan'),
      (5, 'Lot 9 Jalan Demo 5', '6', 0, 0, '{}', '{}', 0, true, false, false, 'Tiada Tindakan (Kosong/Lot Kosong)'),
      (5, 'No 10 Jalan Demo 5', '1', 2, 1, '{Demam panas mengejut}', '{Sakit perut teruk}', 1, false, false, true, 'Rujuk Klinik Kesihatan'),
      (6, 'No 11 Jalan Demo 6', '2', 0, 0, '{}', '{}', 0, false, false, false, 'Notis / Kad Lawatan Ditinggalkan'),
      (6, 'No 12 Jalan Demo 6', '1', 6, 0, '{}', '{}', 0, false, false, true, 'Pendidikan Kesihatan')
    ) as t(team, address, status, occ, symp, symptoms, warnings, referred, breeding, abate, pamphlet, action)
  loop
    v_res := public.save_visit(jsonb_build_object(
      'visit_id', gen_random_uuid(), 'operation_id', v_op.id, 'team', r.team, 'address', r.address,
      'status_code', r.status, 'occupants_screened', r.occ, 'symptomatic_count', r.symp,
      'symptoms', to_jsonb(r.symptoms), 'warning_signs', to_jsonb(r.warnings), 'referred_count', r.referred,
      'breeding', r.breeding, 'abate', r.abate, 'pamphlet', r.pamphlet, 'field_action', r.action));
    v_prem := v_prem || jsonb_build_object(r.address, v_res ->> 'premise_id');
  end loop;

  -- QR notices for two locked houses; one resident replies with a warning sign
  perform public.issue_notice((v_prem ->> 'No 3 Jalan Demo 2')::uuid, true, false);
  v_n := public.issue_notice((v_prem ->> 'No 4 Jalan Demo 2')::uuid, true, false);
  perform public.portal_submit(v_n ->> 'token', jsonb_build_object(
    'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 4, 'screened_count', 4,
    'symptomatic_count', 1, 'symptoms', jsonb_build_array('Demam panas mengejut'),
    'warning_signs', jsonb_build_array('Pendarahan gusi/hidung'), 'requested_slot', 'Mohon panggilan telefon terlebih dahulu'));

  -- No 8 was locked, then revisited and found well (task closes automatically)
  perform public.save_visit(jsonb_build_object(
    'visit_id', gen_random_uuid(), 'operation_id', v_op.id, 'premise_id', v_prem ->> 'No 8 Jalan Demo 4',
    'team', 4, 'status_code', '1', 'occupants_screened', 3, 'pamphlet', true, 'field_action', 'Pendidikan Kesihatan'));

  -- A stock card linked to No 11
  v_stock := public.generate_stock_cards(v_op.id, 2, 6);
  perform public.link_stock_card((v_stock -> 0 ->> 'id')::uuid, (v_prem ->> 'No 11 Jalan Demo 6')::uuid);

  insert into app.operation_staff (operation_id, full_name, position, facility, team, confirmation)
  select v_op.id, 'PETUGAS DEMO ' || g, case when g % 2 = 0 then 'PPK' else 'PPP' end, 'KK DEMO', ((g - 1) % 6) + 1,
         case when g <= 11 then 'Disahkan' else 'Belum Disahkan' end
    from generate_series(1, 12) g;

  perform app.audit(v_actor.user_id, v_actor.full_name, 'SEED_DEMO', 'operation', v_op.id::text, v_op.id, '{}');
  return jsonb_build_object('ok', true, 'operation_id', v_op.id, 'code', v_op.code);
end;
$$;

-- -----------------------------------------------------------------------------
-- Grants: deny everything, then allow exactly the API surface
-- -----------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
revoke execute on all functions in schema app from public, anon, authenticated;

-- used inside RLS policies and SECURITY INVOKER read functions
grant execute on function
  app.err(text, text),
  app.is_active_staff(),
  app.has_role(text[]),
  app.user_team(uuid),
  app.premise_states(uuid),
  app.calc_kpi(uuid),
  app.normalize_address(text, text)
to authenticated;

-- anonymous resident portal
grant execute on function
  public.get_reference(),
  public.portal_verify(text),
  public.portal_submit(text, jsonb)
to anon, authenticated;

-- signed-in staff (each function checks the role itself)
grant execute on function
  public.my_profile(),
  public.admin_list_staff(),
  public.admin_upsert_staff(text, text, text, text, boolean),
  public.list_operations(),
  public.save_operation(jsonb),
  public.set_operation_status(uuid, text),
  public.verify_operation(uuid, text, text, text),
  public.reopen_operation(uuid, text),
  public.get_dashboard(uuid),
  public.list_premises(uuid),
  public.find_similar_premises(uuid, text),
  public.list_visits(uuid),
  public.list_tasks(uuid),
  public.list_notices(uuid),
  public.list_roster(uuid),
  public.list_snapshots(uuid),
  public.list_audit(uuid, int),
  public.save_visit(jsonb),
  public.void_visit(uuid, text),
  public.update_premise(jsonb),
  public.merge_premises(uuid, uuid, text),
  public.issue_notice(uuid, boolean, boolean),
  public.generate_stock_cards(uuid, int, int),
  public.link_stock_card(uuid, uuid),
  public.set_notice_delivered(uuid, boolean),
  public.revoke_notice(uuid, text),
  public.get_notice_token(uuid),
  public.update_task(uuid, int, text, text, text, text),
  public.ack_alert(uuid),
  public.roster_save(jsonb),
  public.roster_delete(uuid),
  public.seed_demo_operation()
to authenticated;

-- -----------------------------------------------------------------------------
-- Realtime: stream changes of these tables to signed-in staff (RLS applies)
-- -----------------------------------------------------------------------------
alter publication supabase_realtime add table
  app.operations, app.operation_staff, app.premises, app.visits,
  app.notices, app.responses, app.tasks, app.alerts;
