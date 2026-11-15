-- Personal-data visibility, Bahagian D verification lock, demo seed, realtime.
begin;

do $$
declare
  v_admin  uuid := test.make_user('admin3@test.my', 'admin', 'Admin Tiga');
  v_t1a    uuid := test.make_user('t1a@test.my', 'petugas', 'Pasukan Satu A');
  v_t1b    uuid := test.make_user('t1b@test.my', 'petugas', 'Pasukan Satu B');
  v_t2     uuid := test.make_user('t2@test.my', 'petugas', 'Pasukan Dua');
  v_op     uuid;
  r        jsonb;
  n        jsonb;
  k        jsonb;
  v_demo   jsonb;
begin
  perform test.login(v_admin);
  v_op := (public.save_operation(jsonb_build_object('locality', 'Kg Privasi', 'code', 'OP-PV-1', 'team_count', 2)) ->> 'id')::uuid;
  perform public.roster_save(jsonb_build_object('operation_id', v_op, 'full_name', 'Pasukan Satu B', 'team', 1, 'user_id', v_t1b));
  perform public.roster_save(jsonb_build_object('operation_id', v_op, 'full_name', 'Pasukan Dua', 'team', 2, 'user_id', v_t2));
  perform public.roster_save(jsonb_build_object('operation_id', v_op, 'full_name', 'Belum Sah', 'team', 2,
                                                'confirmation', 'Belum Disahkan'));
  r := public.list_roster(v_op);
  perform test.eq((r ->> 'confirmed')::int, 2, 'roster confirmed count is computed');
  perform test.eq((r ->> 'total')::int, 3, 'roster total');

  perform test.login(v_t1a);
  r := test.visit(v_op, 1, 'No 1', '1', jsonb_build_object('occupants_screened', 2,
         'contact', jsonb_build_object('head_name', 'Siti', 'head_phone', '0191234567')));

  perform test.eq((select count(*) from app.visit_contacts)::int, 1, 'recorder sees own contact');
  perform test.login(v_t1b);
  perform test.eq((select count(*) from app.visit_contacts)::int, 1, 'same-team rostered staff sees the contact');
  perform test.eq((select head_name from jsonb_to_recordset(public.list_visits(v_op)) as x(head_name text) limit 1),
                  'Siti', 'list_visits includes the contact for the team');
  perform test.login(v_t2);
  perform test.eq((select count(*) from app.visit_contacts)::int, 0, 'other team cannot see the contact');
  perform test.eq((select head_name from jsonb_to_recordset(public.list_visits(v_op)) as x(head_name text) limit 1),
                  null::text, 'list_visits hides the contact from the other team');

  -- Bahagian D verification freezes the numbers and locks field edits
  perform test.login(v_t1a);
  perform test.raises(format('select public.verify_operation(%L, %L, %L)', v_op, 'Dr X', 'Peg Epid'),
                      'NOT_AUTHORIZED', 'petugas cannot verify');
  perform test.login(v_admin);
  r := test.visit(v_op, 2, 'No 2', '2');
  n := public.issue_notice((r ->> 'premise_id')::uuid, true, false);
  r := public.verify_operation(v_op, 'Dr. Pengesah', 'Pegawai Epidemiologi (Peg Epid)', '20/11/2026');
  perform test.eq(r -> 'snapshot' -> 'totals' ->> 'lokaliti', '2', 'snapshot frozen with totals');
  perform test.eq((select status from app.operations where id = v_op), 'DISAHKAN', 'operation verified');
  perform test.raises(format('select test.visit(%L, 1, %L, %L)', v_op, 'No 3', '1'), 'OPERATION_LOCKED',
                      'no new visits after verification');
  perform test.raises(format('select public.roster_save(%L::jsonb)', jsonb_build_object('operation_id', v_op, 'full_name', 'Lewat')),
                      'OPERATION_LOCKED', 'roster locked after verification');
  perform test.anon();
  r := public.portal_submit(n ->> 'token', jsonb_build_object('request_id', gen_random_uuid(), 'confirmed_premise', true,
         'household_size', 3, 'screened_count', 3));
  perform test.eq((r ->> 'ok')::boolean, true, 'residents can still respond after verification (follow-up continues)');
  perform test.login(v_admin);
  perform test.eq(jsonb_array_length(public.list_snapshots(v_op)), 1, 'one verified snapshot');
  r := public.reopen_operation(v_op, 'Rekod lewat diterima dari Pasukan 1');
  perform test.eq(r ->> 'status', 'SELESAI', 'admin can reopen with a reason');

  -- Demo seed produces a coherent dataset
  v_demo := public.seed_demo_operation();
  k := app.calc_kpi((v_demo ->> 'operation_id')::uuid);
  perform test.eq((k -> 'totals' ->> 'lokaliti')::int, 11, 'demo: 12 premises minus the vacant lot');
  perform test.eq((k -> 'totals' ->> 'dilawati')::int, 6, 'demo: visited incl. the revisited house');
  perform test.eq((k -> 'totals' ->> 'penduduk')::int, 23, 'demo: occupants screened (4+3+5+2+6+3)');
  perform test.eq((k -> 'totals' ->> 'bergejala')::int, 2, 'demo: symptomatic persons found by staff');
  perform test.eq((k -> 'tasks' ->> 'segera')::int, 2, 'demo: two P1 tasks (QR + staff)');
  perform test.eq((k -> 'qr' ->> 'respons')::int, 1, 'demo: one QR response');
  perform test.eq((select count(*) from app.alerts where operation_id = (v_demo ->> 'operation_id')::uuid)::int, 2,
                  'demo: two alerts');
  perform test.eq((select task_status from app.tasks t join app.premises p on p.id = t.premise_id
                    where p.address = 'No 8 Jalan Demo 4'), 'Selesai', 'demo: revisited house closed automatically');
  perform test.eq((select is_demo from app.operations where id = (v_demo ->> 'operation_id')::uuid), true,
                  'demo operation is flagged');

  perform test.owner();
end $$;

-- Realtime publication covers the operational tables but no personal data or secrets.
do $$
declare
  v text[];
begin
  select array_agg(tablename::text order by tablename) into v
    from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'app';
  perform test.eq(v, array['alerts', 'notices', 'operation_staff', 'operations', 'premises', 'responses', 'tasks', 'visits'],
                  'realtime publication tables');
end $$;

rollback;
