-- Resident self-report (migration resident_followup): QR purpose and monitoring
-- window, explicit follow-up requests, and the referral facility directory.
begin;

do $$
declare
  v_super  uuid := test.make_user('negeri@test.my', 'admin', 'Pentadbir Negeri');
  v_kpen   uuid := test.make_user('kinta.penyelia@test.my', 'penyelia', 'Penyelia Kinta');
  v_kpet   uuid := test.make_user('kinta.petugas@test.my', 'petugas', 'Petugas Kinta');
  v_mpen   uuid := test.make_user('muallim.penyelia@test.my', 'penyelia', 'Penyelia Muallim');
  v_op     uuid;
  v_op_m   uuid;
  v_kk_a   uuid;
  v_kk_b   uuid;
  v_hosp   uuid;
  v_prem   uuid;
  v_prem2  uuid;
  v_prem3  uuid;
  v_mfac   uuid := (select id from app.ref_facilities where district = 'Muallim' order by sort_order limit 1);
  r        jsonb;
  n1       jsonb;
  n2       jsonb;
  v_task   record;
  v_exp    timestamptz;
  i        int;
begin
  update app.staff_profiles set district = 'Kinta' where user_id in (v_kpen, v_kpet);
  update app.staff_profiles set district = 'Muallim' where user_id = v_mpen;

  -- ---------------------------------------------------------------------------
  -- Facility directory
  -- ---------------------------------------------------------------------------
  perform test.login(v_mpen);
  r := public.list_facilities();
  perform test.eq(jsonb_array_length(r), 3, 'Muallim starts with the three facilities of its referral text');
  perform test.eq((select string_agg(f ->> 'name', ', ' order by (f ->> 'sort_order')::int) from jsonb_array_elements(r) f),
                  'Klinik Kesihatan Tanjong Malim, Klinik Kesihatan Slim River, Hospital Slim River', 'seeded names');
  perform test.ok((select bool_and(f ->> 'phone' is null) from jsonb_array_elements(r) f),
                  'no telephone number is invented for the seeded facilities');

  perform test.login(v_kpen);
  perform test.eq(jsonb_array_length(public.list_facilities()), 0, 'Kinta staff do not see the Muallim list');
  r := public.save_facility(jsonb_build_object('name', 'KK Ujian A', 'kind', 'KK', 'phone', '05-000 0001',
                                               'hours', 'Isnin-Jumaat 8.00 pagi - 5.00 petang',
                                               'latitude', 4.60, 'longitude', 101.10, 'sort_order', 10));
  v_kk_a := (r ->> 'id')::uuid;
  perform test.eq(r ->> 'district', 'Kinta', 'a new facility belongs to the district of the account');
  v_kk_b := (public.save_facility(jsonb_build_object('name', 'KK Ujian B', 'kind', 'KK',
                                                     'latitude', 4.50, 'longitude', 101.00, 'sort_order', 20)) ->> 'id')::uuid;
  v_hosp := (public.save_facility(jsonb_build_object('name', 'Hospital Ujian', 'kind', 'HOSPITAL', 'phone', '05-000 0999',
                                                     'latitude', 4.59, 'longitude', 101.09)) ->> 'id')::uuid;
  perform test.raises(format('select public.save_facility(%L::jsonb)', jsonb_build_object('name', 'KK Ujian A', 'kind', 'KK')),
                      'FACILITY_EXISTS', 'a district lists a facility once');
  perform test.raises(format('select public.save_facility(%L::jsonb)', jsonb_build_object('name', 'KK Separuh', 'latitude', 4.5)),
                      'INVALID_FACILITY_COORDS', 'latitude and longitude go together');
  perform test.raises(format('select public.save_facility(%L::jsonb)', jsonb_build_object('name', 'KK Lain', 'kind', 'KLINIK')),
                      'INVALID_FACILITY_KIND', 'only clinics and hospitals');
  perform test.raises(format('select public.save_facility(%L::jsonb)',
                             jsonb_build_object('name', 'KK Muallim Baharu', 'kind', 'KK', 'district', 'Muallim')),
                      'DISTRICT_DENIED', 'no facility in another district');
  perform test.raises(format('select public.save_facility(%L::jsonb)',
                             jsonb_build_object('id', v_mfac, 'name', 'Ubah')),
                      'DISTRICT_DENIED', 'no edit of a facility of another district');
  r := public.save_facility(jsonb_build_object('id', v_kk_a, 'name', 'KK Ujian A', 'kind', 'KK', 'phone', '05-000 0002',
                                               'latitude', 4.60, 'longitude', 101.10));
  perform test.eq(r ->> 'phone', '05-000 0002', 'a facility can be edited');
  perform test.eq((r ->> 'sort_order')::int, 10, 'an edit without sort_order keeps it');

  perform test.login(v_kpet);
  perform test.eq(jsonb_array_length(public.list_facilities()), 3, 'field officers read the list of their district');
  perform test.raises(format('select public.save_facility(%L::jsonb)', jsonb_build_object('name', 'KK Petugas')),
                      'NOT_AUTHORIZED', 'field officers do not edit the list');

  perform test.anon();
  perform test.raises('select count(*) from app.ref_facilities', '42501', 'anon has no access to the directory table');
  perform test.raises('select public.list_facilities()', '42501', 'anon cannot list facilities');
  perform test.raises('select public.save_facility(''{}''::jsonb)', '42501', 'anon cannot save facilities');

  -- ---------------------------------------------------------------------------
  -- Portal: facilities nearest first, without distances
  -- ---------------------------------------------------------------------------
  perform test.login(v_kpen);
  v_op := (public.save_operation(jsonb_build_object('locality', 'Taman Rujukan', 'code', 'OP-RJ-1', 'team_count', 2)) ->> 'id')::uuid;
  perform test.eq((select monitor_days from app.operations where id = v_op), 14, 'monitoring window defaults to 14 days');
  perform test.eq((select referral_facilities from app.operations where id = v_op), null::text,
                  'no Muallim referral text is put on an operation of another district');
  r := test.visit(v_op, 1, 'No 1 Jalan Rujukan', '2',
                  jsonb_build_object('latitude', 4.51, 'longitude', 101.01, 'location_source', 'Input manual'));
  v_prem := (r ->> 'premise_id')::uuid;
  n1 := public.issue_notice(v_prem, true, false);
  perform test.eq(n1 ->> 'purpose', 'LOCKED', 'a locked house gets a LOCKED notice');
  perform test.ok((n1 ->> 'expires_at')::timestamptz between now() + interval '71 hours' and now() + interval '73 hours',
                  'a LOCKED notice keeps the operation token validity (72 h)');

  perform test.anon();
  r := public.portal_verify(n1 ->> 'token');
  perform test.eq(r ->> 'purpose', 'LOCKED', 'portal knows the purpose');
  perform test.eq((r ->> 'monitor_days')::int, 14, 'portal knows the monitoring window');
  perform test.eq(r ->> 'ranked_from', 'PREMIS', 'facilities ordered from the premise location');
  perform test.eq((select string_agg(f ->> 'name', ', ' order by ord) from jsonb_array_elements(r -> 'facilities') with ordinality x(f, ord)),
                  'KK Ujian B, KK Ujian A, Hospital Ujian', 'nearest clinic first, then hospitals');
  perform test.ok((select bool_and((f ->> 'ranked')::boolean) from jsonb_array_elements(r -> 'facilities') f),
                  'every kind is ranked when all facilities have coordinates');
  perform test.ok(r::text !~ '"(km|distance|premise_lat|latitude_premis)"' and not (r ? 'latitude'),
                  'no distance or premise location is returned');
  perform test.ok(not exists (select 1 from jsonb_array_elements(r -> 'facilities') f
                               where f ->> 'name' like '%Slim River%' or f ->> 'name' like '%Tanjong Malim%'),
                  'only facilities of the notice''s district');

  -- a clinic without coordinates switches clinics back to the directory order
  perform test.login(v_kpen);
  perform public.save_facility(jsonb_build_object('name', 'KK Tanpa Koordinat', 'kind', 'KK', 'sort_order', 5));
  perform test.anon();
  r := public.portal_verify(n1 ->> 'token');
  perform test.eq((select string_agg(f ->> 'name', ', ' order by ord) from jsonb_array_elements(r -> 'facilities') with ordinality x(f, ord)),
                  'KK Tanpa Koordinat, KK Ujian A, KK Ujian B, Hospital Ujian',
                  'clinics in directory order when one has no coordinates');
  perform test.eq((select string_agg(f ->> 'ranked', ',' order by ord) from jsonb_array_elements(r -> 'facilities') with ordinality x(f, ord)),
                  'false,false,false,true', 'clinics unranked, hospitals still ranked');

  -- an inactive facility is not shown
  perform test.login(v_kpen);
  perform public.save_facility(jsonb_build_object('id', (select id from app.ref_facilities where name = 'KK Tanpa Koordinat'),
                                                  'name', 'KK Tanpa Koordinat', 'active', false));
  perform test.anon();
  perform test.eq(jsonb_array_length(public.portal_verify(n1 ->> 'token') -> 'facilities'), 3, 'inactive facility hidden');

  -- without a premise location the assembly point of the operation is used
  perform test.login(v_kpen);
  perform public.save_operation(jsonb_build_object('id', v_op, 'locality', 'Taman Rujukan', 'team_count', 2,
                                                   'assembly_lat', 4.61, 'assembly_lng', 101.11));
  r := test.visit(v_op, 1, 'No 2 Jalan Rujukan', '2');
  v_prem2 := (r ->> 'premise_id')::uuid;
  n2 := public.issue_notice(v_prem2, true, false);
  perform test.anon();
  r := public.portal_verify(n2 ->> 'token');
  perform test.eq(r ->> 'ranked_from', 'LOKALITI', 'assembly point used when the premise has no location');
  perform test.eq(r -> 'facilities' -> 0 ->> 'name', 'KK Ujian A', 'nearest to the assembly point');

  -- ---------------------------------------------------------------------------
  -- Monitoring notices for screened households (Kod 1)
  -- ---------------------------------------------------------------------------
  perform test.login(v_kpen);
  r := test.visit(v_op, 2, 'No 3 Jalan Rujukan', '1', jsonb_build_object('occupants_screened', 4));
  v_prem3 := (r ->> 'premise_id')::uuid;
  r := public.issue_notice(v_prem3, true, false);
  perform test.eq(r ->> 'purpose', 'MONITOR', 'a screened household (Kod 1) gets a monitoring notice');
  perform test.ok((r ->> 'expires_at')::timestamptz between now() + interval '13 days 23 hours' and now() + interval '14 days 1 hour',
                  'a monitoring notice lasts the monitoring window');
  perform test.eq((r ->> 'monitor_days')::int, 14, 'the notice payload names the window for the printed card');
  perform test.eq(public.issue_notice(v_prem3, true, false) ->> 'id', r ->> 'id', 'issuing again reuses it');
  perform test.raises(format('select public.issue_notice(%L, true, false, %L)', v_prem3, 'LAIN'),
                      'INVALID_PURPOSE', 'unknown purpose refused');

  -- switching purpose replaces the active notice (one active link per premise)
  n2 := public.issue_notice(v_prem2, true, false, 'MONITOR');
  perform test.eq(n2 ->> 'purpose', 'MONITOR', 'purpose can be chosen explicitly');
  perform test.eq((select count(*) from app.notices where premise_id = v_prem2 and status = 'ACTIVE')::int, 1,
                  'one active notice per premise');
  perform test.eq((select revoke_reason from app.notices where premise_id = v_prem2 and status = 'REVOKED'),
                  'Digantikan dengan notis pemantauan kendiri', 'the replaced notice says why');
  perform test.eq((select n ->> 'purpose' from jsonb_array_elements(public.list_notices(v_op)) n where n ->> 'id' = n2 ->> 'id'),
                  'MONITOR', 'notice list shows the purpose');
  perform test.eq((select p -> 'notice' ->> 'purpose' from jsonb_array_elements(public.list_premises(v_op)) p
                    where p ->> 'id' = v_prem3::text), 'MONITOR', 'premise list shows the purpose');

  -- the monitoring window is a setting of the operation
  perform public.save_operation(jsonb_build_object('id', v_op, 'locality', 'Taman Rujukan', 'team_count', 2, 'monitor_days', 7));
  perform test.raises(format('select public.save_operation(%L::jsonb)',
                             jsonb_build_object('id', v_op, 'locality', 'Taman Rujukan', 'monitor_days', 31)),
                      'INVALID_MONITOR_DAYS', 'monitoring window is 1-30 days');
  r := public.issue_notice(v_prem3, true, true);
  perform test.ok((r ->> 'expires_at')::timestamptz between now() + interval '6 days 23 hours' and now() + interval '7 days 1 hour',
                  'a new monitoring notice uses the new window');
  perform public.save_operation(jsonb_build_object('id', v_op, 'locality', 'Taman Rujukan', 'team_count', 2, 'monitor_days', 14));

  -- ---------------------------------------------------------------------------
  -- Answers keep the link usable; follow-up requests
  -- ---------------------------------------------------------------------------
  perform test.anon();
  r := public.portal_submit(n1 ->> 'token', jsonb_build_object(
         'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 3, 'screened_count', 3,
         'followup_request', 'VISIT', 'requested_slot', 'Petang (2.30 petang - 5.00 petang)'));
  perform test.eq((r ->> 'ok')::boolean, true, 'answer with a visit request accepted');
  perform test.eq(r ->> 'followup_request', 'VISIT', 'request echoed back');
  perform test.ok((r ->> 'status_label') like 'Tiada gejala%Permohonan lawatan susulan ke rumah pada waktu Petang (2.30 petang - 5.00 petang) diterima;%',
                  'resident told the visit request was received');
  perform test.ok((r ->> 'valid_until')::timestamptz > now() + interval '13 days',
                  'a valid answer keeps the link usable for the monitoring window');

  perform test.login(v_kpen);
  select * into v_task from app.tasks where premise_id = v_prem;
  perform test.eq(v_task.rule_priority, 'Perlu pengesahan', 'a pending visit request needs staff confirmation (P3)');
  perform test.ok(v_task.priority_reason like 'Penduduk memohon lawatan susulan ke rumah pada waktu Petang (2.30 petang - 5.00 petang) melalui QR.%', 'reason names the request');
  perform test.eq(v_task.rule_version, 'RULE_V2_QR_2026', 'rule version recorded');
  r := (select t from jsonb_array_elements(public.list_tasks(v_op)) t where t ->> 'premise_id' = v_prem::text);
  perform test.eq(r -> 'request' ->> 'kind', 'VISIT', 'task list shows the request');
  perform test.eq((r -> 'request' ->> 'pending')::boolean, true, 'request pending until the household is met');

  -- the team meets the household: request fulfilled, task closes by itself
  perform test.visit(v_op, 1, null, '1', jsonb_build_object('premise_id', v_prem, 'occupants_screened', 3));
  select * into v_task from app.tasks where premise_id = v_prem;
  perform test.eq(v_task.task_status, 'Selesai', 'a successful revisit closes the request');
  perform test.eq(v_task.rule_priority, 'Tiada gejala dilaporkan', 'no request pending after the revisit');
  r := (select t from jsonb_array_elements(public.list_tasks(v_op)) t where t ->> 'premise_id' = v_prem::text);
  perform test.eq((r -> 'request' ->> 'pending')::boolean, false, 'request shown as fulfilled');

  -- a new request after closing reopens the task
  perform test.anon();
  r := public.portal_submit(n1 ->> 'token', jsonb_build_object(
         'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 3, 'screened_count', 3,
         'followup_request', 'CALL', 'contact_phone', '012-555 0000', 'requested_slot', 'Pagi (8.30 pagi - 12.00 tengah hari)'));
  perform test.eq(r ->> 'followup_request', 'CALL', 'call request with a number');
  perform test.login(v_kpen);
  select * into v_task from app.tasks where premise_id = v_prem;
  perform test.eq(v_task.task_status, 'Perlu Disemak', 'a new request reopens a closed task');
  perform test.ok(v_task.last_action_note like 'Dibuka semula secara automatik: penduduk memohon panggilan telefon%',
                  'the reopening is explained');
  perform test.ok(v_task.priority_reason like '%hubungi nombor yang diberi.', 'call request asks staff to phone');

  -- a call without a valid number becomes a visit; a symptom report is never refused for it
  perform test.anon();
  r := public.portal_submit(n2 ->> 'token', jsonb_build_object(
         'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 2, 'screened_count', 1,
         'symptomatic_count', 1, 'symptoms', jsonb_build_array('Demam panas mengejut'),
         'warning_signs', jsonb_build_array('Sakit perut teruk'),
         'followup_request', 'CALL', 'contact_phone', '12'));
  perform test.eq((r ->> 'ok')::boolean, true, 'warning-sign report stored although the number is invalid');
  perform test.eq(r ->> 'followup_request', 'VISIT', 'call without a number becomes a visit request');
  perform test.eq(r ->> 'severity', 'WARNING', 'severity WARNING for a warning sign');
  perform test.ok((r ->> 'status_label') like 'Tanda amaran direkodkan. Dapatkan rawatan SEGERA%', 'urgent advice');
  perform test.login(v_kpen);
  select * into v_task from app.tasks where premise_id = v_prem2;
  perform test.eq(v_task.rule_priority, 'Segera', 'warning sign stays P1 with a request');
  perform test.ok(v_task.priority_reason like '%Penduduk juga memohon lawatan susulan ke rumah.', 'request added to the P1 reason');

  perform test.owner();
end $$;

-- Second block: older portal pages, symptom severity, monitoring cap, audit.
do $$
declare
  v_pen  uuid := (select user_id from app.staff_profiles where email = 'kinta.penyelia@test.my');
  v_op   uuid;
  v_prem uuid;
  n      jsonb;
  r      jsonb;
  i      int;
begin
  perform test.login(v_pen);
  v_op := (public.save_operation(jsonb_build_object('locality', 'Taman Lama', 'code', 'OP-RJ-2')) ->> 'id')::uuid;
  v_prem := (test.visit(v_op, 1, 'No 9 Jalan Lama', '1', jsonb_build_object('occupants_screened', 2)) ->> 'premise_id')::uuid;
  n := public.issue_notice(v_prem, true, false);

  perform test.anon();
  r := public.portal_submit(n ->> 'token', jsonb_build_object(
         'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 2, 'screened_count', 2,
         'requested_slot', 'Lewat petang (5.30 petang - 7.30 malam)'));
  perform test.eq(r ->> 'followup_request', 'VISIT', 'older pages: a preferred time is a visit request');
  r := public.portal_submit(n ->> 'token', jsonb_build_object(
         'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 2, 'screened_count', 1,
         'requested_slot', 'Mohon panggilan telefon terlebih dahulu', 'contact_phone', '013-111 2222',
         'symptoms', jsonb_build_array('Ruam bintik merah')));
  perform test.eq(r ->> 'followup_request', 'CALL', 'older pages: the phone-call option is a call request');
  perform test.eq(r ->> 'requested_slot', null, 'the phone-call option is not kept as a time');
  perform test.eq(r ->> 'severity', 'SYMPTOM', 'severity SYMPTOM without warning signs');
  perform test.ok((r ->> 'status_label') like 'Gejala direkodkan. Dapatkan pemeriksaan di klinik kesihatan terdekat hari ini%',
                  'symptomatic residents are told to see a clinic today');

  -- a monitoring link allows 60 answers in total (30 for a locked-house link)
  perform test.owner();
  insert into app.responses (id, notice_id, operation_id, premise_id, received_at, confirmed_premise,
                             household_size, screened_count, validation_status)
  select gen_random_uuid(), (n ->> 'id')::uuid, v_op, v_prem, now() - interval '2 hours', true, 2, 1, 'VALID'
    from generate_series(1, 57);
  perform test.anon();
  r := public.portal_submit(n ->> 'token', jsonb_build_object('request_id', gen_random_uuid(),
                              'confirmed_premise', true, 'household_size', 2, 'screened_count', 1));
  perform test.eq((r ->> 'ok')::boolean, true, '60th answer on a monitoring link accepted');
  r := public.portal_submit(n ->> 'token', jsonb_build_object('request_id', gen_random_uuid(),
                              'confirmed_premise', true, 'household_size', 2, 'screened_count', 1));
  perform test.eq(r ->> 'code', 'RATE_LIMITED', '61st answer refused');

  perform test.owner();
  perform test.ok((select count(*) from app.audit_log where action in ('CREATE_FACILITY', 'UPDATE_FACILITY')) >= 4,
                  'facility changes are audited');
end $$;

rollback;
