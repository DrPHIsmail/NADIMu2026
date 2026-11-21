-- =============================================================================
-- NADIMu 2026 — Bahagian C: several field actions per visit.
--
-- A visit can now record more than one field action, for example
-- "Pendidikan Kesihatan; Kompaun Seksyen 8; Rujuk Klinik Kesihatan".
-- They are kept in the existing visits.field_action column, separated by "; "
-- (no action label contains ";"). A client that sends a single action (older
-- app version, offline outbox, Bahagian D bulk entry) is accepted unchanged,
-- and old visits keep their text.
--
-- 1. visits.field_action may hold up to 400 characters (was 120).
-- 2. get_reference(): the action list is made of single actions, and adds
--    Arahan Pembersihan, Kompaun Seksyen 8 and Kompaun Seksyen 13.
--    "Pendidikan Kesihatan & Abate" is dropped (Abate has its own checkbox);
--    "Ambil Sampel & Rujuk Klinik" becomes Ambil Sampel + Rujuk Klinik Kesihatan.
-- 3. save_visit(): unchanged apart from the field_action length limit.
-- create or replace keeps both functions' owner and grants.
-- =============================================================================

alter table app.visits drop constraint visits_field_action_check;
alter table app.visits add constraint visits_field_action_check check (length(field_action) <= 400);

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
      'Arahan Pembersihan', 'Kompaun Seksyen 8', 'Kompaun Seksyen 13', 'Tiada Tindakan (Kosong/Lot Kosong)'),
    'task_statuses', jsonb_build_array(
      'Baharu', 'Perlu Disemak', 'Ditugaskan', 'Dihubungi', 'Lawatan Dijadualkan', 'Selesai', 'Dibatalkan'),
    'priorities', jsonb_build_array(
      'Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan'),
    'rule_version', 'RULE_V1_OP_2026',
    'calc_version', 'CALC_V1'
  );
$$;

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
    app.j_text(p, 'field_action', 400),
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
