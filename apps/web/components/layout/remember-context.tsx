"use client";

import { useEffect } from "react";
import { LAST_CONTEXT_COOKIE } from "@/lib/config/routes";

const SIX_MONTHS_SECONDS = 60 * 60 * 24 * 180;

/**
 * Remembers the household or organization the user has open, so the portal entry page can reopen
 * it next time. Rendered by the portal layouts after access has been checked.
 *
 * This runs in the browser on purpose. A layout only mounts when the user really opens the page,
 * whereas the proxy also sees background prefetches of links to *other* households (the switcher
 * lists them) and cannot tell them apart: Next.js removes the prefetch headers before the proxy
 * runs. Writing the cookie there let a prefetch change the remembered household.
 *
 * The cookie holds only an id, is a convenience, and is re-authorized by the entry page on use.
 */
export function RememberContext({ portal, id }: { portal: keyof typeof LAST_CONTEXT_COOKIE; id: string }) {
  useEffect(() => {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${LAST_CONTEXT_COOKIE[portal]}=${encodeURIComponent(id)}; Path=/; Max-Age=${SIX_MONTHS_SECONDS}; SameSite=Lax${secure}`;
  }, [portal, id]);
  return null;
}
