-- Suspension: a finite ban the auth service can read, enforced on every Data API and Storage request.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

create or replace function pg_temp.act_as(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated', 'aal', 'aal1')::text, true);
  set local role authenticated;
$$;

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, aud, role, banned_until) values
  ('00000000-0000-0000-0000-0000000000e1', 'banned@suspend.test', now(), '{}', 'authenticated', 'authenticated', now() + interval '100 years'),
  ('00000000-0000-0000-0000-0000000000e2', 'lapsed@suspend.test', now(), '{}', 'authenticated', 'authenticated', now() - interval '1 day'),
  ('00000000-0000-0000-0000-0000000000e3', 'fine@suspend.test', now(), '{}', 'authenticated', 'authenticated', null);

select ok(
  (select prosrc not like '%infinity%' from pg_proc where oid = 'public.admin_set_user_suspension(uuid, boolean, text)'::regprocedure),
  'suspension no longer writes an infinite ban date');
select is((select count(*)::int from auth.users where banned_until = 'infinity'::timestamptz), 0,
  'no account carries an infinite ban date');
select is(
  (select count(*)::int from pg_policy
    where polrelid = 'storage.objects'::regclass and polname = 'account_not_suspended' and not polpermissive and polcmd = '*'),
  1, 'storage.objects has a restrictive account_not_suspended policy for every command');

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e1');
select throws_ok('select api_hooks.enforce_mfa()', 'PT403', 'account_suspended', 'a suspended account is refused by the Data API hook');
select ok(private.user_is_suspended(), 'a suspended account is seen as suspended');
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e2');
select lives_ok('select api_hooks.enforce_mfa()', 'a ban that has ended no longer blocks requests');
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000e3');
select lives_ok('select api_hooks.enforce_mfa()', 'an account that was never suspended passes');
reset role;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select lives_ok('select api_hooks.enforce_mfa()', 'anonymous requests pass');
reset role;

select * from finish();
rollback;
