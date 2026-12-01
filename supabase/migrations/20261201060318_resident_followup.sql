-- Resident self-report and referral.
--
-- 1. QR notices have a purpose: LOCKED (the household could not be screened) or
--    MONITOR (screened occupants report new symptoms during a monitoring window,
--    14 days by default). After a valid answer the same link stays usable until
--    the end of the window, so a household can report new symptoms later.
-- 2. Residents ask explicitly for a home visit or a phone call. A pending request
--    makes the follow-up task "Perlu pengesahan" and reopens a closed task.
-- 3. Referral facilities: a directory per district (clinics and hospital
--    emergency departments) kept by admins and supervisors. The portal lists the
--    facilities of the notice's district, nearest first from the premise when
--    every facility of that kind has coordinates, else in the directory order.
--    Only the order is returned: distances would reveal where the premise is.
--
-- create or replace keeps each function's owner and grants; new or re-created
-- functions get explicit grants at the end.

-- -----------------------------------------------------------------------------
-- 1. Referral facility directory
-- -----------------------------------------------------------------------------
create table app.ref_facilities (
  id               uuid primary key default gen_random_uuid(),
  district         text not null references app.ref_districts (name) on update cascade,
  name             text not null check (length(btrim(name)) between 3 and 120),
  kind             text not null check (kind in ('KK', 'HOSPITAL')),
  address          text check (length(address) <= 200),
  phone            text check (length(phone) <= 40),
  hours            text check (length(hours) <= 120),
  latitude         double precision check (latitude between -90 and 90),
  longitude        double precision check (longitude between -180 and 180),
  coords_source    text check (length(coords_source) <= 80),
  sort_order       int not null default 100 check (sort_order between 0 and 999),
  active           boolean not null default true,
  updated_by       uuid,
  updated_by_name  text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (district, name),
  check ((latitude is null) = (longitude is null))
);
create index ref_facilities_district_idx on app.ref_facilities (district, kind, sort_order);

alter table app.ref_facilities enable row level security;
create policy staff_read on app.ref_facilities for select to authenticated
  using ((select app.is_active_staff())
         and ((select app.my_district()) is null or district = (select app.my_district())));
revoke all on app.ref_facilities from public, anon, authenticated;
grant select on app.ref_facilities to authenticated;

-- The facilities named in the referral text PKD Muallim used so far. Telephone
-- numbers and opening hours are for the PKD to fill in. Coordinates come from
-- OpenStreetMap (KK Tanjong Malim: way 1147615503; Hospital Slim River: way
-- 541462239) and are marked for confirmation; KK Slim River is not on
-- OpenStreetMap, so clinics are listed in directory order until it has them.
insert into app.ref_facilities (district, name, kind, latitude, longitude, coords_source, sort_order) values
  ('Muallim', 'Klinik Kesihatan Tanjong Malim', 'KK', 3.6887057, 101.5243155, 'OpenStreetMap (perlu disahkan)', 10),
  ('Muallim', 'Klinik Kesihatan Slim River', 'KK', null, null, null, 20),
  ('Muallim', 'Hospital Slim River', 'HOSPITAL', 3.8387866, 101.4046237, 'OpenStreetMap (perlu disahkan)', 30);

-- -----------------------------------------------------------------------------
-- 2. Columns
-- -----------------------------------------------------------------------------
alter table app.operations
  add column monitor_days int not null default 14 check (monitor_days between 1 and 30);
-- The free-text referral is now only a fallback for a district without a
-- facility directory. Its old default named Muallim facilities for every district.
alter table app.operations alter column referral_facilities drop not null;
alter table app.operations alter column referral_facilities drop default;

alter table app.notices
  add column purpose text not null default 'LOCKED' check (purpose in ('LOCKED', 'MONITOR'));

alter table app.responses
  add column followup_request text not null default 'NONE' check (followup_request in ('NONE', 'VISIT', 'CALL'));
-- Earlier portal pages asked only for a preferred time: a chosen time was a
-- request (a call only when a telephone number was given).
update app.responses r
   set followup_request = case
         when r.requested_slot ilike 'Mohon panggilan%'
              and exists (select 1 from app.response_contacts c
                           where c.response_id = r.id and c.contact_phone is not null) then 'CALL'
         else 'VISIT' end
 where r.requested_slot is not null;

alter table app.tasks add column last_request_at timestamptz;
alter table app.tasks alter column rule_version set default 'RULE_V2_QR_2026';
-- Requests received before this change must not reopen tasks closed since.
update app.tasks t
   set last_request_at = q.at
  from (select coalesce(p.merged_into, p.id) as premise_id, max(r.received_at) as at
          from app.responses r
          join app.premises p on p.id = r.premise_id
         where r.followup_request <> 'NONE'
         group by 1) q
 where q.premise_id = t.premise_id;

-- -----------------------------------------------------------------------------
-- 3. Facilities: staff list and edit; ordering for the portal
-- -----------------------------------------------------------------------------
create function public.list_facilities(p_district text default null)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
begin
  if not app.is_active_staff() then
    perform app.err('NOT_AUTHORIZED', 'Akses ditolak.');
  end if;
  -- RLS limits the rows to the district of the account.
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', f.id, 'district', f.district, 'name', f.name, 'kind', f.kind, 'address', f.address,
      'phone', f.phone, 'hours', f.hours, 'latitude', f.latitude, 'longitude', f.longitude,
      'coords_source', f.coords_source, 'sort_order', f.sort_order, 'active', f.active,
      'updated_by_name', f.updated_by_name, 'updated_at', f.updated_at)
      order by f.district, f.active desc, f.sort_order, f.name)
    from app.ref_facilities f
    where p_district is null or f.district = p_district), '[]'::jsonb);
end;
$$;

create function public.save_facility(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor    app.staff_profiles;
  v_id       uuid;
  v_old      app.ref_facilities;
  v_row      app.ref_facilities;
  v_district text;
  v_name     text;
  v_kind     text;
  v_lat      numeric;
  v_lng      numeric;
begin
  v_actor := app.require_staff(array['admin', 'penyelia']);
  v_id := app.j_uuid(p, 'id');
  if v_id is not null then
    select * into v_old from app.ref_facilities where id = v_id for update;
    if not found then
      perform app.err('FACILITY_NOT_FOUND', 'Fasiliti tidak ditemui.');
    end if;
  end if;
  v_district := coalesce(app.j_text(p, 'district', 60), v_old.district, v_actor.district);
  if v_district is null or not exists (select 1 from app.ref_districts where name = v_district) then
    perform app.err('INVALID_DISTRICT', 'Sila pilih daerah senarai fasiliti.');
  end if;
  if v_actor.district is not null
     and (v_district <> v_actor.district or coalesce(v_old.district, v_actor.district) <> v_actor.district) then
    perform app.err('DISTRICT_DENIED', 'Akses ditolak: senarai fasiliti ini di luar daerah akaun anda.');
  end if;
  v_name := app.j_text(p, 'name', 120);
  if v_name is null or length(v_name) < 3 then
    perform app.err('FACILITY_NAME_REQUIRED', 'Nama fasiliti wajib diisi (sekurang-kurangnya 3 aksara).');
  end if;
  v_kind := upper(coalesce(app.j_text(p, 'kind', 20), v_old.kind, 'KK'));
  if v_kind not in ('KK', 'HOSPITAL') then
    perform app.err('INVALID_FACILITY_KIND', 'Jenis fasiliti tidak sah.');
  end if;
  v_lat := app.j_num(p, 'latitude', -90, 90);
  v_lng := app.j_num(p, 'longitude', -180, 180);
  if (v_lat is null) <> (v_lng is null) then
    perform app.err('INVALID_FACILITY_COORDS', 'Latitud dan longitud mesti diisi bersama.');
  end if;

  begin
    if v_id is null then
      insert into app.ref_facilities (
        district, name, kind, address, phone, hours, latitude, longitude, coords_source,
        sort_order, active, updated_by, updated_by_name)
      values (
        v_district, v_name, v_kind, app.j_text(p, 'address', 200), app.j_text(p, 'phone', 40),
        app.j_text(p, 'hours', 120), v_lat, v_lng, app.j_text(p, 'coords_source', 80),
        app.j_int(p, 'sort_order', 0, 999, false, 100), app.j_bool(p, 'active', true),
        v_actor.user_id, v_actor.full_name)
      returning * into v_row;
    else
      update app.ref_facilities set
        district = v_district, name = v_name, kind = v_kind,
        address = app.j_text(p, 'address', 200),
        phone = app.j_text(p, 'phone', 40),
        hours = app.j_text(p, 'hours', 120),
        latitude = v_lat, longitude = v_lng,
        coords_source = app.j_text(p, 'coords_source', 80),
        sort_order = app.j_int(p, 'sort_order', 0, 999, false, sort_order),
        active = app.j_bool(p, 'active', active),
        updated_by = v_actor.user_id, updated_by_name = v_actor.full_name, updated_at = now()
      where id = v_id
      returning * into v_row;
    end if;
  exception when unique_violation then
    perform app.err('FACILITY_EXISTS', 'Fasiliti dengan nama ini telah ada dalam senarai daerah ' || v_district || '.');
  end;

  perform app.audit(v_actor.user_id, v_actor.full_name,
                    case when v_id is null then 'CREATE_FACILITY' else 'UPDATE_FACILITY' end,
                    'facility', v_row.id::text, null,
                    jsonb_build_object('district', v_row.district, 'name', v_row.name, 'kind', v_row.kind,
                                       'active', v_row.active, 'has_coords', v_row.latitude is not null));
  return to_jsonb(v_row) - 'updated_by';
end;
$$;

-- Facilities of a district for the resident portal. Within each kind the order
-- is by distance from (p_lat, p_lng) only when every active facility of that
-- kind has coordinates; a list with gaps would put a nearby clinic without
-- coordinates behind a distant one. Distances are not returned.
create function app.portal_facilities(p_district text, p_lat double precision, p_lng double precision)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with f as (
    select f.*,
           case when p_lat is not null and f.latitude is not null then
             2 * 6371 * asin(least(1.0, sqrt(
               power(sin(radians(f.latitude - p_lat) / 2), 2)
               + cos(radians(p_lat)) * cos(radians(f.latitude)) * power(sin(radians(f.longitude - p_lng) / 2), 2))))
           end as km
      from app.ref_facilities f
     where f.district = p_district and f.active
  ),
  k as (
    select kind, (p_lat is not null and bool_and(latitude is not null)) as ranked
      from f
     group by kind
  ),
  r as (
    select f.*, k.ranked,
           row_number() over (partition by f.kind
                              order by case when k.ranked then f.km end, f.sort_order, f.name) as pos
      from f
      join k using (kind)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'name', r.name, 'kind', r.kind, 'address', r.address, 'phone', r.phone, 'hours', r.hours,
           'latitude', r.latitude, 'longitude', r.longitude, 'ranked', r.ranked, 'position', r.pos)
           order by r.kind desc, r.pos), '[]'::jsonb)
    from r;
$$;

-- What the resident is told after answering.
create or replace function app.resident_status_label(p_symptomatic int, p_warning boolean)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_warning then 'Tanda amaran direkodkan. Dapatkan rawatan SEGERA di Jabatan Kecemasan hospital atau klinik kesihatan terdekat — jangan tunggu lawatan petugas.'
    when coalesce(p_symptomatic, 0) > 0 then 'Gejala direkodkan. Dapatkan pemeriksaan di klinik kesihatan terdekat hari ini; petugas kesihatan juga akan menyemak maklumat anda.'
    else 'Tiada gejala dilaporkan. Terima kasih atas kerjasama anda.'
  end;
$$;

create function app.resident_followup_label(p_request text, p_slot text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_request
    when 'VISIT' then ' Permohonan lawatan susulan ke rumah' || coalesce(' pada waktu ' || p_slot, '')
                      || ' diterima; petugas akan menghubungi anda untuk mengesahkan masa.'
    when 'CALL' then ' Permohonan panggilan telefon' || coalesce(' pada waktu ' || p_slot, '')
                     || ' diterima; petugas akan menghubungi anda.'
    else ''
  end;
$$;

-- The portal's answer for a stored response (new or replayed).
create function app.portal_ack(p_response_id uuid, p_replay boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'ok', true,
    'replay', p_replay,
    'response_id', r.id,
    'received_at', r.received_at,
    'severity', case when cardinality(r.warning_signs) > 0 then 'WARNING'
                     when r.symptomatic_count > 0 or cardinality(r.symptoms) > 0 then 'SYMPTOM'
                     else 'NONE' end,
    'followup_request', r.followup_request,
    'requested_slot', r.requested_slot,
    'valid_until', n.expires_at,
    'status_label', app.resident_status_label(r.symptomatic_count, cardinality(r.warning_signs) > 0)
                    || app.resident_followup_label(r.followup_request, r.requested_slot))
  from app.responses r
  join app.notices n on n.id = r.notice_id
  where r.id = p_response_id;
$$;

-- -----------------------------------------------------------------------------
-- 4. Notices: purpose
-- -----------------------------------------------------------------------------
drop function app.create_notice(app.operations, app.premises, app.staff_profiles, boolean, int, boolean);
create function app.create_notice(
  p_op app.operations, p_prem app.premises, p_actor app.staff_profiles,
  p_stock boolean, p_team int, p_delivered boolean, p_purpose text default 'LOCKED')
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
        issued_by, issued_by_name, delivered_at, delivered_by, delivered_by_name, expires_at, purpose)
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
             when p_purpose = 'MONITOR' then now() + make_interval(days => p_op.monitor_days)
             else now() + make_interval(hours => p_op.token_ttl_hours) end,
        coalesce(p_purpose, 'LOCKED'))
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

drop function public.issue_notice(uuid, boolean, boolean);
create function public.issue_notice(
  p_premise_id uuid, p_mark_delivered boolean default true, p_regenerate boolean default false,
  p_purpose text default null)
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
  v_purpose text;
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
  -- LOCKED: the household could not be screened. MONITOR: screened occupants
  -- (latest visit Kod 1) report new symptoms during the monitoring window.
  v_purpose := upper(nullif(btrim(p_purpose), ''));
  if v_purpose is null then
    v_purpose := case when v_latest = '1' then 'MONITOR' else 'LOCKED' end;
  elsif v_purpose not in ('LOCKED', 'MONITOR') then
    perform app.err('INVALID_PURPOSE', 'Jenis notis tidak sah.');
  end if;

  if not coalesce(p_regenerate, false) then
    select * into v_notice from app.notices
     where premise_id = v_prem.id and status = 'ACTIVE' and expires_at > now() and purpose = v_purpose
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
    -- One active link per premise: a notice of the other purpose is replaced.
    update app.notices set status = 'REVOKED', revoked_at = now(), revoked_by = v_actor.user_id,
           revoke_reason = 'Digantikan dengan notis ' || case v_purpose when 'MONITOR' then 'pemantauan kendiri' else 'rumah berkunci' end,
           updated_at = now()
     where premise_id = v_prem.id and status = 'ACTIVE' and expires_at > now();
  else
    update app.notices set status = 'REVOKED', revoked_at = now(), revoked_by = v_actor.user_id,
           revoke_reason = 'Digantikan dengan notis baharu', updated_at = now()
     where premise_id = v_prem.id and status = 'ACTIVE';
  end if;

  v_id := app.create_notice(v_op, v_prem, v_actor, false, v_prem.team, coalesce(p_mark_delivered, false), v_purpose);
  perform app.refresh_task(v_prem.id);
  perform app.audit(v_actor.user_id, v_actor.full_name, 'ISSUE_NOTICE', 'notice', v_id::text, v_op.id,
                    jsonb_build_object('premise', v_prem.code, 'delivered', coalesce(p_mark_delivered, false),
                                       'regenerate', coalesce(p_regenerate, false), 'purpose', v_purpose));
  return app.notice_payload(v_id, true) || jsonb_build_object('reused', false);
end;
$$;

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
    'district', o.district,
    'purpose', n.purpose,
    'monitor_days', o.monitor_days,
    'token', case when p_with_token then t.token end
  )
  from app.notices n
  join app.operations o on o.id = n.operation_id
  left join app.premises p on p.id = n.premise_id
  left join app.notice_tokens t on t.notice_id = n.id
  where n.id = p_notice_id;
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
      'token_preview', n.token_preview, 'purpose', n.purpose) order by n.issued_at desc)
    from app.notices n
    left join app.premises p on p.id = n.premise_id
    where n.operation_id = p_operation_id), '[]'::jsonb);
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
                   'status', case when n.expires_at <= now() then 'EXPIRED' else n.status end, 'purpose', n.purpose)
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

-- -----------------------------------------------------------------------------
-- 5. Resident portal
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
  v_lat    double precision;
  v_lng    double precision;
  v_from   text;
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
  -- Facilities are ordered from the premise location (else the assembly point of
  -- the operation). Only the order is returned, never a distance.
  if v_prem.latitude is not null then
    v_lat := v_prem.latitude;
    v_lng := v_prem.longitude;
    v_from := 'PREMIS';
  elsif v_op.assembly_lat is not null then
    v_lat := v_op.assembly_lat;
    v_lng := v_op.assembly_lng;
    v_from := 'LOKALITI';
  end if;
  return jsonb_build_object(
    'valid', true,
    'notice_code', v_notice.code,
    'premise_code', v_prem.code,
    'district', v_op.district,
    'locality', v_op.locality,
    'official_phone', v_op.official_phone,
    'referral_facilities', v_op.referral_facilities,
    'expires_at', v_notice.expires_at,
    'is_demo', v_op.is_demo,
    'purpose', v_notice.purpose,
    'monitor_days', v_op.monitor_days,
    'facilities', app.portal_facilities(v_op.district, v_lat, v_lng),
    'ranked_from', v_from);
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
  v_req       text;
  v_cap       int;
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
    return app.portal_ack(v_existing.id, true);
  end if;

  select count(*) filter (where received_at > now() - interval '1 hour'), count(*)
    into v_recent, v_total
    from app.responses where notice_id = v_notice.id;
  -- A monitoring link is used over two weeks, so it allows more answers in total.
  v_cap := case when v_notice.purpose = 'MONITOR' then 60 else 30 end;
  if v_recent >= 6 or v_total >= v_cap then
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
  -- Follow-up request: NONE, VISIT (home visit) or CALL (phone call first).
  -- Older portal pages only asked for a preferred time, which is a request.
  if p ? 'followup_request' then
    v_req := upper(nullif(btrim(p ->> 'followup_request'), ''));
    if v_req is null or v_req not in ('VISIT', 'CALL') then
      v_req := 'NONE';
      v_slot := null;
    end if;
  else
    v_req := case when v_slot is null then 'NONE' when v_slot ilike 'Mohon panggilan%' then 'CALL' else 'VISIT' end;
    if v_slot ilike 'Mohon panggilan%' then
      v_slot := null;
    end if;
  end if;
  -- A call needs a number. The health report itself is never refused for it:
  -- without a valid number the request becomes a home visit.
  if v_req = 'CALL' and v_phone is null then
    v_req := 'VISIT';
  end if;
  v_valid := case
    when not v_confirmed or coalesce(v_scr, 0) <= 0 or (coalesce(v_house, 0) > 0 and v_scr > v_house) then 'INCOMPLETE'
    else 'VALID' end;

  insert into app.responses (
    id, notice_id, operation_id, premise_id, submitted_at_client, confirmed_premise, household_size,
    screened_count, symptomatic_count, symptoms, warning_signs, requested_slot, validation_status, followup_request)
  values (
    v_rid, v_notice.id, v_op.id, v_notice.premise_id, v_client_at, v_confirmed, v_house,
    v_scr, v_symp, v_symptoms, v_warnings, v_slot, v_valid, v_req)
  on conflict (id) do nothing
  returning id into v_inserted;
  if v_inserted is null then
    return app.portal_ack(v_rid, true);
  end if;

  if v_phone is not null or v_note is not null then
    insert into app.response_contacts (response_id, contact_phone, resident_note) values (v_rid, v_phone, v_note);
  end if;

  -- A household that answered can report new symptoms with the same link
  -- until the end of the monitoring window.
  if v_valid = 'VALID' then
    update app.notices
       set expires_at = greatest(expires_at, now() + make_interval(days => v_op.monitor_days)), updated_at = now()
     where id = v_notice.id and status = 'ACTIVE';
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
                       'validation', v_valid, 'followup_request', v_req));

  return app.portal_ack(v_rid, false);
end;
$$;

-- -----------------------------------------------------------------------------
-- 6. Follow-up tasks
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
  v_last_kod1_at     timestamptz;
  r_req              text;
  r_req_slot         text;
  r_req_at           timestamptz;
  v_req_pending      boolean;
  v_req_text         text;
  v_req_said         boolean := false;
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
                                     or cardinality(warning_signs) > 0),
         max(recorded_at) filter (where status_code = '1')
    into v_visit_count, v_ever_visited, v_ever_24, v_staff_warn, v_staff_symp, v_first_24_at, v_staff_flag_at,
         v_last_kod1_at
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

  -- The latest follow-up request of the household; it is pending until a team
  -- meets the household (Kod 1) after it.
  select r.followup_request, r.requested_slot, r.received_at
    into r_req, r_req_slot, r_req_at
    from app.responses r
   where r.premise_id = any (v_ids) and r.followup_request <> 'NONE'
   order by r.received_at desc
   limit 1;
  v_req_pending := r_req_at is not null and r_req_at > coalesce(v_last_kod1_at, '-infinity'::timestamptz);
  v_req_text := case r_req when 'CALL' then 'panggilan telefon' else 'lawatan susulan ke rumah' end
                || coalesce(' pada waktu ' || r_req_slot, '');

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
  elsif v_req_pending then
    v_rank := 3;
    v_prio := 'Perlu pengesahan';
    v_reason := 'Penduduk memohon ' || v_req_text || ' melalui QR. Sahkan masa dengan penduduk'
                || case when r_req = 'CALL' then ' dan hubungi nombor yang diberi.' else '.' end;
    v_req_said := true;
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

  if v_req_pending and not v_req_said then
    v_reason := v_reason || ' Penduduk juga memohon ' || v_req_text || '.';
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
    if v_req_pending
       and r_req_at > coalesce(v_task.last_request_at, '-infinity'::timestamptz)
       and v_status in ('Selesai', 'Dibatalkan') then
      v_status := 'Perlu Disemak';
      v_note := coalesce(v_note, 'Dibuka semula secara automatik: penduduk memohon ' || v_req_text || ' melalui QR.');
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
    last_action_note, last_action_by_name, last_action_at, last_request_at, rule_version)
  values (
    v_op.id, v_canon, v_notice.id, v_prem.team, v_prio, v_rank, v_reason,
    v_warn, v_symp, r_incomplete, r_cnt, r_last_at,
    v_flag_at, v_anchor, v_anchor_src, v_status, 'Pasukan ' || v_prem.team,
    v_note, case when v_note is not null then 'SISTEM' end, case when v_note is not null then now() end,
    r_req_at, 'RULE_V2_QR_2026')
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
    last_request_at       = excluded.last_request_at,
    rule_version          = excluded.rule_version,
    last_action_note      = coalesce(excluded.last_action_note, t.last_action_note),
    last_action_by_name   = case when excluded.last_action_note is not null then 'SISTEM' else t.last_action_by_name end,
    last_action_at        = case when excluded.last_action_note is not null then now() else t.last_action_at end,
    revision              = t.revision + 1,
    updated_at            = now()
  returning id into v_task_id;

  return v_task_id;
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
                                               'expires_at', n.expires_at, 'purpose', n.purpose,
                                               'status', case when n.expires_at <= now() then 'EXPIRED' else n.status end)
                       from app.notices n
                      where n.premise_id = t.premise_id and n.status = 'ACTIVE'
                      order by n.issued_at desc limit 1),
          'latest_response', (select jsonb_build_object(
                                 'received_at', r.received_at, 'requested_slot', r.requested_slot,
                                 'followup_request', r.followup_request,
                                 'symptoms', to_jsonb(r.symptoms), 'warning_signs', to_jsonb(r.warning_signs),
                                 'symptomatic_count', r.symptomatic_count, 'household_size', r.household_size,
                                 'screened_count', r.screened_count, 'validation_status', r.validation_status,
                                 'contact_phone', rc.contact_phone, 'resident_note', rc.resident_note)
                                from app.responses r
                                join app.premises rp on rp.id = r.premise_id
                                left join app.response_contacts rc on rc.response_id = r.id
                               where coalesce(rp.merged_into, rp.id) = t.premise_id
                               order by r.received_at desc limit 1),
          'request', (select jsonb_build_object(
                         'kind', r.followup_request, 'slot', r.requested_slot, 'at', r.received_at,
                         'pending', r.received_at > coalesce((
                            select max(v.recorded_at) from app.visits v
                              join app.premises vp on vp.id = v.premise_id
                             where coalesce(vp.merged_into, vp.id) = t.premise_id and not v.voided
                               and v.status_code = '1'), '-infinity'::timestamptz))
                        from app.responses r
                        join app.premises rp on rp.id = r.premise_id
                       where coalesce(rp.merged_into, rp.id) = t.premise_id and r.followup_request <> 'NONE'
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

-- -----------------------------------------------------------------------------
-- 7. Operations: monitoring window
-- -----------------------------------------------------------------------------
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
      team_count, required_staff, unresponded_hours, token_ttl_hours, monitor_days, status, is_demo, created_by)
    values (
      v_code, coalesce(v_district, v_actor.district, 'Muallim'), v_loc, v_date, app.j_text(p, 'assembly_time', 40), app.j_text(p, 'start_time', 40),
      app.j_text(p, 'end_time', 40), app.j_text(p, 'assembly_point', 160), v_lat, v_lng,
      app.j_text(p, 'coordinator_name', 120), app.j_text(p, 'official_phone', 80),
      app.j_text(p, 'recipient_type', 120), app.j_text(p, 'recipient_name', 160),
      app.j_text(p, 'access_notes', 400),
      app.j_text(p, 'referral_facilities', 300),
      v_teams, app.j_int(p, 'required_staff', 0, 500, false, 16),
      app.j_int(p, 'unresponded_hours', 1, 240, false, 24), app.j_int(p, 'token_ttl_hours', 1, 720, false, 72),
      app.j_int(p, 'monitor_days', 1, 30, false, 14),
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
      monitor_days = app.j_int(p, 'monitor_days', 1, 30, false, monitor_days),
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

-- -----------------------------------------------------------------------------
-- 8. Grants: new and re-created functions start closed; open exactly the API
-- -----------------------------------------------------------------------------
revoke execute on function
  app.portal_facilities(text, double precision, double precision),
  app.portal_ack(uuid, boolean),
  app.resident_followup_label(text, text),
  app.create_notice(app.operations, app.premises, app.staff_profiles, boolean, int, boolean, text),
  public.list_facilities(text),
  public.save_facility(jsonb),
  public.issue_notice(uuid, boolean, boolean, text)
from public, anon, authenticated;

grant execute on function
  public.list_facilities(text),
  public.save_facility(jsonb),
  public.issue_notice(uuid, boolean, boolean, text)
to authenticated;
