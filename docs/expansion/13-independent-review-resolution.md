# 13 · Independent Review of PR #2: Resolutions, PO-17 to PO-25

**Status:** architecture and planning only. **No feature implementation.** This document goes to independent review and final product-owner approval.

**Supersedes:** where this document differs from doc 11 or doc 12, **this document wins**. The supersession points are listed in §11.

**Legend:**

- **[V]** verified in the repo at `528d38e`;
- **[A]** assumption;
- **[R]** recommendation;
- **[!]** open item.

Migration shorthand as in doc 11 (for example `0900` = `20261025000900_service_transactions.sql`).

---

## 1. Product-owner decisions recorded (2026-12-26)

| ID    | Decision                                                                                                                                                                  | Where designed |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| PO-17 | Fourth state **`disabled`**. All new features start `disabled`. First activation is super admin only. Unreleased is distinct from an incident stop                        | §2             |
| PO-18 | Quotations while `paused` are allowed **only for requests that existed before the pause**. No duplication bypass. `emergency_stop` blocks new quotations and acceptance   | §2.3, §2.6     |
| PO-19 | Recurring generation is suspended while `paused`. No backfill on resume; it resumes from the next eligible future occurrence. History is kept and households are notified | §2.7           |
| PO-20 | Quotation expiry = end of the validity date in Asia/Manila + 24 h, stored and compared as `timestamptz`. Draft retention never extends validity                           | §2.8           |
| PO-21 | All business-relevant fulfillment fields are material. Metadata, timestamps and no-op autosaves are not                                                                   | §2.9           |
| PO-22 | Support gets read-only feature state, **without** operational notes                                                                                                       | §3             |
| PO-23 | Solo providers can't approve their own exceptions. They need code verification or an authorized return. This is explained during onboarding                               | §4.4           |
| PO-24 | Household-shared passphrase is a **limited** Phase 3b option, conditionally approved. It is **not** independent identity verification. SMS OTP stays a future option      | §5             |
| PO-25 | Separate aliases: `bahayplus.vercel.app` for production and `bahayplus-staging.vercel.app` for staging. Verify dependencies first. **No live change in this task**        | §6.4           |

---

## 2. Feature states, revised for PO-17 to PO-21

### 2.1 States

| State            | Purpose                                                     | Who enters it                                                           | Data expectation                                                                                                             |
| ---------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `disabled`       | **Unreleased.** The feature hasn't launched, or was retired | Initial value; super admin (`platform.features.release`)                | No fulfillments should exist. If any do (after a rollback or a retirement), they are handled as under `emergency_stop`, §2.4 |
| `enabled`        | Normal operation                                            | Super admin only for the **first** activation; afterwards resume rights | —                                                                                                                            |
| `paused`         | Planned or operational hold on **new requests**             | Operations or super admin                                               | Existing quotations and commitments continue                                                                                 |
| `emergency_stop` | **Incident** hold on **new commitments**                    | Operations or super admin                                               | Only recovery, cancellation, disputes and history                                                                            |

**Effective state** = the most restrictive of `master`, `feature` and `env override`. The restrictiveness order is:

`disabled` ≥ `emergency_stop` > `paused` > `enabled`

`disabled` and `emergency_stop` permit **the same actions** (§2.3). They differ only in:

- **meaning:** reports, alerts and dashboards treat `emergency_stop` as an incident and `disabled` as unreleased;
- **who can leave them** (§2.5).

If both apply, the effective state is reported as `emergency_stop` whenever any layer is in `emergency_stop`, so an incident is never hidden behind "unreleased".

**[V] Why `disabled` can't simply abandon work:**

- a booking's status machine has no "abandoned" state ([V] `0900:338-390`, `transition_booking` actions);
- a parcel already picked up is physical custody.

So no restrictive state, including `disabled`, blocks recovery (A11, A13, A14), cancellation, disputes or history.

### 2.2 Storage

- **Value:** `platform_settings.value` for each `feature.*` key is a JSON object:

  ```
  {"state": "<state>", "since": "<timestamptz>", "released_at": "<timestamptz|null>"}
  ```

  - `since` is the time of the last transition. It is used by the PO-18 "existed before the pause" rule.
  - `released_at` is set on the first `disabled → enabled` and never cleared.
  - This replaces doc 12 §2.2's plain string.

- **Check constraint:** for `feature.*`, the value is an object with a `state` in the four values.
- **Operational notes (reasons):** stored only in `audit_logs` metadata.
  - `platform_settings` stays world-readable to authenticated users ([V] `1100:1041`), so a reason must **never** be written there.
  - Support reads states through `admin_feature_states()`, which returns state, since and released_at but **not** reasons (PO-22). Reasons need `platform.audit.view`, which support doesn't have ([V] `0100:165`: support has only `platform.access` and `platform.users.view`).

### 2.3 Action matrix (supersedes doc 12 §2.3)

**Legend:** ✅ allowed · ❌ refused · **R** recovery only (started work, §2.4).

| #   | Action                                                                                                                    | `enabled` | `paused`                                                | `emergency_stop` | `disabled` |
| --- | ------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------- | ---------------- | ---------- |
| A1  | New fulfillment request or draft, through **any** creation path (§2.6)                                                    | ✅        | ❌                                                      | ❌               | ❌         |
| A2  | Edit an existing draft (material edits invalidate sent quotations, §2.9)                                                  | ✅        | ✅                                                      | ❌               | ❌         |
| A3  | Provider creates or sends a quotation                                                                                     | ✅        | ✅ only if `request.created_at < state.since`           | ❌               | ❌         |
| A4  | Household accepts a quotation (still valid, §2.8; revision matches, §2.9)                                                 | ✅        | ✅                                                      | ❌               | ❌         |
| A5  | Reject or withdraw a quotation                                                                                            | ✅        | ✅                                                      | ✅               | ✅         |
| A6  | Provider confirms a `requested` booking                                                                                   | ✅        | ✅                                                      | ❌               | ❌         |
| A7  | Decline or cancel a booking (either side, with reason)                                                                    | ✅        | ✅                                                      | ✅               | ✅         |
| A8  | Reschedule                                                                                                                | ✅        | ✅                                                      | ❌               | ❌         |
| A9  | Create or assign a work order on a not-started booking                                                                    | ✅        | ✅                                                      | ❌               | ❌         |
| A10 | Start a not-started job                                                                                                   | ✅        | ✅                                                      | ❌               | ❌         |
| A11 | Progress a **started** job to a terminal outcome                                                                          | ✅        | ✅                                                      | R                | R          |
| A12 | Generate a delivery code for a not-started booking                                                                        | ✅        | ✅                                                      | ❌               | ❌         |
| A13 | Generate a code, verify a code, request or decide an exception on a **started** job                                       | ✅        | ✅                                                      | R                | R          |
| A14 | Return to sender                                                                                                          | ✅        | ✅                                                      | R                | R          |
| A15 | Confirm or dispute completion; disputes; reviews                                                                          | ✅        | ✅                                                      | ✅               | ✅         |
| A16 | Create or resume a recurring schedule                                                                                     | ✅        | ❌                                                      | ❌               | ❌         |
| A17 | Recurring generator creates occurrences                                                                                   | ✅        | ❌ (suspended, §2.7)                                    | ❌               | ❌         |
| A18 | Publish or activate a waste or parcel service; move a service into a waste or logistics category; appear in search (§2.6) | ✅        | ❌ (hidden; existing services editable except category) | ❌               | ❌         |
| A19 | Read history, timelines, evidence (existing RLS)                                                                          | ✅        | ✅                                                      | ✅               | ✅         |
| A20 | Redaction, expiry and notification jobs                                                                                   | ✅        | ✅                                                      | ✅               | ✅         |

### 2.4 Active fulfillments and in-flight transactions under a restrictive state

| Situation when the state becomes restrictive    | `paused`                           | `emergency_stop` / `disabled`                                                                                                                                                         |
| ----------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draft without a quotation                       | Editable                           | Frozen; it expires normally                                                                                                                                                           |
| Sent quotation                                  | Acceptable                         | Not acceptable. It stays `sent` until it expires or is withdrawn, then becomes acceptable again after resume if still valid                                                           |
| `requested` booking                             | Confirmable                        | Frozen. Either side can cancel. Admin bulk notice                                                                                                                                     |
| Confirmed, not started                          | Continues                          | Frozen; cancel or wait. Admin bulk notice to households and providers                                                                                                                 |
| Started (en route, in progress, custody event)  | Continues                          | **Recovery:** finish to a terminal outcome (delivered, returned, disposed and completed). Never left open                                                                             |
| Transaction running at the moment of the change | Either fully before or fully after | Same: `feature_state()` reads the setting rows `for share`; `set_feature_state` takes `for update` (doc 12 §2.2). A gated function reads the state **after** taking its own row locks |

### 2.5 Transition matrix (supersedes doc 12 §2.4)

| From → To                                           | Permission                                                                     | super admin          | operations | support |
| --------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------- | ---------- | ------- |
| `disabled → enabled` (release)                      | `platform.features.release`                                                    | ✅                   | ❌         | ❌      |
| `disabled → paused`                                 | `platform.features.release`                                                    | ✅                   | ❌         | ❌      |
| `enabled → paused`                                  | `platform.features.pause`                                                      | ✅                   | ✅         | ❌      |
| `enabled → emergency_stop`                          | `platform.features.emergency_stop`                                             | ✅                   | ✅         | ❌      |
| `paused → emergency_stop`                           | `platform.features.emergency_stop`                                             | ✅                   | ✅         | ❌      |
| `disabled → emergency_stop`                         | `platform.features.emergency_stop`                                             | ✅                   | ✅         | ❌      |
| `paused → enabled`                                  | `platform.features.resume`                                                     | ✅                   | ❌         | ❌      |
| `emergency_stop → paused`                           | `platform.features.resume`                                                     | ✅                   | ❌         | ❌      |
| `emergency_stop → enabled`                          | `platform.features.resume`, **and** `released_at` is set (otherwise `release`) | ✅                   | ❌         | ❌      |
| `enabled/paused/emergency_stop → disabled` (retire) | `platform.features.release`                                                    | ✅                   | ❌         | ❌      |
| same → same                                         | —                                                                              | `invalid_transition` | —          | —       |

**Every transition requires:**

- aal2 ([V] enforced by `platform_role_id()`, `1500:17`);
- a reason of 10 to 500 characters;
- the row lock;
- an `audit_logs` entry `platform.feature_state_changed` with key, from, to, reason, actor and `incident: bool`. `incident` is true for any transition into `emergency_stop`.

### 2.6 Every creation path: REV-01

**[V] Booking creation paths today.** There are only two `insert into public.bookings`:

- `request_booking` (Book Now and direct request), `0900:265-336`, insert at `0900:311`;
- `decide_quotation('accepted')`, `0900:583-…`, insert at `0900:621`.

Projects create no bookings.

**[V] Listing paths:**

- `provider_services` is written **directly** by provider staff through RLS (`0800:405-416`, policy `organization.update`);
- there are column grants that **include `category_id` and `is_active`** (`0800:455-456`).

**[!] Gap in doc 12 R-10.** Doc 12 limited gating to "bookings with a `booking_fulfillments` row". A waste or parcel service booked through the **legacy** `request_booking`, or quoted through `create_service_request` → `decide_quotation`, would create a booking **with no fulfillment row**. That booking would bypass every feature-state check and every fulfillment invariant.

**Correction: classify by category, not by the presence of a fulfillment row.**

1. **Authoritative classification:**
   - `private.fulfillment_kind(p_category uuid)` returns `waste`, `parcel` or null, from `service_categories.division` (`waste` → waste, `logistics` → parcel; the divisions are added by the doc 06 §1 widening).
   - Classification uses the **provider service's** category, never a client-supplied one.
2. **Legacy paths refuse fulfillment categories.**
   - `request_booking` raises `use_fulfillment_flow` when the service's kind is not null.
   - `create_service_request` raises it when the provider service's kind **or** the payload `category_id`'s kind is not null.
   - These are guarded `create or replace` changes. For non-fulfillment categories the behavior is identical.
3. **Only the new functions create fulfillment work:** `save_fulfillment_draft`, `request_fulfillment_booking`, and `decide_quotation` with a draft. Each checks:
   - kind matches;
   - feature state (A1 / A3 / A4);
   - fulfillment rows are created in the same transaction.
4. **Invariant trigger (defense in depth).**
   - A **deferred constraint trigger** on `bookings` insert raises if the service's category has a fulfillment kind and no `booking_fulfillments` row exists at commit.
   - pgTAP asserts that the legacy RPCs can't create such a booking.
5. **Category manipulation.** A `before insert or update` trigger on `provider_services`:
   - refuses changing `category_id` **between** fulfillment kinds (or between a fulfillment and a non-fulfillment category) once the service has any request or booking;
   - refuses insert, activate (`is_active` → true) or a category change **into** a fulfillment category unless the kind's `provider_listing` feature is `enabled` (A18);
   - is required because these columns are directly writable ([V] `0800:455`).
6. **Gating existing functions by kind (replaces R-10's row test).**
   - Gated: `transition_booking`, `reschedule_booking`, `create_work_order`, `assign_work_order`, `update_work_order_status`, `send_quotation`, `create_quotation_draft`, `decide_quotation`.
   - The check is on `private.fulfillment_kind(service category)` of the booking or request. The category is captured at creation, and changing it is refused by item 5.
   - Bookings in other categories take the existing code path unchanged.
7. **Pre-existing integrity gap.** [V] `create_service_request` doesn't check that `provider_service_id` belongs to `organization_id` or is active (`0900:461-494`). The category is then taken from that unchecked service. This is recorded as **F-6**:
   - fixed in Phase 1 with the creation-path guard;
   - impact is low (the household's own request);
   - needed because REV-01 classification relies on it.
8. **Concurrency.**
   - `request_fulfillment_booking` and the draft save read `feature_state()` `for share` after locking the provider (`private.lock_provider`, [V] `0900:301`).
   - A concurrent stop either precedes the creation (refused) or follows it. The created booking is then subject to §2.4.

**PO-18 "no duplication bypass":**

- A3 under `paused` is decided by `service_requests.created_at < state.since`, compared in SQL.
- New requests are refused under `paused` (A1), so a duplicate request created during the pause has `created_at ≥ since` and can't be quoted.
- `create_quotation_draft` and `send_quotation` on a pre-pause request are allowed. New quotation versions don't create requests.
- Material draft edits still require re-quotation (§2.9).
- [!] **A request created before the pause and edited during it** stays quotable. The edits are governed by §2.9, not by the pause.

### 2.7 Recurring generation (PO-19)

- **While `paused`, `emergency_stop` or `disabled`:** the generator skips the schedule and records `schedule_generation_skipped` (schedule id, occurrence date, state) in `fulfillment_events` / `audit_logs`.
- **On resume:**
  - the generator **does not backfill**;
  - the next run starts from the **first occurrence whose window starts after resume time + the provider's minimum lead time**;
  - skipped dates stay recorded as skipped.
- **Preserved:** already-generated bookings (they follow §2.4), schedule rows, and history.
- **Households are notified** (in-app plus email pointing to Bahay+):
  - once when generation is suspended for their schedule;
  - once on resume, with the next occurrence date.

### 2.8 Quotation expiry (PO-20)

- **[V] Today:** `quotations.valid_until` is a `date` (`0900:85`), and acceptance checks `valid_until < manila_today()` (`0900:607`).
- **Additive:** `quotations.expires_at timestamptz` is generated:

  ```
  ((valid_until + 1)::timestamp at time zone 'Asia/Manila') + interval '24 hours'
  ```

  That is the end of the validity date in Manila plus 24 h.

- **[!] Contradiction with existing behavior.** Today a quotation is refused from 00:00 Manila on the day after `valid_until`. PO-20 extends that by 24 h. Two options:
  - (a) apply the new `expires_at` only to **fulfillment** quotations, leaving the existing categories unchanged;
  - (b) change the check for all quotations, a behavior change for existing users.
  - **[R] (a)**, so that no existing behavior changes silently. **This needs PO confirmation (PO-26).**
- **Comparisons:** all `timestamptz`, using `now()`.
- **Draft expiry:** `max(last_saved + 30 days, max(expires_at of sent quotations))`.
  - Doc 12 §2.6 added another 24 h on top of the validity window. **That 24 h is now part of `expires_at` itself, and is not added twice.**
- **Draft retention never changes `expires_at` or `valid_until`.**

### 2.9 Material changes and revisions (PO-21)

- **Material fields:** every field of the service-specific payload schema (`waste.v1`, `parcel.v1`):
  - items, volumes, classes;
  - stops, addresses, contacts;
  - parcel description, size and value;
  - attestations;
  - access and timing notes.
- **Not material:** `schema_version`, `updated_at`, `last_saved_at`, client autosave counters, UI-only fields. UI-only fields are rejected by the strict schema in any case, so they never enter the payload.
- **Comparison:**
  1. The server canonicalizes the payload by sorting object keys recursively, normalizing whitespace in free text (trimming), and dropping null-valued optional keys.
  2. It computes `material_hash = sha256(canonical_json)` **in SQL** (`private.material_hash(payload)`), so Zod can't disagree.
- **Revision:**
  - `request_fulfillment_drafts.revision` increments **only if** `material_hash` changes.
  - A no-op autosave updates `last_saved_at` but not `revision`.
  - `quotations.draft_revision` and `quotations.draft_material_hash` are captured at send.
  - Acceptance requires the hash to match. A mismatch raises `requote_required`.
- **Schema upgrade:** a server-side migration of a draft from v1 to v2 that preserves meaning doesn't count as material. The hash is computed on the canonical v1 projection until re-quotation. [A] No v2 is planned for the MVP.

---

## 3. Feature permissions, revised for PO-17 and PO-22

| Permission                                                                       | super admin         | operations          | support    |
| -------------------------------------------------------------------------------- | ------------------- | ------------------- | ---------- |
| `platform.features.view` (state, since, released_at; **no reasons**)             | ✅                  | ✅                  | ✅ (PO-22) |
| `platform.features.pause`                                                        | ✅                  | ✅                  | ❌         |
| `platform.features.emergency_stop`                                               | ✅                  | ✅                  | ❌         |
| `platform.features.resume`                                                       | ✅                  | ❌                  | ❌         |
| `platform.features.release` (new: first activation, retire, `disabled → paused`) | ✅                  | ❌                  | ❌         |
| `platform.audit.view` (reasons), unchanged                                       | ✅ ([V] `0100:160`) | ✅ ([V] `0100:164`) | ❌         |
| `platform.settings.manage`, unchanged; can't change `feature.*`                  | ✅                  | ❌                  | ❌         |

- These five new permissions replace doc 12 §3.1's four.
- [V] The TypeScript mirror lists platform permissions in `modules/authorization/domain/roles.ts:80-90`. It must change in the same PR, or `tests/integration/authorization-reference-data.test.ts` fails, which is intended.

---

## 4. Delivery verification: atomic terminal outcomes (REV-02, PO-23)

### 4.1 Stop states (dropoff)

```
pending ─► en_route ─► arrived ─┬─► delivered (verification_method = code)                [terminal]
                                ├─► delivered (verification_method = exception_approved)  [terminal]
                                ├─► attempt_failed ─► (arrived again | return_started)
                                └─► return_started ─► returned_to_sender                   [terminal]
any non-terminal ─► cancelled (booking cancelled before custody, or no custody yet)          [terminal]
```

- **Terminal outcomes are mutually exclusive.** `fulfillment_stops.status` changes **only** through `private.advance_stop()`, which:
  - locks the stop row `for update`;
  - validates the transition against a fixed table;
  - refuses with `stop_already_terminal` if the stop is terminal.
- **The database enforces it:**
  - a check constraint ties `verification_method` to `status = 'delivered'`;
  - a trigger refuses any update of a terminal stop's `status`.

### 4.2 Operations and their effect on concurrent work

All of these run in a single transaction that first does `select … from fulfillment_stops where id = $1 for update`.

| Operation                  | Preconditions (checked after the lock)                                                                                    | Effect on conflicting pending operations                                                                                           | Idempotency                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Verify code**            | Stop `arrived`; active code (not consumed, revoked, locked or expired); assigned worker                                   | Consumes the code. Stop → `delivered/code`. **Any `requested` exception → `superseded`.** Outstanding codes for the stop → revoked | Client key `(stop, request_key)`; a repeat returns the first result      |
| **Approve exception**      | Exception `requested`; stop `arrived`; approver rules (§4.4)                                                              | Stop → `delivered/exception_approved`. **All active codes for the stop → revoked.** The exception locks the code path              | The decision is unique per exception; a repeat returns `already_decided` |
| **Generate new code**      | Stop not terminal; household; limits (doc 12 §4.6)                                                                        | Revokes previous active codes (history kept). **Doesn't touch an open exception.** A later successful verify supersedes it         | Rate-limited; each call issues a new code                                |
| **Start return to sender** | Stop `arrived` or `attempt_failed`; attempt policy (PO-7)                                                                 | Revokes active codes; **open exception → `superseded`**                                                                            | Key per stop                                                             |
| **Cancel booking**         | Existing `transition_booking('cancel')` rules; **refused once custody exists** (picked up); then return to sender applies | Non-terminal stops → `cancelled`; codes revoked; exceptions superseded                                                             | Existing idempotent cancel semantics                                     |

- **New exception status:** `superseded`, terminal, set by the system. It is added to the doc 12 §4.2 state machine.
- **Lock order** (prevents deadlocks): booking → work order → stop → codes → exception. Every function takes them in this order.

### 4.3 Exception state machine (supersedes doc 12 §4.2)

```
(none) ─request─► requested ─┬─approve─► approved ─┬─confirm─► household_confirmed
                             ├─reject──► rejected  ├─dispute─► household_disputed
                             ├─withdraw► withdrawn └─timeout─► unconfirmed (dispute still allowed ≤ 14 d)
                             ├─expire──► expired
                             └─(code verified / return started / booking cancelled) ─► superseded
```

- Unchanged: the request, approve and reject guards; at most one `requested` exception per stop; append-only events.
- **Settlement:** see §4.5 (REV-03).

### 4.4 Approver rule and solo providers (PO-23)

- **Who can approve:** an org member with `work_orders.manage`. The approver must be **≠ requester**, and **≠ any user with an active assignment on the work order**.
- **Solo providers:** if no eligible approver exists, the request still records, but it can't be approved. The worker UI says:

  > No dispatcher available: verify the code or start return to sender.

  The worker must then verify the code or start return to sender.

- **Onboarding:** the provider onboarding and verification checklist for logistics categories states this limitation explicitly. This is a copy requirement in Phase 3, acceptance criterion P-AC-12.

### 4.5 Settlement eligibility (REV-03)

- **Revised.** Doc 12 §4.5 and ADR-16 made exception deliveries eligible "after household confirmation or the 14-day dispute window". **That rule is withdrawn as a decision.**
- **Now recorded only as a dependency (D-4):**
  - The settlement eligibility policy for exception-approved deliveries is **deferred** until three things are approved: the payment architecture, the dispute policy, and the legal requirements (L-4 carrier liability; L-9 Internet Transactions Act).
  - **Until then, no automatic settlement eligibility is defined for exception deliveries.**
- **Today:** [V] settlements include only captured payment intents (succeeded, partially refunded or refunded, `1200:483-500`), and live payments are off. **Nothing changes now.**

---

## 5. Recipient-link threat model, extended (REV-04, PO-24)

This adds to doc 12 §5. **The Phase 3b security gate is unchanged.**

**PO-24 framing:** a household-shared passphrase proves **possession of a secret the household chose to share**. It is **not** independent identity verification. Docs and UI must say "access check", not "verified recipient".

| Topic                          | Threat                                                             | Design response                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separate distribution channels | Link and passphrase sent together, so one forward compromises both | The app shows **link** and **passphrase** separately with "send these by different channels" guidance. Bahay+ sends **neither** (no SMS or email in the MVP). [!] Bahay+ can't enforce that the household uses two channels: a residual risk the security review must accept or reject                                                                                        |
| Household revocation           | Wrong recipient or leaked link                                     | "Revoke access" in the household app. It revokes the token and the recipient's active code at once (stop row lock). Revocation is audited                                                                                                                                                                                                                                     |
| Recipient access expiry        | Long-lived links                                                   | Expires at the earliest of: stop terminal, `scheduled_end + 24 h`, or 72 h after creation. An expired link gets a uniform 404                                                                                                                                                                                                                                                 |
| Code-ownership recovery        | Recipient loses the code or link; the household needs control back | "Take back delivery code" revokes the link and its code, and returns ownership to the household. The household generates a new code. History is kept                                                                                                                                                                                                                          |
| Concurrent code issuance       | Household and recipient both generate codes; races                 | **Exactly one code owner per stop** (`delivery_codes.owner in ('household','recipient')` plus a partial unique index: one active code per stop). Issuance locks the stop row. A non-owner's issue request gets `not_code_owner`                                                                                                                                               |
| Browser-history token removal  | Token stays in history or is shown over the shoulder               | Token is in the URL fragment (doc 12 §5). On load the page reads it, posts it, then calls `history.replaceState` to strip the fragment before rendering. A short-lived HttpOnly, `SameSite=Strict`, path-scoped cookie (`/r`), max 15 minutes, carries the session for that page only                                                                                         |
| Cross-site scripting           | Injected script steals the token or code                           | A dedicated `/r` layout with **no third-party scripts**. Strict CSP with **nonces and no `'unsafe-inline'`** for this route, even though the app-wide CSP still has it ([V] S-03, observed on staging 2026-12-26). All dynamic text React-escaped; no HTML rendering of user content; `X-Content-Type-Options: nosniff`                                                       |
| Non-user recipient privacy     | Data of a person who never agreed to Bahay+ terms                  | Store only recipient name and phone (purpose: delivery). Show a privacy notice on the `/r` page. Retention: PO-8 (90 days after closure), then the redaction job. No marketing use. Access logs for `/r` keep no token or IP beyond the rate-limit window. **Legal:** L-5 (RA 10173 lawful basis, notice and retention for non-user recipient data) is a blocker for Phase 3b |
| Gate                           | —                                                                  | Unchanged: security design review, R-8 decision, Vercel Firewall, SEC-23 / SEC-27 / SEC-28 green, then super admin release                                                                                                                                                                                                                                                    |

---

## 6. Deployment safety, incident closure, traceability (REV-05 to REV-07, PO-25)

### 6.1 Preventive deployment validation (REV-05)

- **Preferred: connect the Vercel project to GitHub.** Deployments then build from tracked files at a commit.
  - [V] Today it isn't connected (CLI deploys, doc 11 §4.2).
  - CLI production deploys are then disallowed by runbook. Vercel offers no hard block on Hobby [A].
- **Before any upload, if CLI deploys remain (for example for emergencies),** `scripts/deploy/preflight.sh` runs these checks, and any failure aborts:
  1. The working tree is a **fresh clone** with no untracked or ignored files except `.vercel/project.json`, checked with `git status --porcelain --ignored`.
  2. `gitleaks detect --no-git` over the directory to be uploaded.
  3. **A recursive deny-list check** over every path that would be uploaded, for example `find . -path ./.git -prune -o -print`:
     - `**/.env*` (except `**/.env.example`), `**/*.pem`, `**/*.key`, `**/*.p12`;
     - `**/supabase/.temp/**`, `**/supabase/.branches/**`;
     - `**/test-results/**`, `**/playwright-report/**`, `**/coverage/**`;
     - `**/.next/**`, `**/node_modules/**`;
     - `**/*.local`.
  4. **Allow-list comparison:** every uploaded file must be in `git ls-files` (plus `.vercel/project.json`).
- **`.vercelignore`** uses recursive patterns (`**/.env*`, `!**/.env.example`, and so on), so nested env files in `apps/web/` or `modules/*` are covered. It is **defense in depth**, not the primary control.
- **CI:**
  - `gitleaks` on every PR and push, plus a one-off full-history scan;
  - GitHub secret scanning and push protection.
- **After deploy (defense in depth):** fetch the deployment file list and repeat the allow-list comparison. This is the doc 12 §6.3 manifest check, kept.

### 6.2 Incident closure criteria for C-11 (REV-06)

The C-11 incident can be closed **only** with evidence of all of these:

1. **All available evidence investigated.** For every historical deployment, the file manifest is retrieved **or** recorded as unavailable, with the reason (deleted, API limit, retention).
2. **Credentials rotated.** Every credential whose exposure **can't be ruled out** is rotated. That includes credentials for any deployment whose manifest is unavailable. Rotation is verified (old key rejected, service healthy).
3. **Affected artifacts removed or restricted.** Old deployments containing non-tracked files are deleted, after evidence is captured, or their access is restricted.
4. **Remediation verified.** §6.1 controls are in place and shown to fail on a seeded violation.
5. **Residual uncertainty documented.** This covers expired log windows (Vercel runtime and access logs, Supabase API logs) and unavailable manifests.
6. **Product owner explicitly accepts the residual risk in writing.** This is recorded in the incident report and in doc 10.

Until all six are met, the status stays **Open**. Phase 1 is blocked (B-1).

### 6.3 Build traceability (REV-07)

R-11 is approved. Strengthened requirements:

- **Build metadata.** Exposed through `/api/health` and a build-info constant for every staging and production build:
  - `commit` (full 40-character SHA);
  - `commitShort`;
  - `builtAt` (ISO timestamp);
  - `environment` (`APP_ENV`);
  - `version` (the app version from the root `package.json`).
- **Quality gate** (`next.config.ts` plus a build check). If `APP_ENV` is `staging` or `production`:
  - the commit SHA must match `^[0-9a-f]{40}$`, otherwise **the build fails**;
  - **there is no fallback** to `build-<ts>` or to `dev`.
  - [V] Today an empty SHA produces `""`, because `??` doesn't fall back on an empty string (`apps/web/next.config.ts:48-49`). The service worker then uses `dev` (`apps/web/public/sw.js`: `searchParams.get("v") || "dev"`, observed on staging).
- **Fallbacks are allowed only in local and test.**
- **Post-deploy smoke:** the health check must equal the deployed commit.

### 6.4 Aliases (PO-25), plan only

- [V] The deploy output listed `bahayplus.vercel.app` as the production URL of project `bahayplus-staging`.
- [V] `bahayplus-staging.vercel.app` also serves staging.

**Plan (Phase 0, no live change in this task):**

1. **Inventory dependencies.** Search the repo, docs, Supabase Auth redirect URLs and site URL, email templates, `NEXT_PUBLIC_SITE_URL` (Vercel environment), OAuth callbacks, the uptime monitor and any shared links for `bahayplus.vercel.app`.
2. **Point staging config** at `bahayplus-staging.vercel.app`.
3. **Remove the alias** from the staging project, reserving the name for a future production project.
4. **Verify:** staging login, email links and health.

- [!] Removing an alias may let another account claim the name [A]. The security review should decide whether to keep it parked on a placeholder project.

---

## 7. Resolution matrix: REV-01 to REV-07

| ID     | Status                                                | Affected documents            | Repository evidence [V]                                                                                                                                                                                                                                | Resolution                                                                                                              |
| ------ | ----------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| REV-01 | **Confirmed gap; resolved in design**                 | 03, 06, 07, 08, 09, 12 (R-10) | Booking inserts only at `0900:311`, `0900:621`; `request_booking` accepts any active service `0900:289-292`; `provider_services` category directly writable `0800:455-456`; `create_service_request` doesn't validate service ownership `0900:479-488` | §2.6: classify by category; legacy paths refuse; deferred invariant trigger; category-change trigger; gate by kind; F-6 |
| REV-02 | **Resolved in design**                                | 05, 06, 08, 12                | Precedent: `decide_quotation` locks `for update` before validating (`0900:594`, `0900:610`)                                                                                                                                                            | §4.1–4.3: single stop lock, transition table, terminal trigger, `superseded`, idempotency keys, lock order              |
| REV-03 | **Resolved: decision withdrawn, dependency recorded** | 10 (ADR-16), 12 §4.5          | Settlements from captured payment intents only `1200:483-500`                                                                                                                                                                                          | §4.5: D-4 deferred policy                                                                                               |
| REV-04 | **Resolved in design; gate kept**                     | 05, 07, 12 §5                 | App CSP still has `'unsafe-inline'` (staging header, 2026-12-26); invitation token hashing precedent `0300:163-172`                                                                                                                                    | §5: channels, revocation, expiry, ownership, single code owner, history stripping, nonce CSP, privacy; L-5 blocker      |
| REV-05 | **Resolved in design**                                | 07, 09, 11 §4.2, 12 §6.3      | No `.vercelignore` in repo; project not Git-connected                                                                                                                                                                                                  | §6.1: Git integration preferred; pre-upload preflight with recursive deny-list and allow-list; post-deploy check kept   |
| REV-06 | **Resolved in design; incident remains Open**         | 09, 10, 12 §6.2 and §11       | —                                                                                                                                                                                                                                                      | §6.2: six closure criteria including written PO acceptance of residual risk                                             |
| REV-07 | **Resolved in design**                                | 09, 12 R-11                   | `next.config.ts:48-49`; `sw.js` `                                                                                                                                                                                                                      |                                                                                                                         | "dev"`; empty version observed on deployment `53bxdb9vs` | §6.3: full metadata; build fails without a valid SHA in staging and production |

---

## 8. Regression and concurrency test strategy, additions

### 8.1 Modified legacy functions: regression coverage

| Function or object                                                                  | Change                                                                    | Required tests                                                                                                                            |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `request_booking`                                                                   | Refuses fulfillment kinds                                                 | Existing `transactions.test.ts` Book Now cases unchanged; new: a waste or parcel service → `use_fulfillment_flow`                         |
| `create_service_request`                                                            | Refuses fulfillment kinds; F-6 service check                              | Existing request tests; new: a foreign-org service → `invalid_input`; a payload category of fulfillment kind → refused                    |
| `create_quotation_draft`, `send_quotation`                                          | Feature gate by kind (A3); captures revision and hash                     | Existing quotation tests unchanged; new: A3 under each state; a request created after `since` refused under `paused`                      |
| `decide_quotation`                                                                  | Draft materialization; hash check; `expires_at` (fulfillment only, PO-26) | Existing accept and reject tests unchanged (**no-draft regression**); new: requote, expiry boundaries at Manila midnight ±1 s, +24 h ±1 s |
| `transition_booking`, `reschedule_booking`                                          | Gate by kind                                                              | Existing tests; new: each state × each action for a fulfillment booking                                                                   |
| `create_work_order`, `assign_work_order`, `update_work_order_status`                | Gate by kind; F-1 to F-3                                                  | `operations.test.ts` unchanged; new state tests                                                                                           |
| `provider_services` (direct writes)                                                 | Category and activation trigger                                           | Existing provider service edit E2E; new: move into a waste category while `disabled` → refused; category change with bookings → refused   |
| `admin_update_setting`                                                              | Refuses `feature.*`                                                       | Existing settings tests; new refusal                                                                                                      |
| `platform_settings` key check; admin settings read                                  | Widened; no list change needed (§10.1)                                    | PG-05, PG-09; E2E admin settings unchanged                                                                                                |
| Platform permissions and TS mirror ([V] `0100:110-165`, `1100:16-30`, `1200:20,26`) | Five new permissions                                                      | `authorization-reference-data.test.ts`                                                                                                    |
| `next.config.ts` build metadata                                                     | Gate                                                                      | Unit: empty, invalid or valid SHA × environment                                                                                           |

### 8.2 Concurrency and duplicate-request tests (new CONC series, integration, run against local Supabase)

| ID      | Scenario                                                                      | Expected                                                                                                                                                   |
| ------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CONC-01 | Verify code and approve exception at the same time (two connections, barrier) | Exactly one succeeds; the other gets `stop_already_terminal`; one terminal event                                                                           |
| CONC-02 | Verify code and generate new code at the same time                            | Either verify succeeds with the old code and the new code is refused, or the old code is revoked and verify fails. Never both delivered and an active code |
| CONC-03 | Verify code and start return to sender                                        | One terminal outcome                                                                                                                                       |
| CONC-04 | Cancel booking and verify code                                                | One wins; no delivered stop on a cancelled booking                                                                                                         |
| CONC-05 | The same verify request sent twice with the same key                          | Identical result; one event; attempt counter unchanged by the replay                                                                                       |
| CONC-06 | Emergency stop and quotation acceptance at the same time                      | Either the acceptance commits first (then §2.4 applies) or it is refused; never a booking created after the stop committed                                 |
| CONC-07 | Parallel `request_fulfillment_booking` with the same idempotency key          | One booking                                                                                                                                                |
| CONC-08 | Two dispatchers decide the same exception                                     | One decision; the other `already_decided`                                                                                                                  |
| CONC-09 | Household and recipient (Phase 3b) issue codes at the same time               | One active code; `not_code_owner` for the non-owner                                                                                                        |
| CONC-10 | Provider changes a service category while a household books it                | Booking classification is consistent with the category at commit; the invariant trigger holds                                                              |

**Bypass tests (SEC-29, SEC-30):**

- SEC-29: legacy `request_booking` / `create_service_request` for fulfillment categories, called directly.
- SEC-30: direct `provider_services` insert or update into a fulfillment category per state.

Both are added to the security suite.

### 8.3 Validation parity

- Unchanged (doc 12 §8).
- Added: the `material_hash` canonicalization fixtures (key order, whitespace, null optionals) must produce the same hash, and the no-op autosave fixture must not bump `revision`.

---

## 9. Updated Phase 0 exit criteria (supersedes doc 12 §11)

1. **C-11 incident closure:** all six §6.2 criteria, including written PO acceptance of residual risk.
2. **Preventive deployment controls (REV-05):**
   - GitHub-connected deployments, **or** the pre-upload preflight in use;
   - recursive `.vercelignore`;
   - CI `gitleaks`, GitHub secret scanning and push protection;
   - post-deploy manifest check;
   - each shown to fail on a seeded violation.
3. **Build traceability (REV-07):** staging shows the full commit, `builtAt`, environment and version. A build without a valid SHA fails, shown on a test build.
4. **Aliases (PO-25):** dependency inventory done; staging config moved to `bahayplus-staging.vercel.app`; `bahayplus.vercel.app` removed from the staging project or parked as decided.
5. **Pre-existing fixes with tests:** F-1, F-2, F-3, F-4 (and PG-04), PG-08. F-6 is scheduled into Phase 1 with REV-01.
6. **S-04:** orphan-upload cleanup.
7. **Email delivery:** per minute on staging (PO-10), verified end to end.
8. **Staging:**
   - uptime monitor;
   - smoke checklist including the signed-in manual checks;
   - deployed from the Phase 0 merge commit through the approved deploy path.
9. **Stability:** `tests/e2e/auth.spec.ts:104` fixed; nightly CI green 5 runs in a row.
10. **Docs:** D1–D6 updated (PO-12).
11. **Repository:** the old iCloud copy is removed.

---

## 10. Cross-document consistency report

Checks run against docs 03–12 at `528d38e`.

| Check                                             | Result                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADRs vs implementation requirements               | **Two inconsistencies fixed here.**<br>• ADR-13 (doc 10) described three states; now four.<br>• ADR-16 contained a settlement rule; now a deferred dependency (REV-03).                                                                                                                                             |
| Superseded decisions identified                   | Doc 11 §2.6, §3, §3.5 and §4.2 are marked superseded by doc 12. This document marks doc 12 §2.2, §2.3, §2.4, §2.6 (24 h), §3.1, §4.2, §4.5, §11 and R-10 as superseded (§11 below). Doc 11 §3.2 still says "boolean" in the body under the supersession note. **Accepted, because the note is explicit.**           |
| State and permission matrices                     | **Consistent after this revision:** §2.3, §2.5 and §3 use the same five permissions and four states. Doc 12 §3.2 (four permissions) is superseded.                                                                                                                                                                  |
| DB proposal vs acceptance criteria                | **Gap fixed.** Doc 06 had no `expires_at`, `material_hash`, `superseded`, code `owner`, the category triggers or the fulfillment invariant trigger; they are added (doc 06 §2.10). Doc 05 AC-4 now references atomic outcomes.                                                                                      |
| Security controls vs threat model                 | **Gap fixed.** No threat covered the legacy-path bypass or category manipulation. T-38 to T-42 added (doc 07).                                                                                                                                                                                                      |
| Regression tests cover modified legacy functions  | **Gap fixed:** §8.1 lists every modified legacy function. Previously `create_service_request`, `create_quotation_draft`, `request_booking` and the `provider_services` grants weren't listed.                                                                                                                       |
| Phase dependencies explicit                       | Phase 1 now depends on B-1 (C-11 closure). Phase 3 on D-1 (key provisioning) and PO-26. Phase 3b on the security review, L-5, D-2, R-8 and PO-24.                                                                                                                                                                   |
| Deferred functionality remains deferred           | **Yes:** live payments, COD, courier APIs, SMS, live location, hazardous waste, the recurring payment model, and settlement eligibility for exception deliveries (newly deferred, REV-03).                                                                                                                          |
| Legal blockers visible                            | L-1 to L-9 are unchanged in doc 10. L-5 is now also cited as a Phase 3b blocker (§5).                                                                                                                                                                                                                               |
| Previously approved requirements silently removed | **None found.** Two approved items are **changed by PO decision**, not removed:<br>• doc 12 "start at `emergency_stop`" → `disabled` (PO-17);<br>• "valid_until + 24 h" rule → `expires_at` (PO-20, with PO-26 open).<br>REV-03 **withdraws** a design-level settlement rule. It was a proposal, not a PO approval. |
| Code references                                   | See §10.1.                                                                                                                                                                                                                                                                                                          |

### 10.1 Code reference verification

An independent pass checked about 195 concrete references in docs 03–12 (every `path:line`, migration shorthand and pgTAP reference). **185 were correct. 10 were wrong, stale or imprecise, and all are corrected in this commit.**

| #   | Where                      | Problem                                                                                                                                                                                                                                                                                      | Correction                                                                                            |
| --- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1   | Doc 12 §3.3, §9; doc 09    | **Wrong conclusion.** The admin settings list was said to show every `platform_settings` row. [V] `getPlatformSettings` (`modules/admin/application/admin.ts:305-316`) maps a fixed three keys, and `UpdateSettingInput` (`packages/validation/src/admin/admin.ts:35-42`) accepts only those | No filtering needed; the regression point is withdrawn. Feature controls need their own read and form |
| 2   | Doc 11 §2.7; doc 01        | pgTAP `03:6-11` cited for "anon can execute no definer function". It asserts no anon or public **policies**                                                                                                                                                                                  | The definer-function invariant is `00_rls_coverage:33-39`                                             |
| 3   | Doc 12 §4.5                | `platform.disputes.manage` cited only from the TypeScript mirror                                                                                                                                                                                                                             | Database evidence added: `1100:18`, granted to super admin and operations at `1100:29-30`             |
| 4   | Doc 12 §9                  | Platform permissions cited only at `0100:110-165`                                                                                                                                                                                                                                            | Also `1100:16-18`, `1100:28-30`, `1200:20`, `1200:26`                                                 |
| 5   | Doc 07 T-19; doc 02        | `files.ts:16` is blank; the 600 s constant is on line 15                                                                                                                                                                                                                                     | `files.ts:15`                                                                                         |
| 6   | Doc 08                     | `marketplace.ts:5-54` doesn't include `futureSlot` (line 56)                                                                                                                                                                                                                                 | `5-60`                                                                                                |
| 7   | Doc 04, recurring          | `run_daily_reminder_sync` attributed to a Vercel cron; it is scheduled by pg_cron                                                                                                                                                                                                            | `1000:809`, `1000:840`                                                                                |
| 8   | Doc 12 §4.5; this doc §4.5 | "Only succeeded payment intents": the filter is `succeeded`, `partially_refunded`, `refunded` (`1200:490`)                                                                                                                                                                                   | Reworded to "captured"                                                                                |
| 9   | Doc 12 §3.3                | `0200:33-47` is the append-only enforcement; `write_audit` starts at line 49                                                                                                                                                                                                                 | Both cited                                                                                            |
| 10  | Doc 05                     | The bounding box is at `households.sql:81-82`, not `80-81`                                                                                                                                                                                                                                   | Corrected                                                                                             |

Also corrected while writing this document: the legal IDs cited for recipient data (L-5, not L-7) and carrier liability (L-4).

**Consequence of #3:** operations already holds `platform.disputes.manage`, so operations staff will see `admin_exception_stats()`. This is intended, and is now stated.

### 10.2 C-1 to C-12 and R-1 to R-11 status

| ID   | Status                                                                 |
| ---- | ---------------------------------------------------------------------- |
| C-1  | Resolved (ADR-17)                                                      |
| C-2  | Resolved (PO-20; PO-26 open for existing categories)                   |
| C-3  | Resolved ("Generate new code")                                         |
| C-4  | Resolved in design; dependency D-1                                     |
| C-5  | **Residual risk:** limited and monitored                               |
| C-6  | Resolved (PO-13, PO-23)                                                |
| C-7  | Resolved for the MVP (own properties only)                             |
| C-8  | Gated (Phase 3b review)                                                |
| C-9  | Resolved (database authoritative)                                      |
| C-10 | Resolved (PO-14, PO-18)                                                |
| C-11 | **Open incident** (B-1)                                                |
| C-12 | Resolved (PO-15, PO-22)                                                |
| R-1  | Resolved by PO-17                                                      |
| R-2  | Resolved by PO-18                                                      |
| R-3  | Resolved by PO-19                                                      |
| R-4  | Resolved by PO-20 → **PO-26** (scope)                                  |
| R-5  | Resolved by PO-21                                                      |
| R-6  | Resolved by PO-22                                                      |
| R-7  | Resolved by PO-23                                                      |
| R-8  | Partly resolved by PO-24 (limited option); the security review decides |
| R-9  | Resolved by PO-25 (plan, §6.4)                                         |
| R-10 | **Superseded by REV-01** (gate by category kind, not fulfillment row)  |
| R-11 | Resolved and strengthened by REV-07                                    |

---

## 11. Supersession list

| Earlier text                                                | Replaced by                |
| ----------------------------------------------------------- | -------------------------- |
| Doc 12 §2.1 R-1 (start at `emergency_stop`)                 | §2.1 (`disabled`)          |
| Doc 12 §2.2 (value is a JSON string)                        | §2.2 (object with `since`) |
| Doc 12 §2.3 action matrix                                   | §2.3                       |
| Doc 12 §2.4 transitions                                     | §2.5                       |
| Doc 12 §2.6 expiry formula and revision mechanism           | §2.8, §2.9                 |
| Doc 12 §3.1 and §3.2 permissions                            | §3                         |
| Doc 12 §4.2 exception state machine                         | §4.3                       |
| Doc 12 §4.5 settlement constraint, ADR-16 settlement clause | §4.5 (deferred)            |
| Doc 12 §9 R-10 (row-based gating)                           | §2.6                       |
| Doc 12 §11 Phase 0 exit criteria                            | §9                         |
| Doc 12 §6.3 manifest validation as primary control          | §6.1 (preventive first)    |

---

## 12. Remaining risks, contradictions, dependencies, blockers

| ID    | Item                                                                                               | Type                    | Proposed handling                                 |
| ----- | -------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------- |
| PO-26 | PO-20 extends expiry by 24 h beyond today's rule: apply to fulfillment quotations only, or to all? | **Contradiction**       | [R] Fulfillment only                              |
| PO-27 | Keep `bahayplus.vercel.app` parked on a placeholder project after removal, to prevent takeover?    | Decision                | [R] Park it                                       |
| RK-1  | Households may send link and passphrase through the same channel                                   | Residual risk           | Security review accepts or rejects (§5)           |
| RK-2  | CLI production deploys can't be hard-blocked on the current plan [A]                               | Residual risk           | Runbook plus preflight; Git integration preferred |
| RK-3  | C-5 lockout denial of service                                                                      | Residual risk           | Monitored                                         |
| RK-4  | Kind-based gating touches eight legacy functions (§8.1)                                            | Regression risk         | Guarded changes plus §8.1 tests                   |
| D-1   | `DELIVERY_CODE_KEY` per environment                                                                | Dependency              | Before Phase 3                                    |
| D-2   | Vercel Firewall                                                                                    | Dependency              | Before Phase 3b                                   |
| D-3   | SMS vendor                                                                                         | Dependency              | Future OTP                                        |
| D-4   | Settlement eligibility for exception deliveries                                                    | **Deferred dependency** | Payment architecture, dispute policy, legal       |
| B-1   | C-11 incident closure                                                                              | **Blocker** (Phase 1)   | §6.2                                              |
| B-2   | Legal L-1 to L-9 (L-5 for Phase 3b)                                                                | **Blocker** (launches)  | —                                                 |
| B-3   | Signed-in staging smoke checks                                                                     | Blocker (Phase 0 exit)  | Human tester                                      |

---

## 13. Merge-readiness assessment

**Recommendation: ready to merge as documentation once the independent reviewer accepts this revision.** Merging records decisions. It authorizes no implementation.

- **Merge does not depend on** PO-26 and PO-27. They are recorded as open and both have a recommendation.
- **Implementation readiness: NOT READY.**
  - **Phase 0** can start after merge and final PO approval.
  - **Phase 1** is blocked by B-1 (C-11 closure).
  - **Phase 3** needs D-1 and PO-26.
  - **Phase 3b** needs the security review, L-5, D-2 and R-8.
- **CI:** documentation-only. The format check must pass on the final commit.
