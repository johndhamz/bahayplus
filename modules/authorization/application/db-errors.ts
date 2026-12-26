import { appError, type AppError } from "@bahayplus/types/result";

type PostgrestLikeError = { code?: string; message?: string; details?: string | null; hint?: string | null };

const VALIDATION = new Set(["invalid_input", "invalid_role"]);
const FORBIDDEN = new Set(["forbidden", "role_escalation"]);
const CONFLICT = new Set([
  "last_owner",
  "duplicate_invitation",
  "already_member",
  "invitation_invalid",
  "invitation_used",
  "invitation_expired",
  "invitation_email_mismatch",
  "invitation_not_pending",
  "email_unverified",
  "slug_taken",
  "limit_reached",
  "property_archived",
  "amount_required",
  "already_paid",
  "overpayment",
  "duplicate_bill",
  "verification_open",
  "invalid_transition",
  "review_not_eligible",
  "duplicate_review",
  "review_locked",
  "slot_unavailable",
  "quotation_locked",
  "quotation_not_open",
  "quotation_expired",
  "draft_exists",
  "contract_required",
  "change_order_pending",
  "worker_unavailable",
  "checklist_incomplete",
  "insufficient_stock",
  "evidence_required",
  "conflict",
  "overrefund",
]);

/**
 * Maps database errors to AppError. Business errors raised by our SQL functions use SQLSTATE P0001,
 * a stable key in `message` and a user-facing sentence in `details`.
 */
export function mapDbError(error: PostgrestLikeError): AppError {
  const key = error.message ?? "";
  const human = error.details ?? undefined;
  if (error.code === "P0001") {
    if (key === "unauthenticated") return appError.unauthenticated(human);
    if (key === "idempotency_mismatch")
      return {
        code: "IDEMPOTENCY_MISMATCH",
        message: human ?? "This request was already submitted with different details.",
        reason: key,
      };
    if (key === "not_found") return appError.notFound(human, key);
    if (FORBIDDEN.has(key)) return appError.forbidden(human, key);
    if (VALIDATION.has(key))
      return { code: "VALIDATION_FAILED", message: human ?? "Please check your input.", issues: [], reason: key };
    if (CONFLICT.has(key)) return appError.conflict(human ?? "That change conflicts with the current state.", key);
  }
  // PT403 "mfa_required": the account has two-step verification on and this session has not entered
  // a code (raised by the Data API pre-request hook, api_hooks.enforce_mfa).
  // PT403 "account_suspended": raised by the same hook for a suspended account's leftover token.
  if (error.code === "PT403" && key === "account_suspended") {
    return appError.forbidden(human ?? "This account has been suspended.", key);
  }
  if (error.code === "PT403" && key === "mfa_required") {
    return appError.forbidden(human ?? "Enter your two-step verification code to continue.", key);
  }
  // 42501: insufficient_privilege (RLS / grants). PGRST116: no rows for .single().
  if (error.code === "42501") return appError.forbidden(undefined, "rls_denied");
  if (error.code === "PGRST116") return appError.notFound();
  if (error.code === "23505") return appError.conflict("That already exists.", "unique_violation");
  if (error.code === "23514" || error.code === "22P02" || error.code === "23502") {
    return { code: "VALIDATION_FAILED", message: "Please check your input.", issues: [], reason: "constraint" };
  }
  return appError.internal();
}
