/**
 * Build identity (docs/expansion/13-independent-review-resolution.md §6.3).
 *
 * Staging and production builds must be traceable to a commit: without a full commit SHA the build
 * fails instead of falling back to a placeholder. Local and test builds may fall back.
 *
 * This file is imported by next.config.ts, so it must stay free of app imports.
 */
export type BuildEnvironment = "local" | "test" | "staging" | "production";

export type BuildInfo = {
  /** Full 40-character commit SHA, or "" for an untracked local/test build. */
  commit: string;
  /** Short identifier used for service-worker cache names. Never empty. */
  commitShort: string;
  /** ISO-8601 build time. */
  builtAt: string;
  environment: BuildEnvironment;
  /** Application version from the root package.json. */
  version: string;
};

const FULL_SHA = /^[0-9a-f]{40}$/;
const ENVIRONMENTS: readonly BuildEnvironment[] = ["local", "test", "staging", "production"];

export class BuildInfoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuildInfoError";
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function resolveBuildInfo(
  env: Record<string, string | undefined>,
  options: {
    now: Date;
    packageVersion: string;
    /**
     * Whether a staging or production build without a commit SHA is an error. True for builds (the
     * default). False only where the config is re-read after the build (for example `next start`),
     * because the identity was already fixed at build time.
     */
    enforce?: boolean;
  },
): BuildInfo {
  const rawEnvironment = nonEmpty(env.APP_ENV) ?? "local";
  if (!ENVIRONMENTS.includes(rawEnvironment as BuildEnvironment)) {
    throw new BuildInfoError(`APP_ENV must be one of ${ENVIRONMENTS.join(", ")} (got "${rawEnvironment}").`);
  }
  const environment = rawEnvironment as BuildEnvironment;
  const traceable = environment === "staging" || environment === "production";

  const version = nonEmpty(options.packageVersion);
  if (!version) throw new BuildInfoError("The application version (root package.json) is missing.");

  // An empty string counts as missing: Vercel sets VERCEL_GIT_COMMIT_SHA="" when it has no git metadata.
  const sha = (nonEmpty(env.VERCEL_GIT_COMMIT_SHA) ?? nonEmpty(env.APP_COMMIT_SHA))?.toLowerCase();
  const builtAt = options.now.toISOString();

  if (sha && FULL_SHA.test(sha)) {
    return { commit: sha, commitShort: sha.slice(0, 12), builtAt, environment, version };
  }
  if (traceable && options.enforce !== false) {
    throw new BuildInfoError(
      `A ${environment} build needs a full 40-character commit SHA in VERCEL_GIT_COMMIT_SHA or APP_COMMIT_SHA ` +
        `(got ${sha ? `"${sha}"` : "nothing"}). Deploy from a full git clone or through the Git integration.`,
    );
  }
  return {
    commit: "",
    commitShort: nonEmpty(env.APP_VERSION) ?? `build-${options.now.getTime().toString(36)}`,
    builtAt,
    environment,
    version,
  };
}
