/**
 * Pre-deployment check. Run from the repository root before any `vercel deploy`:
 *
 *   npm run deploy:preflight                      # before uploading
 *   npm run deploy:preflight -- --verify <url>    # after deploying: the live build is this commit
 *
 * It refuses to continue unless the directory is a clean checkout of a pushed commit, contains only
 * tracked files (plus .vercel/project.json), matches no deny-list rule, and passes a secret scan.
 * See docs/deployment/staging-and-production.md.
 *
 * Node runs this file directly (type stripping), so imports carry the .ts extension.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { validateManifest } from "../../apps/web/lib/build/deploy-manifest.ts";

const ALLOWED_UNTRACKED = [".vercel/project.json", ".vercel/README.txt"];
const failures: string[] = [];

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trimEnd();
}

function fail(title: string, details: string[] = []): void {
  const shown = details.slice(0, 20).map((line) => `    ${line}`);
  if (details.length > 20) shown.push(`    … and ${details.length - 20} more`);
  failures.push([`✗ ${title}`, ...shown].join("\n"));
}

function pass(message: string): void {
  console.log(`✓ ${message}`);
}

/** Every file under root except .git, with repo-relative POSIX paths. Symlinks are not followed. */
function listFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir === root && entry.name === ".git") continue;
        walk(full);
      } else {
        files.push(relative(root, full).split("\\").join("/"));
      }
    }
  };
  walk(root);
  return files;
}

async function verifyDeployment(url: string, commit: string): Promise<void> {
  const target = new URL("/api/health", url);
  const response = await fetch(target, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  const body = (await response.json()) as { status?: string; build?: { commit?: string; environment?: string } };
  if (!response.ok || body.status !== "ok") fail(`${target.href} is not healthy (HTTP ${response.status}).`);
  else pass(`${target.href} is healthy.`);
  if (body.build?.commit !== commit) {
    fail(`The deployed build is not this commit.`, [
      `expected ${commit}`,
      `deployed ${body.build?.commit || "(no commit reported)"}`,
    ]);
  } else {
    pass(`Deployed commit ${commit} (${body.build.environment ?? "unknown environment"}).`);
  }
}

async function main(): Promise<void> {
  const root = git("rev-parse", "--show-toplevel");
  if (resolve(process.cwd()) !== resolve(root)) {
    fail("Run this from the repository root.", [`root: ${root}`, `here: ${process.cwd()}`]);
    return;
  }
  const commit = git("rev-parse", "HEAD");

  const verifyIndex = process.argv.indexOf("--verify");
  if (verifyIndex !== -1) {
    const url = process.argv[verifyIndex + 1];
    if (!url) fail("--verify needs the deployment URL.");
    else await verifyDeployment(url, commit);
    return;
  }

  // 1. A clean checkout: nothing modified, untracked or ignored except the Vercel project link.
  const dirty = git("status", "--porcelain", "--ignored")
    .split("\n")
    .filter(Boolean)
    .filter((line) => line !== "!! .vercel/");
  if (dirty.length > 0) {
    fail("The working tree is not a clean clone. Deploy from a fresh `git clone` of the commit.", dirty);
  } else {
    pass("Working tree is a clean checkout.");
  }

  // 2. The commit exists on the remote, so the deployment can be traced and reproduced.
  const remotes = git("branch", "-r", "--contains", commit).split("\n").filter(Boolean);
  if (remotes.length === 0) fail(`Commit ${commit} is not on any remote branch. Push it first.`);
  else pass(`Commit ${commit.slice(0, 12)} is on ${remotes[0]?.trim()}.`);

  // 3. Deny-list and allow-list over every file that would be uploaded.
  const tracked = new Set(git("ls-files", "-z").split("\0").filter(Boolean));
  const problems = validateManifest(listFiles(root), tracked, ALLOWED_UNTRACKED);
  if (problems.length > 0) {
    fail(
      "Files that must not be uploaded are present.",
      problems.map((problem) => `${problem.path}  (${problem.reason})`),
    );
  } else {
    pass(`All ${tracked.size} files are tracked and allowed.`);
  }

  // 4. Secret scan of the directory contents.
  const scan = spawnSync("gitleaks", ["dir", ".", "--redact", "--no-banner"], { encoding: "utf8" });
  if (scan.error) {
    fail("gitleaks is not installed, so the secret scan could not run.", ["Install it: brew install gitleaks"]);
  } else if (scan.status !== 0) {
    fail("The secret scan found possible secrets.", `${scan.stdout}${scan.stderr}`.trim().split("\n"));
  } else {
    pass("Secret scan found nothing.");
  }
}

try {
  await main();
} catch (error) {
  fail("Preflight could not complete.", [error instanceof Error ? error.message : String(error)]);
}
if (failures.length > 0) {
  console.error(`\n${failures.join("\n\n")}\n\nPreflight FAILED. Do not deploy.`);
  process.exit(1);
}
console.log("\nPreflight passed.");
