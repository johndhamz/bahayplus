/**
 * Two-step verification state for a signed-in user.
 *
 * Two-step verification is optional for ordinary accounts. Once a user has a verified factor, a
 * password-only session (aal1) is "pending": the database refuses it everything
 * (supabase/migrations/20261226000100_user_mfa.sql), so the app sends it to the code prompt.
 */
export type MfaState = {
  /** The account has a verified second factor. */
  enabled: boolean;
  /** The account has one, and this session has not entered a code yet. */
  pending: boolean;
};

type FactorLike = { status?: string | null };

export function mfaState(
  factors: readonly FactorLike[] | null | undefined,
  currentLevel: string | null | undefined,
): MfaState {
  const enabled = (factors ?? []).some((factor) => factor.status === "verified");
  // Fails closed: an unknown level on an account with a factor counts as not verified.
  return { enabled, pending: enabled && currentLevel !== "aal2" };
}
