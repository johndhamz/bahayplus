# 02 · Feature Gap Analysis

**Classes:**

- **EXISTS:** reuse as-is.
- **EXTEND:** needs enhancement.
- **NEW:** a genuinely new capability.
- **DEFER:** not in the MVP.
- **BLOCKED:** waits on a decision, a dependency or regulatory approval.

**Path shorthand:** `0900:265` means `supabase/migrations/20261025000900_service_transactions.sql`, line 265. All evidence is at commit `0a64dd6`.

## A. Marketplace and discovery

| #   | Capability                                             | Class  | Evidence                                                                                                                                                                                                                            | Notes                                                                                     |
| --- | ------------------------------------------------------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A1  | Waste and parcel categories                            | EXTEND | `service_categories.division` check `0800:31`; TS unions `apps/web/lib/config/service-catalog.ts:25`, `packages/validation/src/marketplace/provider.ts:5`, `packages/validation/src/admin/admin.ts:15`; admin create `1100:908-945` | New divisions `waste` and `logistics` (widen 4 places), or categories under `home` (PO-2) |
| A2  | Provider service listing and pricing models            | EXISTS | `provider_services` `0800:148-166` (`fixed`, `starting_at`, `hourly`, `per_unit`, `quote_only`)                                                                                                                                     | Per sack, per truckload or per zone fits `per_unit` + `unit_label`                        |
| A3  | Locality coverage match (one locality)                 | EXISTS | `service_areas` + `provider_serves()` `0800:171-202`; `normalize_locality` `0800:73`                                                                                                                                                | Waste pickup                                                                              |
| A4  | Coverage match for both ends of a delivery             | EXTEND | Same function, called once today                                                                                                                                                                                                    | Call it for pickup **and** destination                                                    |
| A5  | Waste capability profile (classes, max load, vehicles) | NEW    | Nothing in `provider_profiles` `0800:88-110` or `provider_services`                                                                                                                                                                 | `provider_waste_capabilities`                                                             |
| A6  | Disposal facility registry                             | NEW    | —                                                                                                                                                                                                                                   | Provider-declared, admin-reviewed                                                         |
| A7  | Category-specific verification requirements            | EXTEND | `verification_items.item_type` check `0800:273-274`; `is_listed_provider` `0800:299-310` (not category-aware)                                                                                                                       | Add item types and a category → required-items map                                        |
| A8  | Urgent discovery for waste or parcels                  | DEFER  | `search_urgent_providers` `1000:1069`                                                                                                                                                                                               | Not needed for the MVP                                                                    |

## B. Request, quotation, booking

| #   | Capability                                                                            | Class         | Evidence                                                                                      | Notes                                                                   |
| --- | ------------------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| B1  | Quote request with versioned, immutable quotations                                    | EXISTS        | `0900:49-171`, `:461-630`                                                                     | Bulky waste, debris, bulky parcels                                      |
| B2  | Book Now with capacity and idempotency                                                | EXISTS        | `request_booking` `0900:265-319`; idempotency index `:205`                                    | Simple pickups                                                          |
| B3  | Typed service details (waste class, volume, parcel size, declared value, attestation) | NEW           | Bookings hold only `customer_notes` and asset/pet/vehicle links (`0900:179-197`)              | `waste_job_details`, `parcel_job_details`                               |
| B4  | Details captured at quote-request time and carried to the booking                     | EXTEND        | `decide_quotation` inserts the booking `0900:621-626`                                         | Copy draft details on accept (guarded change)                           |
| B5  | Multiple stops and ad-hoc addresses                                                   | NEW           | One `property_id` per booking `0900:180`, `:199`                                              | `fulfillment_stops`                                                     |
| B6  | Non-user recipient contact                                                            | NEW           | —                                                                                             | In stops; PII-gated                                                     |
| B7  | Booking states                                                                        | EXISTS        | `0900:176-178`, `:338-390`                                                                    | No new booking statuses (doc 03)                                        |
| B8  | Reschedule                                                                            | EXISTS        | `0900:392-429`                                                                                |                                                                         |
| B9  | Cancellation with reason                                                              | EXISTS        | `0900:362-387`                                                                                | Customer cannot cancel after `in_progress`; this protects custody       |
| B10 | Cancellation-abuse signals                                                            | NEW           | No limit on booking actions (`apps/web/lib/security/rate-limit.ts:9-17`)                      | Counts for admins; rate-limit booking creation                          |
| B11 | Duplicate-booking prevention beyond the idempotency key                               | EXTEND        | Only `(household_id, idempotency_key)` is unique                                              | Soft warning on the same provider, same property and overlapping window |
| B12 | Recurring bookings                                                                    | NEW (Phase 2) | No recurrence on bookings; pattern exists in `0700:382-433`                                   | `service_schedules`                                                     |
| B13 | Recurring payment                                                                     | BLOCKED       | Out of scope (`docs/architecture/08-implementation-phases.md`); no live PSP (`1200`, sandbox) | Off-platform per occurrence                                             |
| B14 | Cash on delivery by the rider                                                         | BLOCKED       | Payments not live; legal                                                                      | PO-9                                                                    |
| B15 | Distance-based pricing                                                                | BLOCKED       | Maps decision Q6 open (`docs/architecture/09-risks-and-decisions.md`)                         | Zone bands from locality instead (EXTEND)                               |

## C. Dispatch and fulfillment

| #   | Capability                                              | Class           | Evidence                                                                                   | Notes                                            |
| --- | ------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| C1  | Work order from a booking; assign a worker; checklist   | EXISTS          | `0900:936-1151`                                                                            |                                                  |
| C2  | `en_route` state                                        | EXISTS          | `0900:946`; `1100:565-566`                                                                 |                                                  |
| C3  | Per-stop progress and custody events                    | NEW             | Only work-order-level status exists; `deliveries` (`1100:195-211`) is a mutable single row | `fulfillment_events` (append-only)               |
| C4  | Completion gate: all stops terminal + per-kind evidence | EXTEND          | Current gate `1100:574-577`                                                                | Applies only when a fulfillment exists           |
| C5  | Release the worker window and PII access on completion  | EXTEND (fix)    | F-2 and F-3: `1100:547-548`, `:581-583`; exclusion `0900:971`                              | Pre-existing; needed for multi-job days          |
| C6  | Route batching (one run, many bookings)                 | DEFER           | `num_nonnulls(booking_id, project_id) = 1` `0900:953`                                      |                                                  |
| C7  | Delivery code (OTP) verification                        | NEW             | —                                                                                          | Hashed, relayed by the sender                    |
| C8  | Failed-attempt policy and return to sender              | NEW             | `deliveries.attempts` precedent `1100:203-205`, `:452-455`                                 | Event kinds plus a return stop                   |
| C9  | Disposal evidence (facility, ticket photo)              | NEW             | —                                                                                          |                                                  |
| C10 | Live GPS tracking                                       | DEFER           | —                                                                                          |                                                  |
| C11 | Offline capture with retry                              | EXTEND          | SW caches static assets only (`apps/web/public/sw.js`); offline banner only                | Idempotency keys from day one; local queue later |
| C12 | Courier API integration (branch drop-off, tracking)     | DEFER / BLOCKED | No partnership [A]                                                                         | `CourierPort` later                              |

## D. Evidence, files, privacy

| #   | Capability                                                    | Class            | Evidence                                                                                                 | Notes                                            |
| --- | ------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| D1  | Private bucket, path-bound policies, magic bytes, signed URLs | EXISTS           | `0600:394-426`; `0900:1361-1379`; `modules/files/application/files.ts:15,68-131`                         |                                                  |
| D2  | File entity for stops and events                              | EXTEND           | entity-type check `0900:1262-1264`; `check_file_entity` `0900:1334-1359`; storage path check `0900:1373` | Add `fulfillment_stop`                           |
| D3  | Evidence immutability                                         | EXTEND (fix)     | F-1: `files_delete` `0900:1332`; no status check `0900:1290-1294`                                        | Block delete after completion or once referenced |
| D4  | Evidence integrity metadata (hash, capture time)              | NEW              | `files` has no hash column (`0600:250-266`)                                                              | SHA-256 recorded at registration                 |
| D5  | Address reveal gated by status                                | EXISTS (pattern) | `booking_location` `0900:1154-1169`                                                                      | Reuse for `booking_stops()`                      |
| D6  | Recipient PII redaction and retention                         | NEW              | —                                                                                                        | Scheduled job; PO-8                              |
| D7  | Orphan upload cleanup (S-04)                                  | EXTEND           | No job exists                                                                                            | More uploads make this urgent                    |

## E. Notifications, audit, disputes, reviews

| #   | Capability                                              | Class   | Evidence                                        | Notes                                                          |
| --- | ------------------------------------------------------- | ------- | ----------------------------------------------- | -------------------------------------------------------------- |
| E1  | In-app and email pipeline, dedupe, preferences, retries | EXISTS  | `1000:104-460`                                  |                                                                |
| E2  | Fulfillment progress notifications                      | EXTEND  | Booking-event kinds only `1000:845-884`         | Trigger on `fulfillment_events`                                |
| E3  | Timely email delivery                                   | BLOCKED | Deliver cron is daily `apps/web/vercel.json:10` | Pro plan or pg_net, PO-10                                      |
| E4  | SMS to the recipient                                    | BLOCKED | Vendor Q2 open; SMS disabled `1000:117-120`     |                                                                |
| E5  | Booking timeline                                        | EXISTS  | `booking_events` `0900:213-238`                 | Add an immutability trigger (F-4)                              |
| E6  | Work-order and evidence audit trail                     | NEW     | F-5                                             | Fulfillment events cover new kinds; work-order events optional |
| E7  | Disputes                                                | EXISTS  | `1100:679-748`                                  |                                                                |
| E8  | Admin view of stops and events for disputed bookings    | EXTEND  | Disputed-booking policies `1100:1042-1047`      | Audited reads                                                  |
| E9  | Reviews                                                 | EXISTS  | `0800:331-360`, `:692`                          |                                                                |

## F. Platform, regulatory, operations

| #   | Capability                                        | Class     | Notes                                        |
| --- | ------------------------------------------------- | --------- | -------------------------------------------- |
| F1  | Hazardous-waste handling                          | BLOCKED   | Excluded pending legal review (doc 04, §7–8) |
| F2  | LGU hauler permits and courier registration rules | BLOCKED   | Legal verification (docs 04 and 05)          |
| F3  | Terms of Service: liability caps, declared value  | BLOCKED   | Launch blocker #4                            |
| F4  | pgTAP coverage for service tables                 | NEW       | None today (doc 01, §1.9)                    |
| F5  | Move the repo out of iCloud                       | NEW (ops) | Doc 01, §1.3                                 |

## Summary

| Class   | Count                          |
| ------- | ------------------------------ |
| EXISTS  | 15                             |
| EXTEND  | 13                             |
| NEW     | 16                             |
| DEFER   | 4 (C12 is also partly BLOCKED) |
| BLOCKED | 8                              |

**What this means:** the transaction, dispatch, trust, file and notification core already exists. The genuinely new work is concentrated in:

- typed details;
- stops and recipient PII;
- custody events;
- evidence integrity;
- recurrence.

The blockers are almost all **legal or vendor decisions**, not engineering.
