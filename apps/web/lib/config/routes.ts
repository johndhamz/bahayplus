export const PORTALS = ["app", "provider", "supplier", "worker", "admin"] as const;
export type Portal = (typeof PORTALS)[number];

export const PORTAL_HOME: Record<Portal, `/${Portal}`> = {
  app: "/app",
  provider: "/provider",
  supplier: "/supplier",
  worker: "/worker",
  admin: "/admin",
};

export const AUTH_ROUTES = {
  login: "/login",
  signup: "/signup",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  callback: "/auth/callback",
  confirm: "/auth/confirm",
  mfa: "/mfa",
} as const;

/** Returns the portal a pathname belongs to, or null for public paths. Matches whole segments only. */
export function portalOf(pathname: string): Portal | null {
  const first = pathname.split("/")[1] ?? "";
  return (PORTALS as readonly string[]).includes(first) ? (first as Portal) : null;
}

const PROTECTED_PREFIXES = ["/account", "/invite", "/mfa"];

export function isProtectedPath(pathname: string): boolean {
  return portalOf(pathname) !== null || PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Cookies remembering the last context opened per portal (a convenience only, always re-authorized).
 * Written in the browser by `RememberContext`, so they are not HttpOnly. The names differ from the
 * earlier proxy-written `bp_last_*` cookies, which were HttpOnly and so cannot be overwritten from
 * the browser.
 */
export const LAST_CONTEXT_COOKIE = {
  app: "bp_recent_household",
  provider: "bp_recent_provider",
  supplier: "bp_recent_supplier",
} as const;

/** Only allow same-origin relative redirects (prevents open redirects via ?next=). */
export function safeNextPath(next: string | null | undefined, fallback = "/app"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  try {
    const url = new URL(next, "http://placeholder.local");
    if (url.origin !== "http://placeholder.local") return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

export function loginRedirectPath(pathname: string, search = ""): string {
  return `${AUTH_ROUTES.login}?next=${encodeURIComponent(`${pathname}${search}`)}`;
}

/** Where a signed-in session that still owes a two-step verification code is sent. */
export function mfaRedirectPath(returnTo: string): string {
  return `${AUTH_ROUTES.mfa}?next=${encodeURIComponent(safeNextPath(returnTo))}`;
}
