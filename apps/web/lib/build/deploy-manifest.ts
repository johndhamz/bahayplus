/**
 * Rules for what may be uploaded in a deployment
 * (docs/expansion/13-independent-review-resolution.md §6.1).
 *
 * Two independent checks: a recursive deny-list, and an allow-list (tracked files only).
 * Used by scripts/deploy/preflight.ts, which Node runs directly, so this file must have no imports
 * and no TypeScript-only runtime syntax.
 */

/** Directory names that are never uploaded, at any depth. */
const DENIED_DIRECTORIES = new Set([
  "node_modules",
  ".next",
  "test-results",
  "playwright-report",
  "blob-report",
  ".auth",
]);
/** Directory names denied only at the repository root (a route folder may share the name). */
const DENIED_ROOT_DIRECTORIES = new Set(["coverage", "out", "build"]);
const DENIED_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore", ".local", ".tsbuildinfo"];
const DENIED_BASENAMES = new Set(["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", ".npmrc", ".netrc"]);

function normalize(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

/** Returns why a path must not be uploaded, or null if no deny rule matches. Paths are repo-relative. */
export function deniedReason(path: string): string | null {
  const segments = normalize(path).split("/").filter(Boolean);
  const basename = segments.at(-1) ?? "";
  const lower = basename.toLowerCase();

  if (lower.startsWith(".env") && lower !== ".env.example") return "environment file";
  if (DENIED_BASENAMES.has(lower)) return "credential file";
  const extension = DENIED_EXTENSIONS.find((ext) => lower.endsWith(ext));
  if (extension) return `${extension} file`;

  const directories = segments.slice(0, -1);
  for (const [index, name] of directories.entries()) {
    if (DENIED_DIRECTORIES.has(name)) return `inside ${name}/`;
    if (index === 0 && DENIED_ROOT_DIRECTORIES.has(name)) return `inside /${name}/`;
    if (name === "supabase" && (directories[index + 1] === ".temp" || directories[index + 1] === ".branches")) {
      return `inside supabase/${directories[index + 1]}/`;
    }
  }
  return null;
}

export type ManifestProblem = { path: string; reason: string };

/**
 * Validates the files that would be uploaded.
 * @param paths every file in the upload directory, repo-relative
 * @param tracked the files git tracks at the commit being deployed
 * @param allowedUntracked exact untracked paths that are expected (for example ".vercel/project.json")
 */
export function validateManifest(
  paths: readonly string[],
  tracked: ReadonlySet<string>,
  allowedUntracked: readonly string[] = [],
): ManifestProblem[] {
  const allowed = new Set(allowedUntracked.map(normalize));
  const problems: ManifestProblem[] = [];
  for (const raw of paths) {
    const path = normalize(raw);
    if (allowed.has(path)) continue;
    const denied = deniedReason(path);
    if (denied) problems.push({ path, reason: `denied: ${denied}` });
    else if (!tracked.has(path)) problems.push({ path, reason: "not tracked by git" });
  }
  return problems;
}
