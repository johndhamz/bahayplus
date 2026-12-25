import { describe, expect, it } from "vitest";
import { deniedReason, validateManifest } from "@/lib/build/deploy-manifest";

describe("deployment deny-list", () => {
  it.each([
    ".env",
    ".env.local",
    "apps/web/.env.local",
    "apps/web/.env.production",
    "modules/billing/.env.staging.local",
    "packages/ui/deep/nested/.ENV",
    "certs/server.pem",
    "apps/web/private.key",
    "keys/upload.p12",
    "apps/web/settings.local",
    "supabase/.temp/project-ref",
    "supabase/.branches/_current_branch",
    "apps/web/supabase/.temp/pooler-url",
    "test-results/run/trace.zip",
    "apps/web/playwright-report/index.html",
    "tests/e2e/.auth/admin.json",
    "apps/web/.next/server/app.js",
    "packages/ui/node_modules/x/index.js",
    "coverage/lcov.info",
    "apps/web/tsconfig.tsbuildinfo",
    ".npmrc",
    "home/id_ed25519",
    ".\\apps\\web\\.env.local",
  ])("denies %s", (path) => {
    expect(deniedReason(path)).not.toBeNull();
  });

  it.each([
    "apps/web/.env.example",
    "apps/web/app/provider/o/[orgId]/coverage/page.tsx",
    "apps/web/lib/env/schema.ts",
    "supabase/migrations/20261025000100_authorization_foundation.sql",
    "docs/deployment/environment-variables.md",
    "apps/web/public/sw.js",
    "modules/files/application/keys.ts",
  ])("allows %s", (path) => {
    expect(deniedReason(path)).toBeNull();
  });
});

describe("deployment manifest validation", () => {
  const tracked = new Set(["package.json", "apps/web/app/page.tsx", "apps/web/.env.example"]);

  it("passes when every file is tracked or explicitly expected", () => {
    const files = [...tracked, ".vercel/project.json"];
    expect(validateManifest(files, tracked, [".vercel/project.json"])).toEqual([]);
  });

  it("reports untracked files even when no deny rule matches", () => {
    expect(validateManifest([...tracked, "notes/todo.txt"], tracked)).toEqual([
      { path: "notes/todo.txt", reason: "not tracked by git" },
    ]);
  });

  it("reports a denied file even when git tracks it", () => {
    const withSecret = new Set([...tracked, "apps/web/.env.local"]);
    expect(validateManifest([...withSecret], withSecret)).toEqual([
      { path: "apps/web/.env.local", reason: "denied: environment file" },
    ]);
  });

  it("does not let the expected-file list excuse a nested look-alike", () => {
    const problems = validateManifest(["apps/web/.vercel/project.json"], tracked, [".vercel/project.json"]);
    expect(problems).toHaveLength(1);
  });
});
