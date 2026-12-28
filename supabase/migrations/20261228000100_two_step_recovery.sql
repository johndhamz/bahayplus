-- Two-step verification follow-ups: backup codes, and a notice whenever the setting changes.
--
-- Backup codes. A user who loses their authenticator app could not sign in at all. They can now
-- keep ten single-use backup codes. Supabase Auth cannot mark a session as verified without the
-- authenticator, so a backup code does the only thing that can let its owner back in: it turns
-- two-step verification off for the account. The user signs in with the password and sets it up
-- again. Only hashes are stored; the codes are shown once, when they are created.
--
-- Notices. Turning two-step verification on or off, creating backup codes and using one each send
-- the account an in-app notification and an email. These are security notices, so the user's
-- notification preferences do not switch them off.

create table private.mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash bytea not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index mfa_recovery_codes_user_idx on private.mfa_recovery_codes (user_id);

-- The state the account was last told about, so a notice is sent once per real change.
create table private.two_step_status (
  user_id uuid primary key references auth.users (id) on delete cascade,
  enabled boolean not null,
  changed_at timestamptz not null default now()
);
-- Accounts that already have it on must not get a "turned on" notice later.
insert into private.two_step_status (user_id, enabled)
select distinct f.user_id, true from auth.mfa_factors f where f.status = 'verified';

-- A security notice to one account: always in the inbox and always emailed (when an email provider
-- is configured), whatever the notification preferences say.
create or replace function private.notify_account_security(p_user uuid, p_kind text, p_title text, p_body text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_delivery uuid;
begin
  v_id := private.create_notification(p_user, null, null, p_kind, p_title, p_body, '/account',
                                      p_kind || ':' || gen_random_uuid()::text);
  if v_id is null then
    return;
  end if;
  update public.notifications set show_in_inbox = true where id = v_id and not show_in_inbox;
  update public.notification_deliveries
    set status = 'sent', skip_reason = null, sent_at = now(), attempts = 1
    where notification_id = v_id and channel = 'in_app' and status = 'skipped';
  if not exists (select 1 from public.notification_deliveries where notification_id = v_id and channel = 'email')
     and coalesce((select enabled from private.channel_settings where channel = 'email'), false) then
    insert into public.notification_deliveries (notification_id, recipient_id, channel, status, next_attempt_at)
    values (v_id, p_user, 'email', 'queued', now())
    returning id into v_delivery;
    perform pgmq.send('notification_email', jsonb_build_object('delivery_id', v_delivery));
  end if;
end;
$$;
revoke all on function private.notify_account_security(uuid, text, text, text) from public;

-- Called by the app after the user turns two-step verification on or off. It compares the real
-- state (a verified factor exists or not) with the last recorded one and acts only on a change, so
-- calling it again, or calling it directly, cannot produce a false or repeated notice.
create or replace function public.sync_two_step_status()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_enabled boolean;
  v_previous boolean;
begin
  if v_user is null then
    perform private.raise_app_error('unauthenticated', 'Sign in first.');
  end if;
  v_enabled := exists (select 1 from auth.mfa_factors f where f.user_id = v_user and f.status = 'verified');
  select s.enabled into v_previous from private.two_step_status s where s.user_id = v_user for update;
  if coalesce(v_previous, false) = v_enabled then
    return v_enabled;
  end if;
  insert into private.two_step_status (user_id, enabled) values (v_user, v_enabled)
  on conflict (user_id) do update set enabled = excluded.enabled, changed_at = now();
  if v_enabled then
    perform private.notify_account_security(v_user, 'account.two_step_on', 'Two-step verification was turned on',
      'Bahay+ now asks for a code from your authenticator app when you sign in. If this wasn''t you, change your password and contact Bahay+ support.');
    perform private.write_audit('account.two_step_enabled', 'user', v_user);
  else
    -- Backup codes belong to the setup that was just removed.
    delete from private.mfa_recovery_codes where user_id = v_user;
    perform private.notify_account_security(v_user, 'account.two_step_off', 'Two-step verification was turned off',
      'Your account is now protected by your password only. If this wasn''t you, change your password and contact Bahay+ support.');
    perform private.write_audit('account.two_step_disabled', 'user', v_user, null, null, jsonb_build_object('via', 'authenticator'));
  end if;
  return v_enabled;
end;
$$;
revoke all on function public.sync_two_step_status() from public, anon;
grant execute on function public.sync_two_step_status() to authenticated;

-- Creates ten new backup codes and returns them; any earlier codes stop working. Needs a session
-- verified with the authenticator (aal2). The app also asks for a current code first.
create or replace function public.generate_mfa_recovery_codes()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_code text;
  v_codes text[] := '{}';
begin
  if v_user is null then
    perform private.raise_app_error('unauthenticated', 'Sign in first.');
  end if;
  if not private.session_is_aal2()
     or not exists (select 1 from auth.mfa_factors f where f.user_id = v_user and f.status = 'verified') then
    perform private.raise_app_error('forbidden', 'Turn on two-step verification and enter a code first.');
  end if;
  delete from private.mfa_recovery_codes where user_id = v_user;
  for i in 1..10 loop
    -- The first 12 hex digits of a random UUID are 48 random bits.
    v_code := substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    insert into private.mfa_recovery_codes (user_id, code_hash) values (v_user, sha256(convert_to(v_code, 'UTF8')));
    v_codes := v_codes || (substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4));
  end loop;
  perform private.notify_account_security(v_user, 'account.backup_codes_created', 'New backup codes were created',
    'New two-step verification backup codes were created for your account. Any earlier codes no longer work. If this wasn''t you, change your password and contact Bahay+ support.');
  perform private.write_audit('account.backup_codes_created', 'user', v_user);
  return v_codes;
end;
$$;
revoke all on function public.generate_mfa_recovery_codes() from public, anon;
grant execute on function public.generate_mfa_recovery_codes() to authenticated;

create or replace function public.mfa_recovery_codes_remaining()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer from private.mfa_recovery_codes c where c.user_id = (select auth.uid()) and c.used_at is null;
$$;
revoke all on function public.mfa_recovery_codes_remaining() from public, anon;
grant execute on function public.mfa_recovery_codes_remaining() to authenticated;

-- Uses a backup code. Server only: the app calls it with the service role for the user whose
-- password-only session is asking, after rate limiting. On a match, two-step verification is
-- removed from the account in the same transaction, and the account is told.
create or replace function public.redeem_mfa_recovery_code(p_user uuid, p_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := lower(regexp_replace(coalesce(p_code, ''), '[^0-9a-fA-F]', '', 'g'));
  v_id uuid;
begin
  if length(v_code) <> 12 then
    return false;
  end if;
  select c.id into v_id from private.mfa_recovery_codes c
  where c.user_id = p_user and c.used_at is null and c.code_hash = sha256(convert_to(v_code, 'UTF8'))
  limit 1 for update;
  if v_id is null then
    return false;
  end if;
  delete from private.mfa_recovery_codes where user_id = p_user;
  delete from auth.mfa_factors where user_id = p_user;
  insert into private.two_step_status (user_id, enabled) values (p_user, false)
  on conflict (user_id) do update set enabled = false, changed_at = now();
  perform private.notify_account_security(p_user, 'account.two_step_off', 'A backup code was used',
    'A backup code was used to sign in, so two-step verification is now off for your account. Set it up again from Profile & security. If this wasn''t you, change your password and contact Bahay+ support.');
  perform private.write_audit('account.two_step_disabled', 'user', p_user, null, null, jsonb_build_object('via', 'backup_code'));
  return true;
end;
$$;
revoke all on function public.redeem_mfa_recovery_code(uuid, text) from public, anon, authenticated;
grant execute on function public.redeem_mfa_recovery_code(uuid, text) to service_role;
