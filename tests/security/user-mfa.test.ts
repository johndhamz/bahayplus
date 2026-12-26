import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anonClient, cleanupTestUsers, createTestUser, verifySecondFactor, type TestUser } from "../support/supabase";
import { totp } from "../support/totp";

/**
 * Optional two-step verification for ordinary accounts. The rule is enforced by the database, so
 * these tests talk to the Data API and Storage directly, the way an attacker holding only the
 * password would.
 */
let user: TestUser;
let bystander: TestUser;
let secret: string;

const ownProfile = (client: TestUser["client"], id: string) => client.from("profiles").select("id").eq("id", id);

beforeAll(async () => {
  user = await createTestUser("mfa-optional");
  bystander = await createTestUser("mfa-bystander");
});
afterAll(cleanupTestUsers);

describe("optional two-step verification", () => {
  it("leaves an account without an authenticator app untouched", async () => {
    const { data, error } = await ownProfile(user.client, user.id);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
  });

  it("starting setup without confirming a code does not lock the account", async () => {
    const pending = await user.client.auth.mfa.enroll({ factorType: "totp", friendlyName: "abandoned" });
    expect(pending.error).toBeNull();
    expect((await ownProfile(user.client, user.id)).data).toHaveLength(1);
    await user.client.auth.mfa.unenroll({ factorId: pending.data!.id });
  });

  it("keeps working in the session that turned it on", async () => {
    secret = await verifySecondFactor(user);
    const { data, error } = await ownProfile(user.client, user.id);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
  });

  it("refuses a new password-only sign-in everywhere until a code is entered", async () => {
    const fresh = anonClient();
    expect((await fresh.auth.signInWithPassword({ email: user.email, password: user.password })).error).toBeNull();
    expect((await fresh.auth.mfa.getAuthenticatorAssuranceLevel()).data?.nextLevel).toBe("aal2");

    // Tables.
    const table = await ownProfile(fresh, user.id);
    expect(table.status).toBe(403);
    expect(table.error?.message).toBe("mfa_required");
    expect(table.data).toBeNull();
    // Writes.
    const write = await fresh.from("profiles").update({ full_name: "Intruder" }).eq("id", user.id).select("id");
    expect(write.status).toBe(403);
    // Functions.
    const rpc = await fresh.rpc("create_household", { p_name: "Intruder household" } as never);
    expect(rpc.status).toBe(403);
    expect(rpc.error?.message).toBe("mfa_required");
    // Storage.
    const listed = await fresh.storage.from("household-files").list(user.id);
    expect(listed.data ?? []).toEqual([]);
    const upload = await fresh.storage
      .from("household-files")
      .upload(`${user.id}/intruder.txt`, new Blob(["x"], { type: "text/plain" }));
    expect(upload.error).not.toBeNull();

    // A wrong code changes nothing.
    const { data: factors } = await fresh.auth.mfa.listFactors();
    const factorId = factors!.totp[0]!.id;
    expect((await fresh.auth.mfa.challengeAndVerify({ factorId, code: "000000" })).error).not.toBeNull();
    expect((await ownProfile(fresh, user.id)).status).toBe(403);

    // The right code opens the account.
    expect((await fresh.auth.mfa.challengeAndVerify({ factorId, code: totp(secret) })).error).toBeNull();
    const after = await ownProfile(fresh, user.id);
    expect(after.error).toBeNull();
    expect(after.data).toHaveLength(1);
  });

  it("does not affect other accounts or anonymous access", async () => {
    expect((await ownProfile(bystander.client, bystander.id)).data).toHaveLength(1);
    const anon = await anonClient().from("service_categories").select("slug").limit(1);
    expect(anon.error).toBeNull();
  });

  it("cannot be turned off from a password-only session", async () => {
    const fresh = anonClient();
    await fresh.auth.signInWithPassword({ email: user.email, password: user.password });
    const { data: factors } = await fresh.auth.mfa.listFactors();
    const removal = await fresh.auth.mfa.unenroll({ factorId: factors!.totp[0]!.id });
    expect(removal.error).not.toBeNull();
    expect((await ownProfile(fresh, user.id)).status).toBe(403);
  });

  it("stops applying once the user turns it off from a verified session", async () => {
    const { data: factors } = await user.client.auth.mfa.listFactors();
    expect((await user.client.auth.mfa.unenroll({ factorId: factors!.totp[0]!.id })).error).toBeNull();
    const fresh = anonClient();
    await fresh.auth.signInWithPassword({ email: user.email, password: user.password });
    const { data, error } = await ownProfile(fresh, user.id);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
  });
});
