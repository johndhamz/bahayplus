-- Suspending a user set auth.users.banned_until to 'infinity'. The auth service cannot read that
-- value, so every request that loaded the user (sign-in, token refresh, password reset, and the
-- admin API behind the Supabase dashboard) failed with a 500 instead of "user is banned".
-- A suspension is now a finite ban far in the future, which the auth service reports properly.

-- Existing suspensions keep their effect.
update auth.users set banned_until = now() + interval '100 years' where banned_until = 'infinity'::timestamptz;

-- Same body as 20261025001100, except the value written to banned_until.
create or replace function public.admin_set_user_suspension(p_user uuid, p_suspend boolean, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_platform_permission('platform.users.manage') then
    perform private.raise_app_error('forbidden', 'You cannot suspend users.');
  end if;
  if p_user = auth.uid() then
    perform private.raise_app_error('invalid_input', 'You cannot suspend your own account.');
  end if;
  if exists (select 1 from public.platform_admins where user_id = p_user) and not private.has_platform_permission('platform.admins.manage') then
    perform private.raise_app_error('forbidden', 'Platform admin accounts can only be changed by an admin manager.');
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    perform private.raise_app_error('invalid_input', 'A reason is required.');
  end if;
  update auth.users set banned_until = case when p_suspend then now() + interval '100 years' else null end where id = p_user;
  if not found then
    perform private.raise_app_error('not_found', 'User not found.');
  end if;
  if p_suspend then
    -- End existing sessions so the suspension takes effect immediately.
    delete from auth.sessions where user_id = p_user;
  end if;
  perform private.write_audit(case when p_suspend then 'platform.user_suspended' else 'platform.user_reinstated' end, 'user', p_user, null, null,
    jsonb_build_object('reason', p_reason));
end;
$$;

-- -----------------------------------------------------------------------------
-- A suspension also stops the access token the user already holds
-- -----------------------------------------------------------------------------
-- Deleting auth.sessions stops sign-in and token refresh, but an access token issued before the
-- suspension stays valid until it expires (up to an hour) and the Data API and Storage accepted it.
-- Both now check the ban on every request, next to the two-step verification rule.
create or replace function private.user_is_suspended()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.users u where u.id = (select auth.uid()) and u.banned_until > now());
$$;
revoke all on function private.user_is_suspended() from public;
grant execute on function private.user_is_suspended() to authenticated, service_role;

-- The Data API pre-request function (registered in 20261226000100). It keeps its name; it now
-- refuses suspended accounts first, then applies the two-step verification rule as before.
create or replace function api_hooks.enforce_mfa()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) <> 'authenticated' then
    return;
  end if;
  if (select private.user_is_suspended()) then
    raise sqlstate 'PT403' using
      message = 'account_suspended',
      detail = 'This account has been suspended.';
  end if;
  if not (select private.session_meets_mfa()) then
    raise sqlstate 'PT403' using
      message = 'mfa_required',
      detail = 'This account has two-step verification turned on. Enter a code to continue.';
  end if;
end;
$$;

create policy account_not_suspended on storage.objects as restrictive for all to authenticated
  using (not (select private.user_is_suspended()))
  with check (not (select private.user_is_suspended()));
