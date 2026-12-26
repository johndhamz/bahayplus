import { describe, expect, it } from "vitest";
import { mfaState } from "@/lib/auth/mfa-state";

describe("two-step verification state", () => {
  it("is off and never pending for an account without a verified factor", () => {
    for (const factors of [undefined, null, [], [{ status: "unverified" }]]) {
      for (const level of ["aal1", "aal2", null, undefined]) {
        expect(mfaState(factors, level)).toEqual({ enabled: false, pending: false });
      }
    }
  });

  it("is pending for a password-only session once a factor is verified", () => {
    expect(mfaState([{ status: "verified" }], "aal1")).toEqual({ enabled: true, pending: true });
    expect(mfaState([{ status: "unverified" }, { status: "verified" }], "aal1").pending).toBe(true);
  });

  it("is satisfied by a session that entered a code", () => {
    expect(mfaState([{ status: "verified" }], "aal2")).toEqual({ enabled: true, pending: false });
  });

  it("fails closed when the session level is unknown", () => {
    expect(mfaState([{ status: "verified" }], null).pending).toBe(true);
    expect(mfaState([{ status: "verified" }], undefined).pending).toBe(true);
    expect(mfaState([{ status: "verified" }], "aal3").pending).toBe(true);
  });
});
