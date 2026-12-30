import { notFound, redirect } from "next/navigation";
import { loadPlatformAccess } from "@bahayplus/modules/authorization";
import { Button } from "@bahayplus/ui/components/ui/button";
import { getSignedInContext } from "@/lib/auth/context";
import { requireUser } from "@/lib/auth/session";
import { signOutAction } from "@/lib/actions/identity";
import { safeNextPath } from "@/lib/config/routes";
import { MfaEnrollment, MfaVerifyForm, RecoveryCodeForm } from "./mfa-forms";

export const metadata = { title: "Two-step verification" };

/**
 * The two-step verification step after sign-in.
 * - An account with an authenticator app enters a code here (any user who turned it on, and admins).
 * - A platform admin without one sets it up here, because admin accounts must have it.
 * - Anyone else has nothing to do here (404). Optional setup lives on the account page.
 */
export default async function MfaPage({ searchParams }: PageProps<"/mfa">) {
  const params = await searchParams;
  const requestedNext = typeof params.next === "string" ? params.next : undefined;
  await requireUser("/mfa", { allowPendingMfa: true });
  const ctx = await getSignedInContext();
  if (!ctx) notFound();

  const { data: aal } = await ctx.db.auth.mfa.getAuthenticatorAssuranceLevel();
  const { data: factors } = await ctx.db.auth.mfa.listFactors();
  const factor = factors?.totp[0];

  if (factor) {
    const next = safeNextPath(requestedNext, "/app");
    if (aal?.currentLevel === "aal2") redirect(next);
    return (
      <Shell description="Enter the 6-digit code from your authenticator app to continue.">
        <MfaVerifyForm factorId={factor.id} next={next} />
        <RecoveryCodeForm />
      </Shell>
    );
  }

  // No authenticator yet. The database lets this session through, so the admin check can run.
  if (!(await loadPlatformAccess(ctx)).ok) notFound();
  const next = safeNextPath(requestedNext, "/admin");
  return (
    <Shell description="Admin accounts need an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, …). Set it up once; you'll enter a code each time you sign in.">
      <MfaEnrollment next={next} />
    </Shell>
  );
}

function Shell({ description, children }: { description: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-3xl font-bold text-brand">Two-step verification</h1>
        <p className="mt-1 text-muted-foreground">{description}</p>
      </div>
      {children}
      <form action={signOutAction} className="text-center">
        <Button type="submit" variant="link" className="text-muted-foreground">
          Sign out instead
        </Button>
      </form>
    </div>
  );
}
