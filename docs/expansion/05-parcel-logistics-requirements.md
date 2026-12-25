# 05 · Parcel Pickup & Delivery — Requirements

**Status:** discovery draft, 2026-12-25. Not approved and not implemented.
**Working names:** "Hatid+" stays a marketing label. It is a service division inside Bahay+, not a separate app.

**Legend:**

- **[V]** verified in the repo.
- **[A]** assumption.
- **[R]** recommendation.
- **[L]** needs independent legal or regulatory verification.

**Baseline assumption [A]:** no courier API access and no commercial partnership exists. Every flow below is fulfilled by **independent local providers** listed on the Bahay+ marketplace, such as messengerial services, "pabili/padala" riders and small van operators, using the provider and worker portals. Third-party courier integration is a future port (doc 03, §8).

---

## 1. Scope

| #   | Flow                                                                                                           | MVP?        | Notes                                                                                                                                  |
| --- | -------------------------------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Door-to-door delivery: from the household's property to a recipient address in the same metro or province      | **MVP**     | The core location-to-location case                                                                                                     |
| P2  | Parcel pickup: from a third-party address (a shop or a friend) to the household's property                     | **MVP**     | Pickup address is not a household property, so it needs a privacy design (§4)                                                          |
| P3  | Courier branch drop-off: the rider takes the household's pre-labelled parcel to a courier branch (LBC, J&T, …) | **MVP**     | Destination is a branch, and the proof is the courier's receipt photo or tracking number. There is no API integration                  |
| P4  | E-commerce return: the rider takes a return parcel to a drop-off point or the seller                           | **MVP**     | A variant of P3. The return label is supplied by the customer                                                                          |
| P5  | Document delivery                                                                                              | **MVP**     | A variant of P1 with a "documents" parcel type and a signature or receipt requirement                                                  |
| P6  | Multi-drop routes (one pickup, many recipients)                                                                | **DEFER**   | Needs a stop sequence of more than two plus per-stop pricing                                                                           |
| P7  | Inter-island / nationwide / international                                                                      | **DEFER**   | Courier partnership territory. International involves customs                                                                          |
| P8  | Cash-on-delivery collection by the rider                                                                       | **BLOCKED** | The rider would handle money on behalf of a third party. [L] Payments are not live ([V] `docs/architecture/10-payments-and-wallet.md`) |

> **Scope change, 2026-12-26 (C-7):** until ADR-14 (the recipient access link) is approved, P1 and P5 are limited to destinations that are the household's own properties. General delivery to third-party recipients is gated by `feature.parcel.third_party_recipient` (doc 11, §2.7).

## 2. Request data

These fields map to proposed tables `parcel_job_details` and `fulfillment_stops` (doc 06).

- **Service type:** `door_to_door`, `pickup_to_home`, `branch_dropoff`, `return_dropoff` or `document`.
- **Pickup stop:**
  - either a household property, referenced by ID, which uses the existing privacy model;
  - or an ad-hoc address snapshot with these fields: address line, barangay, city or municipality, province, postal code, optional coordinates, and notes.

  The validation rules mirror `properties` ([V] `households.sql:70-91`: Philippine bounding box `:81-82`, 4-digit postal code `:79`).

- **Destination stop:** the same structure as the pickup stop, or a courier branch (name, branch address, the courier's reference).
- **Sender:** defaults to the requesting household member. The fields are a display name and a phone number.
- **Recipient (not a Bahay+ user):** name, mobile number, an optional alternate contact, and delivery instructions. **Personal data of a non-user.** See §4.
- **Parcel:**
  - type: `document`, `small_parcel`, `medium_parcel`, `large_parcel` or `bulky`;
  - dimensions (L × W × H cm, optional; required for `bulky`);
  - weight band, or an actual weight if known;
  - quantity of pieces;
  - fragile flag;
  - description (required, ≤ 200 characters).
- **Declared value (PHP, centavos):** [R] capped at a platform limit, for example ₱5,000, pending decision **PO-6**. It is stored in `bigint` centavos with the PHP-only constraint, following the existing money convention ([V] `currency char(3) check (currency = 'PHP')`, for example `service_transactions.sql:88`).
- **Restricted-items attestation:** a required checkbox, with a timestamp (§7).
- **Timing:** ASAP (meaning at least an hour from now, [V] the minimum lead time in `request_booking` `:296-298`) or a scheduled pickup window.

## 3. Lifecycle and chain of custody

The booking keeps its existing coarse states ([V] `requested`, `confirmed`, `in_progress`, `completed`, `cancelled`, `declined`, at `service_transactions.sql:176-178`). The work order keeps its states ([V] `scheduled`, `assigned`, `en_route`, `in_progress`, `completed`, `cancelled`, at `:946`).

**[R] Parcel-specific progress is recorded as append-only `fulfillment_events` against stops (NEW).** No new booking statuses are added.

| Custody event                | Recorded by          | Evidence                                                                                            | Effect                                                                                                                          |
| ---------------------------- | -------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `assigned`                   | dispatcher           | —                                                                                                   | existing `assign_work_order`                                                                                                    |
| `en_route_to_pickup`         | worker               | —                                                                                                   | work order → `en_route` (EXISTS)                                                                                                |
| `arrived_pickup`             | worker               | optional GPS fix, if consented                                                                      | —                                                                                                                               |
| `picked_up`                  | worker               | **required:** parcel photo, plus a sender confirmation code or name                                 | work order → `in_progress`; booking → `in_progress` ([V] the booking-follows-work-order rule, `operations_portals.sql:584-589`) |
| `pickup_failed`              | worker               | reason (closed list) and a photo                                                                    | the dispatcher may reschedule or cancel                                                                                         |
| `in_transit`                 | worker               | —                                                                                                   | informational                                                                                                                   |
| `arrived_destination`        | worker               | —                                                                                                   | —                                                                                                                               |
| `delivered`                  | worker               | **required:** photo, plus a recipient OTP code **or** recipient name and signature image            | stop is terminal                                                                                                                |
| `delivery_attempt_failed`    | worker               | reason (closed list: `recipient_absent`, `wrong_address`, `refused`, `unsafe`, `other`) and a photo | increments the attempt count. The policy allows N attempts (**PO-7**)                                                           |
| `return_to_sender_started`   | dispatcher or worker | reason                                                                                              | adds a return stop that mirrors the pickup stop                                                                                 |
| `returned_to_sender`         | worker               | photo and the sender's confirmation                                                                 | stop is terminal                                                                                                                |
| `dropped_at_branch` (P3, P4) | worker               | **required:** courier receipt photo, plus the tracking number as text                               | stop is terminal                                                                                                                |
| `exception`                  | any provider side    | note and a photo (damaged, lost, tampered)                                                          | flags the booking for review. If the customer disputes, the existing dispute flow applies                                       |

**Completion rule [R]:** the work order can move to `completed` only when **every stop is terminal**. Terminal means `delivered`, `returned_to_sender` or `dropped_at_branch`, each with its required evidence. This is enforced in the database by extending `update_work_order_status` ([V] the current evidence gate is at `operations_portals.sql:574-577`), and it applies only to work orders that have stops.

**Recipient verification (approved 2026-12-26, ADR-11; full design in doc 11, §2):**

- **What it is:** a 6-digit code from a cryptographically secure generator.
  - Stored only as an HMAC-SHA-256 with a server-only key.
  - Bound to one stop and one issue.
  - Single use, expiring, with 5 attempts before lockout.
- **Where it appears:** **only in the requesting household's Bahay+ app.** It is never emailed by default; email notifications say only that the code is ready in Bahay+.
- **"Show again" means reissue**, which invalidates the previous code.
- **Who can't get it:** providers and workers can never retrieve it.
- **Fallback:** name + signature + photo exists only as a dispatcher-authorized exception that the household then confirms (PO-13).
- **Recipients who are not the household (C-7):** the in-app code can't reach them. Until a recipient access mechanism (ADR-14, doc 11 §2.7) is approved and built:
  - `feature.parcel.third_party_recipient` stays off;
  - `door_to_door` and `document` go only to the household's own properties.
- **SMS to recipients:** remains future work (vendor Q2).

## 4. Privacy of addresses and contacts

[V] **Today:**

- The provider sees a customer address only through `booking_location()`, and only for bookings that are `confirmed`, `in_progress` or `completed`, to org members with `bookings.view` or to the actively assigned worker (`service_transactions.sql:1154-1169`).
- Workers get addresses through `work_order_location()` (`operations_portals.sql:531-545`).
- Both functions return **only the household's `properties` row**. They have no concept of a second address or a third-party contact.

**[R] Requirements for parcels:**

1. Stop addresses and recipient contacts live in `fulfillment_stops`. The table has **no direct SELECT grant**, and reads go through a definer function `booking_stops(p_booking)` that applies the same status gate as `booking_location()`.
2. **Before confirmation,** the provider sees only the city or municipality and barangay of each stop. That is enough to quote or accept, and mirrors how `service_requests` shows a request without the address today.
3. **The recipient phone number** is visible only to:
   - the household that created the booking;
   - the provider's `bookings.manage` staff;
   - the **actively assigned** worker, while the work order is not yet completed.

   [R] Hide it from the worker after completion. This goes further than `is_assigned_worker()` today, because the assignment stays active after completion ([V] `operations_portals.sql:547-548`).

4. **Retention:**
   - Recipient name and phone are redacted after N days (**PO-8**, for example 90 days) by a scheduled job, keeping only the city or municipality for history.
   - Delivery photos follow the household's file retention rules.
   - [L] Lawful basis under RA 10173 for processing non-user recipient data.
5. **No public tracking page in the MVP [R].** The recipient gets no link, so there is no unauthenticated access to booking data. All existing policies are `to authenticated` with no anon access ([V] launch report §3). A tokenized recipient tracking link is **DEFER** and needs a threat model of its own.

## 5. Pricing and quotation

Pricing reuses `provider_services.pricing_model` ([V] `marketplace_trust.sql:154`):

- `fixed`, for a flat rate within a city;
- `starting_at`;
- `per_unit`, per km band or per piece;
- `quote_only`, for bulky items.

[A] Distance-based pricing needs geocoding. **Maps are decision Q6, still open** ([V] `09-risks-and-decisions.md`). So for the MVP, pricing uses **zone bands**: same barangay, same city, adjacent city or same province, derived from the stops' normalized localities ([V] `normalize_locality`, `marketplace_trust.sql:73-82`). Anything else is quote-only.

## 6. Cancellation, failure and disputes

- **Cancellation:**
  - [V] Either side can cancel in `requested` or `confirmed`, with a reason (`service_transactions.sql:362`, `:367-369`). Cancelling cascades to open work orders (`:385-387`).
  - [V] Cancellation is **not** possible once `in_progress`.
  - For parcels, `in_progress` begins at pickup. After that, the customer cannot cancel. The only way out is return-to-sender, started by the dispatcher. [R] Keep that rule: it protects custody.
- **Cancellation abuse:** [R] count cancellations per household and per provider in a rolling window. Surface the counts to admins and do not block automatically in the MVP. Rate limits exist as a mechanism ([V] `rate_limits.sql`).
- **Failed delivery:** handled by the attempt policy (**PO-7**), then return-to-sender. A return stop may carry an extra charge only through a **new quotation version** that the customer accepts. [R] Charges must not change silently.
- **Lost or damaged parcel:**
  - The `exception` event records it.
  - The customer disputes through `confirm_booking_completion('disputed')` ([V] `:431-456`), which auto-opens a dispute ([V] `operations_portals.sql:698-713`).
  - [V] Admins can read a disputed booking and its timeline (`operations_portals.sql:1042-1047`). **EXTEND:** admins should also be able to read its stops and custody events.
- **Liability [L]:**
  - Is a listed provider a common carrier under the Civil Code (Art. 1732 onward)? If so, what standard of diligence applies?
  - Is the platform's role marketplace-only?
  - Declared value caps liability only if the terms say so. Terms of Service are not yet drafted ([V] launch blocker #4).

## 7. Restricted items

- **[R] Prohibited list in the MVP** (attested by the sender, and the rider may refuse):
  - cash and negotiable instruments;
  - jewellery above the declared-value cap;
  - firearms, ammunition and explosives;
  - illegal drugs and controlled substances;
  - flammable liquids and gases;
  - corrosives;
  - live animals;
  - perishable food beyond a short same-day window;
  - human remains;
  - hazardous waste (covered by doc 04).
- **[L] Questions:**
  1. Does the prohibited list align with the RA 9165 (drugs), RA 10591 (firearms) and dangerous-goods rules applicable to land transport?
  2. Does the service count as a courier or messengerial business that needs registration with DICT (postal regulation), the LGU and DTI?
  3. Do riders need LTFRB or LGU permits, and do motorcycle-taxi and delivery regulations apply?
  4. Is the Internet Transactions Act (RA 11967) relevant to e-commerce returns?

## 8. Explicit non-assumptions

- **No courier API:** the tracking number for P3 and P4 is free text plus a receipt photo. It is not validated against any courier.
- **No commercial partnership:** branch drop-off is done on the customer's behalf at the customer's cost.
- **No live payments:** fees are paid off-platform, as for every booking today ([V] launch report §4, "No live payment provider").
- **No rider GPS tracking in the MVP:** optional one-off location fixes on custody events only, with consent. Continuous tracking is **DEFER**, because of battery, data cost and privacy.

## 9. Acceptance criteria (MVP, P1–P5)

1. A household can create a parcel request with two stops. One stop may be an ad-hoc address, and the request includes recipient details and an attestation.
2. Before confirmation, a provider sees stop localities but no street addresses or recipient contacts. pgTAP and the security suite assert this.
3. The assigned worker sees full stop details and the recipient phone number only while the work order is open.
4. The worker cannot record `delivered` without a photo and a valid, unexpired and unused delivery code. The only exception is an approved delivery verification exception (ADR-16; doc 12, §4): requested by the assigned worker, approved by a different dispatcher of the same org, recorded as `verification_method = 'exception_approved'`, household notified and able to dispute. Original wording: the dispatcher-authorized `delivered_without_code`, which needs a photo, a name and a signature, and triggers the household's confirmation (PO-13).
   4a. The code appears only in the household's app. It is absent from every email, notification, provider or worker read path and log. Providers and workers get no data back that includes the code or its hash (pgTAP and the security suite assert this).
   4b. Five wrong codes lock the code. "Generate new code" invalidates the previous code without resetting its failed attempts or lockout; reissues are limited per booking. A consumed code cannot be reused. A code for one stop fails on any other.
   4c. Until Phase 3b passes its security gate (PO-16), with `feature.parcel.third_party_recipient` not `enabled`, a door-to-door or document request with a non-household destination is rejected.
5. The work order cannot complete until all stops are terminal.
6. Custody events are append-only. Neither side can update or delete them ([V] the precedent is `booking_events`, with update and delete revoked at `service_transactions.sql:227`).
7. Evidence files are immutable after the event that references them is recorded.
8. Recipient contacts are redacted after the retention period.
9. Existing flows and test suites are unaffected.
10. Parcel requests follow the doc 12, §2.3 feature-state matrix, and changing a draft after a quotation is sent requires re-quotation.
11. If `DELIVERY_CODE_KEY` is missing, code issue and verification fail closed and new parcel requests are unavailable; started jobs can still be recovered (exception or return to sender).
12. (Doc 13.) Code verification, exception approval, return to sender and cancellation are mutually exclusive: exactly one terminal outcome per stop, also under concurrent and duplicate requests. Parcel services can't be booked through the legacy booking paths. A provider with no second eligible member can't have exceptions approved, and onboarding says so.
