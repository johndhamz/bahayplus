# Two-step verification for all accounts (optional)

Any user can add an authenticator app (TOTP) to their account. It is **optional** for ordinary accounts and stays **required** for platform admins (see [admin MFA](./admin-mfa.md)).

## What the user sees

- **Turning it on:** **Profile & security → Two-step verification → Set up authenticator app**. They scan the QR code (or type the setup key) and confirm with a 6-digit code.
- **Signing in:** after the password, Bahay+ asks for a code at `/mfa`. Every other page redirects there until the code is entered.
- **Turning it off:** on the same account page, with a current code. Admin accounts cannot turn it off.
- **Backup codes:** once it is on, the account page offers **Create backup codes** (a current code is required). Ten single-use codes are shown once. Creating new ones replaces the old ones.
- **Lost phone:** at the code prompt, **Lost your phone? Use a backup code**. A valid backup code signs the user in and **turns two-step verification off**; the account page then asks them to set it up again. An admin is sent to set it up again before reaching the admin portal.
- **Notices:** the account gets an in-app notification and an email when two-step verification is turned on or off, when backup codes are created, and when a backup code is used.

## How it is enforced

The database is the boundary, not the screens (migration `20261226000100_user_mfa.sql`).

- `private.session_meets_mfa()` is true when the session is verified (`aal2`), or when the user has no verified factor.
- **Data API:** `api_hooks.enforce_mfa` is registered as PostgREST's pre-request function (`pgrst.db_pre_request` on the `authenticator` role). It runs before every table, view and function request and answers HTTP 403 `mfa_required` for a password-only session of an account that has a verified factor. So nothing can be missed table by table.
- **Storage:** a restrictive policy `mfa_required` on `storage.objects` applies the same rule.
- **Suspended accounts:** the same pre-request function refuses a suspended account first (HTTP 403 `account_suspended`), and Storage has a matching restrictive policy `account_not_suspended` (migration `20261226000300_user_suspension_ban.sql`). This stops an access token that was issued before the suspension and has not yet expired.
- **App:** `getCurrentUser()` computes `mfaPending`; `requireUser()` and `requireServiceContext()` redirect such a session to `/mfa`, and `getServiceContext()` returns null for it. This is for the user's benefit. An attacker who skips the app still meets the database rule.
- Accounts without a factor, anonymous requests and service-role jobs are unaffected. A setup that was started but never confirmed does not lock the account.
- Code attempts are limited to 10 per 15 minutes per user (`mfaVerifyByUser`), on top of Supabase Auth's limits.

## Backup codes and notices

Migration `20261228000100_two_step_recovery.sql`.

- **Why a backup code turns two-step off:** Supabase Auth cannot mark a session as verified (`aal2`) without the authenticator app. The only way a backup code can let its owner in is to remove the factor, after which the password-only session is a normal one.
- **Storage:** `private.mfa_recovery_codes` holds SHA-256 hashes only. A code is 12 random hex digits (48 bits), shown as `ab12-cd34-ef56`.
- **Creating:** `generate_mfa_recovery_codes()` needs a verified session (`aal2`) and a verified factor. The app also asks for a current code first, like turning two-step off.
- **Using:** `redeem_mfa_recovery_code(user, code)` is granted to the service role only. The server action calls it for the signed-in user's own id (`apps/web/lib/security/recovery-codes.ts`), because that session cannot reach the database yet. On a match it removes the factor and all remaining codes, records the change and notifies the account, in one transaction.
- **Attempts:** 5 per 15 minutes per user (`mfaRecoveryByUser`).
- **Notices:** `sync_two_step_status()` is called by the app after a change. It compares the real state with the last recorded state (`private.two_step_status`) and notifies only on a real change, so it cannot be used to send false or repeated notices. Security notices ignore the user's notification preferences (`private.notify_account_security`).
- **Email:** the notice is queued like any other notification email. On an environment with no email provider configured (`EMAIL_FROM` and a provider key), the email is skipped and only the in-app notification appears.
- **Audit:** `account.two_step_enabled`, `account.two_step_disabled` (with `via`: `authenticator` or `backup_code`) and `account.backup_codes_created`.

## A user lost their phone and has no backup code

Support removes the factor after confirming the person's identity out of band; the user can then sign in with the password and set it up again.

```sql
-- Supabase SQL editor. Confirm the person's identity first, and record why.
with account as (select id from auth.users where email = 'user@example.com'),
factors as (delete from auth.mfa_factors where user_id = (select id from account)),
codes as (delete from private.mfa_recovery_codes where user_id = (select id from account))
update private.two_step_status set enabled = false, changed_at = now() where user_id = (select id from account);
```

## Deploying this change

**Deploy the app first, then apply the migration.** The older app does not know about the new rule: with the migration applied first, an admin signing in would get a 404 instead of the code prompt until the new app is live.

1. Deploy the app.
2. `npx supabase db push` to apply `20261226000100_user_mfa.sql`.
3. Check: sign in as an admin (code prompt appears), and as an ordinary user (no prompt).

For `20261228000100_two_step_recovery.sql` the order does not matter. Until the migration is applied, the new app shows "no backup codes" and creating or using one fails with a try-again message; nothing else changes.

To remove the rule in an emergency: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` and `drop policy mfa_required on storage.objects;`.

## Known limits

- A backup code is as strong as the authenticator app: anyone holding the password and one code can get in. Users should store them like a password.
- A notice is sent only for changes made through the app. A factor removed by support in SQL, or through the Supabase Auth API directly, sends none.
- Someone who already knows a user's password can turn it on for that account before the owner does. The owner gets the notice, but then needs support to reset it.

## Tests

- pgTAP: `supabase/tests/05_user_mfa.test.sql`, `supabase/tests/08_two_step_recovery.test.sql`.
- Security (through the real API): `tests/security/user-mfa.test.ts`, `tests/security/two-step-recovery.test.ts`.
- E2E: `tests/e2e/two-step.spec.ts`.
- Unit: `tests/unit/web/mfa-state.test.ts`, `tests/unit/web/mfa-input.test.ts`.
