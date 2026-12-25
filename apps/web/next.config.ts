import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import rootPackage from "../../package.json";
import { resolveBuildInfo } from "./lib/build/build-info";

const isProd = process.env.NODE_ENV === "production";
const supabaseOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").origin;
  } catch {
    return "";
  }
})();

/**
 * Content Security Policy (production builds). Scripts and styles allow 'unsafe-inline' because the
 * App Router injects inline bootstrap scripts; moving to nonces is tracked in the security audit.
 * Network access is limited to this origin and the project's Supabase API.
 */
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob: ${supabaseOrigin}`.trim(),
  "font-src 'self'",
  `connect-src 'self' ${supabaseOrigin}`.trim(),
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  ...(isProd ? [{ key: "Content-Security-Policy", value: csp }] : []),
];

/**
 * The build identity is fixed at build time: a staging or production build without a full commit
 * SHA fails here (no silent fallback). Other phases (dev, `next start`) only re-read the config, and
 * the values below were already inlined, so they do not enforce it.
 */
export default function config(phase: string): NextConfig {
  const buildInfo = resolveBuildInfo(process.env, {
    now: new Date(),
    packageVersion: rootPackage.version,
    enforce: phase === PHASE_PRODUCTION_BUILD,
  });
  const nextConfig: NextConfig = {
    // Cache Components is deliberately off: nearly every page is per-user and authenticated.
    // See docs/architecture/09-risks-and-decisions.md (D-08).
    cacheComponents: false,
    poweredByHeader: false,
    env: {
      // Drives service-worker cache invalidation: every deploy gets new cache names.
      NEXT_PUBLIC_APP_VERSION: buildInfo.commitShort,
      // Build identity reported by /api/health.
      NEXT_PUBLIC_APP_COMMIT: buildInfo.commit,
      NEXT_PUBLIC_APP_BUILT_AT: buildInfo.builtAt,
      NEXT_PUBLIC_APP_ENVIRONMENT: buildInfo.environment,
      NEXT_PUBLIC_APP_RELEASE: buildInfo.version,
    },
    turbopack: {
      rules: {
        "*.css": {
          loaders: ["@tailwindcss/turbopack"],
          as: "*.css",
        },
      },
    },
    async headers() {
      return [
        { source: "/:path*", headers: securityHeaders },
        {
          source: "/sw.js",
          headers: [
            { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
            { key: "Service-Worker-Allowed", value: "/" },
            { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          ],
        },
      ];
    },
  };
  return nextConfig;
}
