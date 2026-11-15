-- Security: who can call what, and what RLS lets through.
begin;

do $$
declare
  v_admin    uuid := test.make_user('admin@test.my', 'admin', 'Admin Ujian');
  v_petugas  uuid := test.make_user('petugas@test.my', 'petugas', 'Petugas Ujian');
  v_stranger uuid := test.make_user('stranger@test.my');          -- signed up, not staff
  v_inactive uuid := test.make_user('bekas@test.my', 'petugas');
  v_op       jsonb;
  v_res      jsonb;
begin
  update app.staff_profiles set active = false where user_id = v_inactive;

  -- an admin creates an operation and records a visit
  perform test.login(v_admin);
  v_op := public.save_operation(jsonb_build_object('locality', 'Kg. Ujian Keselamatan', 'op_date', '2026-11-20'));
  perform test.eq(v_op ->> 'code', 'OP-UJIA-20261120', 'auto operation code from locality and date');
  v_res := test.visit((v_op ->> 'id')::uuid, 1, 'No 1', '1',
                      jsonb_build_object('occupants_screened', 3,
                                         'contact', jsonb_build_object('head_name', 'Ali', 'head_phone', '0123456789')));
  perform test.eq((v_res ->> 'ok')::boolean, true, 'admin can save a visit');

  -- anonymous visitors: no staff functions, no tables
  perform test.anon();
  perform test.raises('select public.list_operations()', '42501', 'anon cannot call list_operations');
  perform test.raises('select public.save_visit(''{}''::jsonb)', '42501', 'anon cannot call save_visit');
  perform test.raises('select public.seed_demo_operation()', '42501', 'anon cannot seed demo data');
  perform test.raises('select count(*) from app.premises', '42501', 'anon has no access to schema app tables');
  perform test.raises('select app.bootstrap_first_admin(''x@y.z'')', '42501', 'anon cannot bootstrap an admin');
  perform test.eq((public.portal_verify('not-a-real-token-123456') ->> 'valid')::boolean, false,
                  'anon can call portal_verify (and gets a refusal for a bad token)');

  -- signed-in but not staff: refused by the API, sees no rows
  perform test.login(v_stranger);
  perform test.raises('select public.list_operations()', 'NOT_AUTHORIZED', 'non-staff cannot list operations');
  perform test.raises(format('select test.visit(%L, 1, %L, %L)', v_op ->> 'id', 'No 2', '1'),
                      'NOT_AUTHORIZED', 'non-staff cannot save visits');
  perform test.eq((select count(*) from app.visits)::int, 0, 'RLS hides visits from non-staff');
  perform test.eq((select count(*) from app.visit_contacts)::int, 0, 'RLS hides contacts from non-staff');
  perform test.eq(public.my_profile(), null::jsonb, 'non-staff has no profile');
  perform test.raises('select app.bootstrap_first_admin(''stranger@test.my'')', '42501',
                      'signed-in users cannot bootstrap an admin');

  -- inactive staff are treated as non-staff
  perform test.login(v_inactive);
  perform test.raises('select public.list_operations()', 'NOT_AUTHORIZED', 'inactive staff refused');

  -- petugas: can read, cannot administer
  perform test.login(v_petugas);
  perform test.eq(jsonb_array_length(public.list_operations()), 1, 'petugas can list operations');
  perform test.raises('select public.save_operation(''{"locality":"Kg X"}''::jsonb)', 'NOT_AUTHORIZED',
                      'petugas cannot create operations');
  perform test.raises('select public.admin_list_staff()', 'NOT_AUTHORIZED', 'petugas cannot list staff accounts');
  perform test.raises('select count(*) from app.notice_tokens', '42501', 'nobody reads notice tokens directly');
  perform test.eq((select count(*) from app.audit_log)::int, 0, 'petugas sees no audit rows');
  perform test.eq((select count(*) from app.visit_contacts)::int, 0,
                  'petugas not on the roster and not the recorder cannot read contacts');
  perform test.raises('insert into app.visits(id, operation_id, premise_id, team, status_code, visit_type) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 1, ''1'', ''INITIAL'')',
                      '42501', 'direct table writes are impossible');

  -- the admin sees contacts and the audit trail
  perform test.login(v_admin);
  perform test.eq((select count(*) from app.visit_contacts)::int, 1, 'admin reads contacts');
  perform test.ok((select count(*) from app.audit_log) >= 2, 'admin reads the audit trail');
  perform test.raises(format('select public.admin_upsert_staff(%L, %L, %L)', 'admin@test.my', 'Admin Ujian', 'petugas'),
                      'LAST_ADMIN', 'cannot demote the last active admin');
  v_res := public.admin_upsert_staff('stranger@test.my', 'Orang Baru', 'petugas', 'KKTM', true);
  perform test.eq(v_res ->> 'role', 'petugas', 'admin can register a staff profile for an existing auth user');
  perform test.raises('select public.admin_upsert_staff(''nobody@test.my'', ''Tiada'', ''petugas'')',
                      'AUTH_USER_NOT_FOUND', 'cannot register staff without an auth user');

  perform test.owner();
end $$;

-- Every public function must be explicitly granted; check the anon surface.
do $$
declare
  v_funcs text[];
begin
  select array_agg(p.proname order by p.proname) into v_funcs
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute');
  perform test.eq(v_funcs, array['get_reference', 'portal_submit', 'portal_verify'], 'anon can execute only the portal functions');

  select array_agg(p.proname order by p.proname) into v_funcs
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and has_function_privilege('anon', p.oid, 'execute');
  perform test.eq(v_funcs, null::text[], 'anon can execute nothing in schema app');

  perform test.ok(not exists (
      select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'app') and p.prosecdef
         and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
    'every SECURITY DEFINER function pins search_path');

  perform test.ok(not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'app' and c.relkind = 'r' and not c.relrowsecurity),
    'RLS is enabled on every table in schema app');
end $$;

rollback;
