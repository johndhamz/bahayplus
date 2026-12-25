import { describe, expect, it } from "vitest";
import { BuildInfoError, resolveBuildInfo } from "@/lib/build/build-info";

const sha = "f7d071b4a5501234567890abcdef1234567890ab";
const options = { now: new Date("2026-12-26T00:00:00.000Z"), packageVersion: "0.1.0" };

describe("build identity", () => {
  it.each(["staging", "production"])("reports the full commit for a %s build", (environment) => {
    expect(resolveBuildInfo({ APP_ENV: environment, VERCEL_GIT_COMMIT_SHA: sha }, options)).toEqual({
      commit: sha,
      commitShort: "f7d071b4a550",
      builtAt: "2026-12-26T00:00:00.000Z",
      environment,
      version: "0.1.0",
    });
  });

  it("accepts APP_COMMIT_SHA when Vercel provides an empty SHA", () => {
    const info = resolveBuildInfo({ APP_ENV: "staging", VERCEL_GIT_COMMIT_SHA: "", APP_COMMIT_SHA: sha }, options);
    expect(info.commit).toBe(sha);
  });

  it.each([
    ["missing", {}],
    ["empty", { VERCEL_GIT_COMMIT_SHA: "" }],
    ["whitespace", { VERCEL_GIT_COMMIT_SHA: "   " }],
    ["short", { VERCEL_GIT_COMMIT_SHA: "f7d071b4a550" }],
    ["not hexadecimal", { VERCEL_GIT_COMMIT_SHA: "z".repeat(40) }],
  ])("fails a staging or production build when the SHA is %s", (_label, env) => {
    for (const environment of ["staging", "production"]) {
      expect(() => resolveBuildInfo({ APP_ENV: environment, ...env }, options)).toThrow(BuildInfoError);
    }
  });

  it("never falls back to APP_VERSION for staging or production", () => {
    expect(() => resolveBuildInfo({ APP_ENV: "production", APP_VERSION: "dev" }, options)).toThrow(BuildInfoError);
  });

  it.each(["local", "test"])("lets a %s build fall back to a non-empty placeholder", (environment) => {
    const info = resolveBuildInfo({ APP_ENV: environment, VERCEL_GIT_COMMIT_SHA: "" }, options);
    expect(info.commit).toBe("");
    expect(info.commitShort).toMatch(/^build-[0-9a-z]+$/);
    expect(resolveBuildInfo({ APP_ENV: environment, APP_VERSION: "mine" }, options).commitShort).toBe("mine");
  });

  it("treats a missing APP_ENV as local and rejects an unknown one", () => {
    expect(resolveBuildInfo({}, options).environment).toBe("local");
    expect(() => resolveBuildInfo({ APP_ENV: "prod" }, options)).toThrow(BuildInfoError);
  });

  it("does not enforce the SHA when the config is only re-read after the build", () => {
    const info = resolveBuildInfo({ APP_ENV: "production" }, { ...options, enforce: false });
    expect(info.environment).toBe("production");
    expect(info.commit).toBe("");
  });

  it("requires an application version", () => {
    expect(() => resolveBuildInfo({ APP_ENV: "local" }, { ...options, packageVersion: "" })).toThrow(BuildInfoError);
  });
});
