-- Test helpers (local test database only).
create schema if not exists test;
grant usage on schema test to anon, authenticated;

create or replace function test.eq(actual anyelement, expected anyelement, msg text)
returns void language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'ASSERT FAILED: % — expected [%], got [%]', msg, expected, actual;
  end if;
end $$;

create or replace function test.ok(cond boolean, msg text)
returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then
    raise exception 'ASSERT FAILED: %', msg;
  end if;
end $$;

-- Runs a statement and checks it fails with the given error message (our API
-- codes) or SQLSTATE (when p_expected looks like a 5-character state).
create or replace function test.raises(p_sql text, p_expected text, msg text)
returns void language plpgsql as $$
declare
  v_msg text;
  v_state text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_msg = message_text, v_state = returned_sqlstate;
    if p_expected is not null and v_msg <> p_expected and v_state <> p_expected then
      raise exception 'ASSERT FAILED: % — expected error [%], got [%] (%)', msg, p_expected, v_msg, v_state;
    end if;
    return;
  end;
  raise exception 'ASSERT FAILED: % — expected error [%] but the statement succeeded', msg, p_expected;
end $$;

-- Act as a signed-in user / an anonymous visitor / the database owner.
create or replace function test.login(p_user uuid)
returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create or replace function test.anon()
returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  execute 'set local role anon';
end $$;

create or replace function test.owner()
returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', '', true);
end $$;

-- Creates an auth user (+ optional staff profile) and returns its id.
create or replace function test.make_user(p_email text, p_role text default null, p_name text default null)
returns uuid language plpgsql security definer as $$
declare
  v uuid := gen_random_uuid();
begin
  insert into auth.users (id, email) values (v, p_email);
  if p_role is not null then
    insert into app.staff_profiles (user_id, email, full_name, role)
    values (v, p_email, coalesce(p_name, initcap(split_part(p_email, '@', 1))), p_role);
  end if;
  return v;
end $$;

-- Saves a visit and returns the result (shortcut for tests).
create or replace function test.visit(p_op uuid, p_team int, p_address text, p_status text,
                                      p_extra jsonb default '{}'::jsonb)
returns jsonb language sql as $$
  select public.save_visit(jsonb_build_object(
    'visit_id', gen_random_uuid(), 'operation_id', p_op, 'team', p_team,
    'address', p_address, 'status_code', p_status) || p_extra);
$$;

grant execute on all functions in schema test to anon, authenticated;
