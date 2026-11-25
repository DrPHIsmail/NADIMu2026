-- District (daerah) of each ACD operation (migration districts).
begin;

do $$
declare
  v_admin uuid := test.make_user('daerah@test.my', 'admin', 'Pegawai Daerah');
  v_op    jsonb;
  v_old   jsonb;
  r       jsonb;
  ref     jsonb;
  v_prem  uuid;
  n1      jsonb;
begin
  perform test.login(v_admin);

  ref := public.get_reference() -> 'districts';
  perform test.eq(jsonb_array_length(ref), 12, 'twelve districts of Perak');
  perform test.eq(ref ->> 0, 'Bagan Datuk', 'districts in the agreed order');
  perform test.ok(ref ? 'Muallim' and ref ? 'Larut, Matang dan Selama' and ref ? 'Perak Tengah', 'district names as listed');

  -- A new operation in Kinta
  v_op := public.save_operation(jsonb_build_object(
    'district', 'Kinta', 'locality', 'Taman Ujian Kinta', 'code', 'OP-KINTA-20261125', 'op_date', '2026-11-25'));
  perform test.eq(v_op ->> 'district', 'Kinta', 'operation saved with its district');
  perform test.eq((select district from app.operations where id = (v_op ->> 'id')::uuid), 'Kinta', 'district stored');
  perform test.eq((select o ->> 'district' from jsonb_array_elements(public.list_operations()) o
                    where o ->> 'id' = v_op ->> 'id'), 'Kinta', 'list_operations returns the district');
  perform test.eq((public.get_dashboard((v_op ->> 'id')::uuid) -> 'operation') ->> 'district', 'Kinta',
                  'get_dashboard returns the district');

  -- An older app version sends no district: a new operation is Muallim, an edit keeps the district.
  v_old := public.save_operation(jsonb_build_object('locality', 'Kampung Lama', 'code', 'OP-LAMA-20261125'));
  perform test.eq(v_old ->> 'district', 'Muallim', 'no district sent: Muallim');
  r := public.save_operation(jsonb_build_object('id', v_op ->> 'id', 'locality', 'Taman Ujian Kinta 2',
                                                'revision', (v_op ->> 'revision')::int));
  perform test.eq(r ->> 'district', 'Kinta', 'an edit without a district keeps it');
  r := public.save_operation(jsonb_build_object('id', v_op ->> 'id', 'district', 'Kampar', 'locality', 'Taman Ujian Kinta 2',
                                                'revision', (r ->> 'revision')::int));
  perform test.eq(r ->> 'district', 'Kampar', 'district can be changed');

  perform test.raises(format('select public.save_operation(%L::jsonb)',
                             jsonb_build_object('district', 'Johor Bahru', 'locality', 'Taman Luar', 'code', 'OP-LUAR-20261125')),
                      'INVALID_DISTRICT', 'a district outside the list is refused');

  -- The resident portal names the district of the notice's operation.
  r := test.visit((v_op ->> 'id')::uuid, 1, 'No 1 Jalan Kampar', '2');
  v_prem := (r ->> 'premise_id')::uuid;
  n1 := public.issue_notice(v_prem, true, false);
  perform test.owner();
  perform test.anon();
  perform test.eq(public.portal_verify(n1 ->> 'token') ->> 'district', 'Kampar', 'portal returns the district');
  perform test.owner();

  -- Operations that existed before the column belong to Muallim (column default).
  perform test.eq((select column_default from information_schema.columns
                    where table_schema = 'app' and table_name = 'operations' and column_name = 'district'),
                  '''Muallim''::text', 'existing operations default to Muallim');
end $$;

rollback;
