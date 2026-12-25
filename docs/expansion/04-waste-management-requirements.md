# 04 · Waste Management & Garbage Hauling — Requirements

**Status:** discovery draft, 2026-12-25. Not approved and not implemented.
**Working names:** "Hakot+" stays a marketing label. It is a service division inside Bahay+, not a separate app.

**Legend:**

- **[V]** verified in the repo. The citation is relative to the repo root.
- **[A]** assumption.
- **[R]** recommendation.
- **[L]** needs independent legal or regulatory verification.

---

## 1. Scope

| #   | Service type                                                     | MVP?                   | Notes                                                                                              |
| --- | ---------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------- |
| W1  | On-demand garbage hauling (one-off pickup from a property)       | **MVP**                | Closest to today's Book Now and quote flow                                                         |
| W2  | Bulky waste removal (furniture, appliances, mattresses)          | **MVP**                | Quote-first because volume varies; photos required                                                 |
| W3  | Construction / renovation debris hauling                         | **MVP**                | Natural cross-sell from renovation projects ([V] `projects` table, `service_transactions.sql:635`) |
| W4  | Recyclable waste collection (segregated recyclables)             | **MVP (one-off)**      | Recurring version is W6                                                                            |
| W5  | Scheduled one-off collection (a future date, a specific window)  | **MVP**                | Same as W1 with a future `scheduled_start`                                                         |
| W6  | Recurring household collection (weekly or monthly)               | **Phase 2**            | Needs a recurrence engine (NEW). See §5                                                            |
| W7  | Route-based bulk collection (one crew, many households, one run) | **DEFER**              | Conflicts with the current worker-overlap and capacity model (§6)                                  |
| W8  | Hazardous, medical, e-waste, chemical or asbestos waste          | **EXCLUDED / BLOCKED** | Regulated transport and treatment. Blocked pending [L] review                                      |

## 2. Request data (household side)

New request fields, which map to a proposed `waste_job_details` table (see doc 06):

- **Waste classification (multi-select, closed list).** This is a product decision; the values must not be read as legal classes.
  - `household_mixed`;
  - `biodegradable`;
  - `recyclable`;
  - `residual`;
  - `bulky`;
  - `garden`;
  - `construction_debris`;
  - `e_waste_small` (BLOCKED, [L]).
- **Estimated volume:** a closed list (`bags_1_5`, `bags_6_15`, `pickup_load`, `small_truck`, `large_truck`) and, optionally, a free number of sacks.
- **Estimated weight (optional):** a range bucket, not an exact figure. [A] Households cannot weigh waste.
- **Item list for bulky waste:** short lines (description and quantity), shaped like `quotation_lines`.
- **Access notes:**
  - floor and whether there is an elevator;
  - carry distance;
  - gate or parking constraints;
  - whether helpers are needed.
- **Photos (required for bulky and debris):** stored in `household-files` under a new entity type ([V] the entity-type allow-list is at `service_transactions.sql:1262-1264`, and storage path validation at `:1361-1379`).
- **Segregation attestation:** a checkbox confirming the waste is segregated and that no hazardous items are included. The attestation is stored with a timestamp, because it is needed if there is a later dispute.
- **Preferred date or window:** reuses `service_requests.preferred_date` ([V] `:58`) and `bookings.scheduled_start/end` ([V] `:185-186`).
- **Pickup location:** the household's own property ([V] `properties`, `households.sql:70-91`). There is no free-text pickup address in the MVP, so the existing address-privacy model applies unchanged ([V] `booking_location()` `:1154-1169`).

## 3. Provider side

- **Capabilities a provider declares:**
  - accepted waste classes;
  - maximum load per trip;
  - vehicle types;
  - whether helpers are offered;
  - disposal facilities used.

  These go in a new table, `provider_waste_capabilities`. It is NEW, because `provider_services` has only `pricing_model`, `unit_label` and `duration_minutes` ([V] `marketplace_trust.sql:148-166`).

- **Pricing:** reuses the existing pricing models ([V] `:154`):
  - `per_unit` (per sack or per truckload);
  - `fixed`;
  - `starting_at`;
  - `quote_only`, for bulky waste and debris.

  Quotations reuse versioned and immutable `quotations` and `quotation_lines` ([V] `service_transactions.sql:78-171`). The provider can quote extra items found on site only through a **new quotation version before work starts**. [R] Do not add a mid-job price-change path in the MVP.

- **Eligibility and verification:** reuses `verification_requests` and `verification_items` ([V] `marketplace_trust.sql:244-285`). The current item types are:
  - `business_registration`;
  - `mayors_permit`;
  - `bir_registration`;
  - `government_id`;
  - `professional_license`;
  - `nbi_clearance`;
  - `insurance`.

  ([V] `:273-274`). **EXTEND:** add waste-specific item types:
  - `lgu_hauler_permit`, [L];
  - `vehicle_registration` (LTO OR/CR);
  - `denr_transporter_registration`, required only if hazardous waste is ever allowed, [L].

  The check constraint is replaced, which is additive: it widens the allowed values.

- **Category gating [R]:** a provider can list a waste category only when its current verification includes the required item types. This is NEW logic and extends `is_listed_provider()` ([V] `:299-310`) with a per-category requirement map.

## 4. Fulfillment and evidence

| Step                    | Mechanism                                                                                                                                                                                                        | Classification |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Booking confirmed       | `transition_booking('confirm')` ([V] `:338-390`)                                                                                                                                                                 | EXISTS         |
| Work order and crew     | `create_work_order` and `assign_work_order` ([V] `:1001-1086`)                                                                                                                                                   | EXISTS         |
| En route                | Work order status `en_route` ([V] `:946`)                                                                                                                                                                        | EXISTS         |
| **Collection evidence** | Before and after photos at pickup ([V] file purposes `before_photo` and `after_photo`, `:1265-1267`), plus a collected-volume field and a collection timestamp                                                   | EXTEND         |
| **Disposal**            | Disposal facility (from the provider's list), disposal time, and a disposal receipt or weighbridge ticket photo                                                                                                  | NEW            |
| Completion gate         | Today: notes or an after photo ([V] `operations_portals.sql:574-577`). For waste: collection evidence is required. [R] Disposal evidence is required for debris and bulky waste and optional for household waste | EXTEND         |
| Customer confirmation   | `confirm_booking_completion` → dispute ([V] `service_transactions.sql:431-456`; dispute trigger `operations_portals.sql:698-713`)                                                                                | EXISTS         |
| Review                  | `submit_review` after completion ([V] `marketplace_trust.sql:692`)                                                                                                                                               | EXISTS         |

**Disposal facility record (NEW).** A provider-maintained list with these fields:

- name;
- type: `mrf`, `sanitary_landfill`, `junkshop`, `transfer_station` or `other`;
- LGU or locality;
- optional permit or reference number;
- an `is_verified_by_platform` flag, set by admin review.

[A] There is no authoritative public API for this list, so it is self-declared and admin-reviewed.

## 5. Recurring collection (Phase 2)

- **Today:**
  - [V] **Bookings have no recurrence.** There is no rule table, no series ID, and nothing generates bookings.
  - [V] Bills have a proven idempotent monthly generator. `bill_accounts.is_recurring` and `due_day` are at `bills_budgets.sql:95-121`. `generate_bills_for_account` (`:382-419`) uses `on conflict (bill_account_id, period_key) do nothing`, with bounded catch-up.
- **[R] Proposal:** a `service_schedules` table, modelled on that generator.
  - **Fields:**
    - household;
    - organization;
    - provider_service;
    - property;
    - a constrained rule: weekly on weekday(s) or every N weeks, with a time window;
    - start date;
    - end date;
    - status: `active`, `paused` or `ended`.
  - **Generation:** a daily job (the existing job runner, [V] pg_cron runs `run_daily_reminder_sync`, `1000:809` and `1000:840`; **the bills generator's catch-up behavior is not inherited**, see doc 13 §2.7) creates bookings **14 days ahead**. Each booking gets the idempotency key `schedule:<id>:<date>`, and the existing unique index ([V] `service_transactions.sql:205`) makes reruns safe.
  - **Generated bookings:** each one is an ordinary booking. Reminders, notifications, work orders, evidence and reviews all work unchanged.
  - **Skips and exceptions:** handled by cancelling one generated occurrence, using the existing cancel-with-reason.
- **Payment:** [V] "Recurring service payments" is **explicitly out of scope** (`docs/architecture/08-implementation-phases.md`, "Explicitly out of scope"). Recurring collection is therefore scheduling only. Payment stays off-platform per occurrence. **This needs product-owner confirmation.**

## 6. Constraints in the current model that affect waste

1. [V] **Worker overlap:**
   - The exclusion constraint `work_order_assignments_no_overlap` (`service_transactions.sql:971`) stops a worker holding two active assignments whose windows overlap.
   - The Phase 9 rewrite keeps the assignment **active after completion** (`operations_portals.sql:547-548` comment; only `cancelled` releases it at `:581-583`).
   - So one crew cannot be assigned many short pickups whose windows overlap. Each pickup's window is blocked for its full scheduled length, even if the job finishes early.
   - Route-based collection (W7) therefore cannot use one work order per household. **DEFER W7.**
2. [V] **Provider capacity:** `provider_has_capacity` counts every overlapping confirmed booking against `concurrent_capacity`, which has a maximum of 50 (`:43`, `:241-253`). This is acceptable for one-off hauling and too small for bulk collection.
3. [V] **Categories and divisions:**
   - `service_categories.division` is constrained to `home`, `pet`, `vehicle` and `renovation` (`marketplace_trust.sql:31`).
   - The same list is hard-coded in TypeScript:
     - `apps/web/lib/config/service-catalog.ts:25`;
     - `packages/validation/src/marketplace/provider.ts:5`;
     - `packages/validation/src/admin/admin.ts:15`.
   - A new `waste` division needs all four changed together. Alternatively, waste categories could sit under `home` (decision **PO-2**).
4. [V] **Notifications:** booking-event notifications exist only for created, confirm, decline, complete, cancel, rescheduled and disputed (`calendar_notifications.sql:845-884`). Work-order `en_route` and `in_progress` changes do **not** notify the household. Waste needs at least "crew on the way" and "collected" (EXTEND).

## 7. Restricted and hazardous waste

- **[R] Hard exclusions in the MVP:**
  - healthcare or medical waste;
  - chemicals and paints in bulk;
  - used oil;
  - batteries in bulk;
  - asbestos;
  - fluorescent lamps in bulk;
  - pesticides;
  - explosives and ammunition;
  - radioactive material;
  - animal carcasses beyond household pets.
- **Enforcement points:**
  - The request form shows the list, and the attestation checkbox is required.
  - Providers can decline with the reason `restricted_item`.
  - On site, the crew can refuse items. This is recorded as a fulfillment event with photos, and the booking proceeds with the remaining items.
  - The quoted price stays fixed; a reduction is handled through a dispute or a new quote.
- **Classification:** [L] Whether the exclusion list matches Philippine hazardous-waste categories must be confirmed by counsel or a DENR-EMB consultant.

## 8. Philippine regulatory questions (all [L])

These are questions, not conclusions. Each needs independent legal verification before launch.

1. **RA 9003 (Ecological Solid Waste Management Act of 2000):**
   - Does a private hauler serving individual households need LGU authorization, a franchise or accreditation, given that collection is primarily an LGU or barangay responsibility?
   - Does that differ by city?
   - Are segregation-at-source rules (no segregation, no collection) the platform's to enforce?
2. **RA 6969 and DENR Administrative Order 2013-22 (hazardous waste):** what registration and manifest requirements apply to transporters? This confirms whether the W8 exclusion is enough to stay outside that regime.
3. **Disposal-site legality:** must haulers dispose only at LGU-designated MRFs, transfer stations or sanitary landfills? Is the platform exposed if a listed provider dumps illegally? This is the reason disposal evidence matters.
4. **Construction debris:** do LGU permits apply to hauling or disposing of construction and demolition waste?
5. **Vehicles:** LTO registration, LTFRB franchise questions for for-hire trucks, and any LGU truck-ban hours (for example, Metro Manila).
6. **RA 11898 (Extended Producer Responsibility Act of 2022):** does it affect recyclables collection or reporting?
7. **RA 10173 (Data Privacy Act):** the lawful basis for photos of the property and its waste, and retention periods.
8. **Consumer protection (RA 7394) and platform liability:** what disclaimers are needed for the provider's handling of waste after collection?

## 9. Acceptance criteria (MVP, W1–W5)

1. A household with `services.book` can request a waste pickup for one of its own active properties with these details:
   - classification;
   - volume;
   - photos;
   - attestation.

   A household without `services.book` gets `forbidden` ([V] the pattern is at `service_transactions.sql:282-284`).

2. Only verified providers that hold the waste item types and serve the property's locality appear in search ([V] `provider_serves`, `marketplace_trust.sql:189-202`).
3. Quote-only waste services cannot be booked through Book Now ([V] constraint at `marketplace_trust.sql:165`).
4. A work order for a waste booking cannot complete without collection evidence. For debris and bulky waste, it also cannot complete without disposal evidence.
5. Evidence files cannot be deleted or replaced once the work order is completed (NEW guard; see doc 07, T-07).
6. The household receives "crew on the way", "collected" and "completed" notifications.
7. The household can confirm or dispute, and a dispute opens an admin case ([V] existing).
8. Nothing changes for existing categories. The existing E2E suites and CI stay green.
9. (Revised by doc 12, §2: feature states.) New waste requests and listings follow the doc 12, §2.3 action matrix: refused under `paused` and `emergency_stop`; under `paused`, existing quotations can still be accepted and bookings fulfilled; under `emergency_stop`, only cancellation, disputes, history and recovery of started jobs remain. Original criterion: waste requests and listings are refused while `feature.fulfillment.master` or `feature.waste.requests` / `feature.waste.provider_listing` is off (checked in SQL, server and UI). Turning them off never blocks progressing or completing existing waste bookings (ADR-13, doc 11, §3.5).
10. Quote-stage details are saved as a versioned draft (partial validation). Acceptance materializes them atomically into the typed tables. An invalid or expired draft fails acceptance without side effects (ADR-03, doc 11, §1).
11. Changing a draft after a quotation is sent makes that quotation unacceptable (`requote_required`) until the provider re-quotes. Draft retention never extends a quotation's validity.
12. (Doc 13.) Waste features start `disabled`. A waste service can't be booked or requested through the legacy booking paths, and a provider can't move a service into a waste category unless listing is `enabled`. While paused, recurring generation is suspended, nothing is backfilled on resume, and affected households are notified.
