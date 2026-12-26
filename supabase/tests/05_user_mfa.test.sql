-- Optional two-step verification: once a user has a verified factor, a password-only session is
-- refused by the Data API hook and by Storage. Users without a factor are unaffected.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

create or replace function pg_temp.act_as(p_user uuid, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::text, true);
  set local role authenticated;
$$;

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, aud, role) values
  ('00000000-0000-0000-0000-0000000000d1', 'on@mfa.test', now(), '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000d2', 'off@mfa.test', now(), '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000000d3', 'started@mfa.test', now(), '{}', 'authenticated', 'authenticated');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000d1', 'on', 'totp', 'verified', now(), now(), 'x'),
  ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000d3', 'started', 'totp', 'unverified', now(), now(), 'x');

-- Wiring: the hook is the Data API pre-request function, and Storage has the restrictive policy.
select ok(
  (select rolconfig @> array['pgrst.db_pre_request=api_hooks.enforce_mfa'] from pg_roles where rolname = 'authenticator'),
  'the Data API runs api_hooks.enforce_mfa before every request');
select is(
  (select count(*)::int from pg_policy
    where polrelid = 'storage.objects'::regclass and polname = 'mfa_required' and not polpermissive and polcmd = '*'),
  1, 'storage.objects has a restrictive mfa_required policy for every command');
select ok(not has_schema_privilege('anon', 'private', 'usage'), 'anon still has no access to the private schema');

-- A user who turned two-step verification on.
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1', 'aal1');
select is(private.session_meets_mfa(), false, 'a password-only session of a user with a verified factor does not meet MFA');
select throws_ok($$ select api_hooks.enforce_mfa() $$, 'PT403', 'mfa_required', 'the hook refuses that session');
select is((select count(*)::int from storage.objects), 0, 'that session sees nothing in Storage');
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000d1', 'aal2');
select is(private.session_meets_mfa(), true, 'the same user verified with a code (aal2) meets MFA');
select lives_ok($$ select api_hooks.enforce_mfa() $$, 'the hook allows the verified session');
reset role;

-- A user who never turned it on.
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d2', 'aal1');
select is(private.session_meets_mfa(), true, 'a user without a factor is unaffected');
select lives_ok($$ select api_hooks.enforce_mfa() $$, 'the hook allows a user without a factor');
reset role;

-- A user who started setup but never confirmed a code.
select pg_temp.act_as('00000000-0000-0000-0000-0000000000d3', 'aal1');
select is(private.session_meets_mfa(), true, 'an unverified factor does not lock the account');
select lives_ok($$ select api_hooks.enforce_mfa() $$, 'the hook allows a user with only an unverified factor');
reset role;

-- Requests that are not a signed-in user.
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
set local role anon;
select lives_ok($$ select api_hooks.enforce_mfa() $$, 'anonymous requests pass the hook');
reset role;
select set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
set local role service_role;
select lives_ok($$ select api_hooks.enforce_mfa() $$, 'service-role requests pass the hook');
reset role;

-- The hook is not callable as an RPC: its schema is not exposed, and public has no such function.
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('enforce_mfa', 'session_meets_mfa')),
  0, 'no MFA helper is exposed in the public schema');

select * from finish();
rollback;
