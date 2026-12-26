import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { loginRedirectPath, mfaRedirectPath } from "@/lib/config/routes";
import { mfaState } from "./mfa-state";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type SessionUser = {
  id: string;
  email: string | null;
  /** Two-step verification is on for this account and this session has not entered a code yet. */
  mfaPending: boolean;
};

/**
 * The verified current user for this request (deduplicated per render with React `cache`).
 * Uses getUser(), which validates the session with Supabase Auth — never trust getSession() on the server.
 *
 * Deliberately NOT wrapped in try/catch: reading cookies() must be allowed to opt the route into
 * dynamic rendering, and configuration errors must surface instead of silently logging users out.
 * An unreachable Auth server returns an error object (not a throw) and fails closed to `null`.
 */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  // The factor list comes from getUser() (fresh from Supabase Auth), not from the session cookie.
  let { pending } = mfaState(data.user.factors, null);
  if (pending) {
    // getClaims() verifies the access token, so the level is not just read from the cookie.
    const { data: verified } = await supabase.auth.getClaims();
    pending = mfaState(data.user.factors, verified?.claims.aal).pending;
  }
  return { id: data.user.id, email: data.user.email ?? null, mfaPending: pending };
});

/**
 * Server-side gate for protected layouts/pages; complements the proxy redirect.
 * A session that still owes a two-step verification code is sent to the code prompt, unless the
 * caller is that prompt itself (`allowPendingMfa`).
 */
export async function requireUser(returnTo: string, options: { allowPendingMfa?: boolean } = {}): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(loginRedirectPath(returnTo));
  if (user.mfaPending && !options.allowPendingMfa) redirect(mfaRedirectPath(returnTo));
  return user;
}
