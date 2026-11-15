-- Visits, premise identity and CALC_V1 indicators.
begin;

do $$
declare
  v_admin uuid := test.make_user('epid@test.my', 'admin', 'Pegawai Epid');
  v_op    uuid;
  r       jsonb;
  p2      uuid;
  p8      uuid;
  p9      uuid;
  k       jsonb;
  t       jsonb;
  vid     uuid := gen_random_uuid();
begin
  perform test.login(v_admin);
  v_op := (public.save_operation(jsonb_build_object(
    'locality', 'Kg. Ketoyong', 'code', 'OP-KT-20261120', 'team_count', 3, 'op_date', '2026-11-20')) ->> 'id')::uuid;

  -- Team 1
  r := test.visit(v_op, 1, 'No 1', '1', jsonb_build_object(
         'occupants_screened', 4, 'symptomatic_count', 1, 'symptoms', jsonb_build_array('Demam panas mengejut'),
         'referred_count', 1, 'pamphlet', true));
  perform test.eq(r ->> 'premise_code', 'PRM-KT-001', 'first premise code');
  perform test.eq(r ->> 'visit_type', 'INITIAL', 'first visit is INITIAL');
  r := test.visit(v_op, 1, 'No 2', '2', jsonb_build_object('occupants_screened', 5, 'symptomatic_count', 2));
  p2 := (r ->> 'premise_id')::uuid;
  perform test.eq((select occupants_screened from app.visits where id = (r ->> 'visit_id')::uuid), 0,
                  'a locked premise cannot have occupants screened');
  r := public.save_visit(jsonb_build_object('visit_id', gen_random_uuid(), 'operation_id', v_op, 'premise_id', p2,
                                            'team', 1, 'status_code', '1', 'occupants_screened', 3));
  perform test.eq(r ->> 'visit_type', 'REVISIT', 'second visit to the same premise is a REVISIT');
  perform test.eq(r ->> 'premise_code', 'PRM-KT-002', 'revisit keeps the premise code');
  r := test.visit(v_op, 1, 'No 3', '2');

  -- Team 2
  r := test.visit(v_op, 2, 'No 4', '3');
  r := test.visit(v_op, 2, 'No 5', '4');
  r := test.visit(v_op, 2, 'Lot 6', '6', jsonb_build_object('breeding', true));
  r := test.visit(v_op, 2, 'No 7', '1', jsonb_build_object(
         'occupants_screened', 5, 'symptomatic_count', 2, 'symptoms', jsonb_build_array('Demam panas mengejut'),
         'warning_signs', jsonb_build_array('Sakit perut teruk'), 'referred_count', 1, 'sample_count', 1,
         'breeding', true, 'abate', true, 'latitude', 3.699, 'longitude', 101.51, 'accuracy_m', 12,
         'location_source', 'Peranti'));

  -- Team 3 (No 8, an accidental duplicate "No. 8 Kampung Ketoyong", then a revisit of No 8)
  r := test.visit(v_op, 3, 'No 8', '1', jsonb_build_object('occupants_screened', 2));
  p8 := (r ->> 'premise_id')::uuid;
  perform test.eq((public.find_similar_premises(v_op, 'No. 8 Kampung Ketoyong') -> 0 ->> 'code'), 'PRM-KT-008',
                  'find_similar_premises finds No 8 for "No. 8 Kampung Ketoyong"');
  r := test.visit(v_op, 3, 'No. 8 Kampung Ketoyong', '1', jsonb_build_object('occupants_screened', 2));
  p9 := (r ->> 'premise_id')::uuid;
  perform test.eq((r ->> 'needs_review')::boolean, true, 'probable duplicate is flagged for review');
  perform test.ok((r ->> 'review_note') like '%PRM-KT-008%', 'review note names the earlier premise');
  r := public.save_visit(jsonb_build_object('visit_id', gen_random_uuid(), 'operation_id', v_op, 'premise_id', p8,
                                            'team', 3, 'status_code', '1', 'occupants_screened', 6,
                                            'symptomatic_count', 1, 'symptoms', jsonb_build_array('Sakit kepala teruk')));

  k := app.calc_kpi(v_op);
  t := k -> 'totals';
  perform test.eq((t ->> 'lokaliti')::int, 8, 'lokaliti excludes the vacant lot');
  perform test.eq((t ->> 'dilawati')::int, 5, 'dilawati counts premises with any Kod 1 visit');
  perform test.eq((t ->> 'tidak_dilawati')::int, 3, 'tidak dilawati = lokaliti - dilawati');
  perform test.eq((t ->> 'berkunci')::int, 1, 'berkunci');
  perform test.eq((t ->> 'kosong')::int, 1, 'kosong');
  perform test.eq((t ->> 'enggan')::int, 1, 'enggan');
  perform test.eq((t ->> 'lot_kosong')::int, 1, 'lot kosong reported separately');
  perform test.eq((t ->> 'penduduk')::int, 20, 'penduduk = latest Kod 1 occupants per premise (4+3+5+6+2)');
  perform test.eq((t ->> 'bergejala')::int, 4, 'bergejala = max per premise (1+2+1)');
  perform test.eq((t ->> 'rujukan')::int, 2, 'rujukan');
  perform test.eq((t ->> 'sampel')::int, 1, 'sampel');
  perform test.eq((t ->> 'takungan')::int, 2, 'takungan (lot 6 and No 7)');
  perform test.eq((t ->> 'abate')::int, 1, 'abate');
  perform test.eq((t ->> 'risalah')::int, 1, 'risalah');
  perform test.eq((t ->> 'liputan_pct')::int, 63, 'liputan = round(100*5/8)');
  perform test.eq((t ->> 'premis_unik')::int, 9, 'premis unik includes the lot');
  perform test.eq((t ->> 'lawatan_fizikal')::int, 11, 'physical visits');
  perform test.eq((t ->> 'lawatan_semula')::int, 2, 'revisits');
  perform test.eq((t ->> 'perlu_semakan')::int, 1, 'one premise needs duplicate review');
  perform test.eq(((k -> 'teams' -> 1) ->> 'lokaliti')::int, 3, 'team 2 lokaliti');
  perform test.eq(((k -> 'teams' -> 2) ->> 'penduduk')::int, 8, 'team 3 penduduk before merge (6+2)');

  -- Merging the duplicate removes the double count
  r := public.merge_premises(p8, p9, 'Alamat sama, dimasukkan dua kali');
  k := app.calc_kpi(v_op);
  perform test.eq(((k -> 'teams' -> 2) ->> 'lokaliti')::int, 1, 'team 3 lokaliti after merge');
  perform test.eq(((k -> 'teams' -> 2) ->> 'penduduk')::int, 6, 'team 3 penduduk after merge = latest Kod 1 visit');
  perform test.eq((k -> 'totals' ->> 'liputan_pct')::int, 57, 'coverage after merge = round(100*4/7)');
  perform test.eq((k -> 'totals' ->> 'perlu_semakan')::int, 0, 'review flag cleared by the merge');
  r := public.save_visit(jsonb_build_object('visit_id', gen_random_uuid(), 'operation_id', v_op, 'premise_id', p9,
                                            'team', 3, 'status_code', '1', 'occupants_screened', 7));
  perform test.eq(r ->> 'premise_code', 'PRM-KT-008', 'a visit to a merged premise lands on the surviving premise');

  -- Idempotency: the same visit_id twice gives one row
  r := public.save_visit(jsonb_build_object('visit_id', vid, 'operation_id', v_op, 'team', 1,
                                            'address', 'No 99', 'status_code', '2'));
  r := public.save_visit(jsonb_build_object('visit_id', vid, 'operation_id', v_op, 'team', 1,
                                            'address', 'No 99', 'status_code', '2'));
  perform test.eq((r ->> 'replay')::boolean, true, 'replayed visit is reported as replay');
  perform test.eq((select count(*) from app.visits where id = vid)::int, 1, 'replay does not duplicate the visit');
  perform test.eq((select count(*) from app.premises where address = 'No 99')::int, 1, 'replay does not duplicate the premise');

  -- Validation
  perform test.raises(format('select test.visit(%L, 4, %L, %L)', v_op, 'No 100', '1'), 'INVALID_TEAM',
                      'team must exist in the operation');
  perform test.raises(format('select test.visit(%L, 1, %L, %L, %L::jsonb)', v_op, 'No 101', '1',
                             '{"symptomatic_count":1,"referred_count":2}'),
                      'REFERRED_EXCEEDS_SYMPTOMATIC', 'referred cannot exceed symptomatic');
  perform test.raises(format('select test.visit(%L, 1, %L, %L, %L::jsonb)', v_op, 'No 102', '1',
                             '{"symptoms":["Batuk"]}'),
                      'INVALID_SYMPTOMS', 'unknown symptom rejected');
  perform test.raises(format('select test.visit(%L, 1, %L, %L, %L::jsonb)', v_op, 'No 103', '1',
                             '{"latitude":0,"longitude":0}'),
                      'INVALID_COORDINATES', 'coordinates 0,0 rejected');
  perform test.raises(format('select test.visit(%L, 1, %L, %L)', v_op, '', '1'), 'ADDRESS_REQUIRED',
                      'new premise needs an address');
  perform test.raises(format('select test.visit(%L, 1, %L, %L)', v_op, 'No 104', '5'), 'INVALID_STATUS_CODE',
                      'status code 5 does not exist');
  r := test.visit(v_op, 1, 'No 105', '1', jsonb_build_object('warning_signs', jsonb_build_array('Pendarahan gusi/hidung')));
  perform test.eq((select symptomatic_count from app.visits where id = (r ->> 'visit_id')::uuid), 1,
                  'a warning sign implies at least one symptomatic person');

  -- A registered premise with no visit yet counts in lokaliti as "belum dilawati"
  perform test.owner();
  insert into app.premises (operation_id, code, team, address, address_norm)
  values (v_op, 'PRM-KT-900', 2, 'No 900', '900');
  perform test.login(v_admin);
  k := app.calc_kpi(v_op);
  perform test.eq((k -> 'totals' ->> 'belum')::int, 1, 'premise without visits is counted as belum dilawati');
  perform test.eq((k -> 'totals' ->> 'tidak_dilawati')::int,
                  (k -> 'totals' ->> 'berkunci')::int + (k -> 'totals' ->> 'kosong')::int
                  + (k -> 'totals' ->> 'enggan')::int + (k -> 'totals' ->> 'belum')::int,
                  'tidak dilawati equals its breakdown');

  -- Premise location keeps the device fix
  perform test.eq((select location_source from app.premises where code = 'PRM-KT-007'), 'Peranti',
                  'premise location stored from the device');

  perform test.owner();
end $$;

rollback;
