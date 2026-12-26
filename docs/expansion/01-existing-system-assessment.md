# 01 · Existing System Assessment

**Status:** discovery, 2026-12-25. Read-only: no application code, migrations or deployments were changed.
**Evidence base:**

- A fresh clone of `github.com/johndhamz/bahayplus` at `main` = `0a64dd6`. The iCloud working copy was not used for reading source; see §1.3.
- The GitHub Actions history.
- A live call to the staging health endpoint.

**Legend:** **[V]** verified, with a citation · **[D]** discrepancy against `docs/status-2026-12-25.md` or other docs · **[A]** assumption · **[NV]** not verified

Migration paths below are shortened. `0900:265` means `supabase/migrations/20261025000900_service_transactions.sql`, line 265.

---

## 1. Repository verification

### 1.1 Git state [V]

| Item                       | Finding                                                                                                                                                                                                                                                         |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch / HEAD              | `main` @ `0a64dd636f62` "chore(staging): sample service providers script…", 2026-10-26 22:15 +08:00. 23 commits in total                                                                                                                                        |
| Remote                     | `origin/main` = HEAD. Nothing unpushed and no stashes                                                                                                                                                                                                           |
| Open PRs / issues          | None (`gh pr list` and `gh issue list` return nothing)                                                                                                                                                                                                          |
| Working tree (iCloud copy) | All 545 tracked files present with matching sizes. Untracked: `docs/status-2026-12-25.md` and `docs/expansion/*` (these deliverables). Local-only and ignored: `apps/web/.env.local`, `.vercel/`, `next-env.d.ts`, `tsconfig.tsbuildinfo`, `supabase/.branches` |
| Code markers               | 0 `TODO`, `FIXME`, `HACK` or `XXX` markers in apps, modules, packages, supabase, tests or scripts                                                                                                                                                               |

### 1.2 Stack [V]

- **Front end:**
  - Next.js **16.4.3** (`apps/web/package.json:19`);
  - React ^19.3.1;
  - Tailwind ^4;
  - shadcn (`apps/web/components.json`, style `radix-nova`).
- **Repository layout:** an npm-workspaces monorepo:
  - `apps/web`;
  - **21** directories under `modules/`;
  - `packages/{types,ui,validation}`.
- **Database:**
  - Supabase Postgres, with RLS on every public table (enforced by pgTAP `supabase/tests/00_rls_coverage.test.sql`);
  - pgmq queues `reminders` and `notification_email/sms/push` (`1000:14-17`);
  - pg_cron jobs (see §1.6).
- **Hosting:** Vercel, region `sin1` (`apps/web/vercel.json:6`).

### 1.3 iCloud working copy [V] (operational risk)

- **Where the copy lives:** the local repo is at `~/Documents/A_BahayPlus`, which iCloud syncs with "Optimize Storage" on.
- **Offloaded files:** at the time of audit, **23 tracked files under `apps/web` were `dataless`** (offloaded; `ls -lO` shows `compressed,dataless`). They include:
  - `lib/env/*`;
  - `lib/supabase/{admin,browser}`;
  - `lib/actions/{account,identity,notifications}`;
  - `components/pwa/*`;
  - `components/worker/*`.
- **Effect:** `git status` took over 2 minutes and logged "read error … Operation timed out" on 28 paths.
- **[D]** The status doc gave 28, the number of `git status` errors; the brief said about 40. The verified dataless count is 23. The count changes as iCloud downloads or evicts files.
- **[R]** Move the repo out of iCloud (for example `~/dev/bahayplus`) or re-clone it before any implementation work. Treat GitHub as the source of truth.

### 1.4 Domain modules [V]

The 21 modules are:

- `admin`
- `assets`
- `authorization`
- `bills`
- `bookings`
- `budgets`
- `files`
- `households`
- `identity`
- `inventory`
- `marketplace`
- `notifications`
- `organizations`
- `payments`
- `pets`
- `projects`
- `properties`
- `providers`
- `scheduling`
- `suppliers`
- `vehicles`

Each module follows `domain/` (pure rules mirrored from SQL, for example `modules/bookings/domain/lifecycle.ts`) plus `application/` (queries and commands that call RPCs). Server actions live in `apps/web/lib/actions/*.ts` (14 files). Zod contracts live in `packages/validation/src/*`.

The docs list **16 approved domains** (`docs/README.md:28-30`, `docs/architecture/03-domain-modules.md`), which map onto these 21 code modules.

**Neither waste hauling nor parcel delivery is on the approved list.** "Recurring service payments" is explicitly out of scope (`docs/architecture/08-implementation-phases.md`, last section). **The expansion therefore needs scope approval (PO-1).**

### 1.5 Database [V]

- **Migrations:** 15, from `20261025000100_authorization_foundation.sql` to `20261025001500_admin_mfa.sql`. 8,605 lines of SQL in total.
- **Destructive-change scan:**
  - There is no `DROP TABLE`, `DROP COLUMN`, `ALTER … TYPE` or `TRUNCATE`.
  - The `drop constraint` and `drop policy` statements are each immediately followed by a **widened** replacement:
    - booking status (`0900:176-178`);
    - file entity type and purpose (`0900:1262-1267`);
    - notification category (`1100:499-504`);
    - `bookings_select` (`0900:1208-1213`);
    - `files_*` (`0900:1327-1332`).
  - `DELETE` appears only inside function bodies (runtime logic) and in the rate-limit retention cron (`1400:37`).
  - **Verdict: the migration history is additive.** The expansion must keep that pattern: widen checks and add tables, and never re-type columns.
- **Public tables:** about 75 across identity, households, registry, bills, marketplace, transactions, notifications, supply, disputes and payments (full list: `grep "create table public\." supabase/migrations`).
- **Private tables (no RLS, not API-exposed):** 7, including `rate_limits`, `job_failures` and `webhook_events`. `supabase/config.toml:13` exposes only `public` and `graphql_public`, and pgTAP `03:27-33` asserts the API roles cannot read them.

### 1.6 Authorization boundaries [V]

- **Roles are data**, not a global role:
  - `roles`, `permissions` and `role_permissions` (`0100:29-60`);
  - household roles (owner…guest);
  - organization roles (owner, manager, staff, worker);
  - platform roles (super admin, operations, support).
- **Helpers:** all `SECURITY DEFINER`, `stable`, `search_path=''`:
  - `private.has_household_permission` (`0300:123`);
  - `has_organization_permission` (`0400:90`);
  - `has_platform_permission` (`0100:265`);
  - `is_assigned_worker` (`0900:991`).
- **Admin MFA:** `platform_role_id()` returns a role only at `aal2` (`1500:17`).
- **TypeScript mirror:** the TS mirror in `modules/authorization/domain/roles.ts` is asserted equal to the DB by `tests/integration/authorization-reference-data.test.ts:10-41`.
- **Writes:** all transactional writes go through definer RPCs. Direct `insert`, `update` and `delete` are revoked:
  - `bookings` at `0800:458`;
  - service tables at `0900:1249-1251`.

  Only a few column grants remain, such as draft quotation notes and quotation lines.

- **No anon access:** there are no anon policies, and anon cannot execute any public definer function (pgTAP `03:6-11` for policies; `00_rls_coverage:33-39` for definer functions).
- **pg_cron jobs:**
  - reminder worker, **every minute** (`1000:838`);
  - daily bills (`0700:547`);
  - verification expiry (`0800:672`);
  - registry reminders (`1000:840`);
  - rate-limit cleanup (`1400:37`).
- **No `pg_net` usage.**

### 1.7 API surface [V]

- **Route handlers (5):**
  - `api/health`;
  - `(auth)/auth/confirm`;
  - `api/internal/jobs/{deliver,daily-bills}`;
  - `api/webhooks/payments/[provider]`.
- **Everything else is server actions plus Supabase RPCs.**
- **[D]** `docs/architecture/06-api-conventions.md`:
  - lines 8–9 use `src/app/api/...` paths, but there is no `src/`;
  - line 112 gives `/api/v1/webhooks/{provider}`, but the actual route is `/api/webhooks/payments/[provider]`;
  - `/api/v1` is not implemented.
- **UI routes:** about 100 pages across `/app/h/[householdId]/*` (customer), `/provider/o/[orgId]/*`, `/supplier/o/[orgId]/*`, `/worker/*` and `/admin/*`.

### 1.8 Shared types and UI [V]

- **Divisions:** the service division is a closed union duplicated in four places:
  - SQL check (`0800:31`);
  - `apps/web/lib/config/service-catalog.ts:25`;
  - `packages/validation/src/marketplace/provider.ts:5`;
  - `packages/validation/src/admin/admin.ts:15`.

  Admin category form options are at `apps/web/components/admin/admin-forms.tsx:216`.

- **Statuses:** booking, quotation and work-order status unions and transition tables are mirrored in `modules/bookings/domain/lifecycle.ts`.

### 1.9 CI and tests [V]

- **Workflow:** `.github/workflows/ci.yml`. Triggers: push to `main`, pull request, nightly cron `0 18 * * *` (UTC), and manual dispatch.
- **Jobs:**
  1. `static`: format, lint, typecheck, unit tests in UTC and in `TZ=Asia/Manila`.
  2. `build`: build with placeholder env.
  3. `database`:
     - `db lint`;
     - pgTAP;
     - integration and security tests;
     - bundle secret scan;
     - smoke E2E on PRs, full E2E otherwise;
     - mobile performance budgets.
- **Run history:**
  - The latest runs are **green**: nightly 2026-12-16 to 12-24, latest `51678022977`.
  - **[D]** The status doc said "passed every day 12-20 to 12-24", which is true but incomplete. Of 70 runs, **3 scheduled runs failed in E2E**: 2026-10-26, 11-03 and 12-15.
  - On 12-15 the failure was `tests/e2e/auth.spec.ts:104` (household context switch, failed on retry). That points to a **flaky test**, with `retries: 1` (`playwright.config.ts:23`).
- **"Full E2E":** 64 tests × 5 viewport projects. The latest run had 181 passed and **139 skipped by design**, through per-viewport `test.skip(project !== …)` gates. There is no `.only`, `.fixme` or `--grep` in the full run.

| Suite               | Files    | Current               | Launch report claim    |
| ------------------- | -------- | --------------------- | ---------------------- |
| Unit and components | 20       | 191                   | 180 **[D]**            |
| pgTAP               | 5        | 42 (plans 4/16/8/8/6) | 36 **[D]**             |
| Integration         | 2        | 13                    | 13                     |
| Security            | 10       | ~147                  | 145 in 9 files **[D]** |
| E2E                 | 14 specs | 64 tests              | per spec               |
| Performance         | 1        | 2                     | —                      |

**Coverage gap relevant to the expansion:** pgTAP covers RLS, households and hardening only. **There is no pgTAP for bookings, work orders, quotations or shared-file access.** These are covered only by Vitest security tests (`tests/security/transactions.test.ts`, `operations.test.ts`).

### 1.10 Deployment [V]

- **Vercel project:** `bahayplus-staging` (linked locally, `.vercel/project.json`). Staging is at `https://bahayplus-staging.vercel.app`.
- **Health check:**
  - **Down at 14:37 UTC**: HTTP 503, auth and database down. The Supabase project `bahayplus-staging` (`ohisrixlrcovghhmwtju`) was `INACTIVE`, paused for inactivity.
  - **Up at 15:03 and 15:29 UTC** after it was restored: HTTP 200.
- **Deployed version:** `0208c1480c9e`. **[D]** This is not HEAD `0a64dd6`. HEAD only added SQL scripts, so the gap is probably harmless [A].
- **Crons:** `vercel.json:8-15` runs `/api/internal/jobs/deliver` at `0 16 * * *` (**daily**) and `daily-bills` at 16:20 UTC.
- **[D]** `docs/deployment/staging-and-production.md:8` and the route docstring (`apps/web/app/api/internal/jobs/deliver/route.ts:8`) still say "every minute".
- **Effect:** in-app reminders are created every minute (pg_cron), but **email delivery runs once a day**. That is unacceptable for time-sensitive pickup and delivery notices.
- **[NV]** Vercel plan tier, Firewall rules, Supabase plan and PITR.

### 1.11 Security findings: current status [V]

| ID   | Documented                     | Code evidence                                                                                                                                                                                            | Status                   |
| ---- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| S-01 | Mitigated in app; edge pending | `apps/web/lib/security/rate-limit.ts:9-17`; used only by the auth, invitation and MFA actions. **Booking, cancel, quote and upload actions are not rate-limited.** No Vercel Firewall config in the repo | Matches; edge layer [NV] |
| S-02 | Fixed                          | `1500_admin_mfa.sql:6-26`; `apps/web/lib/auth/context.ts:76-77`; tests `04_admin_mfa.test.sql`, `tests/security/admin-mfa.test.ts`                                                                       | Fixed                    |
| S-03 | Open                           | `apps/web/next.config.ts:19` `script-src 'self' 'unsafe-inline'`; Supabase auth cookies use library defaults (readable by JavaScript)                                                                    | Open                     |
| S-04 | Open                           | No orphan-upload cleanup job exists                                                                                                                                                                      | Open                     |
| S-05 | Open                           | `apps/web/lib/actions/households.ts:50-51` returns the invite URL; no email is sent                                                                                                                      | Open                     |
| S-06 | Accepted                       | Not re-inspected                                                                                                                                                                                         | [NV]                     |

**New findings from this audit (pre-existing, not caused by the expansion):**

> **Update 2026-12-26:** F-1 to F-4 are fixed by migration `20261226000200_phase0_evidence_assignments.sql`, with tests in `supabase/tests/06_evidence_assignments.test.sql` and `tests/security/operations.test.ts`. The descriptions below record the state at the time of the audit.

- **F-1: evidence files can be deleted after completion.**
  - `files_delete` (`0900:1332`) delegates to `can_access_shared_entity` (`0900:1290-1294`), which does not check work-order status.
  - Assignments stay `active` after completion (`1100:547-548`; only `cancelled` releases them, at `1100:581-583`).
  - So the assigned worker or a dispatcher can delete the "after" photo that justified completion.
- **F-2: workers keep the customer's address indefinitely after completion.** This happens for the same reason as F-1 (`booking_location` `0900:1164-1168`; `work_order_location` `1100:531-545`).
- **F-3: completed jobs keep blocking the worker's time window** through the overlap exclusion (`0900:971`). A job finished early still blocks the rest of its scheduled window.
- **F-4: `booking_events` relies on revoked grants only** (`0900:227`). It has no immutability trigger and is not in pgTAP's append-only assertion (`supabase/tests/03_security_hardening.test.sql:35-41`, which covers `audit_logs`, `payment_events` and `stock_movements`).
- **F-5: work-order status, assignment and evidence changes leave no event or audit trail.**

### 1.12 Launch blockers (re-verified)

| #   | Blocker (launch report §7)                                             | Current status                                                              |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 1   | Green CI including full Playwright                                     | **Met.** Green nightly with full E2E; 3 historical E2E failures (flakiness) |
| 2   | Vercel Firewall rate limits                                            | [NV] (not in repo)                                                          |
| 3   | Production Supabase + PITR, production SMTP, scheduled delivery worker | Open. There is no production project. Delivery runs daily                   |
| 4   | Legal: ToS, Privacy Notice, NPC registration, emergency disclaimer     | Open (no documents in the repo)                                             |
| 5   | Third-party pen test                                                   | Open                                                                        |

**The expansion adds new legal blockers** (waste-hauling permits, courier registration, carrier liability, processing of non-user recipient data). See docs 04, 05 and 10.

---

## 2. Documentation discrepancies

| #   | Document and claim                                                                         | Actual                                                                        | Evidence                                       |
| --- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ---------------------------------------------- |
| D1  | `launch-readiness-report.md:26,37`: "14 migrations"                                        | 15                                                                            | `ls supabase/migrations`                       |
| D2  | `launch-readiness-report.md` §2: 180 unit / 36 pgTAP / 145 security in 9 files             | 191 / 42 / ~147 in 10 files                                                   | CI run `51678022977`; `supabase/tests/*` plans |
| D3  | `launch-readiness-report.md:71,142,150`: CI never run; blocker #1 open                     | CI runs nightly and is green                                                  | `gh run list`                                  |
| D4  | `security/audit-2026-10.md:7`: "36 assertions"                                             | 42                                                                            | pgTAP plans                                    |
| D5  | `deployment/staging-and-production.md:8`: deliver cron "every minute"                      | Daily                                                                         | `apps/web/vercel.json:10`                      |
| D6  | `architecture/06-api-conventions.md:8-9,112`: `src/app/api`, `/api/v1/webhooks/{provider}` | `apps/web/app`, `/api/webhooks/payments/[provider]`; no `/api/v1`             | file tree                                      |
| D7  | `status-2026-12-25.md`: "28 dataless files"                                                | 23 dataless at audit time (the number varies)                                 | `ls -lO`                                       |
| D8  | `status-2026-12-25.md`: delivery worker "needs pg_cron + pg_net"                           | pg_cron is already used (5 jobs). Only pg_net, or a Pro plan cron, is missing | migrations `cron.schedule` grep                |
| D9  | `status-2026-12-25.md`: "nightly green 12-20 → 12-24"                                      | Correct, but 3 earlier scheduled E2E failures show flakiness                  | `gh run list -L 70`                            |
| D10 | `status-2026-12-25.md`: checklist assumes the launch report is stale "only on CI"          | Also stale on D1 and D2                                                       | above                                          |
| D11 | Staging version                                                                            | `0208c1480c9e`, not HEAD `0a64dd6`                                            | `/api/health`                                  |

None of these were silently corrected. They are recorded here for the product owner to decide whether to update the docs.

---

## 3. Existing service lifecycle (Task 2)

```
discover ─► provider page ─► (A) Book Now ──────────────► booking[requested|confirmed]
                         └─► (B) quote request ─► quotation v1..n (draft→sent) ─► decide(accepted) ─► booking[requested]
booking[requested] ─provider confirm─► [confirmed] ─► work_order[scheduled] ─assign─► [assigned] ─► [en_route] ─► [in_progress] ─► [completed]
                                                                                   (booking follows: in_progress / completed)
booking[completed] ─customer─► confirmed | disputed ─► dispute (admin) ;  review (1 per booking)
```

| Aspect                    | Mechanism                                                                                                                                                                                                                                                                                                               | Evidence                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Discovery                 | Categories in 4 divisions (24 seeded); provider services with pricing models; service areas matched by normalized locality; listing requires a published profile, an active org and a current approved verification                                                                                                     | `0800:29-65`, `:148-202`, `:287-310`                             |
| Urgent discovery          | Opt-in providers × urgent-eligible categories; contact info only; no dispatch                                                                                                                                                                                                                                           | `1000:1066-1108`                                                 |
| Quote                     | `create_service_request` (idempotent) → `create_quotation_draft` (copies the previous version's lines) → `send_quotation` (supersedes earlier versions) → `decide_quotation` (rejects if expired; accept creates the booking at the frozen total). Lines are editable only in draft; one accepted quotation per request | `0900:461-630`, `:98`, `:118-171`                                |
| Booking states            | `requested → confirmed / declined` (provider); `confirmed → in_progress` (provider); `confirmed / in_progress → completed` (provider); `requested / confirmed → cancelled` (either side, reason required). Row lock; capacity check on confirm and on Book Now                                                          | `0900:338-390`, `:241-262`                                       |
| Book Now                  | Instant confirm when the service and provider allow it and capacity permits; at least 1 hour lead time; duration from the service (default 120 min); idempotency key                                                                                                                                                    | `0900:265-319`                                                   |
| Provider capability       | `provider_services` (category, pricing model `fixed / starting_at / hourly / per_unit / quote_only`, unit label, duration, book-now/quote flags); `concurrent_capacity` 1–50                                                                                                                                            | `0800:148-166`; `0900:43`                                        |
| Worker assignment         | Org member with `work_orders.perform`; one active assignment per work order; no overlapping active assignments per worker (GiST exclusion); reassignment keeps history                                                                                                                                                  | `0900:959-975`, `:1056-1086`                                     |
| Work order                | Created from confirmed or in-progress bookings, or open projects; checklist; status machine; completion needs the checklist done **and** notes or an after/evidence photo; the booking follows                                                                                                                          | `0900:936-1053`; `1100:549-591`                                  |
| Pricing                   | Booking holds `agreed_amount_centavos` (PHP only) from the service price or the accepted quotation total; projects use change orders. **No money moves**: the payments sandbox only                                                                                                                                     | `0900:187`; `1200:71-103`                                        |
| Scheduling and recurrence | One-off `scheduled_start` and `scheduled_end`; reschedule keeps the duration and cascades to work orders. **No recurring bookings.** Recurrence exists only for bills (monthly, idempotent)                                                                                                                             | `0900:392-429`; `0700:382-433`                                   |
| Attachments and evidence  | `public.files` (polymorphic: `service_request`, `project` and `work_order` among others) in the private `household-files` bucket; path-bound storage policies; magic-byte check on registration; signed URLs for 600 s                                                                                                  | `0900:1262-1379`; `modules/files/application/files.ts:16,68-131` |
| Notifications             | Trigger on `booking_events` → household or org notification (requested, confirmed, declined, completed, cancelled, rescheduled, disputed); quotation sent; request created; reminder 24 h before confirmed bookings. **No work-order progress notifications**                                                           | `1000:707-733`, `:845-928`                                       |
| Audit                     | `booking_events` (timeline); `audit_logs` for change orders, disputes, admin, payments, verification. No trail for work-order or evidence changes (F-5)                                                                                                                                                                 | `0900:213-238`; `0200:7-70`                                      |
| Cancellation and disputes | Cancel with a reason and cascade to work orders; there is no fee, window or abuse limit. Customer disputes after completion → automatic dispute → admin resolve or dismiss, notifying both sides; admins can read disputed bookings and timelines                                                                       | `0900:362-387`; `1100:679-748`, `:1042-1047`                     |
| Review                    | `submit_review`: household member, completed booking, one per booking; rating aggregated on the profile                                                                                                                                                                                                                 | `0800:331-360`, `:692`                                           |
| Address privacy           | Provider gets the address only from `confirmed` onward (`bookings.view` or the assigned worker), through `booking_location()`; workers through `work_order_location()`                                                                                                                                                  | `0900:1154-1169`; `1100:531-545`                                 |

### Can the architecture support location-to-location and recurring services?

- **Location-to-location: not as-is.**
  - The booking has exactly one `property_id`, owned by the household (`0900:180`, `:199`). Both location functions return only that property.
  - There is no model for a stop, an ad-hoc address or a non-user contact.
  - **The extension is feasible without restructuring** (doc 03, Option C), because:
    - booking and work-order ownership, status machines, evidence, events and notifications are all keyed by `booking_id`;
    - stops can hang off a booking without changing its semantics.
- **Recurring collection: not as-is.**
  - Bookings have no recurrence.
  - The bill generator (`0700:382-433`) is a proven pattern, idempotent and catch-up bounded, that can be reused for a booking generator.
  - **Route-style collection conflicts with the worker-overlap and capacity model** (F-3; capacity at most 50). It should be deferred.
