-- QR notices, stock cards and the resident portal.
begin;

do $$
declare
  v_staff uuid := test.make_user('ppp@test.my', 'penyelia', 'Penyelia Ujian');
  v_op    uuid;
  v_prem  uuid;
  r       jsonb;
  n1      jsonb;
  n2      jsonb;
  stock   jsonb;
  req     uuid := gen_random_uuid();
  i       int;
  v_task  record;
begin
  perform test.login(v_staff);
  v_op := (public.save_operation(jsonb_build_object('locality', 'Taman Notis', 'code', 'OP-TN-1', 'team_count', 2)) ->> 'id')::uuid;
  r := test.visit(v_op, 2, 'No 9 Jalan Notis', '2');
  v_prem := (r ->> 'premise_id')::uuid;

  select * into v_task from app.tasks where premise_id = v_prem;
  perform test.eq(v_task.rule_priority, 'Susulan belum respons', 'locked premise gets a P4 task');
  perform test.eq(v_task.task_status, 'Baharu', 'new P4 task status');
  perform test.eq(v_task.anchor_source, 'VISIT_TIMESTAMP', 'without a notice the clock starts at the visit');

  n1 := public.issue_notice(v_prem, true, false);
  perform test.ok(length(n1 ->> 'token') >= 20, 'issue_notice returns a token');
  perform test.ok((n1 ->> 'code') like 'NTC-%', 'notice code');
  perform test.eq((select anchor_source from app.tasks where premise_id = v_prem), 'DELIVERED_AT',
                  'delivered notice becomes the anchor');
  r := public.issue_notice(v_prem, true, false);
  perform test.eq(r ->> 'id', n1 ->> 'id', 'issuing again reuses the active notice');
  perform test.eq((r ->> 'reused')::boolean, true, 'reuse flagged');
  r := public.get_notice_token((n1 ->> 'id')::uuid);
  perform test.eq(r ->> 'token', n1 ->> 'token', 'get_notice_token returns the same token for reprint');

  -- the portal (anonymous)
  perform test.anon();
  r := public.portal_verify(n1 ->> 'token');
  perform test.eq((r ->> 'valid')::boolean, true, 'portal accepts an active token');
  perform test.eq(r ->> 'locality', 'Taman Notis', 'portal shows the locality');
  perform test.ok(not (r ? 'address'), 'portal does not reveal the address');
  perform test.eq(public.portal_verify('short') ->> 'reason', 'INVALID_FORMAT', 'malformed token');
  perform test.eq(public.portal_verify('AAAAAAAAAAAAAAAAAAAAAAAA') ->> 'reason', 'NOT_FOUND', 'unknown token');

  r := public.portal_submit(n1 ->> 'token', jsonb_build_object(
         'request_id', req, 'confirmed_premise', true, 'household_size', 4, 'screened_count', 4,
         'symptoms', jsonb_build_array(), 'warning_signs', jsonb_build_array(),
         'contact_phone', '012-345 6789', 'requested_slot', 'Pagi', 'followup_request', 'NONE'));
  perform test.eq((r ->> 'ok')::boolean, true, 'resident submission accepted');
  perform test.ok((r ->> 'status_label') like 'Tiada gejala%', 'resident sees a plain-language status');
  perform test.eq(r ->> 'severity', 'NONE', 'severity drives the advice shown to the resident');
  r := public.portal_submit(n1 ->> 'token', jsonb_build_object('request_id', req, 'confirmed_premise', true,
                                                               'household_size', 4, 'screened_count', 4));
  perform test.eq((r ->> 'replay')::boolean, true, 'double tap is idempotent');

  perform test.login(v_staff);
  select * into v_task from app.tasks where premise_id = v_prem;
  perform test.eq((select count(*) from app.responses where premise_id = v_prem)::int, 1, 'one response stored');
  perform test.eq((select requested_slot from app.responses where id = req), null::text,
                  'a preferred time without a follow-up request is not kept');
  perform test.eq(v_task.rule_priority, 'Tiada gejala dilaporkan', 'no-symptom response gives P5');
  perform test.eq(v_task.task_status, 'Perlu Disemak', 'a new response moves Baharu to Perlu Disemak');
  perform test.eq((select contact_phone from app.response_contacts)::text, '012-345 6789', 'phone kept as text');

  -- warning sign from a second household member -> P1 + alert
  perform test.anon();
  r := public.portal_submit(n1 ->> 'token', jsonb_build_object(
         'request_id', gen_random_uuid(), 'confirmed_premise', true, 'household_size', 4, 'screened_count', 1,
         'symptomatic_count', 1, 'symptoms', jsonb_build_array('Demam panas mengejut', 'Batuk'),
         'warning_signs', jsonb_build_array('Muntah berterusan / tidak boleh minum')));
  perform test.ok((r ->> 'status_label') like 'Tanda amaran%', 'resident told to seek care now');
  perform test.login(v_staff);
  perform test.eq((select rule_priority from app.tasks where premise_id = v_prem), 'Segera', 'warning sign gives P1');
  perform test.eq((select count(*) from app.alerts where premise_id = v_prem and kind = 'P1_QR')::int, 1, 'P1 alert raised');
  perform test.eq((select symptoms from app.responses where warning_signs <> '{}'),
                  array['Demam panas mengejut'], 'unknown symptom values from the portal are dropped');

  -- regenerate revokes the old notice
  n2 := public.issue_notice(v_prem, true, true);
  perform test.ok(n2 ->> 'id' <> n1 ->> 'id', 'regenerate creates a new notice');
  perform test.anon();
  perform test.eq(public.portal_verify(n1 ->> 'token') ->> 'reason', 'REVOKED', 'old token revoked');
  perform test.eq((public.portal_verify(n2 ->> 'token') ->> 'valid')::boolean, true, 'new token valid');

  -- rate limit: 6 per hour per notice
  for i in 1..7 loop
    r := public.portal_submit(n2 ->> 'token', jsonb_build_object('request_id', gen_random_uuid(),
                                'confirmed_premise', true, 'household_size', 2, 'screened_count', 1));
  end loop;
  perform test.eq(r ->> 'code', 'RATE_LIMITED', 'seventh submission within an hour is refused');

  -- stock cards
  perform test.login(v_staff);
  stock := public.generate_stock_cards(v_op, 3, 1);
  perform test.eq(jsonb_array_length(stock), 3, 'three stock cards');
  perform test.eq(stock -> 0 ->> 'status', 'UNASSIGNED', 'stock card starts unassigned');
  perform test.anon();
  perform test.eq(public.portal_verify(stock -> 0 ->> 'token') ->> 'reason', 'UNASSIGNED_STOCK',
                  'unlinked stock card does not open the form');
  perform test.login(v_staff);
  r := test.visit(v_op, 1, 'No 10 Jalan Notis', '2', jsonb_build_object('stock_notice_id', stock -> 0 ->> 'id'));
  perform test.eq((r -> 'warnings'), '[]'::jsonb, 'stock card linked during the visit');
  perform test.eq((select status from app.notices where id = (stock -> 0 ->> 'id')::uuid), 'ACTIVE', 'linked card is active');
  perform test.anon();
  perform test.eq((public.portal_verify(stock -> 0 ->> 'token') ->> 'valid')::boolean, true, 'linked card opens the form');
  perform test.login(v_staff);
  r := test.visit(v_op, 1, 'No 11 Jalan Notis', '2', jsonb_build_object('stock_notice_id', stock -> 0 ->> 'id'));
  perform test.eq(r -> 'warnings' ->> 0, 'STOCK_CARD_UNAVAILABLE', 'a card cannot be linked twice; the visit is still saved');
  perform test.raises(format('select public.link_stock_card(%L, %L)', stock -> 0 ->> 'id', r ->> 'premise_id'),
                      'STOCK_CARD_UNAVAILABLE', 'link_stock_card refuses an already linked card');
  r := public.link_stock_card((stock -> 1 ->> 'id')::uuid, (r ->> 'premise_id')::uuid);
  perform test.eq(r ->> 'status', 'ACTIVE', 'link_stock_card links a free card');

  -- expiry
  perform test.owner();
  update app.notices set expires_at = now() - interval '1 minute' where id = (n2 ->> 'id')::uuid;
  perform test.anon();
  perform test.eq(public.portal_verify(n2 ->> 'token') ->> 'reason', 'EXPIRED', 'expired token refused');

  -- vacant lots get no resident notice
  perform test.login(v_staff);
  r := test.visit(v_op, 1, 'Lot 12', '6');
  perform test.raises(format('select public.issue_notice(%L)', r ->> 'premise_id'), 'NOTICE_NOT_APPLICABLE',
                      'no QR for Kod 6');
  perform test.owner();
end $$;

rollback;
