# 09 · Phased Implementation Plan

**Nothing in this plan starts without explicit product-owner approval.** Each phase:

- ends with green CI (all existing gates plus the new tests);
- is deployed to staging and smoke-tested;
- is demoed.

There are no estimates in days. Sizes are relative: S, M or L.

## Phase 0: Readiness, pre-existing fixes and the C-11 investigation (S–M)

**Goal:** a safe base. This phase adds no new features. **Exit criteria: doc 13, §9** (they replace doc 12, §11).

1. ✅ Move the repo out of iCloud (now `~/dev/bahayplus`). Removing the old copy is still pending.
2. Update the stale docs (D1–D6, doc 01, §2; PO-12).
3. Stabilize the flaky E2E test (`tests/e2e/auth.spec.ts:104`).
4. Fix the evidence and assignment findings (doc 07, §4): F-1, F-2, F-3 (PO-11), F-4 with immutability trigger and pgTAP, PG-08.
5. **S-04:** orphan-upload cleanup job.
6. **Per-minute email delivery on staging** (PO-10).
7. **Keep staging awake:** an uptime monitor on `/api/health`.
8. **C-11 potential incident (ADR-18; doc 12, §6):**
   1. investigate previous deployment contents (file manifests);
   2. identify potentially exposed credentials;
   3. rotate affected secrets where exposure can't be ruled out;
   4. review deployment and access logs;
   5. add and verify `.vercelignore`;
   6. add automated secret scanning (GitHub push protection + `gitleaks` in CI);
   7. establish **pre-upload** deployment validation and prefer GitHub-connected deploys; keep the post-deploy manifest check (doc 13, §6.1);
   8. close the incident only on the six criteria in doc 13, §6.2, including written product-owner acceptance of residual risk.
9. ✅ Staging redeploy of `f7d071b` (ADR-15; doc 11, §4.4). Signed-in manual checks still pending.
10. **Build traceability (ADR-19; doc 13, §6.3):** commit SHA, build time, environment and version; staging and production builds fail without a valid SHA.
11. **Aliases (PO-25; doc 13, §6.4):** inventory dependencies, move staging to `bahayplus-staging.vercel.app`, reserve `bahayplus.vercel.app` for production.

## Phase 1: Shared fulfillment foundation (M)

**Blocked by:** B-1, closure of the C-11 incident (doc 13, §6.2).

**Goal:** the shared fulfillment plumbing, not yet exposed to users.

1. **Migration `fulfillment_foundation`:**
   - `booking_fulfillments`, `fulfillment_stops`, `fulfillment_events`, `request_fulfillment_drafts`;
   - `files.sha256`, the `fulfillment_stop` entity type;
   - `booking_stops()`, `record_fulfillment_event()`, `request_fulfillment_booking()`;
   - guarded `decide_quotation` and `update_work_order_status`;
   - the notification trigger.
2. **Code:** `modules/fulfillment` (domain and application), `packages/validation/src/fulfillment`.
3. **Tests:** PG-01 to PG-07, SEC-01 to SEC-11, SEC-15 to SEC-17, INT-01, INT-03, UNIT-01, UNIT-02, UNIT-04.
4. **Feature states (approved, ADR-13 as revised; doc 12, §2–3):**
   - additive `platform_settings` key widening;
   - seven `feature.*` keys, all starting at `disabled` (PO-17);
   - **creation-path guard (REV-01; doc 13, §2.6):** category-kind classification, legacy paths refuse, invariant trigger, `provider_services` trigger, F-6;
   - five `platform.features.*` permissions and their role mappings, plus the TypeScript mirror;
   - `set_feature_state` (per-transition permission, aal2, reason, audit); `admin_update_setting` refuses `feature.*`;
   - `private.feature_state()` checked in every gated RPC per the doc 13, §2.3 action matrix;
   - a feature-controls panel with its own read, `admin_feature_states()` (the generic settings form already ignores `feature.*`, doc 13 §10.1);
   - `lib/config/features.ts`;
   - the `FULFILLMENT_FEATURE_OVERRIDE` environment override (can only restrict);
   - a new runbook, `docs/operations/feature-flags.md`.
5. **Drafts (approved, ADR-03; doc 11, §1):**
   - `request_fulfillment_drafts` (JSONB, 32 KiB, versioned);
   - `save_fulfillment_draft`;
   - `fulfillment_draft_for_provider`;
   - the shared `materialize_fulfillment` finalizer;
   - the expiry job;
   - Zod discriminated, versioned schemas.
6. **Tests:** also PG-09, SEC-19, SEC-20, SEC-22, INT-06, UNIT-06.

**Exit:**

- the regression additions in doc 08, §3 pass;
- no UI is reachable yet.

## Phase 2: Waste MVP, W1–W5 (M)

**Depends on:** PO-1 (scope), PO-2 (divisions) and PO-3 (category list) approved; L-1 and L-2 legal answers received, or an explicit decision to launch on staging only.

1. **Catalog:**
   - the `waste` division or `home` subcategories;
   - categories;
   - verification item types;
   - `category_verification_requirements`.
2. **Data:** `waste_job_details`, `provider_waste_capabilities`, `disposal_facilities`; admin review of facilities.
3. **UI, household:** a request step in `/app/h/[householdId]/services` (class, volume, photos, attestation) and a timeline on the booking page.
4. **UI, provider:** a capabilities and facilities page under `/provider/o/[orgId]/services` or `/profile`.
5. **UI, worker:** stop panel, collection and disposal evidence in `/worker/jobs/[workOrderId]`.
6. **Tests:** SEC-12, SEC-18, E2E-01, E2E-02, E2E-03, E2E-08.
7. **Pilot** on staging with labelled sample providers (`scripts/staging/`).

## Phase 3: Parcel MVP, P1–P5 (M–L)

**Depends on:** PO-6 (declared-value cap), PO-7 (attempt policy), PO-8 (retention), and L-3 to L-5 (courier registration, carrier liability, recipient data).

1. `parcel_job_details`; zone-band pricing.
   - **Delivery codes (approved, ADR-11; doc 11, §2):** `delivery_codes`, `issue_delivery_code`, verification in `record_fulfillment_event`.
   - **Server work:** a new `DELIVERY_CODE_KEY` server secret per environment, added to the bundle secret scan.
2. **UI, household:** a two-stop request **to the household's own properties** (third-party recipients stay behind `feature.parcel.third_party_recipient`). In-app code display with reissue, never emailed.
3. **UI, worker:** a pickup and delivery step-through with photo, code or signature, failed attempt and return to sender; a branch drop-off receipt.
4. **Redaction job.**
5. **Rate limits:** booking and cancel rate limits, plus admin abuse counts (B10).
6. **Delivery verification exceptions (ADR-16; doc 12, §4):** `delivery_verification_exceptions`, `fulfillment_stops.verification_method`, worker request and dispatcher approval UI, household notice and dispute, `admin_exception_stats()`.
7. **Code lifecycle (doc 12, §4.6):** "Generate new code", reissue limits, history-preserving revocation, `DELIVERY_CODE_KEY` provisioning per environment (D-1), fail-closed when it is missing.
8. **Atomic outcomes (REV-02; doc 13, §4):** `advance_stop`, terminal trigger, `superseded`, idempotency keys, lock order. Solo-provider limitation stated in onboarding (PO-23).
9. **Tests:** SEC-03, SEC-04, SEC-08, SEC-09, SEC-13, SEC-16, SEC-21, SEC-24 to SEC-26, CONC-01 to CONC-08, INT-05, E2E-04 to E2E-07.

**Also depends on:** D-1 (key provisioning) and PO-26.

## Phase 3b: Third-party recipients (M). Direction approved (PO-16); release gated on a security design review

1. The recipient access link, designed against the threat model in doc 12, §5 and doc 13, §5. The household-shared passphrase is a limited option (PO-24) and is never described as identity verification. **Blocked by L-5.**
2. A dedicated security design review, which must also decide R-8 (independent recipient verification).
3. Vercel Firewall rules (the S-01 edge layer) as a prerequisite.
4. Tests: SEC-23 (expanded), SEC-27, SEC-28, CONC-09, plus E2E for the link, including a scanner-style GET.
5. Only after that, turn on `feature.parcel.third_party_recipient` on staging.

## Phase 4: Recurring collection, W6 (M)

**Depends on:** PO-4 (recurring scope and payment stance).

`service_schedules`, the generator, and a manage-schedule UI (pause, skip an occurrence, end). Tests: INT-02, UNIT-05.

## Deferred (each needs its own approval)

- Route batching (W7, P6).
- Live GPS.
- An offline event queue (beyond idempotent retry).
- A public recipient tracking link.
- Courier API (`CourierPort`).
- Maps and distance pricing (Q6).
- SMS to recipients (Q2).
- COD (BLOCKED).
- Hazardous waste (BLOCKED).
- Hakot+ and Hatid+ as standalone apps (out of scope).

## Sequencing rationale

| Step       | Why it comes there                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Phase 0    | It fixes trust properties, evidence immutability and PII release, that both features rely on. Doing it first keeps those behavior changes separate from new features in review |
| Waste      | It ships before parcels because it fits the existing single-property model, so stops are trivial, and its legal questions are mostly LGU-level                                 |
| Parcels    | They introduce non-user PII and liability, so they need more decisions                                                                                                         |
| Recurrence | It is last: it multiplies every flow's volume, so the one-off flows should be proven first                                                                                     |
