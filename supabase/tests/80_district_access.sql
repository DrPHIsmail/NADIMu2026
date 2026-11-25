-- Access by district (migration district_access): staff see and change only the
-- operations of their district; an account without a district works across all.
begin;

do $$
declare
  v_super  uuid := test.make_user('super@test.my', 'admin', 'Pentadbir Negeri');
  v_kadmin uuid := test.make_user('kadmin@test.my', 'admin', 'Pentadbir Kinta');
  v_kpen   uuid := test.make_user('kpen@test.my', 'penyelia', 'Penyelia Kinta');
  v_mpet   uuid := test.make_user('mpet@test.my', 'petugas', 'Petugas Muallim');
  op_k     uuid;
  op_m     uuid;
  r        jsonb;
  n_m      jsonb;
  v_prem_m uuid;
  v_visit_m uuid;
  v_task_m uuid;
  v_alert_m uuid;
begin
  update app.staff_profiles set district = 'Kinta' where user_id in (v_kadmin, v_kpen);
  update app.staff_profiles set district = 'Muallim' where user_id = v_mpet;

  -- The all-district admin sets up one operation in each district.
  perform test.login(v_super);
  op_k := (public.save_operation(jsonb_build_object('district', 'Kinta', 'locality', 'Taman Kinta', 'code', 'OP-AK-1')) ->> 'id')::uuid;
  op_m := (public.save_operation(jsonb_build_object('district', 'Muallim', 'locality', 'Taman Muallim', 'code', 'OP-AM-1')) ->> 'id')::uuid;
  r := test.visit(op_m, 1, 'No 1 Muallim', '1', jsonb_build_object(
         'occupants_screened', 3, 'symptomatic_count', 1, 'warning_signs', jsonb_build_array('Sakit perut teruk'),
         'referred_count', 1, 'contact', jsonb_build_object('head_name', 'Ketua Muallim', 'head_phone', '0120000000')));
  v_visit_m := (r ->> 'visit_id')::uuid;
  r := test.visit(op_m, 1, 'No 2 Muallim', '2');
  v_prem_m := (r ->> 'premise_id')::uuid;
  n_m := public.issue_notice(v_prem_m, true, false);
  perform test.visit(op_k, 1, 'No 1 Kinta', '1', jsonb_build_object('occupants_screened', 2));
  perform test.eq((select count(*) from jsonb_array_elements(public.list_operations()) o
                    where o ->> 'code' in ('OP-AK-1', 'OP-AM-1'))::int, 2, 'all-district admin sees both districts');
  select id into v_task_m from app.tasks where operation_id = op_m limit 1;
  select id into v_alert_m from app.alerts where operation_id = op_m limit 1;
  perform test.ok(v_task_m is not null and v_alert_m is not null, 'Muallim has a task and an alert');

  -- Kinta supervisor: reads are limited to Kinta
  perform test.login(v_kpen);
  perform test.eq((select string_agg(o ->> 'code', ',') from jsonb_array_elements(public.list_operations()) o),
                  'OP-AK-1', 'Kinta staff see only Kinta operations');
  perform test.raises(format('select public.get_dashboard(%L::uuid)', op_m), 'OPERATION_NOT_FOUND',
                      'no dashboard of another district');
  perform test.eq(jsonb_array_length(public.list_visits(op_m)), 0, 'no visits of another district');
  perform test.eq(jsonb_array_length(public.list_premises(op_m)), 0, 'no premises of another district');
  perform test.eq(jsonb_array_length(public.list_tasks(op_m)), 0, 'no follow-up tasks of another district');
  perform test.eq(jsonb_array_length(public.list_notices(op_m)), 0, 'no notices of another district');
  perform test.eq((select count(*) from app.visits where operation_id = op_m)::int, 0, 'table reads filtered too');
  perform test.eq((select count(*) from app.visit_contacts where visit_id = v_visit_m)::int, 0, 'no personal data of another district');
  perform test.eq((select count(*) from app.alerts where operation_id = op_m)::int, 0, 'no alerts of another district');
  perform test.eq((select count(*) from app.staff_profiles where user_id = v_mpet)::int, 0, 'no staff profiles of another district');

  -- Kinta supervisor: writes and token reads are refused
  perform test.raises(format('select test.visit(%L::uuid, 1, %L, %L)', op_m, 'No 9 Muallim', '1'),
                      'DISTRICT_DENIED', 'cannot record a visit in another district');
  perform test.raises(format('select public.save_visit(%L::jsonb)', jsonb_build_object(
                        'visit_id', v_visit_m, 'operation_id', op_m, 'team', 1, 'premise_id', v_prem_m, 'status_code', '1')),
                      'DISTRICT_DENIED', 'a replayed visit id of another district reveals nothing');
  perform test.raises(format('select public.get_notice_token(%L::uuid)', n_m ->> 'id'), 'DISTRICT_DENIED',
                      'no QR token of another district');
  perform test.raises(format('select public.issue_notice(%L::uuid, true, false)', v_prem_m), 'DISTRICT_DENIED',
                      'no notice for a premise of another district');
  perform test.raises(format('select public.update_task(%L::uuid, null, %L, null, %L, null)', v_task_m, 'Dihubungi', 'Cubaan'),
                      'DISTRICT_DENIED', 'cannot update a task of another district');
  perform test.raises(format('select public.ack_alert(%L::uuid)', v_alert_m), 'DISTRICT_DENIED',
                      'cannot acknowledge an alert of another district');
  perform test.raises(format('select public.void_visit(%L::uuid, %L)', v_visit_m, 'Cubaan batal'), 'DISTRICT_DENIED',
                      'cannot void a visit of another district');
  perform test.raises(format('select public.save_operation(%L::jsonb)',
                             jsonb_build_object('district', 'Muallim', 'locality', 'Taman Lain', 'code', 'OP-AX-1')),
                      'DISTRICT_DENIED', 'cannot create an operation in another district');
  perform test.raises(format('select public.save_operation(%L::jsonb)',
                             jsonb_build_object('id', op_m, 'locality', 'Taman Muallim 2')),
                      'DISTRICT_DENIED', 'cannot edit an operation of another district');
  perform test.raises(format('select public.save_operation(%L::jsonb)',
                             jsonb_build_object('id', op_k, 'district', 'Muallim', 'locality', 'Taman Kinta')),
                      'DISTRICT_DENIED', 'cannot move an operation out of the district');

  -- ... while the own district works as before
  r := public.save_operation(jsonb_build_object('locality', 'Taman Kinta Dua', 'code', 'OP-AK-2'));
  perform test.eq(r ->> 'district', 'Kinta', 'a new operation without a district belongs to the user''s district');
  r := test.visit(op_k, 1, 'No 2 Kinta', '2');
  perform test.ok((r ->> 'premise_code') is not null, 'visits in the own district are recorded');
  perform test.eq(public.my_profile() ->> 'district', 'Kinta', 'my_profile returns the district');

  -- Kinta admin: staff administration limited to Kinta
  perform test.login(v_kadmin);
  r := public.admin_list_staff();
  perform test.ok(jsonb_array_length(r) >= 2 and not exists (
                    select 1 from jsonb_array_elements(r) s where s ->> 'district' is distinct from 'Kinta'),
                  'a district admin lists the staff of their district only');
  perform test.raises(format('select public.admin_upsert_staff(%L, %L, %L, null, true, %L)',
                             'mpet@test.my', 'Petugas Muallim', 'petugas', 'Kinta'),
                      'DISTRICT_DENIED', 'cannot take over staff of another district');
  perform test.raises(format('select public.admin_upsert_staff(%L, %L, %L, null, true, %L)',
                             'kpen@test.my', 'Penyelia Kinta', 'penyelia', '*'),
                      'DISTRICT_DENIED', 'a district admin cannot give access to every district');
  r := public.admin_upsert_staff('kpen@test.my', 'Penyelia Kinta', 'penyelia', 'KK Kampar', true);
  perform test.eq(r ->> 'district', 'Kinta', 'a district admin edits own staff; the district is kept');

  -- All-district admin: moves staff between districts; the last one stays
  perform test.login(v_super);
  r := public.admin_upsert_staff('mpet@test.my', 'Petugas Muallim', 'petugas', null, true, 'Kinta');
  perform test.eq(r ->> 'district', 'Kinta', 'the all-district admin moves staff between districts');
  r := public.admin_upsert_staff('mpet@test.my', 'Petugas Muallim', 'petugas', null, true);
  perform test.eq(r ->> 'district', 'Kinta', 'older app versions (no district sent) keep the district');
  r := public.admin_upsert_staff('kadmin@test.my', 'Pentadbir Kinta', 'admin', null, true, '*');
  perform test.ok(r ->> 'district' is null, 'the all-district admin can give access to every district');
  r := public.admin_upsert_staff('kadmin@test.my', 'Pentadbir Kinta', 'admin', null, true, 'Kinta');
  perform test.raises(format('select public.admin_upsert_staff(%L, %L, %L, null, true, %L)',
                             'super@test.my', 'Pentadbir Negeri', 'admin', 'Kinta'),
                      'LAST_SUPERADMIN', 'the last all-district admin cannot be limited to one district');
  perform test.raises(format('select public.admin_upsert_staff(%L, %L, %L, null, false)',
                             'super@test.my', 'Pentadbir Negeri', 'admin'),
                      'LAST_SUPERADMIN', 'the last all-district admin cannot be deactivated');

  -- The resident portal (anonymous) works for every district.
  perform test.anon();
  perform test.eq((public.portal_verify(n_m ->> 'token') ->> 'valid')::boolean, true, 'portal is not limited by district');
  perform test.owner();
end $$;

rollback;
