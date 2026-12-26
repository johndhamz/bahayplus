-- Optional two-step verification for every account.
--
-- A user may add an authenticator app (Supabase Auth TOTP). Once a verified factor exists, a
-- password-only session (JWT claim aal = 'aal1') must not reach any data: not through the app and
-- not by calling the Data API or Storage directly with the password-only token. Sessions of users
-- without a factor are unaffected. Platform admins keep the stricter rule from the admin MFA
-- migration: their permissions always need aal2.

-- True when the session satisfies the user's own second-factor setting: it is verified (aal2), or
-- the user has no verified factor to ask for.
create or replace function private.session_meets_mfa()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select private.session_is_aal2())
    or not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = (select auth.uid()) and f.status = 'verified'
    );
$$;
revoke all on function private.session_meets_mfa() from public;
grant execute on function private.session_meets_mfa() to authenticated, service_role;

-- Data API choke point. PostgREST runs this before every request (tables, views and RPC alike), so
-- no table policy or function can be missed. PT403 makes PostgREST answer HTTP 403.
--
-- The hook runs as the request's role, including anon. It lives in its own schema so that anon needs
-- no access to `private`. The schema is not exposed by the Data API, so the hook is not an RPC.
create schema if not exists api_hooks;
revoke all on schema api_hooks from public;
grant usage on schema api_hooks to anon, authenticated, service_role;

create or replace function api_hooks.enforce_mfa()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select auth.role()) = 'authenticated' and not (select private.session_meets_mfa()) then
    raise sqlstate 'PT403' using
      message = 'mfa_required',
      detail = 'This account has two-step verification turned on. Enter a code to continue.';
  end if;
end;
$$;
revoke all on function api_hooks.enforce_mfa() from public;
grant execute on function api_hooks.enforce_mfa() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'api_hooks.enforce_mfa';
notify pgrst, 'reload config';

-- Storage does not go through PostgREST, so it gets the same rule as a restrictive policy: it can
-- only narrow what the existing bucket policies allow.
create policy mfa_required on storage.objects as restrictive for all to authenticated
  using ((select private.session_meets_mfa()))
  with check ((select private.session_meets_mfa()));
