# 06 · Database Change Proposal

**Status:** proposal only. **No migration has been written or applied.**

**Rules this proposal follows:**

- Every change is additive, as the existing history is (doc 01, §1.5).
- Constraints are widened, never narrowed.
- New tables have RLS with at least one policy, as required by pgTAP `00_rls_coverage`.
- Writes go only through `SECURITY DEFINER` functions with `search_path = ''`.
- Nothing is granted to `anon`.
- Money is held as PHP `bigint` centavos.

**Proposed migration files** (names illustrative):

1. `20270101000100_fulfillment_foundation.sql`: MVP tables, functions, RLS and fixes.
2. `20270101000200_waste_parcel_catalog.sql`: divisions, categories, verification items. This is **data seeding; it needs PO approval of the category list**.
3. `20270201000100_service_schedules.sql`: Phase 2 recurrence.

---

## 1. Widened constraints (drop + re-add with a superset)

| Constraint                              | Today                                              | Proposed addition                                                                                                                      | Evidence         |
| --------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `service_categories.division`           | `home, pet, vehicle, renovation`                   | `waste`, `logistics` (only if PO-2 chooses new divisions)                                                                              | `0800:31`        |
| `files_entity_type_check`               | `… service_request, project, work_order`           | `fulfillment_stop`                                                                                                                     | `0900:1262-1264` |
| `can_access_household_object` path list | same list, hard-coded                              | `fulfillment_stop` (function `create or replace`)                                                                                      | `0900:1373`      |
| `verification_items.item_type`          | 7 types                                            | `lgu_hauler_permit`, `vehicle_registration`, `denr_transporter_registration` (the last stays unused while hazardous waste is excluded) | `0800:273-274`   |
| `notifications_category_check`          | no change; `fulfillment.*` kinds map to `bookings` | —                                                                                                                                      | `1100:499-526`   |

TypeScript unions to widen in the same PR:

- `apps/web/lib/config/service-catalog.ts:25`;
- `packages/validation/src/marketplace/provider.ts:5`;
- `packages/validation/src/admin/admin.ts:15`;
- `apps/web/components/admin/admin-forms.tsx:216`.

## 2. New tables (MVP)

The column lists are indicative. All tables get `created_at`, `updated_at` and the `private.set_updated_at` trigger, except the append-only ones.

### 2.1 `booking_fulfillments` (1:1 with `bookings`)

```
booking_id uuid PK FK bookings(id) on delete cascade
household_id uuid not null, organization_id uuid not null        -- denormalized for RLS, FK (booking_id, household_id) → bookings(id, household_id)  [V] key exists 0900:203
kind text not null check (kind in ('waste','parcel'))
-- (delivery codes live in their own table, delivery_codes: see §2.8 and doc 11 §2.3)
max_attempts smallint not null default 2 check (between 1 and 5)   -- PO-7
attestation_at timestamptz not null, attestation_by uuid not null  -- restricted-items attestation
```

### 2.2 `waste_job_details` (1:1 with a fulfillment)

```
booking_id PK FK booking_fulfillments
classes text[] not null check (classes <@ array['household_mixed','biodegradable','recyclable','residual','bulky','garden','construction_debris'] and cardinality(classes) >= 1)
volume_band text not null check (in ('bags_1_5','bags_6_15','pickup_load','small_truck','large_truck'))
sack_count smallint null check (between 1 and 500)
weight_band text null
access_notes text not null default '' check (<= 1000)
disposal_required boolean not null                   -- true for bulky/debris (set by function, not client)
collected_volume_band text null, disposal_facility_id uuid null FK disposal_facilities, disposed_at timestamptz null
```

### 2.3 `parcel_job_details` (1:1 with a fulfillment)

```
booking_id PK FK booking_fulfillments
service_type text check (in ('door_to_door','pickup_to_home','branch_dropoff','return_dropoff','document'))
parcel_type text check (in ('document','small_parcel','medium_parcel','large_parcel','bulky'))
length_cm/width_cm/height_cm smallint null check (between 1 and 300); check (parcel_type <> 'bulky' or all three not null)
weight_band text not null, pieces smallint not null default 1 check (between 1 and 50)
fragile boolean not null default false
description text not null check (char_length between 3 and 200)
declared_value_centavos bigint not null default 0 check (>= 0 and <= platform cap)   -- cap enforced in function from platform_settings (PO-6)
currency char(3) not null default 'PHP' check (currency = 'PHP')
courier_tracking_ref text null check (<= 80)                       -- branch drop-off proof (free text; no API)
```

### 2.4 `fulfillment_stops` (1:N)

```
id uuid PK; booking_id FK booking_fulfillments; household_id, organization_id (denormalized)
seq smallint not null; unique (booking_id, seq)
role text check (in ('pickup','dropoff','disposal','return'))
property_id uuid null, FK (property_id, household_id) → properties(id, household_id)      [V] pattern 0900:199
-- address snapshot (validation mirrors properties 0300:70-91)
address_line, barangay, city_municipality, province, postal_code, latitude, longitude, notes
city_norm/province_norm generated (normalize_locality)                                   [V] 0800:73
check (property_id is not null) <> (address_line is not null)   -- exactly one source
contact_name text null, contact_phone text null check (phone regex as provider_profiles 0800:92)
pii_redacted_at timestamptz null
status text not null default 'pending' check (in ('pending','arrived','completed','failed','skipped'))
attempts smallint not null default 0
```

For `property_id` stops, the address is snapshotted from the property when the booking is created. Custody history is never rewritten by later property edits.

### 2.5 `fulfillment_events` (append-only)

```
id uuid PK; booking_id; stop_id null FK fulfillment_stops; household_id; organization_id; work_order_id null
actor_id uuid, actor_side text check (in ('customer','provider','worker','system','platform'))
kind text check (kind ~ '^[a-z_]+$')          -- validated against closed transition table in function
payload jsonb not null default '{}'
file_ids uuid[] not null default '{}'          -- evidence; each must be a files row for this stop/work order
idempotency_key text not null; unique (stop_id, idempotency_key)
client_recorded_at timestamptz null; created_at timestamptz not null default now()
```

- `revoke insert, update, delete … from authenticated`;
- an **immutability trigger** (`%immutable%`, so the pgTAP append-only check can include it).

### 2.6 `request_fulfillment_drafts` (1:1 with `service_requests`)

**Approved 2026-12-26 (ADR-03):** `jsonb` validated by Zod, holding a discriminated and versioned payload.

- **Payload limits:** at most 32 KiB, enforced with `octet_length(payload::text) <= 32768`.
- **Status:** `draft`, `finalized`, `expired` or `abandoned`. A check constraint forces the payload to `{}` outside `draft`, so JSONB can never be authoritative for finalized data.
- **Expiry:** at least the latest sent quotation's validity plus one day.
- **On acceptance:** `decide_quotation` calls the shared SQL finalizer `private.materialize_fulfillment` **in the same transaction**. The finalizer is authoritative, because RPCs can be called directly and bypass any server-only Zod check.
- **Provider access:** only the non-PII projection `fulfillment_draft_for_provider()`.
- **Full design:** doc 11, §1.

### 2.8 `delivery_codes` and feature-flag settings (approved 2026-12-26)

- **`delivery_codes`** (ADR-11): one row per issue.
  - Holds `code_hmac` (HMAC-SHA-256; the key is server-only and never stored in the database) and `key_version`.
  - Lifecycle columns: issued, expires, consumed, revoked, failed attempts, locked.
  - One active code per stop.
  - **No grants to any API role.**
  - Functions: `issue_delivery_code()` (household only) and verification inside `record_fulfillment_event()`.
  - Design: doc 11, §2.3–2.4.
- **`platform_settings`** (ADR-13):
  - Additively widen the `key` check (`1100:753-755`). The three existing keys and rows are kept.
  - Insert seven `feature.*` boolean keys with value `false` (`on conflict do nothing`).
  - `create or replace admin_update_setting` adds boolean validation for `feature.*`. Authorization, MFA and audit logging are unchanged.
  - New `private.feature_enabled(p_key)` (master AND key).
  - Design: doc 11, §3.

### 2.9 Additions from PO-13 to PO-15 (2026-12-26; design in doc 12)

- **Feature states:** `feature.*` values become the strings `enabled`, `paused` or `emergency_stop` (starting at `emergency_stop`) instead of booleans. New `private.feature_state(p_key)` (reads `for share`) and `public.set_feature_state(p_key, p_state, p_reason)` (per-transition permissions, aal2, reason, audit). `admin_update_setting` refuses `feature.*` (guarded `create or replace`; existing keys unchanged).
- **Permissions (data only):** `platform.features.view`, `platform.features.pause`, `platform.features.emergency_stop`, `platform.features.resume`, mapped as in doc 12, §3.2. The TypeScript mirror `modules/authorization/domain/roles.ts` is updated in the same change.
- **`delivery_verification_exceptions`** (new; no grants; changes only through definer functions) and **`fulfillment_stops.verification_method`** (`code` / `exception_approved`).
- **Re-quotation:** `request_fulfillment_drafts.revision integer not null default 0`; `quotations.draft_revision integer null` (additive), set by a trigger on quotation insert; `decide_quotation` checks it when a draft exists.
- **`delivery_codes`:** reissue sets `revoked_at` and keeps `failed_attempts` / `locked_at`; reissue limits are counted over all codes of the booking.
- **Gated existing functions (R-10):** feature-state checks in `transition_booking`, `reschedule_booking`, `create_work_order`, `assign_work_order` and `update_work_order_status` apply **only** to bookings with a `booking_fulfillments` row.

### 2.10 Additions from the independent review (doc 13)

- **Feature state value:** an object `{state, since, released_at}` with four states (`disabled` initial). This supersedes the string value in §2.9. Fifth permission: `platform.features.release`.
- **Classification (REV-01):** `private.fulfillment_kind(category_id)` from `service_categories.division`.
  - Guarded `create or replace` of `request_booking` and `create_service_request` so they refuse fulfillment kinds (`use_fulfillment_flow`), and of `create_service_request` to check that the service belongs to the organization (F-6).
  - A deferred constraint trigger on `bookings`: a fulfillment-kind booking must have a `booking_fulfillments` row at commit.
  - A `before insert or update` trigger on `provider_services`: category and activation rules. The table is directly writable, [V] `0800:455-456`.
  - Existing functions are gated by kind, not by the presence of a fulfillment row.
- **Stops (REV-02):** `private.advance_stop()` with a fixed transition table; a trigger refusing status changes on terminal stops; a check tying `verification_method` to `delivered`; per-operation idempotency keys (`fulfillment_operation_keys (stop_id, request_key) unique`); exception status `superseded`; `delivery_codes.owner` with a partial unique index (one active code per stop).
- **Quotations (PO-20, PO-21):** `quotations.expires_at timestamptz` (generated; used for fulfillment quotations pending PO-26) and `quotations.draft_material_hash text null`; `request_fulfillment_drafts.material_hash text`; `private.material_hash(jsonb)`.
- **Recurring (PO-19):** generator skip records; no backfill. **The catch-up behavior of `generate_bills_for_account` ([V] `0700:399-401`) is explicitly not inherited.**
- **No settlement objects** are added for exception deliveries (REV-03, deferred).

### 2.7 Waste provider data

```
provider_waste_capabilities (organization_id PK FK organizations, classes text[], max_volume_band, vehicle_types text[], offers_helpers bool)
disposal_facilities (id, organization_id, name, facility_type check in ('mrf','sanitary_landfill','junkshop','transfer_station','other'),
                     province, city_municipality, reference_no, platform_reviewed_at, platform_reviewed_by)
category_verification_requirements (category_id FK service_categories, item_type text, PK (category_id, item_type))   -- platform-managed
```

## 3. Column additions to existing tables

| Table                    | Column                                       | Phase | Notes                                                                                                             |
| ------------------------ | -------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------- |
| `files`                  | `sha256 text null`                           | MVP   | Set by `registerFile` after the magic-byte check (`modules/files/application/files.ts:68-113`). Null for old rows |
| `work_order_assignments` | `ended_at timestamptz null`                  | MVP   | For the F-3 fix (§5)                                                                                              |
| `bookings`               | `schedule_id uuid null FK service_schedules` | 2     | Generated occurrences                                                                                             |

## 4. Functions

| Function                                                                                                 | Kind                  | Purpose and rules                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `public.request_fulfillment_booking(p_household, p_service, p_payload jsonb, p_idempotency_key)`         | NEW, definer          | Same checks as `request_booking` (`0900:265-319`): permission, listed provider, property, lead time, provider lock and capacity. Plus: kind matches the category's division; coverage for **all** stops; attestation; declared-value cap. Inserts the booking, fulfillment, details and stops in one transaction. Idempotent. **`request_booking` is not modified** |
| `public.booking_stops(p_booking)`                                                                        | NEW, definer          | The only read path for stops. Household: full. Provider before `confirmed`: city, municipality and barangay only. Provider and dispatcher from `confirmed`: full. Assigned worker: full while the work order is open; contact phone hidden after completion. Platform: only when disputed, and the read is audited                                                  |
| `public.record_fulfillment_event(p_stop, p_kind, p_payload, p_file_ids, p_idempotency_key, p_client_at)` | NEW, definer          | Actor is the assigned worker or a dispatcher. The work order is open. Closed transition table per (role, status, kind). Required evidence per kind. Delivery-code check (constant-time compare against the hash; at most 5 tries per stop). Row lock on the stop. Drives work-order `in_progress` on the first pickup                                               |
| `public.save_waste_capabilities`, `public.save_disposal_facility`                                        | NEW, definer          | Requires `organization.update`, the existing permission used for profile edits ([V] the permission key exists in `0400`)                                                                                                                                                                                                                                            |
| `public.admin_review_disposal_facility`, `public.admin_set_category_requirements`                        | NEW, definer          | Platform permission, plus `write_audit`                                                                                                                                                                                                                                                                                                                             |
| `private.redact_fulfillment_pii(p_older_than interval)`                                                  | NEW                   | Nulls `contact_*` and the street address on stops of closed bookings older than N days; keeps the localities. pg_cron daily                                                                                                                                                                                                                                         |
| `public.decide_quotation`                                                                                | **create or replace** | Adds: when a `request_fulfillment_drafts` row exists, copy it into the new booking. The no-draft path must be byte-for-byte equivalent in behavior (regression tests, doc 08)                                                                                                                                                                                       |
| `public.update_work_order_status`                                                                        | **create or replace** | Adds: when the booking has a fulfillment, `completed` requires every stop to be terminal plus the per-kind evidence. Also the F-3 fix: set `ended_at` on completion. The behavior for non-fulfillment work orders is unchanged                                                                                                                                      |
| `private.can_access_shared_entity`                                                                       | **create or replace** | Adds `fulfillment_stop`. **F-1 fix:** `manage` mode (delete) is denied when the work order is `completed` or `cancelled`, or when the file is referenced by a fulfillment event                                                                                                                                                                                     |
| `private.check_file_entity`                                                                              | **create or replace** | Adds the `fulfillment_stop` existence check                                                                                                                                                                                                                                                                                                                         |
| `private.is_listed_provider` (or a new `private.is_listed_for_category`)                                 | NEW (preferred)       | Category-aware listing. **Prefer a new function** over changing the existing one, so existing search behavior is untouched                                                                                                                                                                                                                                          |
| `private.notification_category`                                                                          | **create or replace** | Map `fulfillment` to `bookings`                                                                                                                                                                                                                                                                                                                                     |
| Trigger `fulfillment_events_notify`                                                                      | NEW                   | Household notifications for en route, collected or picked up, delivered, attempt failed, returned, exception                                                                                                                                                                                                                                                        |

## 5. F-3 fix: worker window release (ADR-05)

- **Today:**
  - `exclude using gist (worker_id with =, time_window with &&) where (active)` (`0900:971`).
  - Completed work orders keep `active = true` (`1100:547-548`) so the worker keeps job history access.
- **Proposed:**
  1. Add `ended_at`. On completion, set `ended_at = now()` and leave `active` alone, so history access is unchanged.
  2. Replace the exclusion constraint with one `where (active and ended_at is null)`.
  3. History reads and location access then check `ended_at` where PII must be hidden (F-2).

The constraint is replaced by a **strictly weaker** one, so no existing row can violate it. It is not destructive.

## 6. Phase 2: `service_schedules`

```
id, household_id, organization_id, provider_service_id, property_id (FK with household), kind check ('waste')
rule_weekdays smallint[] check (<@ array[1..7]), every_n_weeks smallint check (between 1 and 4), window_start time, window_minutes smallint
starts_on date, ends_on date null, status check ('active','paused','ended'), created_by
```

- **Generator:** `private.generate_scheduled_bookings(p_through date)`. It runs daily through pg_cron, modelled on `generate_bills_for_account` (`0700:382-419`).
- **Idempotency:** each occurrence gets the key `schedule:<id>:<yyyy-mm-dd>`, so reruns create nothing new (unique index `0900:205`).
- **Horizon:** 14 days ahead, and no catch-up into the past.
- **Capacity:**
  - If the provider is full for an occurrence, the occurrence is created as `requested`, not `confirmed`, and the provider is notified.
  - Generation never fails silently. Failures go to `private.job_failures`.

## 7. RLS summary for new tables

| Table                                                | SELECT                                                                                                                   | Write                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `booking_fulfillments`                               | household `services.view` · org `bookings.view` · assigned worker                                                        | functions only            |
| `delivery_codes`                                     | **none**: no grants to `authenticated` or `anon`; the policy exists for pgTAP coverage only                              | functions only            |
| `waste_job_details`, `parcel_job_details`            | same as the parent booking                                                                                               | functions only            |
| `fulfillment_stops`                                  | **no table grant**; reads only through `booking_stops()`. The policy exists (pgTAP requires one) but `select` is revoked | functions only            |
| `fulfillment_events`                                 | household `services.view` · org `bookings.view` · assigned worker · platform when disputed                               | functions only; immutable |
| `request_fulfillment_drafts`                         | household `services.view`; the provider gets localities only, through a function                                         | functions only            |
| `provider_waste_capabilities`, `disposal_facilities` | public to `authenticated` for listed providers; full to org members                                                      | functions only            |
| `category_verification_requirements`                 | `authenticated` read                                                                                                     | platform function         |
| `service_schedules`                                  | household `services.view` · org `bookings.view`                                                                          | functions only            |

## 8. Rollback posture

- **Before data exists:** every MVP table is new, so a forward-fix migration can drop them.
- **Once there is production data:** the rule is **forward-only fixes**, as in `docs/deployment/rollback.md`.
- **The `create or replace` changes** keep their previous bodies in the migration history, so restoring a previous body is a single forward migration.
- **Widened checks** need no rollback, because old values remain valid.
