# Two-step verification for all accounts (optional)

Any user can add an authenticator app (TOTP) to their account. It is **optional** for ordinary accounts and stays **required** for platform admins (see [admin MFA](./admin-mfa.md)).

## What the user sees

- **Turning it on:** **Profile & security → Two-step verification → Set up authenticator app**. They scan the QR code (or type the setup key) and confirm with a 6-digit code.
- **Signing in:** after the password, Bahay+ asks for a code at `/mfa`. Every other page redirects there until the code is entered.
- **Turning it off:** on the same account page, with a current code. Admin accounts cannot turn it off.

## How it is enforced

The database is the boundary, not the screens (migration `20261226000100_user_mfa.sql`).

- `private.session_meets_mfa()` is true when the session is verified (`aal2`), or when the user has no verified factor.
- **Data API:** `api_hooks.enforce_mfa` is registered as PostgREST's pre-request function (`pgrst.db_pre_request` on the `authenticator` role). It runs before every table, view and function request and answers HTTP 403 `mfa_required` for a password-only session of an account that has a verified factor. So nothing can be missed table by table.
- **Storage:** a restrictive policy `mfa_required` on `storage.objects` applies the same rule.
- **Suspended accounts:** the same pre-request function refuses a suspended account first (HTTP 403 `account_suspended`), and Storage has a matching restrictive policy `account_not_suspended` (migration `20261226000300_user_suspension_ban.sql`). This stops an access token that was issued before the suspension and has not yet expired.
- **App:** `getCurrentUser()` computes `mfaPending`; `requireUser()` and `requireServiceContext()` redirect such a session to `/mfa`, and `getServiceContext()` returns null for it. This is for the user's benefit. An attacker who skips the app still meets the database rule.
- Accounts without a factor, anonymous requests and service-role jobs are unaffected. A setup that was started but never confirmed does not lock the account.
- Code attempts are limited to 10 per 15 minutes per user (`mfaVerifyByUser`), on top of Supabase Auth's limits.

## A user lost their phone

There are no recovery codes yet. Support removes the factor after confirming the person's identity out of band; the user can then sign in with the password and set it up again.

```sql
-- Supabase SQL editor. Confirm the person's identity first, and record why.
delete from auth.mfa_factors
where user_id = (select id from auth.users where email = 'user@example.com') and factor_type = 'totp';
```

## Deploying this change

**Deploy the app first, then apply the migration.** The older app does not know about the new rule: with the migration applied first, an admin signing in would get a 404 instead of the code prompt until the new app is live.

1. Deploy the app.
2. `npx supabase db push` to apply `20261226000100_user_mfa.sql`.
3. Check: sign in as an admin (code prompt appears), and as an ordinary user (no prompt).

To remove the rule in an emergency: `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';` and `drop policy mfa_required on storage.objects;`.

## Known limits

- No self-service recovery (backup codes) and no notification email when two-step verification is turned on or off.
- Someone who already knows a user's password can turn it on for that account before the owner does. The owner then needs support to reset it.

## Tests

- pgTAP: `supabase/tests/05_user_mfa.test.sql`.
- Security (through the real API): `tests/security/user-mfa.test.ts`.
- E2E: `tests/e2e/two-step.spec.ts`.
- Unit: `tests/unit/web/mfa-state.test.ts`.
