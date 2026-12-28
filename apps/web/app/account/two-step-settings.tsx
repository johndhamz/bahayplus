"use client";

import { useState } from "react";
import { toast } from "sonner";
import { FormAlert } from "@bahayplus/ui/components/forms/form-alert";
import { FormField } from "@bahayplus/ui/components/forms/form-field";
import { SubmitButton } from "@bahayplus/ui/components/forms/submit-button";
import { Input } from "@bahayplus/ui/components/ui/input";
import { useActionForm } from "@bahayplus/ui/hooks/use-action-form";
import { Button } from "@bahayplus/ui/components/ui/button";
import { DisableMfaInput, GenerateRecoveryCodesInput } from "@bahayplus/validation/identity/auth";
import { MfaEnrollment } from "@/app/(auth)/mfa/mfa-forms";
import { disableTotpAction, generateRecoveryCodesAction } from "@/lib/actions/mfa";

/** Optional two-step verification: turn it on with an authenticator app, or turn it off with a code. */
export function TwoStepSettings({
  enabled,
  required,
  backupCodesRemaining,
}: {
  enabled: boolean;
  required: boolean;
  backupCodesRemaining: number;
}) {
  if (!enabled) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Off.</span> Add an authenticator app (Google Authenticator,
          Microsoft Authenticator, 1Password, …) and Bahay+ will ask for a 6-digit code each time you sign in, so a
          stolen password alone can&apos;t open your account.
        </p>
        <p className="text-sm text-muted-foreground">
          After turning it on, create backup codes and keep them somewhere safe. If you lose your phone, a backup code
          gets you back in. Without one, you&apos;ll need Bahay+ support to reset two-step verification.
        </p>
        <MfaEnrollment next="/account" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">On.</span> Bahay+ asks for a code from your authenticator app each
        time you sign in.
      </p>
      <BackupCodes remaining={backupCodesRemaining} />
      {required ? (
        <p className="text-sm text-muted-foreground">Two-step verification is required for Bahay+ admin accounts.</p>
      ) : (
        <DisableTwoStepForm />
      )}
    </div>
  );
}

/** Backup codes: how many are left, and a form (current code required) that creates a fresh set, shown once. */
function BackupCodes({ remaining }: { remaining: number }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const { form, onSubmit, pending, formError } = useActionForm({
    schema: GenerateRecoveryCodesInput,
    defaultValues: { code: "" },
    action: generateRecoveryCodesAction,
    onSuccess: (data) => {
      setCodes(data.codes);
      form.reset();
    },
  });
  if (codes) {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-border p-4">
        <h3 className="font-semibold">Your backup codes</h3>
        <p className="text-sm text-muted-foreground">
          Save these now: they won&apos;t be shown again. Each code works once and replaces any codes you had before.
        </p>
        <ul data-testid="backup-codes" className="grid grid-cols-2 gap-2 font-mono text-sm">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              await navigator.clipboard.writeText(codes.join("\n"));
              toast.success("Backup codes copied.");
            }}
          >
            Copy codes
          </Button>
          <Button type="button" onClick={() => setCodes(null)}>
            I&apos;ve saved them
          </Button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <div>
        <h3 className="font-semibold">Backup codes</h3>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="backup-codes-remaining">
          {remaining > 0
            ? `You have ${remaining} unused backup ${remaining === 1 ? "code" : "codes"}. Creating new ones replaces them.`
            : "You have no backup codes. Create them so you can still sign in if you lose your phone."}
        </p>
      </div>
      <FormAlert message={formError} />
      <FormField
        control={form.control}
        name="code"
        label="Code to create backup codes"
        required
        description="Enter a current code from your authenticator app."
      >
        {(field, a11y) => (
          <Input
            {...field}
            {...a11y}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            className="font-mono tracking-widest sm:max-w-48"
          />
        )}
      </FormField>
      <SubmitButton pending={pending} pendingLabel="Creating…" className="w-fit">
        {remaining > 0 ? "Create new backup codes" : "Create backup codes"}
      </SubmitButton>
    </form>
  );
}

function DisableTwoStepForm() {
  const { form, onSubmit, pending, formError } = useActionForm({
    schema: DisableMfaInput,
    defaultValues: { code: "" },
    action: disableTotpAction,
    onSuccess: (_d, message) => {
      toast.success(message ?? "Two-step verification is off.");
      form.reset();
    },
  });
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormAlert message={formError} />
      <FormField
        control={form.control}
        name="code"
        label="Code to turn it off"
        required
        description="Enter a current code from your authenticator app."
      >
        {(field, a11y) => (
          <Input
            {...field}
            {...a11y}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            className="font-mono tracking-widest sm:max-w-48"
          />
        )}
      </FormField>
      <SubmitButton pending={pending} pendingLabel="Turning off…" variant="outline" className="w-fit">
        Turn off two-step verification
      </SubmitButton>
    </form>
  );
}
