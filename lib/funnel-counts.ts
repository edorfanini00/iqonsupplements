// First-party daily funnel step counts (IQON Daily storefront, measurement option (a)).
// Unjoined per-handle totals only: no identifier, cookie, URL, referrer or click ID is
// read, sent or stored. The whole feature is off unless the server sets
// FUNNEL_COUNTS_ENABLED=1 (see docs/funnel-counts.md).
import { products } from "./catalog";
import { nativeConsent } from "./shopify-consent";

export const FUNNEL_STEPS = ["landing", "product_view", "add_to_cart", "handoff_click"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];
export const FUNNEL_ENDPOINT = "/api/funnel";
/** Per-tab boolean: this tab already counted its landing. Holds no identifier. */
export const FUNNEL_LANDING_KEY = "iqon:funnel-landed";

// The storefront's own catalog handles. Anything else is never sent or stored.
const HANDLES: ReadonlySet<string> = new Set(products.map(p => p.id));
export const FUNNEL_HANDLES: readonly string[] = [...HANDLES];
export const isFunnelStep = (value: unknown): value is FunnelStep =>
  typeof value === "string" && (FUNNEL_STEPS as readonly string[]).includes(value);
export const isFunnelHandle = (value: unknown): value is string => typeof value === "string" && HANDLES.has(value);

/** Native Shopify analytics consent, loaded and fresh, and no Global Privacy Control. */
export function funnelConsent(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if ((navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true) return false;
    return nativeConsent().analytics === true;
  } catch {
    return false;
  }
}

/** Fire-and-forget; never awaited, so it cannot delay or break navigation. */
export function sendFunnelStep(enabled: boolean, handle: string, step: FunnelStep): boolean {
  if (enabled !== true || !isFunnelHandle(handle) || !isFunnelStep(step) || !funnelConsent()) return false;
  try {
    // keepalive survives the checkout navigation. No cookies, and the Referer is
    // reduced to the origin so no path, query or click ID leaves the page.
    void fetch(FUNNEL_ENDPOINT, {
      method: "POST", keepalive: true, credentials: "omit", cache: "no-store", referrerPolicy: "strict-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ handle, step }),
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** One product page view: `landing` for the tab's first counted product view, then `product_view`. */
export function trackFunnelProductView(enabled: boolean, handle: string): boolean {
  if (enabled !== true || !isFunnelHandle(handle) || !funnelConsent()) return false;
  let landing = false;
  try {
    if (window.sessionStorage.getItem(FUNNEL_LANDING_KEY) !== "1") {
      window.sessionStorage.setItem(FUNNEL_LANDING_KEY, "1");
      landing = true;
    }
  } catch {
    // Storage unavailable: undercount landings rather than count every view as one.
  }
  if (landing) sendFunnelStep(enabled, handle, "landing");
  return sendFunnelStep(enabled, handle, "product_view");
}

/** A checkout handoff counts once for each distinct catalog handle in the bag. */
export function trackFunnelHandoff(enabled: boolean, handles: readonly string[]): number {
  let sent = 0;
  for (const handle of new Set(handles)) if (sendFunnelStep(enabled, handle, "handoff_click")) sent++;
  return sent;
}
