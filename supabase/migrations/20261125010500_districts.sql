-- =============================================================================
-- NADIMu 2026 — District (daerah) of each ACD operation, for the districts of Perak.
--
-- 1. app.ref_districts lists the 12 districts of Perak. Staff can read it, like
--    the other reference tables.
-- 2. app.operations.district (required, must be one of them). Operations that
--    already exist belong to Muallim, the only district the system served.
-- 3. save_operation() accepts 'district'. Older app versions do not send it:
--    a new operation then belongs to Muallim, and an edit keeps the district.
-- 4. list_operations(), get_reference() and portal_verify() return the district,
--    so notices, reports, QR cards and the resident portal name the right PKD.
--    get_dashboard() returns the whole operation row, district included.
-- create or replace keeps each function's owner and grants.
-- =============================================================================

create table app.ref_districts (
  name        text primary key check (length(btrim(name)) between 2 and 60),
  state       text not null default 'Perak',
  sort_order  int not null
);
insert into app.ref_districts (name, sort_order) values
  ('Bagan Datuk', 1), ('Batang Padang', 2), ('Hilir Perak', 3), ('Hulu Perak', 4), ('Kampar', 5), ('Kerian', 6),
  ('Kinta', 7), ('Kuala Kangsar', 8), ('Larut, Matang dan Selama', 9), ('Manjung', 10), ('Muallim', 11),
  ('Perak Tengah', 12);

alter table app.ref_districts enable row level security;
create policy staff_read on app.ref_districts for select to authenticated using ((select app.is_active_staff()));
revoke all on app.ref_districts from public, anon, authenticated;
grant select on app.ref_districts to authenticated;

alter table app.operations
  add column district text not null default 'Muallim' references app.ref_districts (name) on update cascade;
create index operations_district_date_idx on app.operations (district, op_date);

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
      'Pendidikan Kesihatan', 'Rujuk Klinik Kesihatan', 'Ambil Sampel', 'Notis / Kad Lawatan Ditinggalkan',
      'Notis Seksyen 8(1)', 'Notis Seksyen 5', 'Tutup 8(3)(a)', 'Tiada Tindakan (Kosong/Lot Kosong)'),
    'districts', (select coalesce(jsonb_agg(d.name order by d.sort_order), '[]'::jsonb) from app.ref_districts d),
    'task_statuses', jsonb_build_array(
      'Baharu', 'Perlu Disemak', 'Ditugaskan', 'Dihubungi', 'Lawatan Dijadualkan', 'Selesai', 'Dibatalkan'),
    'priorities', jsonb_build_array(
      'Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan'),
    'rule_version', 'RULE_V1_OP_2026',
    'calc_version', 'CALC_V1'
  );
$$;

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
      'id', o.id, 'code', o.code, 'district', o.district, 'locality', o.locality, 'op_date', o.op_date,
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
  -- a new operation then belongs to Muallim and an edit keeps its district.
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
      v_code, coalesce(v_district, 'Muallim'), v_loc, v_date, app.j_text(p, 'assembly_time', 40), app.j_text(p, 'start_time', 40),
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
    return jsonb_build_object('valid', false, 'reason', 'REVOKED', 'official_phone', v_op.official_phone, 'district', v_op.district,
      'message', 'Notis ini telah dibatalkan atau digantikan dengan notis baharu.');
  end if;
  if v_notice.status = 'UNASSIGNED' then
    return jsonb_build_object('valid', false, 'reason', 'UNASSIGNED_STOCK', 'official_phone', v_op.official_phone, 'district', v_op.district,
      'message', 'Kad notis ini belum dipautkan kepada mana-mana premis oleh petugas.');
  end if;
  if v_notice.expires_at <= now() then
    return jsonb_build_object('valid', false, 'reason', 'EXPIRED', 'official_phone', v_op.official_phone, 'district', v_op.district,
      'message', 'Tempoh sah pautan notis ini telah tamat.');
  end if;
  select * into v_prem from app.premises where id = v_notice.premise_id;
  return jsonb_build_object(
    'valid', true,
    'notice_code', v_notice.code,
    'premise_code', v_prem.code,
    'district', v_op.district,
    'locality', v_op.locality,
    'official_phone', v_op.official_phone,
    'referral_facilities', v_op.referral_facilities,
    'expires_at', v_notice.expires_at,
    'is_demo', v_op.is_demo);
end;
$$;
