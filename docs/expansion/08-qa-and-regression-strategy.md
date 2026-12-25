# 08 · QA and Regression Strategy

**Principle:** every new rule is enforced in SQL and tested at the lowest layer that can prove it.

| Layer           | What it proves                                | Tooling                 |
| --------------- | --------------------------------------------- | ----------------------- |
| pgTAP           | Structure and grants                          | pgTAP                   |
| Vitest security | Behavior across tenants                       | Vitest                  |
| Vitest unit     | Pure transition tables mirrored in TypeScript | Vitest                  |
| Playwright      | User journeys                                 | Playwright, 5 viewports |

All of this reuses the existing harness [V]:

- `tests/support/supabase.ts:33-57` (`createTestUser`, `cleanupTestUsers`);
- `tests/support/marketplace.ts:5-60` (`createListedProvider`, `futureSlot`);
- the `tests/e2e/support/auth.ts` seeded demo accounts;
- CI jobs in `.github/workflows/ci.yml`.

## 1. Fixtures to add

- **`createListedProvider` extension:**
  - an option for category slug (a waste or logistics category);
  - verification items (adds `lgu_hauler_permit` and similar);
  - waste capabilities;
  - a disposal facility.
- **`createFulfillmentBooking(kind, stops)`:** creates a confirmed booking, a work order and an assigned worker.
- **Second-org and second-household helpers:** already exist in `tests/security/tenancy.test.ts` patterns. Reuse them.
- **Seed (`supabase/seed.sql`):** one demo hauler and one demo courier provider, with labelled sample data only. Staging uses `scripts/staging/sample-providers.sql`, which is extended the same way.

## 2. pgTAP (new file `supabase/tests/05_fulfillment.test.sql`)

| ID    | Assertion                                                                                                                                                                                                                                                         |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PG-01 | Every new table has RLS and a policy. This is covered by `00`, but list the tables explicitly here too                                                                                                                                                            |
| PG-02 | `fulfillment_stops` and `delivery_codes` have **no** `select`, `insert`, `update` or `delete` grant to `authenticated` or `anon`. No read function returns `code_hmac`                                                                                            |
| PG-03 | No write grants on any new table for `authenticated`. New definer functions pin `search_path` and are not executable by `anon`                                                                                                                                    |
| PG-04 | `fulfillment_events` and `booking_events` have `%immutable%` triggers. Extend the `03_security_hardening` list (closes F-4)                                                                                                                                       |
| PG-05 | Widened checks accept the new values **and still accept every old value**: division, file entity type, verification item type                                                                                                                                     |
| PG-06 | The exclusion constraint on `work_order_assignments` exists and is `where (active and ended_at is null)`                                                                                                                                                          |
| PG-07 | Money columns are PHP-only; `declared_value_centavos` ≥ 0                                                                                                                                                                                                         |
| PG-08 | **The service tables now get pgTAP coverage too:** bookings, work_orders, quotations write-revocation. This closes the gap noted in doc 01, §1.9                                                                                                                  |
| PG-09 | `request_fulfillment_drafts`: the payload size check and the check that the payload is empty outside `draft` exist; there are no write grants. `platform_settings` still contains the three original keys plus the seven `feature.*` keys, all `false` by default |

## 3. Security suite (new file `tests/security/fulfillment.test.ts`, plus extensions)

| ID     | Scenario                                                                                                                                                                                                                                                                                                                                                  | Expected                                                                   |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| SEC-01 | Household B reads A's fulfillment, details, stops (through the function) and events                                                                                                                                                                                                                                                                       | 0 rows / `not_found`                                                       |
| SEC-02 | Provider Y reads X's fulfillment data; Y's worker records an event on X's stop                                                                                                                                                                                                                                                                            | 0 rows / `not_found`                                                       |
| SEC-03 | Provider X reads stops of a **requested** booking or quote draft                                                                                                                                                                                                                                                                                          | Locality only; no street address or contact                                |
| SEC-04 | The assigned worker reads the recipient phone before and after completion                                                                                                                                                                                                                                                                                 | Visible, then hidden                                                       |
| SEC-05 | A client attempts a direct `update` or `insert` on new tables; illegal event sequences such as `delivered` before `picked_up`                                                                                                                                                                                                                             | Permission denied / `invalid_transition`                                   |
| SEC-06 | An unassigned worker of the same org; a previously assigned (reassigned) worker                                                                                                                                                                                                                                                                           | `not_found`                                                                |
| SEC-07 | The worker deletes an evidence file after completion; the dispatcher deletes a file referenced by an event                                                                                                                                                                                                                                                | Denied. Deleting before completion is still allowed for unreferenced files |
| SEC-08 | `delivered` without a code or signature; with a wrong code                                                                                                                                                                                                                                                                                                | `evidence_required` / `invalid_code`                                       |
| SEC-09 | 6 wrong codes                                                                                                                                                                                                                                                                                                                                             | Locked after 5; each attempt recorded                                      |
| SEC-10 | The same idempotency key twice, including concurrently with `Promise.all`, as the existing double-booking tests do                                                                                                                                                                                                                                        | One booking                                                                |
| SEC-11 | Concurrent events on one stop; a replayed event key                                                                                                                                                                                                                                                                                                       | Serialized; the replay is a no-op                                          |
| SEC-12 | A provider without `lgu_hauler_permit` lists a waste service; an expired verification                                                                                                                                                                                                                                                                     | Not listed / `not_found` on booking                                        |
| SEC-13 | Rapid booking and cancel loop                                                                                                                                                                                                                                                                                                                             | Rate-limited after N                                                       |
| SEC-14 | The provider changes a sent or accepted quotation for a waste job                                                                                                                                                                                                                                                                                         | `quotation_locked` (existing)                                              |
| SEC-15 | A signed URL for evidence is requested by another household or a worker on another job                                                                                                                                                                                                                                                                    | Denied                                                                     |
| SEC-16 | Platform support reads stops of an undisputed booking, then of a disputed one                                                                                                                                                                                                                                                                             | Denied; allowed and audited                                                |
| SEC-17 | The work order completes with an open stop; completes with all stops terminal and the evidence present                                                                                                                                                                                                                                                    | `stops_incomplete`; succeeds                                               |
| SEC-18 | Waste debris job completes without disposal evidence                                                                                                                                                                                                                                                                                                      | `evidence_required`                                                        |
| SEC-19 | Feature states: each role calls `set_feature_state` for each transition → allowed only per doc 12, §3.2; no aal2 → `forbidden`; missing or short reason → `invalid_input`; `admin_update_setting` on `feature.*` → `use_feature_controls`; each change in `audit_logs`; every gated RPC called **directly** in each state matches the doc 12, §2.3 matrix |
| SEC-20 | In-flight work: under `paused`, existing quotations are accepted and bookings progress; under `emergency_stop`, acceptance, confirmation and starting are refused while cancellation, disputes, history and recovery of started jobs work; a concurrent stop and acceptance never both succeed                                                            |
| SEC-21 | Delivery code: provider staff, dispatcher, worker and platform admin cannot read `delivery_codes` or obtain a code through any RPC or notification; 5 wrong codes lock it; "Generate new code" revokes the old code and **keeps** its failed attempts and lockout; reissue limits enforced; a consumed, expired or other-stop code is rejected            |
| SEC-22 | Draft bypass: an RPC called directly with an oversized payload, unknown keys, an unsupported `schema_version` or an invalid field → rejected; acceptance with an invalid or expired draft rolls back (no booking, quotation still `sent`)                                                                                                                 |
| SEC-23 | (Phase 3b) Recipient link: invalid, expired, revoked or rotated token → uniform 404; a GET does nothing; the response has only the allowed fields; second-factor lockout; rate limits; the service-role functions are not executable by `authenticated` or `anon`; `no-store`, `noindex`, `no-referrer` headers                                           |
| SEC-24 | Exceptions: a worker cannot approve their own request; a dispatcher of another org cannot approve; an unassigned worker cannot request; evidence and reason required; one open exception per stop                                                                                                                                                         |
| SEC-25 | Exceptions: approval sets `verification_method = 'exception_approved'`, notifies the household, allows a dispute within 14 days; exception rows can't be changed outside definer functions; events are append-only                                                                                                                                        |
| SEC-26 | `DELIVERY_CODE_KEY` missing or short → code issue and verification refuse (`delivery_code_unavailable`) and parcel creation is unavailable; a code from another key version outside the rotation window fails                                                                                                                                             |
| SEC-27 | (Phase 3b) Scanner simulation: an automated GET of the recipient URL consumes nothing and issues no code                                                                                                                                                                                                                                                  |
| SEC-28 | (Phase 3b) Recipient link: fragment stripped from history after load; nonce CSP with no `'unsafe-inline'` on `/r`; household revocation and "take back code" work; expiry returns a uniform 404                                                                                                                                                           |
| SEC-29 | Legacy `request_booking` and `create_service_request` called directly for a waste or logistics category → `use_fulfillment_flow`; no booking without a fulfillment row can commit; a foreign-org service in a request → refused (F-6)                                                                                                                     |
| SEC-30 | Direct `provider_services` insert, activation or category change into a fulfillment category in each feature state; category change with existing bookings → refused                                                                                                                                                                                      |
| SEC-31 | Feature states with `disabled`: the four-state action matrix (doc 13, §2.3) and transition matrix (§2.5) per role; support can read states but not reasons; first release is super admin only                                                                                                                                                             |

**Regression additions to existing files:**

- **`transactions.test.ts`:**
  - `decide_quotation` without a draft produces the identical booking row;
  - `request_booking` is unchanged.
- **`operations.test.ts`:**
  - non-fulfillment work-order completion is unchanged;
  - the worker can be assigned to a job overlapping a **completed** one (F-3);
  - the worker keeps the job in history but loses the address after completion (F-2; **behavior change, needs PO sign-off, ADR-05**).
- **`registry.test.ts`:** file delete rules for registry entities are unchanged.

## 4. Integration

| ID     | Scenario                                                                                                                                                                                 |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INT-01 | `request_fulfillment_booking` transactionality: a failure in stop validation leaves no booking or fulfillment rows behind                                                                |
| INT-02 | Phase 2 generator: running twice for the same horizon creates no duplicates; a paused schedule creates nothing; a full provider leads to `requested`                                     |
| INT-03 | A fulfillment event creates one notification per recipient with a dedupe key; a retry after an adapter failure is recorded in delivery attempts                                          |
| INT-04 | Orphan-upload cleanup removes only unregistered objects older than the threshold                                                                                                         |
| INT-05 | The PII redaction job nulls contacts and street addresses on closed bookings older than N days; localities are kept; open bookings are untouched                                         |
| INT-06 | The draft expiry job expires and clears only drafts past `expires_at`; a draft with a sent, still-valid quotation is not expired; the payload is cleared on finalize, cancel and decline |

## 5. Unit (Vitest)

- **UNIT-01:** `modules/fulfillment/domain/transitions.ts`. The stop and event transition table mirrors SQL, following the pattern of `modules/bookings/domain/lifecycle.ts`. A table-driven test covers every (role, status, kind).
- **UNIT-02:** evidence requirements per kind.
- **UNIT-03:** zone-band pricing helper (barangay, city, adjacent, province).
- **UNIT-04:** Zod contracts in `packages/validation/src/fulfillment/*`:
  - Philippine address bounds and postal code;
  - phone regex;
  - declared-value cap;
  - bulky dimensions required.
- **UNIT-05:** the recurrence rule produces the expected dates in `TZ=Asia/Manila` and UTC. CI already runs unit tests in both time zones [V].
- **UNIT-06 (expanded, doc 12, §8.2):** shared-fixture parity runner (Zod partial, Zod strict, SQL); SQL must be at least as strict; drift guard on enums and limits. Original text: **UNIT-06:** draft parity — the same fixture set (valid, missing field, wrong type, unknown key, wrong version, oversized) gives the same accept or reject result from Zod (partial and strict) and from the SQL finalizer, run against local Supabase
- **UNIT-07:** delivery code helper — 6 digits, zero-padded, from `crypto.randomInt`; HMAC message format includes the stop and issue IDs; log redaction (the code never appears in a logged error)

## 6. Playwright E2E (new specs, tagged `@fulfillment`)

| ID     | Journey                                                                                                                                                                        | Viewports                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| E2E-01 | Household books a waste pickup (Book Now) → provider confirms → dispatcher assigns → worker en route → collected (photo) → completes → household confirms → review             | mobile + desktop                     |
| E2E-02 | Bulky waste quote flow: request with photos → provider quotation → accept → debris job requires disposal ticket                                                                | desktop                              |
| E2E-03 | Restricted-item attestation is required; the worker refuses an item with a photo                                                                                               | mobile                               |
| E2E-04 | Parcel door-to-door: two stops → pickup proof → delivery with code → completion                                                                                                | mobile (worker), desktop (household) |
| E2E-05 | Failed attempt ×2 → return to sender → completion                                                                                                                              | mobile                               |
| E2E-06 | Branch drop-off: receipt photo plus tracking reference                                                                                                                         | mobile                               |
| E2E-07 | Poor network: the worker records an event with the network offline (Playwright `context.setOffline`) → sees retry → back online → one event recorded                           | mobile                               |
| E2E-08 | Accessibility: axe on the new request and worker screens; keyboard-only request form; target size. Reuse `tests/e2e/accessibility.spec.ts` and `keyboard-a11y.spec.ts` helpers | all                                  |

Use the existing per-viewport `test.skip(project !== …)` pattern to control run time. Add the `@smoke` tag to E2E-01 only.

## 7. Regression gates (must stay green, unchanged)

- **Existing suites:**
  - all 20 unit files;
  - 5 pgTAP files;
  - 12 integration and security files;
  - 14 E2E specs;
  - performance budgets.
- **Mobile budget:** cold landing ≤ the current budget (`tests/performance/mobile-budgets.spec.ts`). The new UI must be route-split, so the landing JavaScript does not grow.
- **CI jobs:** `npm run lint` with 0 warnings, typecheck, `db lint` after replaying all migrations from scratch, and the bundle secret scan.
- **Flakiness (pre-existing):** `tests/e2e/auth.spec.ts:104` failed on 2026-12-15 even after retry. [R] Stabilize it in Phase 0, so that new red builds are attributable.

## 8. Manual QA (not automatable)

- **Device test:** a real Android mid-range device on mobile data, covering camera capture, HEIC upload and the signature pad.
- **Screen readers:** TalkBack and VoiceOver pass on the new flows. The launch report already lists the screen-reader pass as pending.
- **Copy review:** restricted-items and liability text, after legal review.
- **Field pilot:** 1 hauler and 1 courier provider, with a handful of households, on staging.

## Concurrency tests (independent review)

CONC-01 to CONC-10 are defined in doc 13, §8.2, and the regression coverage for every modified legacy function in doc 13, §8.1. They run in the integration suite against local Supabase with two connections and an explicit barrier.
