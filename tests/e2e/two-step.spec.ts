import { expect, test } from "@playwright/test";
import { loadLocalEnv } from "../support/env";
import { adminClient } from "../support/supabase";
import { totp } from "../support/totp";
import { DEMO_PASSWORD, login, passMfa } from "./support/auth";

/** Optional two-step verification for an ordinary account: turn on, sign in with a code, turn off. */
test("a user can turn two-step verification on, must enter a code to sign in, and can turn it off", async ({
  page,
}) => {
  loadLocalEnv();
  const email = `e2e-two-step-${crypto.randomUUID().slice(0, 8)}@bahayplus.test`;
  const created = await adminClient().auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`createUser failed: ${created.error?.message}`);
  const userId = created.data.user.id;

  try {
    // Off by default: no code prompt, and the account page offers setup.
    await login(page, email, undefined, "/account");
    await expect(page).toHaveURL(/\/account$/);
    const section = page.getByRole("region", { name: "Two-step verification" });
    await expect(section.getByText("Off.")).toBeVisible();

    // Turn it on.
    await section.getByRole("button", { name: "Set up authenticator app" }).click();
    await expect(section.getByRole("img", { name: /QR code/ })).toBeVisible();
    const secret = (await section.getByTestId("mfa-secret").textContent())!.trim();
    await section.getByLabel("Authentication code").fill(totp(secret));
    await section.getByRole("button", { name: "Verify" }).click();
    await expect(section.getByText("On.")).toBeVisible({ timeout: 30_000 });

    // A new sign-in with the right password only reaches the code prompt.
    await page.context().clearCookies();
    await login(page, email, undefined, "/account");
    await expect(page).toHaveURL(/\/mfa\?next=%2Faccount$/);
    await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible();
    // Other pages bounce back to the prompt too.
    await page.goto("/app");
    await expect(page).toHaveURL(/\/mfa\?next=%2Fapp$/);
    await page.getByLabel("Authentication code").fill("000000");
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByText(/That code didn.t work/).first()).toBeVisible();

    await page.goto("/mfa?next=%2Faccount");
    await passMfa(page, secret);
    await expect(page).toHaveURL(/\/account$/);

    // Turning it off needs a current code.
    const settings = page.getByRole("region", { name: "Two-step verification" });
    await settings.getByLabel("Code to turn it off").fill("000000");
    await settings.getByRole("button", { name: "Turn off two-step verification" }).click();
    await expect(settings.getByText(/That code didn.t work/).first()).toBeVisible();
    await settings.getByLabel("Code to turn it off").fill(totp(secret));
    await settings.getByRole("button", { name: "Turn off two-step verification" }).click();
    await expect(settings.getByText("Off.")).toBeVisible({ timeout: 30_000 });

    // The next sign-in asks for no code.
    await page.context().clearCookies();
    await login(page, email, undefined, "/account");
    await expect(page).toHaveURL(/\/account$/);
  } finally {
    await adminClient().auth.admin.deleteUser(userId);
  }
});

/** Backup codes: create them, then use one to get back in after "losing" the authenticator app. */
test("a user who lost their authenticator app signs in with a backup code, which turns two-step off", async ({
  page,
}) => {
  loadLocalEnv();
  const email = `e2e-backup-code-${crypto.randomUUID().slice(0, 8)}@bahayplus.test`;
  const created = await adminClient().auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true });
  if (created.error || !created.data.user) throw new Error(`createUser failed: ${created.error?.message}`);
  const userId = created.data.user.id;
  const noticeKinds = async () => {
    const { data } = await adminClient()
      .from("notifications")
      .select("kind")
      .eq("recipient_id", userId)
      .order("created_at");
    return (data ?? []).map((row) => row.kind);
  };

  try {
    await login(page, email, undefined, "/account");
    const section = page.getByRole("region", { name: "Two-step verification" });
    await section.getByRole("button", { name: "Set up authenticator app" }).click();
    const secret = (await section.getByTestId("mfa-secret").textContent())!.trim();
    await section.getByLabel("Authentication code").fill(totp(secret));
    await section.getByRole("button", { name: "Verify" }).click();
    await expect(section.getByText("On.")).toBeVisible({ timeout: 30_000 });
    await expect.poll(noticeKinds).toEqual(["account.two_step_on"]);

    // No codes yet; creating them needs a current authenticator code.
    await expect(section.getByTestId("backup-codes-remaining")).toContainText("You have no backup codes");
    await section.getByLabel("Code to create backup codes").fill("000000");
    await section.getByRole("button", { name: "Create backup codes" }).click();
    await expect(section.getByText(/That code didn.t work/).first()).toBeVisible();
    await section.getByLabel("Code to create backup codes").fill(totp(secret));
    await section.getByRole("button", { name: "Create backup codes" }).click();
    const shown = section.getByTestId("backup-codes").getByRole("listitem");
    await expect(shown).toHaveCount(10, { timeout: 30_000 });
    const codes = await shown.allTextContents();
    await section.getByRole("button", { name: "I've saved them" }).click();
    await page.reload();
    await expect(section.getByTestId("backup-codes-remaining")).toContainText("You have 10 unused backup codes");

    // New sign-in, no authenticator app at hand.
    await page.context().clearCookies();
    await login(page, email, undefined, "/app");
    await expect(page).toHaveURL(/\/mfa\?next=%2Fapp$/);
    await page.getByRole("button", { name: "Lost your phone? Use a backup code" }).click();
    await page.getByLabel("Backup code").fill("0000-0000-0000");
    await page.getByRole("button", { name: "Use backup code" }).click();
    await expect(page.getByText(/That backup code didn.t work/).first()).toBeVisible();
    await page.goto("/app");
    await expect(page).toHaveURL(/\/mfa\?next=%2Fapp$/);

    await page.getByRole("button", { name: "Lost your phone? Use a backup code" }).click();
    await page.getByLabel("Backup code").fill(codes[2]!.toUpperCase());
    await page.getByRole("button", { name: "Use backup code" }).click();
    await expect(page).toHaveURL(/\/account\?notice=backup-code-used$/, { timeout: 30_000 });
    const after = page.getByRole("region", { name: "Two-step verification" });
    await expect(after.getByText(/You signed in with a backup code/)).toBeVisible();
    await expect(after.getByText("Off.", { exact: true })).toBeVisible();
    expect(await noticeKinds()).toEqual([
      "account.two_step_on",
      "account.backup_codes_created",
      "account.two_step_off",
    ]);

    // The account is open again, and the next sign-in asks for no code.
    await page.goto("/app");
    await expect(page).not.toHaveURL(/\/mfa/);
    await page.context().clearCookies();
    await login(page, email, undefined, "/account");
    await expect(page).toHaveURL(/\/account$/);
  } finally {
    await adminClient().auth.admin.deleteUser(userId);
  }
});
