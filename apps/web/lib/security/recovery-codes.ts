import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * Checks a two-step verification backup code for one user and, on a match, turns two-step
 * verification off for that account (one database step). The service role is needed because the
 * caller's password-only session cannot reach the database, and the function is not exposed to
 * clients. Callers must pass the signed-in user's own id and rate limit first.
 */
export async function redeemRecoveryCode(
  userId: string,
  code: string,
): Promise<{ ok: true; matched: boolean } | { ok: false; code?: string }> {
  const { data, error } = await createSupabaseAdminClient().rpc("redeem_mfa_recovery_code", {
    p_user: userId,
    p_code: code,
  });
  if (error) return { ok: false, code: error.code };
  return { ok: true, matched: data === true };
}
