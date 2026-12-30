"use client";

import { useState, useTransition } from "react";
import { FormAlert } from "@bahayplus/ui/components/forms/form-alert";
import { FormField } from "@bahayplus/ui/components/forms/form-field";
import { SubmitButton } from "@bahayplus/ui/components/forms/submit-button";
import { Button } from "@bahayplus/ui/components/ui/button";
import { Input } from "@bahayplus/ui/components/ui/input";
import { useActionForm } from "@bahayplus/ui/hooks/use-action-form";
import { RedeemRecoveryCodeInput, VerifyMfaInput } from "@bahayplus/validation/identity/auth";
import {
  redeemRecoveryCodeAction,
  startTotpEnrollmentAction,
  verifyTotpAction,
  type TotpEnrollment,
} from "@/lib/actions/mfa";

export function MfaVerifyForm({ factorId, next }: { factorId: string; next: string }) {
  const { form, onSubmit, pending, formError } = useActionForm({
    schema: VerifyMfaInput,
    defaultValues: { factorId, code: "", next },
    action: verifyTotpAction,
  });
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormAlert message={formError} />
      <FormField control={form.control} name="code" label="Authentication code" required>
        {(field, a11y) => (
          <Input
            {...field}
            {...a11y}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            className="font-mono tracking-widest"
          />
        )}
      </FormField>
      <SubmitButton pending={pending} pendingLabel="Verifying…" size="lg">
        Verify
      </SubmitButton>
    </form>
  );
}

/** For a user who lost their authenticator app: one backup code signs them in and turns two-step off. */
export function RecoveryCodeForm() {
  const [open, setOpen] = useState(false);
  const { form, onSubmit, pending, formError } = useActionForm({
    schema: RedeemRecoveryCodeInput,
    defaultValues: { code: "" },
    action: redeemRecoveryCodeAction,
  });
  if (!open) {
    return (
      <Button type="button" variant="link" className="w-fit self-center" onClick={() => setOpen(true)}>
        Lost your phone? Use a backup code
      </Button>
    );
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <p className="text-sm text-muted-foreground">
        Enter one of the backup codes you saved. It signs you in and turns two-step verification off, so set it up again
        afterwards. Each code works once.
      </p>
      <FormAlert message={formError} />
      <FormField control={form.control} name="code" label="Backup code" required>
        {(field, a11y) => (
          <Input
            {...field}
            {...a11y}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={20}
            placeholder="ab12-cd34-ef56"
            className="font-mono tracking-widest"
          />
        )}
      </FormField>
      <SubmitButton pending={pending} pendingLabel="Checking…" variant="outline">
        Use backup code
      </SubmitButton>
    </form>
  );
}

export function MfaEnrollment({ next }: { next: string }) {
  const [enrollment, setEnrollment] = useState<TotpEnrollment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!enrollment) {
    return (
      <div className="flex flex-col gap-4">
        <FormAlert message={error} />
        <Button
          size="lg"
          disabled={pending}
          aria-busy={pending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await startTotpEnrollmentAction();
              if (result.ok) setEnrollment(result.data);
              else setError(result.error.message);
            })
          }
        >
          {pending ? "Preparing…" : "Set up authenticator app"}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <ol className="flex list-decimal flex-col gap-4 pl-5 text-sm">
        <li>
          <p>Scan this QR code with your authenticator app.</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data URI from Supabase Auth */}
          <img
            src={enrollment.qrCode}
            alt="QR code for adding Bahay+ to your authenticator app"
            width={176}
            height={176}
            className="mt-3 rounded-md border border-border bg-white p-2"
          />
          <p className="mt-3 text-muted-foreground">
            Can&apos;t scan it? Enter this setup key instead:{" "}
            <code data-testid="mfa-secret" className="font-mono text-sm break-all text-foreground select-all">
              {enrollment.secret}
            </code>
          </p>
        </li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <MfaVerifyForm factorId={enrollment.factorId} next={next} />
    </div>
  );
}
