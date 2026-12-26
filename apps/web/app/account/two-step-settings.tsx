"use client";

import { toast } from "sonner";
import { FormAlert } from "@bahayplus/ui/components/forms/form-alert";
import { FormField } from "@bahayplus/ui/components/forms/form-field";
import { SubmitButton } from "@bahayplus/ui/components/forms/submit-button";
import { Input } from "@bahayplus/ui/components/ui/input";
import { useActionForm } from "@bahayplus/ui/hooks/use-action-form";
import { DisableMfaInput } from "@bahayplus/validation/identity/auth";
import { MfaEnrollment } from "@/app/(auth)/mfa/mfa-forms";
import { disableTotpAction } from "@/lib/actions/mfa";

/** Optional two-step verification: turn it on with an authenticator app, or turn it off with a code. */
export function TwoStepSettings({ enabled, required }: { enabled: boolean; required: boolean }) {
  if (!enabled) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Off.</span> Add an authenticator app (Google Authenticator,
          Microsoft Authenticator, 1Password, …) and Bahay+ will ask for a 6-digit code each time you sign in, so a
          stolen password alone can&apos;t open your account.
        </p>
        <p className="text-sm text-muted-foreground">
          Keep the app on a phone you won&apos;t lose. If you lose access to it, you&apos;ll need Bahay+ support to
          reset two-step verification before you can sign in.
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
      {required ? (
        <p className="text-sm text-muted-foreground">Two-step verification is required for Bahay+ admin accounts.</p>
      ) : (
        <DisableTwoStepForm />
      )}
    </div>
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
