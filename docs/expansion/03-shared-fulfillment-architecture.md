# 03 · Shared Fulfillment Architecture

**Status:** discovery draft, 2026-12-25. Needs product-owner approval before any implementation.
**Legend:** **[V]** verified in the repo · **[A]** assumption · **[R]** recommendation

## 1. Question

Can waste hauling and parcel delivery both be carried by **extending** the existing chain:

`service_request → quotation → booking → work_order → assignment → completion → review`

instead of building a parallel system?

**Answer [R]: yes.** The extension is small and typed. Bookings and work orders stay the **only** transaction and dispatch records. Four additions are needed:

1. a 1:1 **fulfillment profile** on a booking;
2. ordered **stops**;
3. an append-only **fulfillment event** log;
4. later, a **service schedule** generator for recurring work.

Nothing existing is renamed, dropped or re-typed.

## 2. What already carries the weight [V]

| Need                                | Existing mechanism                                                                                                                                                         | Evidence                                                                           |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Customer ↔ provider transaction     | `bookings`, with household and org ownership, idempotency key, agreed PHP amount, schedule window                                                                          | `marketplace_trust.sql:315-329`, extended at `service_transactions.sql:176-206`    |
| Price discovery                     | Versioned quotations, immutable once sent, atomic acceptance into a booking                                                                                                | `service_transactions.sql:78-171`, `:583-630`                                      |
| State machine with authority checks | `transition_booking` (side-aware; row lock; capacity check on confirm), `reschedule_booking`, `confirm_booking_completion`                                                 | `:338-456`                                                                         |
| Dispatch                            | `work_orders` (status includes `en_route`), `work_order_assignments` with a worker-overlap exclusion constraint, checklists                                                | `:936-989`, `:1001-1151`                                                           |
| Evidence-gated completion           | Completion requires notes or an `after_photo`/`evidence` file; the booking follows the work order                                                                          | `operations_portals.sql:549-591`                                                   |
| Append-only timeline                | `booking_events`, with update and delete revoked; written only by definer functions                                                                                        | `service_transactions.sql:213-238`                                                 |
| Notifications from events           | A trigger on `booking_events` creates in-app and email notifications with dedupe keys                                                                                      | `calendar_notifications.sql:845-884`                                               |
| Reminders                           | Reminders before a booking, driven by status and schedule changes                                                                                                          | `calendar_notifications.sql:707-733`                                               |
| Private evidence files              | `household-files` bucket (private, MIME and size limits); path-scoped storage policies; work-order files reachable by both sides                                           | `household_registry.sql:250-268`, `:394-426`; `service_transactions.sql:1262-1379` |
| Disputes                            | Auto-opened from `completion_disputed`; admin resolution is audited and notified                                                                                           | `operations_portals.sql:679-748`                                                   |
| Provider trust                      | Verification requests and items with expiry; `is_listed_provider` gate; locality-normalized service areas                                                                  | `marketplace_trust.sql:171-310`                                                    |
| Recurring generation (pattern only) | Monthly bill generation, idempotent on `(account, period_key)`, bounded catch-up                                                                                           | `bills_budgets.sql:382-433`                                                        |
| Delivery-ish precedent              | `deliveries` for purchase orders: status, attempts, `failure_reason`, `received_by`. It is a **mutable single row with no event history**, so it is not a chain of custody | `operations_portals.sql:195-211`, `:420-462`                                       |

## 3. What does not fit today [V]

1. **One location per job.**
   - A booking has a single `property_id` that must belong to the household (`service_transactions.sql:180`, `:199`).
   - `booking_location()` and `work_order_location()` return only that property (`:1154-1169`; `operations_portals.sql:531-545`).
   - There is no pickup/drop-off pair and no ad-hoc address.
2. **No third-party contact.** No table holds a recipient who is not a Bahay+ user.
3. **No service-specific details.**
   - Bookings hold free-text `customer_notes` plus optional asset, pet or vehicle links.
   - There is nowhere typed to put waste class, volume, parcel size or declared value.
4. **Completion is one gate per work order.** It cannot express "every stop is done, each with its own proof".
5. **Evidence is mutable.**
   - `files_delete` allows deletion by anyone with manage access to the entity (`service_transactions.sql:1332`).
   - For a work order, that means the dispatcher or the assigned worker (`:1290-1294`).
   - The status of the work order is not checked, and the worker's assignment stays active after completion (`operations_portals.sql:547-548`, `:581-583`). So evidence can be deleted after completion.
6. **No recurrence for bookings.**
7. **Worker-overlap and capacity rules assume one job at a time per worker,** and at most 50 concurrent bookings per provider (`service_transactions.sql:43`, `:241-253`, `:971`). Routes with many stops would break those rules.
8. **No progress notifications.** The household gets no notification for work-order progress, such as en route or picked up (`calendar_notifications.sql:860-871` covers booking event kinds only).

## 4. Alternatives considered

| Option                                                                   | Summary                                                                                                                                                                                  | Pros                                                                                                                       | Cons                                                                                                                                                                                                                                          | Verdict   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| **A. Columns on `bookings`**                                             | Add `pickup_*`, `dropoff_*`, `waste_*` and `parcel_*` columns                                                                                                                            | No new joins                                                                                                               | Bloats a hot table used by all categories. Needs nullable columns with cross-column checks. RLS on `bookings` would then expose recipient PII to every reader of a booking, including assigned workers on unrelated categories (`:1209-1213`) | Reject    |
| **B. JSONB `details` column on `bookings`**                              | One `details jsonb` column, validated by Zod                                                                                                                                             | Flexible, one migration                                                                                                    | No database constraints on money, enums or hazardous exclusions. Same PII exposure as A. Hard to index or redact                                                                                                                              | Reject    |
| **C. Typed side tables keyed by booking (recommended)**                  | `booking_fulfillments` (1:1, `kind`) + `waste_job_details` / `parcel_job_details` (1:1) + `fulfillment_stops` (1:N) + `fulfillment_events` (append-only) + (Phase 2) `service_schedules` | Additive. Typed constraints. Separate RLS with stricter PII rules. Existing flows untouched when no fulfillment row exists | More tables. Definer functions need to join them                                                                                                                                                                                              | **Adopt** |
| **D. Generic "service order" engine replacing bookings and work orders** | New core abstraction, migrate bookings into it                                                                                                                                           | Clean model in theory                                                                                                      | A rebuild. Breaks every existing flow and test. Violates the constraints                                                                                                                                                                      | Reject    |
| **E. Separate Hakot+ / Hatid+ apps or services**                         | Standalone apps or microservices                                                                                                                                                         | Team autonomy                                                                                                              | Duplicates identity, RLS, marketplace and notifications. Explicitly forbidden at this stage                                                                                                                                                   | Reject    |

**Why C is not "overly generic":**

- `fulfillment_stops` and `fulfillment_events` are justified by **two concrete consumers** with the same shape:
  - waste: pickup → disposal facility;
  - parcel: pickup → destination, plus an optional return.
- `kind` is a closed enum (`waste`, `parcel`), not a plugin system.
- Per-kind details stay in per-kind typed tables.
- A third service category should earn its own details table only when it arrives.

## 5. Recommended model (Option C)

```
bookings (existing) ──1:1── booking_fulfillments(kind: waste|parcel, attempt_policy…)   [delivery_codes per dropoff stop: doc 11 §2]
     │                          ├──1:1── waste_job_details   (classes[], volume_band, attestation_at, disposal_required…)
     │                          ├──1:1── parcel_job_details  (service_type, parcel_type, dims, weight_band, declared_value_centavos, attestation_at…)
     │                          ├──1:N── fulfillment_stops   (seq, role: pickup|dropoff|disposal|return, property_id XOR address snapshot, contact_name/phone, status)
     │                          └──1:N── fulfillment_events  (append-only: stop_id, kind, actor_side, evidence file ids, payload, created_at)
     │
service_requests (existing) ──1:1── request_fulfillment_drafts (same detail payload before a quote is accepted; copied into the booking on accept)
work_orders (existing) ── completion gate extended: if booking has a fulfillment ⇒ all stops terminal + per-kind evidence
files (existing) ── entity_type += 'fulfillment_stop' (evidence per stop); delete blocked once referenced by an event or WO completed
service_schedules (Phase 2) ── generates ordinary bookings 14 days ahead (idempotency key 'schedule:<id>:<date>')
provider_waste_capabilities / disposal_facilities (waste only)
```

### 5.1 Request → booking

There are two entry points, and both already exist:

1. **Book Now** (`request_booking`, `service_transactions.sql:265-319`). [R] Add a sibling, `request_fulfillment_booking(p_household, p_service, p_payload jsonb, p_idempotency_key)`. It:
   - performs the same checks;
   - calls the same capacity logic;
   - in **one transaction**, inserts the booking, the fulfillment, the details and the stops.

   The existing `request_booking` is not modified.

2. **Quote request** (`create_service_request`, `:461-495`). It stores a `request_fulfillment_drafts` row next to the request: JSONB validated by Zod (**approved, ADR-03; design in doc 11, §1**). On `decide_quotation('accepted')` (`:583-630`), the shared SQL finalizer `private.materialize_fulfillment` turns the draft into the typed tables **in the same transaction** and clears the draft payload. Book Now uses the same finalizer, so there is one implementation. This needs a **guarded addition** to `decide_quotation`:
   - when a draft exists, materialize it, and fail atomically with `draft_invalid` or `draft_expired`;
   - otherwise, do nothing.

   The function body is replaced with `create or replace`, which is not destructive, but it **is a behavior change to a core function**. It must have regression tests on the no-draft path.

### 5.2 Location and stops

- **Stop location:** each stop is either a `property_id` belonging to the booking's household, or an **address snapshot** (validated like `properties`, `households.sql:70-91`). A check constraint ensures it is exactly one of the two.
- **Snapshot, not reference:** later edits to a property do not rewrite custody history.
- **Access:** through the definer function `booking_stops(p_booking)`, which mirrors the status gate in `booking_location()` and returns only localities before confirmation (doc 05, §4).
- **No grant:** `fulfillment_stops` has **no SELECT grant** to `authenticated`.

### 5.3 Capability matching

- **Waste:** match on `provider_services.category_id` + `provider_serves()` locality (EXISTS) + `provider_waste_capabilities` (classes, max load) (NEW).
- **Parcel:** match on category + `provider_serves()` for **both** pickup and destination localities. [R] A provider must serve both ends. This is EXTEND: today `provider_serves` checks one locality (`marketplace_trust.sql:189-202`); call it twice.
- **Verification:** category-specific required verification items (NEW map; see doc 04, §3).

### 5.4 Assignment and dispatch

- **MVP:** one work order per booking, as today ([V] `num_nonnulls(booking_id, project_id) = 1`, `service_transactions.sql:953`). Stops are executed in sequence within that work order.
- **Overlap problem:**
  - The overlap exclusion (`:971`) stays.
  - [R] **Fix the pre-existing "active after completion" behavior** so that completion releases the time window.
  - Proposal: add an `ended_at` column, and narrow the exclusion to `active and ended_at is null`. Worker history is kept through `worker_id` plus `active`.
  - This must be verified against `tests/security` worker-history tests before changing it. **ADR-05**.
- **DEFER:** route batching (many bookings in one run). This needs a `work_order_bookings` join or a "run" entity, plus a relaxed `num_nonnulls` check.

### 5.5 Fulfillment state transitions

- **Booking and work-order states:** unchanged (doc 05, §3).
- **Stop status:** `pending → arrived → completed | failed | skipped`.
- **How events are recorded:** only through a definer function `record_fulfillment_event(p_stop, p_kind, p_payload, p_file_ids uuid[])`, which:
  - checks that the actor is the assigned worker or a dispatcher (`is_assigned_worker`, `has_organization_permission('work_orders.manage')`);
  - checks that the work order is open;
  - validates kind against stop role and current stop status (a closed transition table);
  - requires evidence per kind;
  - locks the stop row, so concurrent events serialize;
  - takes an idempotency key per event (offline retries, §7);
  - inserts the event;
  - updates `stop.status`;
  - optionally drives work-order status (first `picked_up` → `in_progress`).

### 5.6 Recurring schedules (Phase 2)

See doc 04, §5. Generated bookings are ordinary bookings with a `schedule_id` (a new nullable FK column on `bookings`, which is additive). Every downstream feature works unchanged.

### 5.7 Notifications

- **Category:** `notification_category()` maps `fulfillment.*` to `bookings` ([V] the category list is at `operations_portals.sql:498-526`). No new preference category is needed in the MVP.
- **Household events [R]:**
  - `fulfillment.en_route`;
  - `fulfillment.picked_up` / `collected`;
  - `fulfillment.delivered`;
  - `fulfillment.attempt_failed`;
  - `fulfillment.returned`;
  - `fulfillment.exception`.
- **Mechanism:** a trigger on `fulfillment_events`, like `booking_events_notify` (`calendar_notifications.sql:884`), with a dedupe key per event.
- **Recipients who are not users:** they get **no** notifications in the MVP, because there is no SMS vendor.

### 5.8 Audit

- **Custody:** custody events are their own append-only audit trail (`fulfillment_events`, with update and delete revoked, like `booking_events` at `service_transactions.sql:227`).
- **Sensitive admin actions:** write to `audit_logs` through `private.write_audit` (`audit_logs.sql:49`). These include:
  - admin reads of stop PII during a dispute;
  - redaction runs;
  - category verification-map changes.

## 6. Future integration boundaries (ports, not implementations)

| Port                           | Purpose                                                       | Existing precedent                                                                                   |
| ------------------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `CourierPort`                  | Create a shipment, get labels and tracking with a 3PL courier | `PaymentProvider` port + sandbox (`modules/payments`; `docs/architecture/10-payments-and-wallet.md`) |
| `GeocodingPort`                | Distance pricing and coordinates for stops                    | Decision Q6 open (`09-risks-and-decisions.md`)                                                       |
| `SmsPort` (existing interface) | Delivery code to the recipient; "rider arriving"              | SMS interface and queue exist; vendor Q2 open (launch report §5)                                     |
| `LocationPingPort`             | Live rider location (DEFER)                                   | —                                                                                                    |

Each port gets a labelled local sandbox, as payments does. The production adapter stays disabled until the related contracts and decisions are in place.

## 7. Offline and poor network

- **PWA today [V]:** offline page; caches only public static assets (launch report §2, PWA 3/3; `apps/web/components/pwa/*`). Server actions need a connection.
- **Worker app [R]:** custody events carry a client-generated idempotency key. The UI queues an event and its photo locally (IndexedDB) and retries.
  - The server rejects duplicates by `(stop_id, idempotency_key)`.
  - The server records `client_recorded_at` separately from `created_at`, so late sync is visible and cannot be used to backdate.
- **Scope:** the MVP can ship without an offline queue (show "retry"), but the idempotency key must exist from day one.

## 8. Smallest-change summary

| Layer       | Change                                                                                                                                                                                                                                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database    | About 7 new tables; 3 widened check constraints (division, file entity type, verification item type); 1 nullable FK column (`bookings.schedule_id`, Phase 2); 4–5 new definer functions; 2 guarded `create or replace` changes (`decide_quotation`, `update_work_order_status`); 1 fix (assignment release) |
| Modules     | New `modules/fulfillment` (domain: stop and event transition tables mirrored from SQL, like `modules/bookings/domain/lifecycle.ts`; application: queries and commands)                                                                                                                                      |
| Validation  | `packages/validation/src/fulfillment/*` (Zod for stops, waste and parcel details); widen `DIVISIONS`                                                                                                                                                                                                        |
| UI          | Category-specific request steps in the existing services and booking flow; stop and evidence panels in the provider and worker work-order pages; a timeline on the household booking page                                                                                                                   |
| Not changed | Identity, household/org/platform roles, payments, bills, registry, supplier portal, existing categories' flows                                                                                                                                                                                              |
