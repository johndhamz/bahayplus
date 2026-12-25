# 07 · Security and Threat Model

**Scope:** the waste and parcel expansion on top of the existing controls. This is an internal assessment, not a penetration test.

**Existing control baseline [V]** (doc 01, §1.6 and §1.11):

- RLS on every public table (pgTAP `00_rls_coverage`).
- Definer functions with `search_path = ''`.
- No anon policies, and anon cannot execute any public definer function.
- Direct table writes revoked.
- Private buckets with path-bound policies.
- Magic-byte checks.
- Signed URLs valid for 600 s.
- Append-only audit, payment and stock histories.
- TOTP required for admins.
- Rate limits on auth and invitation actions only.

## 1. Assets and actors

- **Assets:**
  - household addresses;
  - **non-user recipient name, phone and address** (new);
  - parcel contents and declared value;
  - waste photos (which can show home interiors);
  - custody and disposal evidence;
  - the delivery code;
  - provider verification documents.
- **Actors:**
  - household members (owner…guest);
  - provider staff (owner, manager, staff);
  - workers;
  - platform staff (support, operations, super admin);
  - an unauthenticated attacker;
  - a malicious provider;
  - a malicious or compromised worker;
  - a malicious customer.

## 2. Threats

Each threat is rated by likelihood × impact. **Existing** = a control already in place [V]. **Proposed** = a control to add [R].

| ID   | Threat                                                                                                                      | Rating | Existing control                                                                                                                                                      | Proposed control                                                                                                                                                                                        | Test (doc 08)          |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| T-01 | **Cross-household exposure:** household A reads B's fulfillment, stops or events                                            | H×H    | `has_household_permission` policies (`0300:123`); `files` path binding (`0900:1361-1379`)                                                                             | Same helpers on all new tables; stops reachable only through `booking_stops()`                                                                                                                          | SEC-01, PG-01          |
| T-02 | **Cross-provider exposure:** provider X reads provider Y's jobs or stops                                                    | H×H    | `has_organization_permission` (`0400:90`)                                                                                                                             | Same                                                                                                                                                                                                    | SEC-02, PG-01          |
| T-03 | **Pre-confirmation address harvesting:** a provider collects addresses or recipient phones from quote requests and declines | M×H    | `booking_location` reveals only from `confirmed` (`0900:1154-1169`)                                                                                                   | Before confirm, `booking_stops()` and draft reads return locality only. Rate-limit and track decline-after-view counts                                                                                  | SEC-03                 |
| T-04 | **Recipient PII over-retention:** a worker or provider staff keeps the recipient phone after the job                        | M×M    | none (F-2: assignment stays active, `1100:547-548`)                                                                                                                   | Hide contacts from the worker after completion. Redaction job (PO-8). Audited platform reads                                                                                                            | SEC-04, PG-02          |
| T-05 | **Unauthorized status transition:** a client calls an update directly or skips states                                       | M×H    | Writes revoked (`0900:1249-1251`); CASE transition tables in definer functions with row locks (`0900:338-390`; `1100:549-591`)                                        | `record_fulfillment_event` closed transition table; no grants on new tables; pgTAP asserts no write grants                                                                                              | SEC-05, PG-03, UNIT-01 |
| T-06 | **Wrong actor:** a worker from another org, or an unassigned worker of the same org, records custody                        | M×H    | `is_assigned_worker` (`0900:991-999`)                                                                                                                                 | Require the active assignment **and** an open work order **and** `ended_at is null`                                                                                                                     | SEC-06                 |
| T-07 | **Evidence tampering:** the after photo or delivery proof is deleted or replaced after completion                           | M×H    | **Gap F-1:** `files_delete` is allowed for the dispatcher or worker regardless of status (`0900:1332`, `:1290-1294`); `files` rows are not updatable (`0600:376-377`) | Deny delete once the work order is closed or the file is referenced by an event. Record SHA-256 at registration. Events reference file IDs immutably                                                    | SEC-07, PG-04          |
| T-08 | **Fake delivery:** a worker marks delivered without delivering                                                              | M×H    | Completion evidence gate (notes **or** photo) (`1100:574-577`)                                                                                                        | Delivery code required (doc 11, §2). Dispatcher-authorized exception only (PO-13), followed by household confirmation. Customer confirm/dispute flow (`0900:431-456`). Exception analytics per provider | SEC-08, UNIT-02        |
| T-09 | **Delivery-code brute force or leak**                                                                                       | L×M    | —                                                                                                                                                                     | 6 digits from a CSPRNG; **keyed** HMAC with the key outside the database; bound to stop + issue; single use; expiry; 5 attempts then lock; no grants; in-app only, never emailed or logged              | SEC-09, SEC-21         |
| T-10 | **Duplicate bookings:** double submit or retries                                                                            | M×L    | Idempotency key unique index (`0900:205`); early return (`0900:285-288`)                                                                                              | Same key pattern on `request_fulfillment_booking` and events; soft duplicate warning (B11)                                                                                                              | SEC-10, INT-01         |
| T-11 | **Concurrent custody events:** two devices record conflicting events                                                        | L×M    | Row-lock pattern                                                                                                                                                      | `for update` on the stop; unique `(stop_id, idempotency_key)`                                                                                                                                           | SEC-11                 |
| T-12 | **Provider impersonation:** an unverified business lists waste or courier services                                          | M×H    | `is_listed_provider` requires a current approved verification (`0800:299-310`); admin review queue                                                                    | Category-specific required items (`lgu_hauler_permit`, `vehicle_registration`); expiry already enforced (`0800:672` cron)                                                                               | SEC-12                 |
| T-13 | **Worker impersonation at the door:** someone claims to be the rider                                                        | M×M    | Worker accounts are required (decision Q12)                                                                                                                           | Household and recipient see the worker's first name and the provider name; the delivery code is spoken by the recipient, not by the rider                                                               | E2E-05                 |
| T-14 | **Cancellation abuse:** a customer books and cancels repeatedly, or a provider accepts then cancels                         | M×M    | Reason required (`0900:367-369`); no limit                                                                                                                            | Rate-limit booking creation and cancellation per household and org (extend `rate-limit.ts:9-17`); admin counts                                                                                          | SEC-13                 |
| T-15 | **Price manipulation:** the provider changes the price after acceptance                                                     | L×H    | Quotations frozen after send or decision (`0900:152-171`); booking amount set once                                                                                    | No mid-job price path; an extra charge only through a new quotation version                                                                                                                             | SEC-14                 |
| T-16 | **Restricted items or hazardous waste**                                                                                     | M×H    | —                                                                                                                                                                     | Attestation (time and user), refusal events with a photo, provider decline reason, exclusion copy. [L] legal review                                                                                     | E2E-03                 |
| T-17 | **Notification failures:** time-critical notices arrive late or not at all                                                  | H×M    | Retries, backoff and failure log (`1000:383-460`); **email delivery is daily** (`apps/web/vercel.json:10`)                                                            | A per-minute delivery trigger (PO-10) is required before launch. In-app is primary. Never rely on a notification for custody correctness                                                                | INT-03                 |
| T-18 | **Offline replay or backdating:** a queued event is replayed or its timestamp forged                                        | L×M    | —                                                                                                                                                                     | Server `created_at` is authoritative; `client_recorded_at` is informational; idempotency key                                                                                                            | SEC-11                 |
| T-19 | **Signed URL leakage:** an evidence photo link is shared onward                                                             | L×M    | 600 s expiry; issued under the caller's RLS (`modules/files/application/files.ts:16,116-131`)                                                                         | Keep it. Do not add public tracking pages (doc 05, §4)                                                                                                                                                  | SEC-15                 |
| T-20 | **Platform staff overreach:** support browses recipient PII                                                                 | L×H    | Platform reads only for disputed bookings (`1100:1042-1047`)                                                                                                          | Same rule for stops and events; every read is audited through `write_audit`                                                                                                                             | SEC-16                 |
| T-21 | **Orphaned uploads** increase with photo-heavy flows (S-04)                                                                 | M×L    | none                                                                                                                                                                  | Cleanup job for unregistered objects older than 24 h                                                                                                                                                    | INT-04                 |
| T-22 | **XSS through user-supplied stop notes or descriptions** (S-03 context)                                                     | L×H    | React escaping; no `dangerouslySetInnerHTML` (verified by grep); CSP with `'unsafe-inline'` (`next.config.ts:19`)                                                     | Keep the text-only rendering; move to a nonce CSP (S-03) before launch                                                                                                                                  | existing a11y and E2E  |

## 2a. Threats added by the 2026-12-26 decisions (designs in doc 11)

| ID   | Threat                                                                                           | Rating | Control                                                                                                                                                                 | Test              |
| ---- | ------------------------------------------------------------------------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| T-23 | **Draft validation bypass:** an RPC called directly with a payload that fails Zod                | M×H    | The SQL finalizer is authoritative and typed constraints apply; `draft_invalid` rolls back the transaction; size limit and allowed keys are checked in SQL; parity test | SEC-22, UNIT-06   |
| T-24 | **Draft PII lingering:** a finalized or expired draft still holds addresses or contacts          | M×M    | A check constraint forces an empty payload outside `draft`; daily expiry job                                                                                            | PG-09, INT-06     |
| T-25 | **Code lockout (denial of service):** a worker deliberately submits wrong codes                  | M×L    | The household can reissue; lock events are visible; flagged per worker                                                                                                  | SEC-21            |
| T-26 | **Delivery-key compromise:** `DELIVERY_CODE_KEY` leaks                                           | L×H    | Server-only environment variable; bundle secret scan; `key_version` rotation that invalidates outstanding codes                                                         | exposure test     |
| T-27 | **Flag tampering:** an unauthorized user enables a feature                                       | L×H    | Only `admin_update_setting` writes (`platform.settings.manage`, aal2 MFA, audited, [V] `1100:765-790`); SQL enforcement independent of the client                       | SEC-19            |
| T-28 | **Kill-switch gap:** the environment switch doesn't stop direct RPC calls and needs a redeploy   | M×M    | The database master flag is the instant authoritative switch; runbook uses both (C-9)                                                                                   | SEC-19            |
| T-29 | **Stranded jobs:** disabling a flag blocks completion of in-flight work                          | M×H    | Flags are checked only at creation entry points                                                                                                                         | SEC-20            |
| T-30 | **Recipient-link abuse** (only if ADR-14 is approved): token guessing, link forwarding, scraping | M×M    | 256-bit token stored hashed; bound to the stop; short expiry; minimal data; IP and token rate limits; no-store, no-referrer, noindex; edge firewall                     | SEC-23 (Phase 3b) |
| T-31 | **Local secrets uploaded with CLI deploys** (no `.vercelignore`)                                 | M×M    | Deploy from a clean worktree; add `.vercelignore` in Phase 0. [V] Impact contained: the sandbox is refused outside local/test (`apps/web/lib/payments/provider.ts:14`)  | ops check         |

## 3. Regression risks to existing features

| Risk                                                 | Cause                               | Mitigation                                                                                                                          |
| ---------------------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Quote acceptance breaks for ordinary requests        | `decide_quotation` replaced         | The no-draft path is unchanged. Existing `tests/security/transactions.test.ts` quotation tests, plus a new explicit regression test |
| Work orders for ordinary bookings refuse to complete | `update_work_order_status` replaced | Fulfillment checks run only `if exists (booking_fulfillments)`. The existing `operations.test.ts` evidence tests must still pass    |
| Worker history or job list disappears                | F-3 and F-2 fixes                   | Keep `active` semantics; add `ended_at`. Run the worker E2E (`tests/e2e/portals.spec.ts`)                                           |
| Shared-file access changes                           | `can_access_shared_entity` replaced | Only `manage` on closed work orders is newly denied. `registry.test.ts` and `operations.test.ts` file tests                         |
| Category search or listing changes                   | New division values                 | Only widen; new `is_listed_for_category` is used only by the new categories                                                         |
| pgTAP RLS coverage fails                             | A new table without a policy        | Every new table gets a policy, even when access is function-only                                                                    |
| CI time grows                                        | More E2E                            | Tag waste and parcel specs; reuse the per-viewport skip gates as the existing specs do                                              |

## 4. Pre-existing findings to fix within this work

These were found during discovery and are not caused by the expansion. See doc 01, §1.11.

- **F-1:** evidence delete after completion.
- **F-2:** worker address access after completion.
- **F-3:** a completed assignment still blocks the worker's window.
- **F-4:** `booking_events` has no immutability trigger.
- **F-5:** no work-order audit trail.

**F-1 through F-3 should ship in Phase 0, before any new feature**, because the new flows depend on them.
