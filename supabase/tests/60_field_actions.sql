-- Bahagian C: several field actions per visit (migrations field_actions_multi and
-- field_actions_enforcement).
begin;

do $$
declare
  v_admin uuid := test.make_user('tindakan@test.my', 'admin', 'Pegawai Tindakan');
  v_op    uuid;
  r       jsonb;
  ref     jsonb;
  v_many  text := 'Pendidikan Kesihatan; Rujuk Klinik Kesihatan; Ambil Sampel; Notis / Kad Lawatan Ditinggalkan; '
                  || 'Notis Seksyen 8(1); Notis Seksyen 5; Tutup 8(3)(a)';
begin
  perform test.login(v_admin);

  ref := public.get_reference() -> 'field_actions';
  perform test.ok(ref ? 'Notis Seksyen 8(1)', 'reference lists Notis Seksyen 8(1)');
  perform test.ok(ref ? 'Notis Seksyen 5', 'reference lists Notis Seksyen 5');
  perform test.ok(ref ? 'Tutup 8(3)(a)', 'reference lists Tutup 8(3)(a)');
  perform test.ok(not (ref ? 'Kompaun Seksyen 8') and not (ref ? 'Kompaun Seksyen 13') and not (ref ? 'Arahan Pembersihan')
                  and not (ref ? 'Notis Seksyen 6'),
                  'replaced enforcement options are no longer offered');
  perform test.ok(ref ? 'Pendidikan Kesihatan' and ref ? 'Rujuk Klinik Kesihatan' and ref ? 'Ambil Sampel',
                  'reference keeps single actions');
  perform test.ok(not (ref ? 'Pendidikan Kesihatan & Abate'), 'combined option with Abate removed');
  perform test.ok(not exists (select 1 from jsonb_array_elements_text(ref) a where a like '%;%'),
                  'no action label contains the "; " separator');

  v_op := (public.save_operation(jsonb_build_object(
    'locality', 'Kg. Tindakan', 'code', 'OP-TD-20261120', 'team_count', 2, 'op_date', '2026-11-20')) ->> 'id')::uuid;

  -- Several actions together are longer than the old 120-character limit.
  perform test.ok(length(v_many) > 120, 'test value is longer than the old limit');
  r := test.visit(v_op, 1, 'No 1', '1', jsonb_build_object('occupants_screened', 2, 'breeding', true, 'field_action', v_many));
  perform test.eq((select field_action from app.visits where id = (r ->> 'visit_id')::uuid), v_many,
                  'several actions are stored as sent');
  perform test.eq((select v ->> 'field_action' from jsonb_array_elements(public.list_visits(v_op)) v
                    where v ->> 'id' = r ->> 'visit_id'), v_many, 'list_visits returns every action');

  -- A single action, as sent by older clients and queued offline records.
  r := test.visit(v_op, 1, 'No 2', '2', jsonb_build_object('field_action', 'Notis / Kad Lawatan Ditinggalkan'));
  perform test.eq((select field_action from app.visits where id = (r ->> 'visit_id')::uuid),
                  'Notis / Kad Lawatan Ditinggalkan', 'a single action is still accepted');
  r := test.visit(v_op, 2, 'No 3', '1', jsonb_build_object('field_action', 'Pendidikan Kesihatan & Abate; Kompaun Seksyen 8'));
  perform test.eq((select field_action from app.visits where id = (r ->> 'visit_id')::uuid),
                  'Pendidikan Kesihatan & Abate; Kompaun Seksyen 8', 'actions no longer listed (old outbox record) are still accepted');

  perform test.raises(format('select test.visit(%L::uuid, 1, %L, %L, %L::jsonb)', v_op, 'No 4', '1',
                             jsonb_build_object('field_action', repeat('x', 401))),
                      'INVALID_FIELD_ACTION', 'more than 400 characters is refused');

  perform test.owner();
end $$;

rollback;
