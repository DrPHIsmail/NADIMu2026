-- =============================================================================
-- NADIMu 2026 — Access by district.
--
-- Each staff account belongs to one district (staff_profiles.district) and sees
-- and changes only the operations of that district. An account with no district
-- works across every district of Perak (all-district admin / state level).
-- The district is set on the account by an admin, never chosen at sign-in; the
-- server applies it on every request:
-- 1. Reading: row level security. Staff see the operations of their district
--    and only the premises, visits, notices, responses, tasks, alerts, roster,
--    snapshots, contacts and audit entries of those operations. Realtime
--    follows the same policies.
-- 2. Writing: a trigger on the operation tables refuses any change by a staff
--    member to an operation outside their district, whichever function makes it.
--    The resident portal (anonymous) is not affected.
-- 3. Functions that return data without writing check the district themselves:
--    the writable-operation helper, the QR token and a replayed visit.
-- 4. Staff administration: a district admin sees and manages the staff of their
--    district only; only an all-district admin gives access to every district,
--    and the last active one cannot be removed.
-- Existing accounts: admins keep access to every district; other staff belong
-- to Muallim, the only district served until now.
-- =============================================================================

alter table app.staff_profiles
  add column district text references app.ref_districts (name) on update cascade;
create index staff_profiles_district_idx on app.staff_profiles (district);
update app.staff_profiles set district = 'Muallim' where role <> 'admin';

-- District of the signed-in staff member; null means every district.
create function app.my_district()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select sp.district from app.staff_profiles sp where sp.user_id = (select auth.uid()) and sp.active;
$$;

-- May the signed-in staff member see and change this operation?
create function app.op_in_scope(p_operation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from app.staff_profiles sp
      join app.operations o on o.id = p_operation_id
     where sp.user_id = (select auth.uid()) and sp.active
       and (sp.district is null or sp.district = o.district));
$$;

create function app.assert_op_scope(p_operation_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and not app.op_in_scope(p_operation_id) then
    perform app.err('DISTRICT_DENIED', 'Akses ditolak: operasi ini di luar daerah akaun anda.');
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Reading: row level security by district
-- -----------------------------------------------------------------------------
drop policy staff_read on app.operations;
create policy staff_read on app.operations for select to authenticated
  using ((select app.is_active_staff())
         and ((select app.my_district()) is null or district = (select app.my_district())));

-- Rows of the operations the staff member can see (the operations policy applies inside).
drop policy staff_read on app.operation_staff;
create policy staff_read on app.operation_staff for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.premises;
create policy staff_read on app.premises for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.visits;
create policy staff_read on app.visits for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.notices;
create policy staff_read on app.notices for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.responses;
create policy staff_read on app.responses for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.tasks;
create policy staff_read on app.tasks for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.alerts;
create policy staff_read on app.alerts for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));
drop policy staff_read on app.report_snapshots;
create policy staff_read on app.report_snapshots for select to authenticated
  using ((select app.is_active_staff()) and operation_id in (select o.id from app.operations o));

drop policy contact_read on app.visit_contacts;
create policy contact_read on app.visit_contacts for select to authenticated
  using (
    exists (select 1 from app.visits v0 where v0.id = visit_contacts.visit_id)
    and (
      (select app.has_role(array['admin', 'penyelia']))
      or (recorded_by = (select auth.uid()) and (select app.is_active_staff()))
      or exists (
        select 1 from app.visits v
        where v.id = visit_contacts.visit_id
          and v.team = app.user_team(v.operation_id)
          and (select app.is_active_staff())
      )
    )
  );

drop policy contact_read on app.response_contacts;
create policy contact_read on app.response_contacts for select to authenticated
  using (
    exists (select 1 from app.responses r0 where r0.id = response_contacts.response_id)
    and (
      (select app.has_role(array['admin', 'penyelia']))
      or exists (
        select 1 from app.responses r
        join app.premises p on p.id = r.premise_id
        where r.id = response_contacts.response_id
          and p.team = app.user_team(r.operation_id)
          and (select app.is_active_staff())
      )
    )
  );

-- Audit entries of the operations in the district; entries without an
-- operation (staff administration) only for all-district supervisors.
drop policy supervisor_read on app.audit_log;
create policy supervisor_read on app.audit_log for select to authenticated
  using ((select app.has_role(array['admin', 'penyelia']))
         and ((select app.my_district()) is null or operation_id in (select o.id from app.operations o)));

drop policy self_or_supervisor_read on app.staff_profiles;
create policy self_or_supervisor_read on app.staff_profiles for select to authenticated
  using (user_id = (select auth.uid())
         or ((select app.has_role(array['admin', 'penyelia']))
             and ((select app.my_district()) is null or district = (select app.my_district()))));

-- -----------------------------------------------------------------------------
-- Writing: a guard on the operation tables
-- -----------------------------------------------------------------------------
create function app.guard_district()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope text;
  v_ops   uuid[];
begin
  -- The resident portal (anonymous) and maintenance run without a signed-in user.
  if (select auth.uid()) is null then
    return coalesce(new, old);
  end if;
  select sp.district into v_scope
    from app.staff_profiles sp
   where sp.user_id = (select auth.uid()) and sp.active;
  -- Not staff (the API functions refuse them already), or every district.
  if not found or v_scope is null then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'operations' then
    if (tg_op <> 'INSERT' and old.district is distinct from v_scope)
       or (tg_op <> 'DELETE' and new.district is distinct from v_scope) then
      perform app.err('DISTRICT_DENIED', 'Akses ditolak: operasi ini di luar daerah akaun anda.');
    end if;
  else
    v_ops := array_remove(array[(to_jsonb(old) ->> 'operation_id')::uuid, (to_jsonb(new) ->> 'operation_id')::uuid], null);
    if exists (select 1 from app.operations o where o.id = any (v_ops) and o.district is distinct from v_scope) then
      perform app.err('DISTRICT_DENIED', 'Akses ditolak: operasi ini di luar daerah akaun anda.');
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger guard_district before insert or update or delete on app.operations
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.operation_staff
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.premises
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.visits
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.notices
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.responses
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.tasks
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.alerts
  for each row execute function app.guard_district();
create trigger guard_district before insert or update or delete on app.report_snapshots
  for each row execute function app.guard_district();

-- -----------------------------------------------------------------------------
-- Functions
-- -----------------------------------------------------------------------------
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
  perform app.assert_op_scope(o.id);
  if o.status = 'DISAHKAN' then
    perform app.err('OPERATION_LOCKED',
      'Operasi ini telah disahkan (Bahagian D) dan dikunci. Minta pentadbir membuka semula jika perlu pindaan.');
  end if;
  return o;
end;
$$;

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
  perform app.assert_op_scope(v_notice.operation_id);
  if v_notice.status = 'REVOKED' then
    perform app.err('NOTICE_REVOKED', 'Notis ini telah dibatalkan; jana notis baharu.');
  end if;
  return app.notice_payload(p_notice_id, true);
end;
$$;

create or replace function app.visit_result(p_visit_id uuid, p_replay boolean, p_warnings text[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_op  uuid;
  v_out jsonb;
begin
  -- A replayed visit id must not reveal a visit of another district.
  select operation_id into v_op from app.visits where id = p_visit_id;
  if v_op is not null then
    perform app.assert_op_scope(v_op);
  end if;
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
  where v.id = p_visit_id
  into v_out;
  return v_out;
end;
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
    'role', sp.role, 'facility', sp.facility, 'district', sp.district, 'active', sp.active)
  from app.staff_profiles sp
  where sp.user_id = (select auth.uid());
$$;

create or replace function public.admin_list_staff()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor app.staff_profiles;
begin
  -- A district admin sees the staff of their district; an all-district admin sees everyone.
  v_actor := app.require_staff(array['admin']);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', sp.user_id, 'email', coalesce(u.email, sp.email), 'full_name', sp.full_name,
      'role', sp.role, 'facility', sp.facility, 'district', sp.district, 'active', sp.active, 'created_at', sp.created_at)
      order by sp.active desc, sp.role, sp.full_name)
    from app.staff_profiles sp
    left join auth.users u on u.id = sp.user_id
    where v_actor.district is null or sp.district = v_actor.district), '[]'::jsonb);
end;
$$;

drop function public.admin_upsert_staff(text, text, text, text, boolean);
create function public.admin_upsert_staff(
  p_email text, p_full_name text, p_role text, p_facility text default null, p_active boolean default true,
  p_district text default null)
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
  v_old    app.staff_profiles;
  v_pick   text := nullif(btrim(coalesce(p_district, '')), '');
  v_district text;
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

  -- District of the account: a district name, or '*' for every district.
  -- When none is sent (older app versions) an existing account keeps its
  -- district and a new one gets the admin's district (Muallim for an
  -- all-district admin).
  select * into v_old from app.staff_profiles where user_id = v_uid;
  if v_pick is null then
    v_district := case when v_old.user_id is not null then v_old.district else coalesce(v_actor.district, 'Muallim') end;
  elsif v_pick = '*' then
    v_district := null;
  else
    v_district := v_pick;
    if not exists (select 1 from app.ref_districts where name = v_district) then
      perform app.err('INVALID_DISTRICT', 'Daerah tidak dikenali: ' || v_district);
    end if;
  end if;
  -- A district admin manages the staff of their own district only and cannot
  -- give access to every district.
  if v_actor.district is not null then
    if v_old.user_id is not null and v_old.district is distinct from v_actor.district then
      perform app.err('DISTRICT_DENIED', 'Akses ditolak: akaun ini di luar daerah anda.');
    end if;
    if v_district is distinct from v_actor.district then
      perform app.err('DISTRICT_DENIED', 'Pentadbir daerah hanya boleh menetapkan staf dalam daerah ' || v_actor.district || '.');
    end if;
  end if;
  if exists (select 1 from app.staff_profiles where user_id = v_uid and role = 'admin' and active)
     and (p_role <> 'admin' or not coalesce(p_active, true))
     and not exists (select 1 from app.staff_profiles where role = 'admin' and active and user_id <> v_uid) then
    perform app.err('LAST_ADMIN', 'Tidak boleh membuang pentadbir aktif yang terakhir.');
  end if;
  -- At least one active admin must keep access to every district.
  if v_old.user_id is not null and v_old.role = 'admin' and v_old.active and v_old.district is null
     and (p_role <> 'admin' or not coalesce(p_active, true) or v_district is not null)
     and not exists (select 1 from app.staff_profiles
                      where role = 'admin' and active and district is null and user_id <> v_uid) then
    perform app.err('LAST_SUPERADMIN', 'Tidak boleh membuang pentadbir semua daerah yang terakhir.');
  end if;

  insert into app.staff_profiles (user_id, email, full_name, role, facility, active, district)
  values (v_uid, v_email, btrim(p_full_name), p_role, nullif(btrim(p_facility), ''), coalesce(p_active, true), v_district)
  on conflict (user_id) do update set
    email = excluded.email, full_name = excluded.full_name, role = excluded.role,
    facility = excluded.facility, active = excluded.active, district = excluded.district, updated_at = now()
  returning * into v_row;

  perform app.audit(v_actor.user_id, v_actor.full_name, 'UPSERT_STAFF', 'staff_profile', v_uid::text, null,
                    jsonb_build_object('email', v_email, 'role', p_role, 'active', coalesce(p_active, true),
                                       'district', coalesce(v_district, '*')));
  return to_jsonb(v_row);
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
  v_district  text;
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
  -- District: one of app.ref_districts. Older app versions do not send it:
  -- a new operation then belongs to the user's district (Muallim for an
  -- all-district account) and an edit keeps its district.
  v_district := app.j_text(p, 'district', 60);
  if v_district is not null and not exists (select 1 from app.ref_districts where name = v_district) then
    perform app.err('INVALID_DISTRICT', 'Daerah tidak dikenali: ' || v_district);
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
      code, district, locality, op_date, assembly_time, start_time, end_time, assembly_point, assembly_lat, assembly_lng,
      coordinator_name, official_phone, recipient_type, recipient_name, access_notes, referral_facilities,
      team_count, required_staff, unresponded_hours, token_ttl_hours, status, is_demo, created_by)
    values (
      v_code, coalesce(v_district, v_actor.district, 'Muallim'), v_loc, v_date, app.j_text(p, 'assembly_time', 40), app.j_text(p, 'start_time', 40),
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
                      jsonb_build_object('code', v_op.code, 'district', v_op.district, 'locality', v_op.locality, 'is_demo', v_op.is_demo));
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
      district = coalesce(v_district, district),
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
                      jsonb_build_object('district', v_op.district, 'locality', v_op.locality, 'team_count', v_op.team_count));
  end if;
  return to_jsonb(v_op);
end;
$$;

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
  insert into app.operations (code, district, locality, op_date, assembly_time, start_time, end_time, assembly_point,
                              coordinator_name, official_phone, recipient_type, recipient_name, access_notes,
                              team_count, required_staff, status, is_demo, created_by)
  values ('OP-DEMO-' || to_char(now() at time zone 'Asia/Kuala_Lumpur', 'YYMMDD-HH24MISS'),
          coalesce(v_actor.district, 'Muallim'), 'Taman Demo Simulasi', (now() at time zone 'Asia/Kuala_Lumpur')::date,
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

-- New functions do not keep the grants of the ones they replace: revoke every
-- default, then grant only what is needed.
revoke execute on function
  app.my_district(), app.op_in_scope(uuid), app.assert_op_scope(uuid), app.guard_district(),
  public.admin_upsert_staff(text, text, text, text, boolean, text)
from public, anon, authenticated;
-- my_district() is used inside the policies above.
grant execute on function app.my_district() to authenticated;
-- admin_upsert_staff gains p_district (signed-in staff; it checks the admin role itself).
grant execute on function public.admin_upsert_staff(text, text, text, text, boolean, text) to authenticated;
