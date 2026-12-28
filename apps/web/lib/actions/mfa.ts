"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loadPlatformAccess, type Db } from "@bahayplus/modules/authorization";
import { validationFailed, type ActionResult } from "@bahayplus/types/action-result";
import {
  DisableMfaInput,
  GenerateRecoveryCodesInput,
  RedeemRecoveryCodeInput,
  VerifyMfaInput,
} from "@bahayplus/validation/identity/auth";
import { getServiceContext, getSignedInContext } from "@/lib/auth/context";
import { safeNextPath } from "@/lib/config/routes";
import { TOO_MANY, withinRateLimits } from "@/lib/security/rate-limit";
import { redeemRecoveryCode } from "@/lib/security/recovery-codes";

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
  await syncTwoStepStatus(ctx);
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
  await syncTwoStepStatus(ctx);
  revalidatePath("/account");
  return { ok: true, data: undefined, message: "Two-step verification is off." };
}

/**
 * Creates ten new backup codes and returns them to show once. Earlier codes stop working. Like
 * turning two-step verification off, it needs a verified session and a current code.
 */
export async function generateRecoveryCodesAction(input: unknown): Promise<ActionResult<{ codes: string[] }>> {
  const parsed = GenerateRecoveryCodesInput.safeParse(input);
  if (!parsed.success) return validationFailed(parsed.error);
  const ctx = await getServiceContext();
  if (!ctx) return signedOut();
  if (!(await withinRateLimits([{ bucket: "mfaVerifyByUser", key: ctx.userId }]))) {
    return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
  }
  const { data: factors, error: listError } = await ctx.db.auth.mfa.listFactors();
  if (listError) return dependencyFailed("list", listError);
  const factor = factors.totp[0];
  if (!factor) {
    return { ok: false, error: { code: "CONFLICT", message: "Turn on two-step verification first." } };
  }
  const check = await ctx.db.auth.mfa.challengeAndVerify({ factorId: factor.id, code: parsed.data.code });
  if (check.error) {
    if (check.error.code === "mfa_verification_failed" || check.error.code === "mfa_challenge_expired") {
      return wrongCode();
    }
    if (check.error.status === 429) return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
    return dependencyFailed("verify", check.error);
  }
  const { data, error } = await ctx.db.rpc("generate_mfa_recovery_codes");
  if (error || !data) return dependencyFailed("backup codes", error ?? {});
  revalidatePath("/account");
  return { ok: true, data: { codes: data } };
}

/**
 * Signs in a user who lost their authenticator app. A backup code cannot verify the session, so it
 * turns two-step verification off for the account (the database does both in one step) and the
 * password-only session becomes a normal one. The account page then asks them to set it up again.
 */
export async function redeemRecoveryCodeAction(input: unknown): Promise<ActionResult> {
  const parsed = RedeemRecoveryCodeInput.safeParse(input);
  if (!parsed.success) return validationFailed(parsed.error);
  const ctx = await getSignedInContext();
  if (!ctx) return signedOut();
  if (!(await withinRateLimits([{ bucket: "mfaRecoveryByUser", key: ctx.userId }]))) {
    return { ok: false, error: { code: "RATE_LIMITED", message: TOO_MANY } };
  }
  // The session cannot reach the database yet, so the server checks the code on its behalf, and
  // only ever for the signed-in user.
  const result = await redeemRecoveryCode(ctx.userId, parsed.data.code);
  if (!result.ok) return dependencyFailed("backup code", result);
  if (!result.matched) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_FAILED",
        message: "That backup code didn't work.",
        fieldErrors: { code: "That backup code didn't work. Each code can be used once." },
      },
    };
  }
  revalidatePath("/account");
  redirect("/account?notice=backup-code-used");
}

/** Records the change and sends the account its security notice. Never blocks the action itself. */
async function syncTwoStepStatus(ctx: { db: Db }) {
  const { error } = await ctx.db.rpc("sync_two_step_status");
  if (error) console.error("[mfa] status sync failed", { code: error.code });
}

function dependencyFailed(step: string, error: { code?: string; status?: number }): ActionResult<never> {
  console.error(`[mfa] ${step} failed`, { code: error.code, status: error.status });
  return {
    ok: false,
    error: { code: "DEPENDENCY_FAILED", message: "We couldn't complete two-step verification. Please try again." },
  };
}
