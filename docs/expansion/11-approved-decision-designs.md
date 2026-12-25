# 11 · Designs for the Approved Decisions (2026-12-26)

**Status:** design for review. **Not implemented.** **Superseded in part by doc 12** (2026-12-26 decisions PO-13 to PO-16); where they differ, doc 12 wins. Feature implementation starts only after this revision is explicitly approved.

The product owner approved four decisions on 2026-12-26:

1. ADR-03: request fulfillment drafts.
2. ADR-11: the delivery confirmation code.
3. ADR-13: feature flags.
4. The staging redeployment, conditionally.

This document is the **single detailed design** for each of them. Docs 03–10 link here instead of repeating it.

**Legend:** **[V]** verified in the repo · **[A]** assumption · **[R]** recommendation · **[!]** contradiction or risk raised for the product owner.

**Path shorthand:**

- `0900:265` means `supabase/migrations/20261025000900_service_transactions.sql`, line 265.
- Commit `0a64dd6` is the code baseline. HEAD `f7d071b` only adds docs.

---

## 1. ADR-03: fulfillment drafts (JSONB + Zod), typed final records

### 1.1 Rules (as approved)

- **Temporary drafts:** `jsonb` validated by Zod. **Finalized records:** the typed relational tables from doc 06, §2.1–2.4.
- **Zod schemas:**
  - service-specific discriminated unions;
  - an explicit schema version;
  - partial validation while drafting;
  - strict validation at finalization.
- **Database:**
  - finalization is atomic;
  - RLS on drafts;
  - payload size limits;
  - draft expiry.
- **JSONB is never authoritative for finalized data.**

### 1.2 Trust boundary [!]

Every transactional RPC is granted to `authenticated` and can be called **directly** from a browser with the user's session, bypassing server actions ([V] the grant pattern is at `0900:1384-1414`).

This means a Zod check that runs only in a server action is a **UX check, not a security control**. The design therefore has two layers:

| Layer                                                 | Role                                                                                                                                                                                            |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zod (`packages/validation/src/fulfillment/drafts.ts`) | Field-level errors in the UI. Partial schema on save, strict schema on submit and accept. Shared by client and server                                                                           |
| SQL finalizer (`private.materialize_fulfillment`)     | **Authoritative.** It re-validates every field while writing the typed tables. Typed check constraints do most of this. Any failure raises `draft_invalid` and rolls back the whole transaction |

The two layers must agree. A table-driven test (UNIT-06, doc 08) runs the same fixtures through Zod and through the SQL finalizer and asserts the same accept or reject result.

### 1.3 Schema

```
request_fulfillment_drafts
  service_request_id uuid PK FK service_requests(id) on delete cascade   -- 1:1
  household_id uuid not null, organization_id uuid not null              -- FK (service_request_id, household_id) → service_requests(id, household_id) [V] key 0900:68
  kind text not null check (kind in ('waste','parcel'))
  schema_version smallint not null check (schema_version between 1 and 32767)
  payload jsonb not null
    check (jsonb_typeof(payload) = 'object')
    check (octet_length(payload::text) <= 32768)                          -- 32 KiB hard limit
  status text not null default 'draft' check (status in ('draft','finalized','expired','abandoned'))
  expires_at timestamptz not null
  finalized_booking_id uuid null FK bookings(id)
  check ((status = 'finalized') = (finalized_booking_id is not null))
  check (status = 'draft' or payload = '{}'::jsonb)                       -- payload is cleared on leaving draft
```

**The last check makes "JSONB is not authoritative" structural.** Once a draft is finalized, expired or abandoned, its payload must be empty. The typed tables are then the only copy.

### 1.4 Zod contracts

- **Discriminated union on `kind`:** `WasteDraftV1 | ParcelDraftV1`. Each schema carries `schemaVersion: z.literal(1)`.
- **Strict schemas:** `.strict()`, so unknown keys are rejected.
- **Bounds:** strings have maximum lengths matching the SQL checks; arrays are bounded (waste classes ≤ 7, quotation-style item lines ≤ 30, stops = 2 in the MVP).
- **Partial schema:** a deep partial for save, built from the same source, so it can't drift.
- **Versions:**
  - The server accepts the **current and the previous version only**.
  - An `upgradeDraft(vN → vN+1)` function runs on read.
  - SQL holds the supported set in `private.supported_draft_versions(kind)`.
  - Drafts are short-lived (§1.6), so older versions can be retired after one expiry period.

### 1.5 Functions

| Function                                                                         | Who                       | Behavior                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.save_fulfillment_draft(p_request, p_kind, p_version, p_payload)`         | household `services.book` | Request is `open` or `quoted`. Kind matches the category's division. Version is supported. Size check. Shallow shape check (allowed top-level keys). Extends `expires_at` (§1.6). Feature flag required for **new** drafts only (§3)                                                                                                                                  |
| `public.fulfillment_draft_for_provider(p_request)`                               | org `bookings.view`       | Returns a **non-PII projection**: kind, classes and volume, or parcel type, size and weight; stop **localities only**. Never streets, contacts or attestation details                                                                                                                                                                                                 |
| `private.materialize_fulfillment(p_booking, p_kind, p_version, p_payload)`       | internal                  | Shared finalizer. Upgrades the version, extracts each field with explicit casts, inserts `booking_fulfillments`, details and stops, and snapshots property addresses. Raises `draft_invalid` with the first failing field. **Used by both entry points**, so there is one implementation                                                                              |
| `public.decide_quotation` (guarded `create or replace`)                          | household                 | If a draft exists and the decision is `accepted`: a draft in status `draft` and not expired is required, otherwise `draft_expired` is raised. Calls `materialize_fulfillment` in the **same transaction** as the booking insert, then sets the draft to `finalized`, clears its payload and sets `finalized_booking_id`. With no draft, the behavior is **unchanged** |
| `public.request_fulfillment_booking(…, p_version, p_payload, p_idempotency_key)` | household                 | Book Now path. No draft row. Validates and calls `materialize_fulfillment` in one transaction                                                                                                                                                                                                                                                                         |
| `private.expire_fulfillment_drafts()`                                            | pg_cron, daily            | Sets drafts past `expires_at` to `expired` and clears the payload. Request cancel or decline sets `abandoned` and clears it                                                                                                                                                                                                                                           |

### 1.6 Expiry [!]

A naive fixed expiry can contradict an open quotation: the draft expires while a sent quotation is still valid, and acceptance then fails.

**Rule:**

`expires_at = greatest(last_saved_at + 30 days, max(valid_until of sent quotations) + 1 day)`

It is recomputed on save and in `send_quotation`. That is a guarded `create or replace` of `send_quotation` (`0900:531-557`), or a trigger on `quotations` status change. **Recommendation: the trigger, so `send_quotation` stays unchanged.**

### 1.7 RLS and grants

- **Draft table:** `select` for household `services.view` only. No `insert`, `update` or `delete` grants. The provider reads only through `fulfillment_draft_for_provider`.
- **pgTAP:**
  - the table has RLS and a policy;
  - there are no write grants;
  - the payload checks exist.

---

## 2. ADR-11: delivery confirmation code

### 2.1 Rules (as approved)

- **Display:** in the app only. The code is **not emailed by default**; email notifications only send the customer to Bahay+.
- **Security properties:**
  - cryptographically secure generation;
  - keyed-hash storage;
  - secure display or reissue;
  - expiry;
  - single use;
  - rate limits;
  - binding to one specific fulfillment.
- **Access:** providers and workers can never retrieve it.
- **Recipients who are not the household:** a secure recipient-access mechanism must be proposed before general door-to-door delivery is enabled (§2.7).

### 2.2 Why a keyed hash, and where the key lives

- **The precedent doesn't fit.** Invitation tokens are stored as an unkeyed SHA-256 (`private.hash_token`, [V] `0300:172`). That is sound for 256-bit tokens, but **not** for a 6-digit code: anyone with read access to the hashes could test all 10⁶ values offline in milliseconds.
- **Design:** `HMAC-SHA-256` with a server-only key, `DELIVERY_CODE_KEY` (Vercel env, server only, like `JOB_RUNNER_SECRET`). **The key is never stored in the database**, so a database dump, a backup or a SQL-level compromise can't brute-force codes.
- **Message bound to the fulfillment:** `"bdc1|" || stop_id || "|" || issue_id || "|" || code`. A code for one stop or issue can never verify another.
- **Rotation:** `key_version` is stored. `DELIVERY_CODE_KEY_PREVIOUS` is accepted for verification only during rotation.
- **Secret scan:** the CI bundle secret scan (`tests/security/exposure.test.ts`, [V]) gets the new key name added.
- **[!] New dependency:** one new server secret per environment, plus a runbook entry.

### 2.3 Storage

```
delivery_codes
  id uuid PK (= issue_id), stop_id uuid FK fulfillment_stops, booking_id, household_id, organization_id
  code_hmac text not null check (code_hmac ~ '^[0-9a-f]{64}$'), key_version smallint not null
  issued_by uuid not null, issued_at timestamptz not null default now(), expires_at timestamptz not null
  consumed_at timestamptz null, revoked_at timestamptz null, failed_attempts smallint not null default 0, locked_at timestamptz null
  unique index one_active_code on (stop_id) where consumed_at is null and revoked_at is null
```

- **No grants** to `authenticated` or `anon`, for anyone, households included. A policy exists so pgTAP coverage passes, but `select` is revoked.
- **No read function** returns `code_hmac`.
- **Notifications** never include the code ([V] notification text is built in SQL, as in `1000:845-884`; the new trigger must not reference `delivery_codes`).

### 2.4 Flows

**Issue and reissue (household):**

1. The household opens the booking and taps "Get delivery code".
2. A server action, in the household's session and rate-limited, generates `code = crypto.randomInt(0, 1_000_000)`, zero-padded to 6 digits.
3. It computes the HMAC with a new `issue_id`.
4. It calls `public.issue_delivery_code(p_stop, p_issue_id, p_hmac, p_key_version)`, which:
   - requires household `services.book` on the booking;
   - requires stop role `dropoff`;
   - requires booking status `confirmed` or `in_progress`;
   - **revokes any active code**;
   - inserts the new one with `expires_at = least(issued_at + 72h, scheduled_end + 24h)`;
   - enforces at most 5 issues per booking per 24 h.
5. The plaintext code is returned **once**, in the action response, rendered with `Cache-Control: no-store`, and never logged.

**Superseded (doc 12 §4.6):** the action is now called **"Generate new code"**, and reissuing keeps all failed-attempt and lockout history. Original text: **"Show again" means reissue.** Only a keyed hash is stored, so the code can't be displayed a second time. Reissuing invalidates the old code. This is how "secure display or reissuance" is met.

**When the code is first issued:** automatically, when the household first opens a confirmed parcel booking. It is not tied to booking confirmation, because the provider confirms and the code must never pass through the provider's session.

**Verification (worker):**

1. The worker types the code the recipient tells them.
2. A server action (rate-limited per worker) computes the HMAC with the stop's `issue_id`. The `issue_id` is not secret, and the worker learns nothing from it.
3. The action calls `record_fulfillment_event(kind => 'delivered', p_code_hmac => …)`.
4. SQL then:
   - locks the code row;
   - checks it is not expired, not consumed, not revoked and not locked;
   - compares the HMAC;
   - **on a match:** sets `consumed_at` in the same transaction as the `delivered` event. That makes it single use.
   - **on a mismatch:** increments `failed_attempts` and records a `delivery_code_failed` event. At 5 failures it sets `locked_at`, and the household is notified to reissue.

### 2.5 Threats

| Threat                                            | Control                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A worker or provider reads the code               | No grants, no read path; the code is generated only in the household's session                                                                                                                                                                                                                                  |
| A worker brute-forces it through the UI           | 5 attempts per issue → probability ≤ 5 × 10⁻⁶ per issue; reissue is household-only                                                                                                                                                                                                                              |
| A worker calls the RPC directly with forged HMACs | Without the key they can't produce a valid HMAC, so they only burn attempts. **[!] Residual risk: a malicious worker can deliberately lock a code (denial of service).** Mitigation: the household can reissue, lock events are visible to the dispatcher and admins, and repeated locks per worker are flagged |
| Replay of a used code                             | `consumed_at`; one active code per stop                                                                                                                                                                                                                                                                         |
| Code for another job                              | HMAC binding to `stop_id` and `issue_id`                                                                                                                                                                                                                                                                        |
| Database dump                                     | Keyed hash, key outside the database                                                                                                                                                                                                                                                                            |
| Leakage through email, logs or URLs               | Not emailed; not in query strings; no-store; log scrubbing test                                                                                                                                                                                                                                                 |

### 2.6 Fallback when no code is available (PO-13). **Superseded by doc 12 §4**

The approved decision makes the code the MVP proof. The previous ADR-11 also allowed "name + signature + photo".

**Recommendation:** keep that fallback only as a **dispatcher-authorized exception** (`delivered_without_code`). It:

- requires a photo, the recipient's name and a signature;
- is visible to the household straight away;
- asks the household to confirm or dispute;
- is counted per provider for abuse review.

This needs explicit PO approval. Without it, a household that never opens the app blocks delivery.

### 2.7 When the recipient is not the requesting household

**The problem:** the code is shown only in the requesting household's app. For door-to-door and document delivery to a third party, the person at the door has no code.

| Option                                                  | Assessment                                                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. The household relays the code itself (call or chat)  | No new surface. But the code leaves Bahay+ through channels we can't secure, and delivery depends on the household being reachable. Acceptable only as the household's own choice, not as the designed path |
| **B. Recipient access link (recommended for Phase 3b)** | The household creates a single-purpose link from the booking and shares it through the OS share sheet. Details below                                                                                        |
| C. Make the recipient a household guest member          | Rejected. Even the guest role grants `household.view` ([V] `0100:146`), plus membership in the household. Wrong trust model for a one-off recipient                                                         |
| D. SMS the code to the recipient                        | Blocked: no SMS vendor (Q2). Future, through the SMS port                                                                                                                                                   |

**Option B design (proposal; needs PO and security approval):**

- **Token:** 256-bit random, stored as `sha256` (the invitation-token pattern, [V] `0300:163-172`).
  - Bound to one `stop_id`.
  - Expires at the earlier of stop terminal and 72 h.
  - Revocable by the household.
  - One active link per stop.
- **Access:**
  - Served by a **Next.js route handler that uses the service role after validating the token server-side.** It is **not** an anon RPC, so the existing "anon can execute no definer function" invariant ([V] pgTAP `00_rls_coverage:35-41`, `00_rls_coverage:33-39` (definer functions; `03:6-11` covers anon policies)) still holds.
  - The page shows **only**: the delivery code (freshly issued for the recipient, so the household's code is revoked), the provider's business name, the worker's first name, the delivery window and the parcel description.
  - It shows no addresses, household names or other booking data.
- **Edge protection:**
  - rate limits per IP and per token;
  - `noindex`, `no-store`, `Referrer-Policy: no-referrer`;
  - the token is in the path, never logged;
  - Vercel Firewall rules (S-01 edge layer, still pending).

**[!] This would be Bahay+'s first unauthenticated data surface.** It needs its own threat-model entries (T-23 to T-26, doc 07), security tests, and explicit approval.

**Consequence for the MVP scope [!]:**

- **Until option B is approved and built,** the flag `feature.parcel.third_party_recipient` stays **off**.
- **Parcel service types available before then:**
  - `pickup_to_home`;
  - `branch_dropoff`;
  - `return_dropoff`;
  - `door_to_door` or `document` **only when the destination is one of the household's own properties** (the household receives it).
- **Contradiction with the original plan:** this narrows the parcel MVP in docs 05 and 09, which listed general door-to-door (P1) and document delivery (P5).

---

## 3. ADR-13: feature flags through `platform_settings`

> **Revised by doc 12 §2–3:** boolean flags became the tri-state `enabled` / `paused` / `emergency_stop`, starting in `emergency_stop`. Dedicated `platform.features.*` permissions replace use of `admin_update_setting`, and `FULFILLMENT_KILL_SWITCH` became `FULFILLMENT_FEATURE_OVERRIDE` (it can only restrict). §3.5 is superseded by the action matrix in doc 12 §2.3.

### 3.1 What exists [V]

- **Table:** `platform_settings(key, value jsonb, description, updated_by, updated_at)`. `key` is a **closed check list**: `maintenance_banner`, `urgent_stale_hours`, `support_email` (`1100:753-763`).
- **Access:** readable by every authenticated user (`1100:1041`, `using (true)`).
- **Changes:** only through `admin_update_setting`, which:
  - requires `platform.settings.manage` (held by `super_admin`, [V] `0100:124`, `:160`), and therefore **aal2 MFA** (S-02, [V] `1500:17`);
  - validates per key;
  - writes `audit_logs` with `from` and `to` values (`1100:765-790`).

**So authorized changes and audit history already exist.** The only extension needed is new keys and boolean validation.

### 3.2 Additive migration

1. Replace the key check with a **superset**. The three existing keys stay valid, and existing rows are untouched.
2. `insert … on conflict (key) do nothing` new rows, all with value `false`:

   | Key                                    | Gates                                                                                    |
   | -------------------------------------- | ---------------------------------------------------------------------------------------- |
   | `feature.fulfillment.master`           | All fulfillment creation (an AND with every key below); the instant database kill switch |
   | `feature.waste.requests`               | New waste Book Now bookings and quote requests                                           |
   | `feature.waste.provider_listing`       | Providers listing or publishing waste services, and waste categories in search           |
   | `feature.parcel.requests`              | New parcel bookings and requests                                                         |
   | `feature.parcel.provider_listing`      | As above, for parcels                                                                    |
   | `feature.parcel.third_party_recipient` | Door-to-door or document delivery to non-household recipients (§2.7)                     |
   | `feature.recurring_collection`         | Creating schedules and generating occurrences                                            |

3. `create or replace admin_update_setting`: add `p_key like 'feature.%' and jsonb_typeof(p_value) <> 'boolean'` → `invalid_input`. The other branches stay as they are.

### 3.3 Enforcement

| Layer                   | Mechanism                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL (authoritative)     | `private.feature_enabled(p_key)` returns `master AND key`, read fresh on every call. It is called at the **start of creation entry points only**: `request_fulfillment_booking`, `save_fulfillment_draft` (new drafts), `create_service_request` when a fulfillment category is involved (through a guarded check in the new draft function rather than by changing `create_service_request`), `is_listed_for_category`, `save_service_schedule` and the schedule generator |
| Server (Next.js)        | `lib/config/features.ts` reads the flags per request (no long-lived cache; TTL ≤ 30 s if cached). Server actions refuse early with a clear message. Server components hide the entry UI                                                                                                                                                                                                                                                                                     |
| Client                  | Flags passed from server components, **for UX only**                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Environment kill switch | `FULFILLMENT_KILL_SWITCH=1` (server env). When set, every fulfillment creation server action refuses, whatever the database flags say                                                                                                                                                                                                                                                                                                                                       |

### 3.4 Environment kill switch: limits [!]

1. **SQL can't read Vercel environment variables.** A client calling the RPC directly bypasses the environment switch. A **complete** stop needs both the environment switch **and** `feature.fulfillment.master = false`. The runbook says so.
2. **Vercel environment changes apply only to new deployments.** The environment switch therefore takes effect after a redeploy, typically 1–2 minutes. It is not instant. **The database master flag is the instant switch.** The environment switch covers the case where the database or the admin account is unavailable or compromised.

   **Recommendation:** keep both, and document them in `docs/operations/feature-flags.md`, a new runbook.

### 3.5 Disabling must not strand in-flight work

**Flags are never checked by:**

- `record_fulfillment_event`;
- `update_work_order_status`;
- `assign_work_order`;
- `transition_booking`;
- `reschedule_booking`;
- `confirm_booking_completion`;
- `issue_delivery_code` (reissue for in-flight bookings);
- dispute functions;
- the redaction and expiry jobs.

**Effects of turning a flag off:**

- **Waste or parcel requests:** only _new_ requests stop. Existing bookings complete normally.
- **Recurring collection:** no new occurrences are generated. Already-generated bookings continue.
- **Provider listing:** the provider disappears from search but keeps managing existing jobs.
- **Drafts:** existing drafts can still be accepted (quotation acceptance isn't gated), so a quote already sent can still be honored. **[!] This is a PO choice. Alternative: block acceptance of new drafts while the flag is off. Recommendation: allow it** (PO-14).

Tests: SEC-19 and SEC-20 (doc 08).

---

## 4. Staging redeployment (conditionally approved)

### 4.1 Condition checks (run 2026-12-26)

| Condition                                 | Result                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete diff `0208c1480c9e..f7d071b`     | ✅ 3 commits (`0a64dd6`, `8b3dcbd`, `f7d071b`), 13 files, +1,849 / −0. **11 docs + `scripts/staging/sample-providers.sql` + `scripts/staging/remove-sample-providers.sql`.** No application code, migrations, config, `package.json` or `vercel.json` changes                                                                                                                                                              |
| Sample-provider SQL not run automatically | ✅ The scripts are referenced only by their own header comments (manual `psql "$STAGING_DB_URL" -f …`). The Supabase seed is only `./seed.sql`, and only on `db reset` (`supabase/config.toml:67-72`). The Vercel build is `npm ci` + `next build` (`apps/web/vercel.json:4-5`). CI never references `scripts/staging`. Migrations are applied manually (`docs/deployment/database-migrations.md`). Nothing new to migrate |
| CI green for the target commit            | ✅ The push run for `f7d071b` (main) succeeded, and so did the PR run for `8b3dcbd`                                                                                                                                                                                                                                                                                                                                        |
| Staging infrastructure healthy            | ✅ `/api/health` returns HTTP 200 `{"status":"ok","checks":{"auth":"ok","database":"ok"}}`. [!] The Supabase project was **paused for inactivity on 2026-12-25** and restored. It will pause again without traffic (Phase 0, item 7)                                                                                                                                                                                       |
| Rollback available                        | ✅ The current production deployment of `bahayplus-staging` is `bahayplus-staging-7m0ozrs92-leroy9.vercel.app` (`0208c14`). Roll back with `vercel rollback` or "Promote to Production" (`docs/deployment/rollback.md:5`). No database change, so no data rollback                                                                                                                                                         |

### 4.2 Deployment method findings [!]

- **Staging isn't connected to GitHub.** Merges don't deploy. Deployments are CLI uploads; the existing ones are 60 days old.
- **There is no `.vercelignore`.** A CLI deploy from a working folder may upload untracked local files such as `apps/web/.env.local`, which holds **local-stack** secrets and `PAYMENTS_PROVIDER=sandbox`.
  - ~~Impact is contained.~~ **Withdrawn 2026-12-26 (doc 12 §6):** this is a potential security incident until it has been investigated. The sandbox restriction below does not rule out credential exposure. Vercel sets `APP_ENV=staging`, and the sandbox provider is refused unless `APP_ENV` is `local` or `test` (`apps/web/lib/payments/provider.ts:14`). Vercel-set variables take precedence over `.env` files.
  - [NV] Whether the 60-day-old deployments included that file.
- **Mitigation:**
  - This redeploy uses a **clean git worktree of `f7d071b`** (tracked files plus `.vercel/project.json` only).
  - [R] Add a `.vercelignore` (`.env*`, `!.env.example`, `supabase/.temp`, `supabase/.branches`), or connect the Vercel project to GitHub, in Phase 0.

### 4.3 Post-deployment smoke and regression checklist

- [ ] `/api/health` → 200, and `version` = `f7d071b…` (from `VERCEL_GIT_COMMIT_SHA`, `apps/web/next.config.ts:48-49`).
- [ ] Public pages: `/`, `/login`, `/signup`, `/offline` → 200; manifest and service worker served.
- [ ] Security headers present: CSP, HSTS, `X-Frame-Options` / `frame-ancestors`.
- [ ] Protected routes redirect when signed out: `/app`, `/provider`, `/worker`, `/admin` → login.
- [ ] Manual, signed in, on a phone:
  - log in;
  - switch household;
  - browse services and sample providers;
  - open the booking list;
  - check the provider and worker portals load.
- [ ] No new errors in the Vercel runtime logs for 15 minutes.
- [ ] If anything fails: `vercel rollback` to `7m0ozrs92`.

**Result:** recorded in §4.4 after the deployment.

### 4.4 Deployment record

Deployed 2026-12-26 with the product owner's go-ahead in this session.

| Step                                                                                         | Result                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy 1: from a clean git worktree of `f7d071b` → `bahayplus-staging-53bxdb9vs`             | Ready, but `/api/health` returned `"version":""`. The CLI didn't detect git metadata in the worktree, and `next.config.ts:49` doesn't fall back on an empty SHA (R-11, doc 12). Same application code, so not rolled back |
| Deploy 2: from a clean full clone of `f7d071b` → **`bahayplus-staging-b7eai15oq`** (current) | Ready. `/api/health` returns 200 with `version` `f7d071b4a550`, auth ok, database ok                                                                                                                                      |
| Public pages `/`, `/login`, `/signup`, `/offline`, `/manifest.webmanifest`, `/sw.js`         | 200                                                                                                                                                                                                                       |
| `/app`, `/provider`, `/worker`, `/admin` signed out                                          | 307 → `/login?next=…`                                                                                                                                                                                                     |
| Headers on `/login`                                                                          | CSP (still `'unsafe-inline'`, S-03), HSTS (2 y, preload), `X-Frame-Options: DENY`, `nosniff`, `strict-origin-when-cross-origin`                                                                                           |
| Signed-in manual checks on a phone                                                           | **Not done.** Needs a human tester with staging credentials                                                                                                                                                               |
| 15-minute runtime-log watch                                                                  | **Not done**                                                                                                                                                                                                              |
| Rollback target                                                                              | `bahayplus-staging-7m0ozrs92` (`0208c14`) via `vercel rollback`. Under the C-11 investigation it may itself contain local files; prefer redeploying a clean commit                                                        |
| Observation                                                                                  | The project also serves the alias `bahayplus.vercel.app` (R-9)                                                                                                                                                            |

---

## 5. Contradictions, dependencies and blockers raised by these decisions

| #    | Item                                                                                                                           | Type                    | Proposed resolution                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | -------------------------------------------------------------------------------- |
| C-1  | Server-side Zod alone can be bypassed: RPCs are directly callable                                                              | Security                | SQL finalizer is authoritative (§1.2); parity test UNIT-06                       |
| C-2  | Draft expiry versus a quotation that is still valid                                                                            | Contradiction           | Expiry ≥ the latest `valid_until` + 1 day (§1.6)                                 |
| C-3  | "Secure display" versus keyed-hash storage: the code can't be shown twice                                                      | Contradiction           | Show once; "show again" = reissue (§2.4)                                         |
| C-4  | The keyed hash needs a new server secret, and verification must go through the server                                          | Dependency              | `DELIVERY_CODE_KEY` per environment; rotation via `key_version`                  |
| C-5  | A worker calling the RPC directly can lock a code (denial of service)                                                          | Residual risk           | Household reissue; lock alerts; per-worker abuse flag                            |
| C-6  | Code-only proof blocks delivery when the household is absent                                                                   | PO decision (PO-13)     | Dispatcher-authorized exception with confirmation                                |
| C-7  | Third-party recipients can't receive an in-app code                                                                            | Scope (narrows the MVP) | Gate behind `feature.parcel.third_party_recipient`; option B in Phase 3b         |
| C-8  | A recipient link would be the first unauthenticated surface                                                                    | Security approval       | Route handler + service role; new threats T-23 to T-26; S-01 edge rules          |
| C-9  | The environment kill switch can't stop direct RPC calls, and needs a redeploy                                                  | Limitation              | Database master flag is the instant switch; runbook says use both                |
| C-10 | Drafts that exist when a flag is turned off                                                                                    | PO decision (PO-14)     | Allow acceptance (recommended)                                                   |
| C-11 | Staging CLI deploys can upload local `.env` files                                                                              | Ops risk                | Deploy from a clean worktree; add `.vercelignore` in Phase 0                     |
| C-12 | `platform.settings.manage` is held by `super_admin` only ([V] `0100:160`), so operations staff can't flip flags in an incident | Ops                     | Accept (MFA-protected, audited), or grant the permission to `operations` (PO-15) |
