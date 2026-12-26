"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loadPlatformAccess } from "@bahayplus/modules/authorization";
import { validationFailed, type ActionResult } from "@bahayplus/types/action-result";
import { DisableMfaInput, VerifyMfaInput } from "@bahayplus/validation/identity/auth";
import { getServiceContext, getSignedInContext } from "@/lib/auth/context";
import { safeNextPath } from "@/lib/config/routes";
import { TOO_MANY, withinRateLimits } from "@/lib/security/rate-limit";

export type TotpEnrollment = { factorId: string; qrCode: string; secret: string };

const signedOut = (): ActionResult<never> => ({
  ok: false,
  error: { code: "UNAUTHENTICATED", message: "Your session has ended. Please sign in again." },
});

const wrongCode = (): ActionResult<never> => ({
  ok: false,
  error: {
    code: "VALIDATION_FAILED",
    message: "That code didn't work.",
    fieldErrors: { code: "That code didn't work. Codes change every 30 seconds — check your phone's clock." },
  },
});

/**
 * Starts authenticator-app enrollment and returns the QR code and setup key to show once.
 * Two-step verification is optional for every account and required for platform admins.
 */
export async function startTotpEnrollmentAction(): Promise<ActionResult<TotpEnrollment>> {
  const ctx = await getSignedInContext();
  if (!ctx) return signedOut();
  const { data: factors, error: listError } = await ctx.db.auth.mfa.listFactors();
  if (listError) return dependencyFailed("list", listError);
  // A verified factor is replaced by turning two-step verification off first, never from here.
  if (factors.totp.length > 0) {
    return {
      ok: false,
      error: { code: "CONFLICT", message: "An authenticator app is already set up. Reload the page." },
    };
  }
  // Abandoned attempts leave unverified factors behind; clear them so the new one can be enrolled.
  for (const factor of factors.all) {
    if (factor.factor_type === "totp" && factor.status === "unverified") {
      await ctx.db.auth.mfa.unenroll({ factorId: factor.id });
    }
  }
  const { data, error } = await ctx.db.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "Bahay+",
    issuer: "Bahay+",
  });
  if (error) return dependencyFailed("enroll", error);
  return { ok: true, data: { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret } };
}

/**
 * Verifies a code (first enrollment or a later sign-in) and upgrades the session to aal2.
 * Supabase Auth only accepts a factor that belongs to the signed-in user.
 */
export async function verifyTotpAction(input: unknown): Promise<ActionResult> {
  const parsed = VerifyMfaInput.safeParse(input);
  if (!parsed.success) return validationFailed(parsed.error);
  const ctx = await getSignedInContext();
  if (!ctx) return signedOut();
  if (!(await withinRateLimits([{ bucket: "mfaVerifyByUser", key: ctx.userId }]))) {
    return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
  }
  const { error } = await ctx.db.auth.mfa.challengeAndVerify({
    factorId: parsed.data.factorId,
    code: parsed.data.code,
  });
  if (error) {
    if (error.code === "mfa_verification_failed" || error.code === "mfa_challenge_expired") return wrongCode();
    if (error.status === 429) return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
    return dependencyFailed("verify", error);
  }
  revalidatePath("/account");
  redirect(safeNextPath(parsed.data.next, "/app"));
}

/**
 * Turns two-step verification off. Needs a verified session and a current code, so neither a
 * password-only session nor an unattended signed-in device can remove it. Platform admins cannot
 * turn it off: their permissions depend on it.
 */
export async function disableTotpAction(input: unknown): Promise<ActionResult> {
  const parsed = DisableMfaInput.safeParse(input);
  if (!parsed.success) return validationFailed(parsed.error);
  // Null for a session that still owes a code: it must verify first.
  const ctx = await getServiceContext();
  if (!ctx) return signedOut();
  if ((await loadPlatformAccess(ctx)).ok) {
    return {
      ok: false,
      error: { code: "FORBIDDEN", message: "Two-step verification is required for Bahay+ admin accounts." },
    };
  }
  if (!(await withinRateLimits([{ bucket: "mfaVerifyByUser", key: ctx.userId }]))) {
    return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
  }
  const { data: factors, error: listError } = await ctx.db.auth.mfa.listFactors();
  if (listError) return dependencyFailed("list", listError);
  const factor = factors.totp[0];
  if (!factor) return { ok: true, data: undefined, message: "Two-step verification is already off." };

  const check = await ctx.db.auth.mfa.challengeAndVerify({ factorId: factor.id, code: parsed.data.code });
  if (check.error) {
    if (check.error.code === "mfa_verification_failed" || check.error.code === "mfa_challenge_expired") {
      return wrongCode();
    }
    if (check.error.status === 429) return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
    return dependencyFailed("verify", check.error);
  }
  const { error } = await ctx.db.auth.mfa.unenroll({ factorId: factor.id });
  if (error) return dependencyFailed("unenroll", error);
  revalidatePath("/account");
  return { ok: true, data: undefined, message: "Two-step verification is off." };
}

function dependencyFailed(step: string, error: { code?: string; status?: number }): ActionResult<never> {
  console.error(`[mfa] ${step} failed`, { code: error.code, status: error.status });
  return {
    ok: false,
    error: { code: "DEPENDENCY_FAILED", message: "We couldn't complete two-step verification. Please try again." },
  };
}
