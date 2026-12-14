/**
 * Review and unsubscribe links carry a bearer token in the path. Once the page has rendered
 * (the token now lives only in component props) the address bar is rewritten to `/review` so
 * the token cannot leak through the URL to analytics, extensions, screenshots or a shared link.
 * The review pages also send `Referrer-Policy: no-referrer` and load no marketing pixel.
 */
export function stripReviewTokenFromUrl() {
  if (typeof window === "undefined") return;
  if (window.location.pathname === "/review") return;
  try {
    window.history.replaceState(window.history.state, "", "/review");
  } catch {
    // Non-fatal: the page keeps working with the original URL.
  }
}
