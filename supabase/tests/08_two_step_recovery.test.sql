-- Two-step verification backup codes and security notices.
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

-- Functions here are security definer and read the user from the JWT claims, so the claims are
-- enough; who may call each function is checked separately through the grants.
create or replace function pg_temp.act_as(p_user uuid, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, aud, role) values
  ('00000000-0000-0000-0000-0000000008a1', 'owner@codes.test', now(), '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000008a2', 'other@codes.test', now(), '{}', 'authenticated', 'authenticated'),
  ('00000000-0000-0000-0000-0000000008a3', 'never@codes.test', now(), '{}', 'authenticated', 'authenticated');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values
  ('00000000-0000-0000-0000-0000000008f1', '00000000-0000-0000-0000-0000000008a1', 'a1', 'totp', 'verified', now(), now(), 'x'),
  ('00000000-0000-0000-0000-0000000008f2', '00000000-0000-0000-0000-0000000008a2', 'a2', 'totp', 'verified', now(), now(), 'x');
-- The owner switched account notifications off; security notices must still arrive.
insert into public.notification_preferences (user_id, category, channel, enabled) values
  ('00000000-0000-0000-0000-0000000008a1', 'account', 'in_app', false),
  ('00000000-0000-0000-0000-0000000008a1', 'account', 'email', false);

-- Who may call what.
select ok(not has_function_privilege('authenticated', 'public.redeem_mfa_recovery_code(uuid, text)', 'execute'),
  'a signed-in user cannot call the redeem function');
select ok(not has_function_privilege('anon', 'public.redeem_mfa_recovery_code(uuid, text)', 'execute'),
  'an anonymous caller cannot call the redeem function');
select ok(has_function_privilege('service_role', 'public.redeem_mfa_recovery_code(uuid, text)', 'execute'),
  'the server can call the redeem function');
select ok(not has_function_privilege('anon', 'public.generate_mfa_recovery_codes()', 'execute'),
  'an anonymous caller cannot create backup codes');

-- Creating codes needs a verified session and two-step verification turned on.
select pg_temp.act_as('00000000-0000-0000-0000-0000000008a1', 'aal1');
select throws_ok($$ select public.generate_mfa_recovery_codes() $$, 'P0001', 'forbidden',
  'a password-only session cannot create backup codes');
select pg_temp.act_as('00000000-0000-0000-0000-0000000008a3', 'aal2');
select throws_ok($$ select public.generate_mfa_recovery_codes() $$, 'P0001', 'forbidden',
  'an account without two-step verification cannot create backup codes');

select pg_temp.act_as('00000000-0000-0000-0000-0000000008a1', 'aal2');
create temp table first_codes as select unnest(public.generate_mfa_recovery_codes()) as code;
select is((select count(*)::int from first_codes), 10, 'ten backup codes are returned');
select is((select count(*)::int from first_codes where code ~ '^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$'), 10,
  'each code has the documented shape');
select is((select count(distinct code)::int from first_codes), 10, 'the codes are all different');
select is(public.mfa_recovery_codes_remaining(), 10, 'the account has ten unused codes');
select is(
  (select count(*)::int from private.mfa_recovery_codes c
    where c.user_id = '00000000-0000-0000-0000-0000000008a1' and length(c.code_hash) = 32),
  10, 'only hashes are stored');
select is(
  (select count(*)::int from public.notifications n
    where n.recipient_id = '00000000-0000-0000-0000-0000000008a1' and n.kind = 'account.backup_codes_created' and n.show_in_inbox),
  1, 'the account is told, in the inbox, despite its preferences');
select is(
  (select d.status from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
    where n.recipient_id = '00000000-0000-0000-0000-0000000008a1' and n.kind = 'account.backup_codes_created' and d.channel = 'email'),
  'queued', 'and by email, despite its preferences');

-- Creating codes again replaces the old ones.
create temp table codes as select unnest(public.generate_mfa_recovery_codes()) as code;
select is(public.mfa_recovery_codes_remaining(), 10, 'creating codes again leaves ten');
select is(public.redeem_mfa_recovery_code('00000000-0000-0000-0000-0000000008a1', (select code from first_codes limit 1)), false,
  'a replaced code no longer works');

-- The other account has its own codes.
select pg_temp.act_as('00000000-0000-0000-0000-0000000008a2', 'aal2');
create temp table other_codes as select unnest(public.generate_mfa_recovery_codes()) as code;
select is(public.mfa_recovery_codes_remaining(), 10, 'each account counts only its own codes');

-- Using a code (the server calls this for the signed-in user).
select set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
select is(public.redeem_mfa_recovery_code('00000000-0000-0000-0000-0000000008a1', 'zzzz-zzzz-zzzz'), false, 'a made-up code is refused');
select is(public.redeem_mfa_recovery_code('00000000-0000-0000-0000-0000000008a1', null), false, 'a missing code is refused');
select is(public.redeem_mfa_recovery_code('00000000-0000-0000-0000-0000000008a1', (select code from other_codes limit 1)), false,
  'another account''s code is refused');
select is(
  (select count(*)::int from auth.mfa_factors where user_id = '00000000-0000-0000-0000-0000000008a1'),
  1, 'refused codes change nothing');

select is(
  public.redeem_mfa_recovery_code('00000000-0000-0000-0000-0000000008a1', upper(replace((select code from codes limit 1), '-', ' '))),
  true, 'a valid code works, however it is typed');
select is((select count(*)::int from auth.mfa_factors where user_id = '00000000-0000-0000-0000-0000000008a1'), 0,
  'using a code turns two-step verification off');
select is((select count(*)::int from private.mfa_recovery_codes where user_id = '00000000-0000-0000-0000-0000000008a1'), 0,
  'and removes the remaining codes');
select is(public.redeem_mfa_recovery_code('00000000-0000-0000-0000-0000000008a1', (select code from codes limit 1)), false,
  'the same code cannot be used twice');
select is(
  (select count(*)::int from public.notifications n
    where n.recipient_id = '00000000-0000-0000-0000-0000000008a1' and n.kind = 'account.two_step_off' and n.title = 'A backup code was used'),
  1, 'the account is told a backup code was used');
select is((select count(*)::int from auth.mfa_factors where user_id = '00000000-0000-0000-0000-0000000008a2'), 1,
  'the other account keeps its two-step verification');
select pg_temp.act_as('00000000-0000-0000-0000-0000000008a1', 'aal1');
select is(private.session_meets_mfa(), true, 'the password-only session is accepted afterwards');

-- Notices when the setting changes through the app.
select pg_temp.act_as('00000000-0000-0000-0000-0000000008a3', 'aal1');
select public.sync_two_step_status();
select is((select count(*)::int from public.notifications where recipient_id = '00000000-0000-0000-0000-0000000008a3'), 0,
  'an account that never turned it on gets no notice');

insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret) values
  ('00000000-0000-0000-0000-0000000008f3', '00000000-0000-0000-0000-0000000008a3', 'a3', 'totp', 'verified', now(), now(), 'x');
select pg_temp.act_as('00000000-0000-0000-0000-0000000008a3', 'aal2');
select public.sync_two_step_status();
select public.sync_two_step_status();
select is(
  (select count(*)::int from public.notifications where recipient_id = '00000000-0000-0000-0000-0000000008a3' and kind = 'account.two_step_on'),
  1, 'turning it on sends one notice, however often the app reports it');

select public.generate_mfa_recovery_codes();
delete from auth.mfa_factors where user_id = '00000000-0000-0000-0000-0000000008a3';
select public.sync_two_step_status();
select public.sync_two_step_status();
select is(
  (select count(*)::int from public.notifications where recipient_id = '00000000-0000-0000-0000-0000000008a3' and kind = 'account.two_step_off'),
  1, 'turning it off sends one notice');
select is((select count(*)::int from private.mfa_recovery_codes where user_id = '00000000-0000-0000-0000-0000000008a3'), 0,
  'turning it off removes the backup codes');

select * from finish();
rollback;
