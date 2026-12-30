import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminClient,
  anonClient,
  cleanupTestUsers,
  createTestUser,
  verifySecondFactor,
  type TestUser,
} from "../support/supabase";

/**
 * Backup codes for two-step verification, exercised through the Data API the way a client (or an
 * attacker holding only the password) would reach them.
 */
let user: TestUser;
let codes: string[];

const ownProfile = (client: TestUser["client"], id: string) => client.from("profiles").select("id").eq("id", id);

async function passwordOnlySession() {
  const fresh = anonClient();
  expect((await fresh.auth.signInWithPassword({ email: user.email, password: user.password })).error).toBeNull();
  return fresh;
}

beforeAll(async () => {
  user = await createTestUser("mfa-recovery");
  await verifySecondFactor(user);
});
afterAll(cleanupTestUsers);

describe("two-step verification backup codes", () => {
  it("creates ten codes for a verified session and counts them", async () => {
    const created = await user.client.rpc("generate_mfa_recovery_codes");
    expect(created.error).toBeNull();
    codes = created.data!;
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
    expect((await user.client.rpc("mfa_recovery_codes_remaining")).data).toBe(10);
  });

  it("gives a password-only session nothing: no codes, no count, no redeeming", async () => {
    const fresh = await passwordOnlySession();
    const create = await fresh.rpc("generate_mfa_recovery_codes");
    expect(create.status).toBe(403);
    expect(create.error?.message).toBe("mfa_required");
    expect((await fresh.rpc("mfa_recovery_codes_remaining")).status).toBe(403);
    const redeem = await fresh.rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: codes[0]! });
    expect(redeem.error).not.toBeNull();
    expect((await ownProfile(fresh, user.id)).status).toBe(403);
  });

  it("does not let any client redeem a code directly, even a verified one", async () => {
    const verified = await user.client.rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: codes[0]! });
    expect(verified.error?.code).toBe("42501");
    const anonymous = await anonClient().rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: codes[0]! });
    expect(anonymous.error).not.toBeNull();
    expect((await user.client.rpc("mfa_recovery_codes_remaining")).data).toBe(10);
  });

  it("refuses a wrong code and leaves the account locked", async () => {
    const wrong = await adminClient().rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: "0000-0000-0000" });
    expect(wrong.error).toBeNull();
    expect(wrong.data).toBe(false);
    expect((await ownProfile(await passwordOnlySession(), user.id)).status).toBe(403);
  });

  it("a valid code turns two-step verification off so the password-only session works", async () => {
    const fresh = await passwordOnlySession();
    expect((await ownProfile(fresh, user.id)).status).toBe(403);

    const redeemed = await adminClient().rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: codes[3]! });
    expect(redeemed.error).toBeNull();
    expect(redeemed.data).toBe(true);

    // The same session, with the same token, is now accepted.
    const after = await ownProfile(fresh, user.id);
    expect(after.error).toBeNull();
    expect(after.data).toHaveLength(1);
    // Supabase Auth agrees: the account has no factor left to ask for.
    expect((await fresh.auth.getUser()).data.user?.factors ?? []).toHaveLength(0);

    // The account is told, and every code is gone.
    const notices = await fresh.from("notifications").select("kind, title").eq("kind", "account.two_step_off");
    expect(notices.data).toEqual([{ kind: "account.two_step_off", title: "A backup code was used" }]);
    const again = await adminClient().rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: codes[3]! });
    expect(again.data).toBe(false);
    const other = await adminClient().rpc("redeem_mfa_recovery_code", { p_user: user.id, p_code: codes[4]! });
    expect(other.data).toBe(false);
  });

  it("an account without two-step verification cannot create codes", async () => {
    const created = await user.client.rpc("generate_mfa_recovery_codes");
    expect(created.error?.message).toBe("forbidden");
  });
});
