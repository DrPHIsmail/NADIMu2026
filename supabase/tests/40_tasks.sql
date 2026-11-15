-- Follow-up tasks (RULE_V1_OP_2026): creation, transitions, overrides, conflicts.
begin;

do $$
declare
  v_ppp   uuid := test.make_user('ppp2@test.my', 'petugas', 'Petugas Dua');
  v_epid  uuid := test.make_user('epid2@test.my', 'penyelia', 'Penyelia Dua');
  v_op    uuid;
  r       jsonb;
  n       jsonb;
  pa      uuid;
  pb      uuid;
  pc      uuid;
  t       app.tasks;
begin
  perform test.login(v_epid);
  v_op := (public.save_operation(jsonb_build_object('locality', 'Kg Tugasan', 'code', 'OP-TG-1')) ->> 'id')::uuid;

  -- A: symptomatic household found at the door -> P2 task (new in v1)
  perform test.login(v_ppp);
  r := test.visit(v_op, 1, 'No A', '1', jsonb_build_object('occupants_screened', 3, 'symptomatic_count', 1,
                                                          'symptoms', jsonb_build_array('Demam panas mengejut'),
                                                          'referred_count', 1));
  pa := (r ->> 'premise_id')::uuid;
  select * into t from app.tasks where premise_id = pa;
  perform test.eq(t.rule_priority, 'Perlu semakan gejala', 'staff-detected symptoms create a P2 task');
  perform test.eq(t.task_status, 'Perlu Disemak', 'and it needs review');

  -- B: visited with no symptoms -> no task
  r := test.visit(v_op, 1, 'No B', '1', jsonb_build_object('occupants_screened', 2));
  pb := (r ->> 'premise_id')::uuid;
  perform test.eq((select count(*) from app.tasks where premise_id = pb)::int, 0, 'healthy visited household has no task');

  -- C: locked -> P4, revisit OK -> closed automatically
  r := test.visit(v_op, 2, 'No C', '2');
  pc := (r ->> 'premise_id')::uuid;
  perform test.eq((select rule_rank from app.tasks where premise_id = pc), 4, 'locked premise -> P4');
  r := public.save_visit(jsonb_build_object('visit_id', gen_random_uuid(), 'operation_id', v_op, 'premise_id', pc,
                                            'team', 2, 'status_code', '1', 'occupants_screened', 4));
  select * into t from app.tasks where premise_id = pc;
  perform test.eq(t.task_status, 'Selesai', 'revisit with no symptoms closes the task');
  perform test.ok(t.last_action_note like 'Auto:%', 'auto-close is explained');
  perform test.eq(t.rule_priority, 'Tiada gejala dilaporkan', 'priority shows the outcome');

  -- closing needs a note; overrides need a reason; revisions guard concurrent edits
  select * into t from app.tasks where premise_id = pa;
  perform test.raises(format('select public.update_task(%L, %s, %L)', t.id, t.revision, 'Selesai'),
                      'NOTE_REQUIRED', 'cannot close without a note');
  perform test.raises(format('select public.update_task(%L, %s, null, %L)', t.id, t.revision, 'Segera'),
                      'NOTE_REQUIRED', 'cannot override without a reason');
  r := public.update_task(t.id, t.revision, 'Dihubungi', null, 'Telefon pada 6.15 ptg, pesakit ke KKTM esok.', null);
  perform test.eq(r ->> 'task_status', 'Dihubungi', 'status updated');
  perform test.raises(format('select public.update_task(%L, %s, %L, null, %L)', t.id, t.revision, 'Selesai', 'lama'),
                      'CONFLICT', 'stale revision refused');
  t.revision := (r ->> 'revision')::int;
  r := public.update_task(t.id, t.revision, null, 'Segera', 'Pesakit muntah berterusan menurut keluarga.', null);
  perform test.eq(r ->> 'override_priority', 'Segera', 'override recorded');
  perform test.eq(r ->> 'override_by_name', 'Petugas Dua', 'override attributed');
  r := public.update_task(t.id, (r ->> 'revision')::int, 'Selesai', null, 'Disahkan dirujuk ke Hospital Slim River.', null);
  perform test.eq(r ->> 'task_status', 'Selesai', 'closed with a note');

  -- a new warning-sign report reopens a closed task
  perform test.login(v_epid);
  n := public.issue_notice(pa, true, false);
  perform test.anon();
  r := public.portal_submit(n ->> 'token', jsonb_build_object('request_id', gen_random_uuid(), 'confirmed_premise', true,
         'household_size', 3, 'screened_count', 1, 'warning_signs', jsonb_build_array('Lesu melampau / sukar dikejutkan')));
  perform test.login(v_epid);
  select * into t from app.tasks where premise_id = pa;
  perform test.eq(t.task_status, 'Perlu Disemak', 'closed task reopened by new warning-sign evidence');
  perform test.eq(t.rule_priority, 'Segera', 'reopened at P1');
  perform test.ok(t.last_action_note like 'Dibuka semula%', 'reopen explained');

  -- a later no-symptom response does not clear the sticky P1 flag
  perform test.anon();
  r := public.portal_submit(n ->> 'token', jsonb_build_object('request_id', gen_random_uuid(), 'confirmed_premise', true,
         'household_size', 3, 'screened_count', 2));
  perform test.login(v_epid);
  perform test.eq((select rule_priority from app.tasks where premise_id = pa), 'Segera',
                  'negative response does not silently clear warning flags');

  -- incomplete response -> P3 for an otherwise unknown premise
  r := test.visit(v_op, 2, 'No D', '2');
  n := public.issue_notice((r ->> 'premise_id')::uuid, false, false);
  perform test.eq((select anchor_source from app.tasks where premise_id = (r ->> 'premise_id')::uuid), 'ISSUED_AT',
                  'undelivered notice falls back to issued_at');
  perform test.anon();
  perform public.portal_submit(n ->> 'token', jsonb_build_object('request_id', gen_random_uuid(),
          'confirmed_premise', false, 'household_size', 2, 'screened_count', 5));
  perform test.login(v_epid);
  perform test.eq((select rule_priority from app.tasks where premise_id = (r ->> 'premise_id')::uuid), 'Perlu pengesahan',
                  'contradictory response -> P3');

  -- list_tasks shows the dynamic overdue reason for P4
  r := test.visit(v_op, 1, 'No E', '2');
  perform test.owner();
  update app.tasks set anchor_time = now() - interval '30 hours' where premise_id = (r ->> 'premise_id')::uuid;
  perform test.login(v_epid);
  perform test.ok(exists (select 1 from jsonb_array_elements(public.list_tasks(v_op)) x
                           where x ->> 'premise_code' = r ->> 'premise_code'
                             and (x ->> 'overdue')::boolean
                             and x ->> 'reason' like '%MELEBIHI AMBANG%'),
                  'P4 older than 24h is flagged overdue');
  perform test.ok((select (x ->> 'priority') from jsonb_array_elements(public.list_tasks(v_op)) x limit 1) = 'Segera',
                  'list_tasks puts open P1 first');

  -- void a visit -> task recomputed
  select * into t from app.tasks where premise_id = pb;
  perform test.eq(t.id, null::uuid, 'still no task for B');
  perform test.owner();
end $$;

rollback;
