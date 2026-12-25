# 12 · Product-Owner Decisions PO-13 to PO-16 and Architecture Corrections

**Status:** architecture and planning only. **No feature implementation.** This document goes to independent review and final product-owner approval.

**Inputs:**

- the product-owner decisions of 2026-12-26 (PO-13, PO-14, PO-15, PO-16);
- the corrections the product owner accepted for C-1 to C-5, C-7 to C-9, C-11 and C-12.

**Superseded in part by doc 13** (independent review, PO-17 to PO-25); where they differ, doc 13 wins. See doc 13 §11.

**Relationship to doc 11:** doc 11 stays the design for ADR-03, ADR-11 and ADR-13. Where this document changes doc 11, **this document wins**. Those changes are listed in §12.

**Legend:** **[V]** verified in the repo · **[A]** assumption · **[R]** recommendation · **[!]** contradiction or open item for the product owner. Path shorthand as in doc 11.

---

## 1. Decisions recorded

| ID    | Decision                                                                     | Outcome                                                                                          |
| ----- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| PO-13 | Delivered without code                                                       | **Approved:** a controlled exception workflow approved by a dispatcher (§4)                      |
| PO-14 | Honour drafts with open quotations                                           | **Approved with conditions:** tri-state feature control, expiry rule, re-quotation rule (§2)     |
| PO-15 | Operations feature-flag management                                           | **Approved, least privilege:** dedicated feature permissions (§3)                                |
| PO-16 | Recipient link (ADR-14)                                                      | **Direction approved for Phase 3b.** Release is gated on a dedicated security design review (§5) |
| C-x   | C-1 to C-5, C-7 to C-9, C-11 and C-12 accepted, with additional requirements | §8 (database validation), §2 (feature states), §6 (secret exposure), §4.6 (code key)             |

---

## 2. Feature states (PO-14): replaces ADR-13's boolean flags

### 2.1 States

| State            | Meaning                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`        | Normal operation                                                                                                                                 |
| `paused`         | No **new service requests**. Valid quotations that already exist can still be accepted, and existing commitments are fulfilled                   |
| `emergency_stop` | No **new commitments**, including acceptance of outstanding quotations. Controlled recovery, cancellation, disputes and history remain available |

**[!] R-1, the initial state.**

- **The conflict:** the earlier approved rule is "all new features default to disabled". The approved states have no `disabled` state.
- **What this document does:** it uses **`emergency_stop` as the initial state** for every new feature. With no data yet, `emergency_stop` behaves as "off" and needs no extra state.
- **Two side effects:**
  - Dashboards and alerts must not treat a feature that has never launched as an emergency.
  - The first launch (`emergency_stop → enabled`) is a resume, so it is limited to `super_admin`. That fits least privilege.
- **Product-owner choice:** accept this, or add a fourth state, `disabled`. Adding it would expand the scope, so it is **not** assumed here.

### 2.2 Storage and evaluation

- **Storage:** the `platform_settings` rows `feature.*`, created by the additive key widening in doc 11 §3.2. The value is a JSON string, one of `"enabled"`, `"paused"` or `"emergency_stop"`, instead of a boolean.
  - Seven keys: `feature.fulfillment.master` plus the six feature keys.
  - Each starts at `"emergency_stop"`.
- **Change reason:** stored in `audit_logs` metadata (see §3), not in the setting value. `platform_settings` stays readable by every authenticated user ([V] `1100:1041`) so the UI can show feature availability, and that must not expose operational notes.
- **Effective state** = the most restrictive of the master state, the feature state and the environment override (§2.5). The order is `emergency_stop` > `paused` > `enabled`.
- **SQL helper:** `private.feature_state(p_key)` returns the effective state. It reads the master row and the feature row **`for share`**:
  - A concurrent state change (which takes `for update`, §3.3) waits for in-flight transactions that already read the state.
  - Every transaction that starts after the change sees the new state.
  - So a stop can never interleave halfway through an acceptance.

### 2.3 Action matrix

| #   | Action (existing or new function)                                                                               | `enabled` | `paused`                                                   | `emergency_stop`    |
| --- | --------------------------------------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------- | ------------------- |
| A1  | New quote request or draft (`save_fulfillment_draft`, first save); new Book Now (`request_fulfillment_booking`) | ✅        | ❌                                                         | ❌                  |
| A2  | Edit an existing draft before any quotation is sent                                                             | ✅        | ✅                                                         | ❌                  |
| A3  | Provider sends a **new quotation** on an existing open request (`send_quotation`)                               | ✅        | **[!] R-2**                                                | ❌                  |
| A4  | Household **accepts** a valid quotation (`decide_quotation('accepted')`)                                        | ✅        | ✅                                                         | ❌                  |
| A5  | Household rejects a quotation; provider withdraws one                                                           | ✅        | ✅                                                         | ✅                  |
| A6  | Provider **confirms** a `requested` booking (`transition_booking('confirm')`)                                   | ✅        | ✅                                                         | ❌                  |
| A7  | Provider declines; either side cancels (`transition_booking('decline'/'cancel')`)                               | ✅        | ✅                                                         | ✅                  |
| A8  | Reschedule an upcoming booking                                                                                  | ✅        | ✅                                                         | ❌ (cancel instead) |
| A9  | Create a work order or assign a worker on a **confirmed, not started** booking                                  | ✅        | ✅                                                         | ❌                  |
| A10 | Start a confirmed, not started job (work order → `en_route` or `in_progress`)                                   | ✅        | ✅                                                         | ❌                  |
| A11 | Progress a **started** job to a terminal state (custody events, delivered, returned, disposed, completion)      | ✅        | ✅                                                         | ✅ (recovery)       |
| A12 | Delivery code issue or reissue for a stop of a booking that is **not yet started**                              | ✅        | ✅                                                         | ❌                  |
| A13 | Delivery code issue or reissue for a stop of a **started** job; delivery-exception request and approval (§4)    | ✅        | ✅                                                         | ✅ (recovery)       |
| A14 | Return-to-sender start                                                                                          | ✅        | ✅                                                         | ✅ (recovery)       |
| A15 | Customer confirm or dispute completion; dispute handling; reviews                                               | ✅        | ✅                                                         | ✅                  |
| A16 | Recurring schedule: create or resume                                                                            | ✅        | ❌                                                         | ❌                  |
| A17 | Recurring generator: create the next occurrences                                                                | ✅        | **[!] R-3**                                                | ❌                  |
| A18 | Provider listing: new waste or parcel services published; category appears in search                            | ✅        | ❌ (hidden from search; existing services stay manageable) | ❌                  |
| A19 | Read history, timelines, evidence (subject to existing RLS)                                                     | ✅        | ✅                                                         | ✅                  |
| A20 | Redaction and expiry jobs                                                                                       | ✅        | ✅                                                         | ✅                  |

**Definitions:**

- **Started** means the work order is in `en_route` or `in_progress`, or a custody event exists, such as `picked_up` or `collected`.
- **Controlled recovery** means taking work already **started** to a safe terminal state: delivered, returned to sender, or collected and disposed. It also covers resolving the exceptions needed to get there.
- **Under `emergency_stop`**, confirmed but **not started** bookings are frozen. They can only be cancelled (by either side, with a reason) or wait for resume. [R] An admin bulk-notice to the affected households and providers goes out through the existing notification pipeline.

**[!] R-2.** Can a provider send a quotation while the feature is `paused`? PO-14 says only that paused "prevents new service requests" and "allows existing valid quotations".

- **Recommendation:** allow it for requests that **existed before the pause**. Otherwise those requests are stuck with no way to get a quote.
- **Needs PO confirmation.**

**[!] R-3.** Does the recurring generator run while `paused`? Generated occurrences are new bookings under an existing commitment, the schedule.

- **Recommendation:** **do not generate** while paused. Households keep the occurrences already generated, and generation catches up within the 14-day horizon on resume.
- **Needs PO confirmation.**

### 2.4 State transitions

| From → To                    | Who (permission, §3)                            | Requires                                |
| ---------------------------- | ----------------------------------------------- | --------------------------------------- |
| `enabled` → `paused`         | `platform.features.pause`                       | aal2 MFA, reason ≥ 10 characters, audit |
| `enabled` → `emergency_stop` | `platform.features.emergency_stop`              | aal2 MFA, reason, audit                 |
| `paused` → `emergency_stop`  | `platform.features.emergency_stop`              | aal2 MFA, reason, audit                 |
| `paused` → `enabled`         | `platform.features.resume` (super admin)        | aal2 MFA, reason, audit                 |
| `emergency_stop` → `paused`  | `platform.features.resume` (it loosens control) | aal2 MFA, reason, audit                 |
| `emergency_stop` → `enabled` | `platform.features.resume`                      | aal2 MFA, reason, audit                 |
| same → same                  | —                                               | Rejected (`invalid_transition`)         |

### 2.5 Environment override (defense in depth)

- **Setting:** `FULFILLMENT_FEATURE_OVERRIDE`, either `paused` or `emergency_stop`. It replaces doc 11's `FULFILLMENT_KILL_SWITCH`.
- **Scope:** read by server actions and route handlers. It can **only make the state more restrictive**, never less.
- **The database state stays authoritative.** Direct RPC calls are controlled by the database state alone ([V] RPCs are callable directly, `0900:1384-1414`), so they can't bypass a database restriction.
- **[!] Limits** (unchanged from C-9): the environment override doesn't reach SQL, and it takes effect only after a Vercel redeploy. Runbook: set the database state first, which is instant. Use the override if the database or admin path is unavailable or untrusted.

### 2.6 Drafts, expiry and re-quotation

- **Expiry, approved formula:** `effective_expiry = max(normal_draft_expiry, quotation_valid_until + 24 hours)`.
  - `normal_draft_expiry` = last save + 30 days.
  - **[!] R-4, interpretation:** `quotations.valid_until` is a **date** ([V] `0900:85`), valid through that whole Manila day ([V] `decide_quotation` rejects only when `valid_until < manila_today()`, `0900:607`). This document reads `quotation_valid_until` as **end of that day, Asia/Manila** (`(valid_until + 1) at 00:00 Asia/Manila`). Confirm.
- **Draft retention never extends a quotation:** `decide_quotation` keeps its own validity check unchanged ([V] `0900:607-609`). The draft expiry only follows the quotation; it never feeds back into it.
- **Material change means re-quotation.**
  - **Mechanism:**
    - `request_fulfillment_drafts.revision integer` is incremented on every save that changes the payload.
    - `quotations.draft_revision integer null`, an additive column, is set by `send_quotation` to the draft revision current at send time.
    - `decide_quotation('accepted')` requires `quotation.draft_revision = draft.revision`, otherwise it raises `requote_required`.
  - **[!] R-5:** in the MVP **every** payload field is material. No allow-list of non-material fields is assumed.
  - **Who can change what:** after a quotation is sent, the household can still edit the draft, but that makes the sent quotations unacceptable until the provider re-quotes. The UI warns before saving.
  - `send_quotation` gets either a guarded `create or replace` or a trigger that sets `draft_revision`. **[R] The trigger**, so the function body stays unchanged.

---

## 3. Feature-flag permissions (PO-15)

### 3.1 New platform permissions

These are added as data, like the existing ones ([V] `0100:110-126`).

| Permission                         | Allows                                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------------- |
| `platform.features.view`           | Read feature states **with** the last change, actor and reason (`admin_feature_states()`) |
| `platform.features.pause`          | `enabled → paused`                                                                        |
| `platform.features.emergency_stop` | `enabled/paused → emergency_stop`                                                         |
| `platform.features.resume`         | `paused → enabled`, `emergency_stop → paused/enabled`                                     |

### 3.2 Permission matrix

| Platform role | `features.view` | `features.pause` | `features.emergency_stop` | `features.resume` | `settings.manage` (unchanged) |
| ------------- | --------------- | ---------------- | ------------------------- | ----------------- | ----------------------------- |
| `super_admin` | ✅              | ✅               | ✅                        | ✅                | ✅                            |
| `operations`  | ✅              | ✅               | ✅                        | ❌ (MVP)          | ❌                            |
| `support`     | **[!] R-6**     | ❌               | ❌                        | ❌                | ❌                            |

**[!] R-6:** should support staff see feature states and reasons, to answer users?

- **Recommendation:** yes, `view` only.
- **Needs PO confirmation**, because PO-15 doesn't mention support.

### 3.3 Enforcement

- **New definer function:** `public.set_feature_state(p_key, p_state, p_reason)`. It:
  - checks the permission for the specific transition (§2.4);
  - requires aal2, which is already enforced through `platform_role_id()` ([V] `1500:17`);
  - requires a reason of 10 to 500 characters;
  - locks the row `for update`;
  - updates the value;
  - writes `audit_logs` (`platform.feature_state_changed`, with key, from, to and reason) through `private.write_audit`, which is append-only ([V] enforcement at `0200:33-47`; `write_audit` from `0200:49`).
- **`admin_update_setting`** (guarded `create or replace`) **refuses `feature.*` keys** with `use_feature_controls`. So `platform.settings.manage` can't bypass the reason requirement or the transition rules.
  - **Existing settings permissions and behavior for the three original keys are unchanged** (PO-15: preserve).
- **Admin UI:**
  - **Corrected (doc 13 §10.1):** [V] `getPlatformSettings` (`modules/admin/application/admin.ts:305-316`) reads all rows but returns a fixed object of the three existing settings, and `UpdateSettingInput` (`packages/validation/src/admin/admin.ts:35-42`) accepts only those three keys. So `feature.*` rows never reach the generic settings form, and **no filtering is needed**. Feature controls need their own read (`admin_feature_states()`) and form.
  - A new feature-controls panel under `/admin/settings` shows only the transitions the viewer is allowed to make.
- **Notifications [R]:** every state change notifies all `super_admin` and `operations` users in the app. This is not a new channel.

---

## 4. Delivery verification exceptions (PO-13)

### 4.1 Rules (as approved)

- The **assigned worker requests** an exception and can never approve it.
- A reason and supporting evidence are required.
- **Approval:** only by an authorized dispatcher of the same provider organization.
- The household is notified on approval and can dispute.
- Code-verified deliveries and exception-approved deliveries are **recorded differently**.
- The history is protected.
- Exception frequency is monitored per worker and per provider.
- **Approval never implies settlement.**

### 4.2 State machine

```
            request (assigned worker; reason + evidence)
   (none) ───────────────────────────────────────────► requested
                                                         │  │  │  └─ expire (no decision before window end + 2h) ──► expired
                                                         │  │  └──── withdraw (requesting worker) ─────────────────► withdrawn
                                                         │  └─────── reject (dispatcher ≠ requester; note) ────────► rejected
                                                         └────────── approve (dispatcher ≠ requester; note) ───────► approved
approved ──► stop recorded `delivered` with verification_method = 'exception_approved' (same transaction)
approved ──► household: confirm ──► household_confirmed
         └─► household: dispute ──► household_disputed  (opens/links a dispute via the existing dispute mechanism)
         └─► no response within 72h ──► unconfirmed   (remains flagged; settlement hold, §4.5)
```

**Allowed transitions:**

| From        | Event      | To                    | Actor                                                                                                     | Guard                                                                                                                                                                                                                                                                     |
| ----------- | ---------- | --------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —           | `request`  | `requested`           | Actively assigned worker (`is_assigned_worker`, `ended_at is null`)                                       | Stop is a `dropoff` in status `arrived`; no other open exception on the stop; reason code from a closed list (`recipient_has_no_code`, `code_locked`, `household_unreachable`, `app_unavailable`, `other` + text); evidence: **photo + recipient name + signature image** |
| `requested` | `approve`  | `approved`            | Org member with `work_orders.manage`, **≠ requester**, **≠ any user who is the actively assigned worker** | Decision note required; feature state allows (A13)                                                                                                                                                                                                                        |
| `requested` | `reject`   | `rejected`            | Same as approve                                                                                           | Note required. The worker may try the code again or start return-to-sender                                                                                                                                                                                                |
| `requested` | `withdraw` | `withdrawn`           | Requester                                                                                                 | —                                                                                                                                                                                                                                                                         |
| `requested` | `expire`   | `expired`             | System job                                                                                                | Work order window end + 2 h                                                                                                                                                                                                                                               |
| `approved`  | `confirm`  | `household_confirmed` | Household `services.book`                                                                                 | Within 72 h                                                                                                                                                                                                                                                               |
| `approved`  | `dispute`  | `household_disputed`  | Household `services.book`                                                                                 | Within 14 days                                                                                                                                                                                                                                                            |
| `approved`  | `timeout`  | `unconfirmed`         | System job                                                                                                | 72 h with no response. A later dispute is still allowed up to 14 days                                                                                                                                                                                                     |

**[!] R-7, solo providers.** The rule that the requester can't approve means a provider whose only active member is both worker and dispatcher can **never** get an exception approved. Options:

- (a) accept it: solo providers must get the code or return to sender;
- (b) escalate to platform operations.

Option (b) would give platform staff a new operational role, which expands scope, so it is **not assumed**. **Recommendation: (a) for the MVP. Needs PO confirmation.**

### 4.3 Data (additive)

- **`delivery_verification_exceptions`:**
  - `id`, `stop_id`, `booking_id`, `household_id`, `organization_id`, `work_order_id`;
  - `requested_by`, `reason_code`, `reason_text`, `evidence_file_ids uuid[]`, `recipient_name`;
  - `status`, `decided_by`, `decision_note`, `decided_at`;
  - `household_response_at`;
  - timestamps;
  - a unique index: one open (`requested`) exception per stop.
- **`fulfillment_stops.verification_method`:** `text null`, check `in ('code','exception_approved')`. It is set when the stop becomes `delivered`, and it is required (not null) for `dropoff` stops that complete as delivered.
- **History:** every transition writes a `fulfillment_events` row (`exception_requested`, `exception_approved`, and so on).
  - That table is append-only, with an immutability trigger (doc 06 §2.5, PG-04).
  - The exception row itself changes only through definer functions, with no grants (the same pattern as bookings, [V] `0800:458`).
  - Its `status` history can be rebuilt from the events.
- **Evidence files:**
  - The `fulfillment_stop` entity type.
  - They can't be deleted once referenced (ADR-06 / F-1).
  - SHA-256 is recorded.

### 4.4 Visibility and notifications

- **Dispatchers:** notified in the app when an exception is requested.
- **Household:** notified (in the app, and by email that points to Bahay+) when an exception is **approved**. The booking timeline and the stop show "Delivered **without code**, approved by the provider's dispatcher", with the evidence.
- **Reports and UI:** they always distinguish `code` from `exception_approved`.

### 4.5 Monitoring and settlement

- **Monitoring:**
  - **View:** `admin_exception_stats()`, which needs the platform permission `platform.disputes.manage` ([V] defined at `1100:18`, granted to super admin and operations at `1100:29-30`; mirrored at `modules/authorization/domain/roles.ts:89`). It covers a rolling 30 days per worker and per provider: requests, approvals, approval rate, disputes after an exception, and lockouts (doc 11 C-5).
  - **[R] Default alert thresholds (PO to tune):**
    - a worker with ≥ 3 approved exceptions in 7 days;
    - a provider exception rate > 10% of parcel deliveries in 30 days;
    - any dispute after an exception.
- **Settlement:**
  - **[V] Today**, settlements include only captured payment intents (status succeeded, partially refunded or refunded, `1200:483-500`). They are not driven by booking completion, and payments aren't live. So **an exception can't trigger settlement today.**
  - **Constraint for future payment work (recorded in ADR-16):** a booking with any `exception_approved` stop is **not settlement-eligible** until `household_confirmed`, or until the 14-day dispute window closes with no dispute. This is enforced in the settlement eligibility query, not in the UI.

### 4.6 Delivery code changes (from the C-3, C-4 and C-5 decisions)

- **"Generate new code"** replaces "Show again".
- **Reissue keeps history:**
  - It revokes the old code. `revoked_at` is set, and its `failed_attempts` and `locked_at` are **kept**.
  - Rows are never updated back to zero or deleted.
  - Lockout and abuse metrics are computed over **all** codes of a stop and booking, so reissuing never resets them.
- **Reissue limits:** 5 per booking per 24 h, and 10 per booking in total.
  - Beyond that, `reissue_limit` is raised and the booking is flagged for the dispatcher and admins.
  - Rate-limited per household user in the app limiter as well.
- **Suspicious lockout monitoring:** in `admin_exception_stats()`, covering lockouts per worker and per provider, and lockout followed by an exception request within 30 minutes.
- **`DELIVERY_CODE_KEY` lifecycle:**

  | Aspect                    | Rule                                                                                                                                                                                                                                                                                                                                                                           |
  | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | Generation                | 32 random bytes (`openssl rand -base64 32`), generated by a super admin on a trusted machine. Never committed, and never in `.env.example` (placeholder name only)                                                                                                                                                                                                             |
  | Provisioning              | A Vercel environment variable, **server-only** (not `NEXT_PUBLIC_`), set separately for each environment. Local and test use a fixed test key in the test harness only                                                                                                                                                                                                         |
  | Environment isolation     | **Different keys for local, test, staging and production.** A code issued in one environment never verifies in another. Each environment's `key_version` sequence is independent                                                                                                                                                                                               |
  | Rotation                  | Set `DELIVERY_CODE_KEY_PREVIOUS` to the current key, set the new `DELIVERY_CODE_KEY`, and increment `DELIVERY_CODE_KEY_VERSION`, then redeploy. Verification accepts the previous version for 72 h (the maximum code lifetime). Then remove `PREVIOUS`. Rotate immediately on suspected exposure (codes outstanding at the time are revoked, and households generate new ones) |
  | Missing or invalid secret | **Fail closed.** If the key is missing or shorter than 32 bytes, issuing and verifying codes both refuse with `delivery_code_unavailable`. Parcel creation (A1) is refused too, through a startup check that marks parcel features unavailable in the UI. Pickup, return and exception flows keep working. An operator alert is logged. No fallback to an unkeyed hash         |
  | Detection                 | Add `DELIVERY_CODE_KEY` and `DELIVERY_CODE_KEY_PREVIOUS` to the bundle secret scan ([V] list in `tests/security/exposure.test.ts:19-23`) and to the repository secret scanning (§6)                                                                                                                                                                                            |

---

## 5. Recipient-link threat model (PO-16, input to the Phase 3b security design review)

**Scope:** the anonymous recipient page for third-party parcel and document deliveries. Its direction is approved. **Implementation and release need the dedicated security design review.**

| Topic                                          | Threat                                                                                     | Design response                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| High-entropy tokens                            | Guessing or enumeration                                                                    | 256-bit CSPRNG token (base64url, 43 characters)                                                                                                                                                                                                                                                                                                   |
| Hashed storage                                 | Database read reveals live links                                                           | Store SHA-256 only. The token is high-entropy, so an unkeyed hash is adequate, as for invitations ([V] `0300:163-172`)                                                                                                                                                                                                                            |
| Expiry, revocation, rotation                   | Stale or forwarded links                                                                   | Expires at the earlier of stop terminal and 72 h. The household can revoke it. "New link" rotates it (the old one is revoked). One active link per stop                                                                                                                                                                                           |
| Independent recipient verification **[!] R-8** | Whoever holds the link is not necessarily the recipient (a forwarded chat, a shared phone) | Link possession alone must not be enough. Options: (a) a second factor the household passes separately (for example, a 4-word passphrase shown to the household); (b) an SMS OTP to the recipient's phone, blocked until an SMS vendor is chosen (Q2). **The review must choose. Recommendation: (a) for the first release, (b) when SMS exists** |
| Delivery-specific scope                        | The link reaches other data                                                                | A service-role-only definer function `recipient_view(p_token_hash)` that returns **only** a fixed record. No generic queries. No session cookies are set or read                                                                                                                                                                                  |
| Minimal disclosure                             | Personal data exposure                                                                     | Shows: provider business name, worker first name, delivery window, parcel description and the code area. **Hides:** addresses, household names, phone numbers and booking IDs                                                                                                                                                                     |
| Anonymous endpoint isolation                   | Bypassing the no-anon invariant                                                            | A route segment `/r` served by a route handler, using the service role **only** for `recipient_view` and `recipient_issue_code`. No anon policies or anon-executable functions are added; pgTAP `00` and `03` still pass. Strict CSP, no third-party scripts, no analytics                                                                        |
| Rate limiting and abuse                        | Brute force, scraping, code farming                                                        | Per-IP and per-token limits (the existing limiter, [V] `rate-limit.ts`); Vercel Firewall rules (the S-01 edge layer) as a **release prerequisite**; lock the token after N failed second-factor attempts                                                                                                                                          |
| Token leakage                                  | Tokens in server logs, Referer headers, history or analytics                               | **The token is put in the URL fragment** (`/r#<token>`), so it is never sent in the GET request or written to Vercel access logs. Page JavaScript posts it in the request body. `Referrer-Policy: no-referrer`. No analytics                                                                                                                      |
| Caching                                        | Proxy or browser caches keep the page                                                      | `Cache-Control: no-store`; `Pragma: no-cache`                                                                                                                                                                                                                                                                                                     |
| Indexing                                       | Search engines index the page                                                              | `X-Robots-Tag: noindex, nofollow`; `robots.txt` disallows `/r`; no links to it anywhere                                                                                                                                                                                                                                                           |
| Email and chat link scanners                   | Scanners prefetch the link and consume or reveal it                                        | **A GET does nothing**, and the fragment isn't even sent. The code is issued only after an explicit POST from a user action ("Show my delivery code") **plus** the second factor. Scanner prefetching can't consume the link or count as recipient access                                                                                         |
| Code issuance and verification                 | Household and recipient codes conflict                                                     | Creating a recipient link moves code ownership to the recipient. The household's active code is revoked and the household sees "Code delivered via recipient link". The recipient's code uses the same `delivery_codes` rules (§4.6)                                                                                                              |
| Tests                                          | —                                                                                          | SEC-23 (expanded): invalid, expired, revoked or rotated token → uniform 404; a GET without the fragment shows nothing; no PII fields in the response; second-factor lockout; rate limits; the service-role function can't be called by `authenticated` or `anon`; header assertions; E2E with a scanner-style GET                                 |

**Release gate (Phase 3b):**

1. The security design review is passed.
2. R-8 is decided.
3. Vercel Firewall rules are active.
4. All recipient-link tests are green.
5. Only then can `feature.parcel.third_party_recipient` move out of `emergency_stop` (super admin, with a reason).

---

## 6. C-11 escalated: possible secret exposure through CLI deployments

**Status: POTENTIAL SECURITY INCIDENT. Investigation not started.**

As directed, this document does **not** assume the impact is contained. The earlier "impact contained" note (doc 11 §4.2, doc 07 T-31) is **withdrawn**. It only showed that the payment sandbox can't run on staging. It doesn't rule out credential exposure.

### 6.1 Known facts [V]

- The Vercel project `bahayplus-staging` is deployed by **CLI upload**. It isn't connected to GitHub.
- Three production deployments were made about 60 days ago from the iCloud working folder.
- There was no `.vercelignore` at the time, and there still isn't one.
- That folder contained untracked local files. Key **names** only:
  - `apps/web/.env.local`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SITE_URL`, `SUPABASE_SECRET_KEY`, `JOB_RUNNER_SECRET`, `APP_ENV`, `EMAIL_FROM`, `MAILPIT_URL`, `PAYMENTS_PROVIDER`, `PAYMENTS_WEBHOOK_SECRET`;
  - `supabase/.temp/`;
  - `supabase/.branches/`;
  - `test-results/`;
  - `playwright-report` (if present).
- At audit time, `.env.local` pointed at the **local** Supabase stack (`http://127.0.0.1:54721`). [NV] What it contained 60 days ago.
- The 2026-12-26 deployments (`53bxdb9vs`, `b7eai15oq`) were made from a **clean worktree and a clean clone** of `f7d071b`: tracked files plus `.vercel/project.json` only.
- The staging project also serves the alias **`bahayplus.vercel.app`** (shown in the deploy output). [!] A production-sounding URL points at staging.

### 6.2 Investigation plan (Phase 0, item 0.1)

1. **Enumerate** every deployment of `bahayplus-staging`, including previews and deleted ones if visible, with creation time, actor and source (`vercel ls`; Vercel REST `GET /v6/deployments`).
2. **Get file manifests.** For each CLI deployment, fetch the uploaded file tree (Vercel REST `GET /v6/deployments/{id}/files`, read-only, with the account's token). Diff it against `git ls-tree` of the matching commit. Every extra file is a finding.
3. **Classify findings** without moving secret values off the machine. For env files, compare SHA-256 digests of local candidates with the digests in the deployment, or download them to the scratch area and inspect them locally.
4. **Check build-time loading.** Next.js loads `.env.local` in production builds unless a variable is already set. Identify which keys **weren't** set in Vercel ([V] Vercel sets only `APP_ENV`, `CRON_SECRET`, `JOB_RUNNER_SECRET`, `NEXT_PUBLIC_*` and `SUPABASE_SECRET_KEY`), and so may have taken local values at build or run time: `EMAIL_FROM`, `MAILPIT_URL`, `PAYMENTS_PROVIDER`, `PAYMENTS_WEBHOOK_SECRET`.
5. **Inventory credentials** and determine each one's scope:
   - local-stack only;
   - staging (hosted Supabase `bahayplus-staging`, Vercel secrets);
   - anything else, such as test-run artifacts with session tokens in Playwright traces.
6. **Review logs**, within the retention available:
   - Vercel deployment and access logs (the Hobby plan's runtime log retention is short; [NV] exact retention);
   - Supabase API and auth logs for the staging project, looking for secret-key use from unknown IPs;
   - GitHub audit and secret-scanning alerts.

   Record the log-retention gaps as residual uncertainty.

7. **Decide on rotation.** Rotate **every credential whose exposure can't be ruled out.** At minimum, if the manifests show any env file or can't be retrieved:
   - the staging Supabase secret API key;
   - `JOB_RUNNER_SECRET`;
   - `CRON_SECRET`;
   - `PAYMENTS_WEBHOOK_SECRET`.

   Order: create new → set in Vercel → redeploy → verify `/api/health` and the jobs → revoke old.

8. **Remove exposed artifacts.** Delete or retain-and-restrict the affected old deployments, after evidence is captured. The rollback target moves to the clean `b7eai15oq`.
9. **Write a close-out report** in `docs/security/incident-2026-12-c11.md`: timeline, findings, rotations, residual risk, lessons.

### 6.3 Remediation (Phase 0, items 0.2–0.4)

| Item                                | Action                                                                                                                                                                                                                                                                                                  | Verification                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `.vercelignore`                     | `.env*` (re-include `.env.example`), `supabase/.temp`, `supabase/.branches`, `test-results`, `playwright-report`, `coverage`, `*.local`, `.DS_Store`                                                                                                                                                    | Deploy a **preview** and fetch its manifest (step 6.2.2): it contains no ignored path                        |
| Automated secret scanning           | GitHub secret scanning + push protection (the repo is public, so it is available at no cost); a `gitleaks` job in CI over PR diffs, plus a one-off full-history scan; keep the bundle scan                                                                                                              | Seeded test secret in a throwaway branch is caught; full-history scan report attached to the incident report |
| Deployment file-manifest validation | **Preferred:** connect the Vercel project to GitHub, so deployments contain tracked files only. **Plus:** a post-deploy CI or script step that fetches the manifest and fails if any path isn't in `git ls-files` for that commit, or matches a deny-list (`.env*`, `*.pem`, `*.key`, `supabase/.temp`) | A fail case is shown on a test deployment                                                                    |
| Alias review                        | Decide whether `bahayplus.vercel.app` should point at staging (**[!] R-9**)                                                                                                                                                                                                                             | Alias list documented                                                                                        |

---

## 7. Status of C-1 to C-12 (review of doc 11 §5)

| #    | Finding                                                      | Status after the 2026-12-26 decisions                                                                                                            |
| ---- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| C-1  | Zod can be bypassed by direct RPC calls                      | **Accepted.** The database is authoritative; parity strategy in §8                                                                               |
| C-2  | Draft expiry versus quotation validity                       | **Resolved by PO-14** (approved formula). Interpretation of "valid_until + 24h" still open: **R-4**                                              |
| C-3  | Keyed hash means no redisplay                                | **Accepted:** "Generate new code"; history preserved (§4.6)                                                                                      |
| C-4  | New server secret                                            | **Accepted.** Lifecycle defined (§4.6). **Dependency:** a super admin must provision keys per environment                                        |
| C-5  | Worker can lock a code (denial of service)                   | **Accepted.** Reissue limits and lockout monitoring (§4.6). Residual risk remains: limited, monitored                                            |
| C-6  | Code-only proof blocks delivery when the household is absent | **Resolved by PO-13** (exception workflow, §4). **New open item R-7** (solo providers can't get approval)                                        |
| C-7  | Third-party recipients can't get an in-app code              | **Accepted.** Door-to-door and document deliveries are limited to the household's own properties until Phase 3b passes its security gate (PO-16) |
| C-8  | The recipient link is the first anonymous surface            | **Accepted.** Threat model in §5; release gated. **New open item R-8** (independent recipient verification method)                               |
| C-9  | The environment switch can't reach SQL and needs a redeploy  | **Accepted.** The database state is authoritative; the environment override is supplementary and can only restrict (§2.5)                        |
| C-10 | Drafts when a flag is turned off                             | **Resolved by PO-14:** `paused` allows acceptance, `emergency_stop` blocks it. **New open items R-2, R-3**                                       |
| C-11 | CLI deploys may have uploaded local files                    | **Escalated to a potential incident** (§6). Open until the investigation closes                                                                  |
| C-12 | Only super admin can change flags                            | **Resolved by PO-15** (dedicated permissions, §3). **New open item R-6** (support view)                                                          |

**Unresolved after review:** C-11 (investigation pending) and C-5 (residual risk). The open items R-1 to R-9 (§10) came out of the resolutions themselves. **None of the original twelve is silently closed.**

---

## 8. Database versus Zod validation parity

**Principle (accepted):** database validation is authoritative. Zod is supplementary, for UX, and never the security boundary.

### 8.1 What must be verified

| Check                                  | How                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RPC execute grants                     | pgTAP: every new `public` function has `execute` for `authenticated` **only where intended**. Service-role-only functions (`recipient_view`, `recipient_issue_code`, internal jobs) are executable by neither `authenticated` nor `anon`. `private.*` functions aren't executable by API roles ([V] the existing assertion pattern is in `03_security_hardening`) |
| Authorization inside definer functions | Security suite: each function called as an unauthorized user (another household, another org, an unassigned worker, a worker approving their own exception, operations staff resuming a feature) → `not_found` or `forbidden`                                                                                                                                     |
| Tenant isolation                       | SEC-01 and SEC-02 extended to drafts, codes, exceptions and feature-state views                                                                                                                                                                                                                                                                                   |
| `SECURITY DEFINER` + `search_path`     | The existing pgTAP `00_rls_coverage` already asserts that every definer function pins `search_path` ([V]). New functions are covered automatically. Add an explicit list check for the new names                                                                                                                                                                  |
| Feature state cannot be bypassed       | SEC-19: every gated RPC is called **directly** (no server action) in each state, and the result matches the §2.3 matrix                                                                                                                                                                                                                                           |
| Validation parity                      | §8.2                                                                                                                                                                                                                                                                                                                                                              |

### 8.2 Parity test (UNIT-06, expanded)

- **Shared fixtures** in `tests/fixtures/fulfillment/`, as JSON. Each carries `{ kind, schemaVersion, payload, expect: { zodPartial, zodStrict, sql } }`.
- **Classes covered:**
  - valid minimal and valid maximal;
  - each required field missing;
  - wrong type per field;
  - out-of-range numbers (declared value, dimensions);
  - over-long strings;
  - unknown keys;
  - unsupported and previous schema versions;
  - payload over 32 KiB;
  - Philippine address bounds;
  - invalid phone;
  - restricted-item attestation missing;
  - for parcels, a non-household destination (rejected while third-party recipients are gated).
- **Runner:** a Vitest integration test that, for each fixture:
  - runs the Zod partial and strict schemas;
  - calls the SQL path through RPC as a real test user against local Supabase (`save_fulfillment_draft`, then a finalize through `request_fulfillment_booking` or quotation acceptance);
  - asserts all three results match `expect`.
- **Mismatch rule:** if the two disagree, **SQL must be the stricter**. A fixture Zod accepts but SQL rejects is allowed only when it is marked `expectedStricterInDb` with a reason. The reverse, SQL accepting what Zod rejects, **fails the build**.
- **Drift guard:** a unit test compares the enum lists and length limits exported from the Zod module with a JSON snapshot generated from the migration's check constraints (`select pg_get_constraintdef …` in the integration run).

---

## 9. Regression impact assessment

| Existing object or behavior                                                                                                                                                     | Change                                                                                                                                               | Impact                                                                                                                   | Mitigation and tests                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform_settings.key` check ([V] `1100:754`)                                                                                                                                  | Widened superset                                                                                                                                     | None for the existing keys                                                                                               | PG-05, PG-09                                                                                                                                |
| `admin_update_setting` ([V] `1100:765-790`)                                                                                                                                     | Refuses `feature.*`                                                                                                                                  | Existing keys unchanged                                                                                                  | Existing admin settings tests; new SEC-19 case                                                                                              |
| Admin settings read ([V] `modules/admin/application/admin.ts:305-316`; `packages/validation/src/admin/admin.ts:35-42`)                                                          | None needed (corrected, doc 13 §10.1)                                                                                                                | The fixed three-key mapping ignores `feature.*` rows                                                                     | Existing admin settings E2E stays green                                                                                                     |
| Platform permissions and role mappings ([V] `0100:110-165`, `1100:16-18` and `1100:28-30`, `1200:20` and `1200:26`) and the TS mirror (`modules/authorization/domain/roles.ts`) | Four new permissions and their mappings                                                                                                              | **`tests/integration/authorization-reference-data.test.ts` fails until the mirror is updated in the same PR** (expected) | Update the mirror and test together                                                                                                         |
| `send_quotation`                                                                                                                                                                | Trigger sets `draft_revision`; feature-state check for A3                                                                                            | Ordinary (non-fulfillment) requests: no change, because the trigger is a no-op without a draft                           | `transactions.test.ts` quotation tests unchanged                                                                                            |
| `decide_quotation`                                                                                                                                                              | Draft materialization; revision check; feature-state check (A4) **only when a draft exists**                                                         | Ordinary quotations: unchanged                                                                                           | Explicit no-draft regression test                                                                                                           |
| `transition_booking`                                                                                                                                                            | **[!] R-10:** A6 and A8 under `emergency_stop` need a feature check for fulfillment bookings                                                         | Ordinary bookings must not be affected                                                                                   | Check only `if exists (booking_fulfillments …)`. Ordinary-booking regression tests                                                          |
| `reschedule_booking`, `create_work_order`, `assign_work_order`, `update_work_order_status`                                                                                      | Feature check for fulfillment bookings only (A8–A10); F-1 to F-3 fixes                                                                               | As above                                                                                                                 | `operations.test.ts`, `transactions.test.ts` unchanged and passing                                                                          |
| `files` entity types and `can_access_shared_entity`                                                                                                                             | `fulfillment_stop`; deletion lock                                                                                                                    | Registry files unchanged                                                                                                 | `registry.test.ts`                                                                                                                          |
| Notification categories                                                                                                                                                         | `fulfillment.*` and `feature.*` kinds map to `bookings` and `account`                                                                                | None                                                                                                                     | `notifications.test.ts`                                                                                                                     |
| Service worker and health version                                                                                                                                               | **Observed 2026-12-26:** a CLI deploy from a git worktree produced an empty version (`next.config.ts:49` uses `??`, which doesn't fall back on `""`) | Health loses traceability; service worker cache name falls back to `dev`                                                 | **[!] R-11:** Phase 0 fix: treat an empty SHA as missing (`\|\|`), plus a unit test. Deploy only from full clones or Git integration (§6.3) |
| CI duration                                                                                                                                                                     | More pgTAP, security and E2E tests                                                                                                                   | Longer runs                                                                                                              | Per-viewport skip gates, as today                                                                                                           |

**R-10 note:** gating `transition_booking` and the other existing commands by feature state touches core functions. The guard is limited to bookings that have a fulfillment row, so all current categories behave exactly as today. It is still a change to a core function body, and it needs the same no-draft and no-fulfillment regression tests.

---

## 10. Remaining contradictions, risks, blockers and dependencies

| ID   | Item                                                                             | Type                                                  | Recommendation                                                         |
| ---- | -------------------------------------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------- |
| R-1  | No `disabled` state, versus "new features default to disabled"                   | Contradiction                                         | Use `emergency_stop` as the initial state; or approve a fourth state   |
| R-2  | Sending quotations while `paused`                                                | Undecided                                             | Allow for requests that existed before the pause                       |
| R-3  | Recurring generation while `paused`                                              | Undecided                                             | Don't generate                                                         |
| R-4  | Meaning of `quotation_valid_until + 24h` for a date column                       | Interpretation                                        | End of the Manila day + 24 h                                           |
| R-5  | Which draft fields are "material"                                                | Undecided                                             | All fields in the MVP                                                  |
| R-6  | Support role and `features.view`                                                 | Undecided                                             | Grant view only                                                        |
| R-7  | Solo providers can't get exception approval                                      | Contradiction                                         | Accept for the MVP (code or return to sender)                          |
| R-8  | Independent recipient verification method                                        | Security design                                       | Household-shared passphrase first; SMS OTP later                       |
| R-9  | `bahayplus.vercel.app` points at staging                                         | Risk                                                  | Review the aliases during the C-11 investigation                       |
| R-10 | Feature gating requires guarded changes to core booking and work-order functions | Regression risk                                       | Guard only bookings with a fulfillment row; dedicated regression tests |
| R-11 | Empty build version from worktree or CLI deploys                                 | Defect (Phase 0)                                      | Fix `??` → `\|\|`; deploy from full clones or Git integration          |
| D-1  | `DELIVERY_CODE_KEY` provisioning per environment                                 | Dependency                                            | A super admin task before Phase 3                                      |
| D-2  | Vercel Firewall (S-01 edge layer)                                                | Dependency                                            | Required before Phase 3b                                               |
| D-3  | SMS vendor (Q2)                                                                  | Dependency                                            | Needed for recipient OTP (R-8 b) and recipient notices                 |
| D-4  | Future payments: settlement eligibility rule for exception deliveries            | Dependency (recorded)                                 | ADR-16; enforced when payments go live                                 |
| B-1  | C-11 investigation                                                               | **Blocker** for Phase 1                               | Phase 0 exit criteria                                                  |
| B-2  | Legal questions L-1 to L-9                                                       | Blocker for the waste and parcel launches (unchanged) | —                                                                      |

---

## 11. Updated Phase 0 exit criteria

Phase 0 is complete only when **all** of these hold:

1. **C-11 incident closed:**
   - manifests reviewed for every historical deployment;
   - credentials inventoried;
   - every credential whose exposure can't be ruled out is rotated and verified;
   - logs reviewed, with retention gaps documented;
   - close-out report merged (`docs/security/incident-2026-12-c11.md`).
2. **Safe deploys:**
   - `.vercelignore` merged and verified against a preview manifest;
   - Vercel Git integration connected, **or** a manifest validation step in place and shown to fail on a seeded violation;
   - the aliases are reviewed (R-9).
3. **Secret scanning:** GitHub secret scanning and push protection on; `gitleaks` in CI with a green full-history scan; the bundle scan includes the future `DELIVERY_CODE_KEY*` names.
4. **Pre-existing findings fixed with tests:** F-1, F-2 and F-3 (the ADR-05 behavior change approved under PO-11); F-4 with the immutability trigger and PG-04; PG-08 pgTAP for the service tables.
5. **S-04:** orphan-upload cleanup job.
6. **Email:** delivery runs every minute on staging (PO-10), verified end to end through Mailpit-equivalent logs or a test inbox.
7. **Staging:**
   - an uptime monitor on `/api/health`;
   - the health endpoint reports the correct commit (R-11 fixed);
   - staging is deployed from the Phase 0 merge commit, with the smoke checklist (doc 11 §4.3) passing, **including the signed-in manual checks**.
8. **Stability:** the flaky `tests/e2e/auth.spec.ts:104` is fixed. Nightly CI green for 5 consecutive runs.
9. **Docs:** the stale documents from D1–D6 are updated (PO-12).
10. **Repository:** all work happens in `~/dev/bahayplus` (not iCloud), and the old copy is removed.

---

## 12. Changes to earlier documents

| Document    | Change                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| doc 11      | §2.4 "Show again" → "Generate new code"; reissue keeps history (§4.6 here). §2.6 superseded by §4 here. §3: boolean flags → tri-state (§2 here); `FULFILLMENT_KILL_SWITCH` → `FULFILLMENT_FEATURE_OVERRIDE`. §3.5 superseded by the §2.3 matrix here. §4.2 "impact is contained" **withdrawn** (§6 here). §4.4 deployment record filled in |
| doc 10      | PO-13 to PO-16 recorded as approved; ADR-13 revised; ADR-16 to ADR-18 added; PO-17 to PO-25 added for R-1 to R-9                                                                                                                                                                                                                           |
| doc 06      | Adds `delivery_verification_exceptions`, `fulfillment_stops.verification_method`, `request_fulfillment_drafts.revision`, `quotations.draft_revision`, the four permissions, `set_feature_state`, `feature_state`                                                                                                                           |
| doc 07      | T-31 escalated; T-32 to T-37 added                                                                                                                                                                                                                                                                                                         |
| doc 08      | SEC-19, SEC-21 and SEC-23 expanded; SEC-24 to SEC-27 and the UNIT-06 parity runner added                                                                                                                                                                                                                                                   |
| doc 09      | Phase 0 replaced by §11 here; exception workflow added to Phase 3                                                                                                                                                                                                                                                                          |
| docs 04, 05 | Acceptance criteria updated for feature states, exceptions and re-quotation                                                                                                                                                                                                                                                                |
