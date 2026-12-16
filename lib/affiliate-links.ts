/**
 * Affiliate share links for IQON Daily: https://www.iqondaily.com/r/<CODE>, or ?code=<CODE> on any storefront URL.
 * Pure helpers shared by the capture route, the proxy, the cart server and the affiliate dashboard. Server-side
 * validation lives in lib/affiliate-links.server.ts; this module never calls Shopify and holds no pricing logic.
 * See docs/affiliate-links.md.
 */
export const AFFILIATE_CODE_COOKIE = "iqon_affiliate_code";
/** Thirty days, the same window the affiliate program quotes to creators. */
export const AFFILIATE_CODE_MAX_AGE = 60 * 60 * 24 * 30;
export const AFFILIATE_LINK_ORIGIN = "https://www.iqondaily.com";

/** Canonical uppercase alphanumeric personal codes only (for example GRACIE10). Anything else is never a candidate. */
export function normalizeAffiliateCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase();
  return /^[A-Z0-9]{2,40}$/.test(code) ? code : null;
}

export function affiliateLinkUrl(code: string, origin: string = AFFILIATE_LINK_ORIGIN): string {
  return `${origin}/r/${encodeURIComponent(code)}`;
}

const PLACEHOLDER_ORIGIN = "https://placeholder.invalid";
/**
 * Same-origin landing path only. Absolute URLs, protocol-relative and backslash forms, control characters and the
 * API, account, affiliate portal and link paths themselves all fall back to the home page. A stray `code` query is removed.
 *
 * The checks run on the NORMALIZED parse, not only on the raw string: WHATWG parsing collapses dot segments and turns
 * backslashes into slashes, so "/.//evil.com", "/%2e//evil.com", "/x/..//evil.com" and "/x/..\\/evil.com" all come out as
 * the protocol-relative "//evil.com", which a later `new URL(path, origin)` would resolve to another host.
 */
export function safeReturnPath(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  const value = raw.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || /[\u0000-\u001f\u007f]/.test(value)) return "/";
  let url: URL;
  try { url = new URL(value, PLACEHOLDER_ORIGIN); } catch { return "/"; }
  if (url.origin !== PLACEHOLDER_ORIGIN || url.username || url.password) return "/";
  const pathname = url.pathname;
  if (!pathname.startsWith("/") || pathname.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(pathname)) return "/";
  if (/^\/(api|account|affiliates|_next|r)(\/|$)/.test(pathname)) return "/";
  url.searchParams.delete("code");
  const result = pathname + url.search;
  // Belt and braces: the path we hand back must resolve to the same origin it is later joined with.
  try { if (new URL(result, PLACEHOLDER_ORIGIN).origin !== PLACEHOLDER_ORIGIN) return "/"; } catch { return "/"; }
  return result;
}

/** Cookie attributes for the stored code. HttpOnly: the browser never needs to read it, the cart server applies it. */
export function affiliateCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: AFFILIATE_CODE_MAX_AGE };
}

/**
 * Health (the canonical affiliate authority) titles every affiliate-owned discount on this Shopify store
 * "IQON <affiliateId> <ownershipToken> v<version>" and may also tag it with the iqon.affiliate_owner metafield.
 * Either signal proves the code belongs to an affiliate; a marketing code such as SPRING10 carries neither.
 */
export const AFFILIATE_DISCOUNT_TITLE = /^IQON \S+ [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} v\d+$/i;

export type AffiliateDiscountNode = {
  id?: string;
  metafield?: { value?: string | null } | null;
  codeDiscount?: {
    __typename?: string;
    title?: string | null;
    status?: string | null;
    codes?: { nodes?: { code?: string | null }[] } | null;
  } | null;
} | null | undefined;

export type AffiliateCodeCheck =
  | { valid: true; code: string }
  | { valid: false; reason: "unknown" | "inactive" | "not-affiliate" | "unavailable" };

/** Decide from a read-only Admin API node whether the requested code is an ACTIVE affiliate-owned discount. */
export function evaluateAffiliateDiscount(requested: string, node: AffiliateDiscountNode): AffiliateCodeCheck {
  const discount = node?.codeDiscount;
  if (!node || !discount) return { valid: false, reason: "unknown" };
  const owned = !!node.metafield?.value?.trim() || AFFILIATE_DISCOUNT_TITLE.test(discount.title ?? "");
  if (!owned) return { valid: false, reason: "not-affiliate" };
  if (discount.status !== "ACTIVE") return { valid: false, reason: "inactive" };
  // Shopify matches codes case-insensitively; keep the merchant's exact spelling on the cart when it is listed.
  const listed = discount.codes?.nodes?.map(n => n.code).find(c => typeof c === "string" && c.toUpperCase() === requested.toUpperCase());
  return { valid: true, code: normalizeAffiliateCode(listed) ?? requested };
}

type CartCodes = { discountCodes?: { code: string; applicable: boolean }[] } | null | undefined;
/** The code list to send so the stored affiliate code joins the bag's existing codes; null when it is already there. */
export function codesWithAffiliate(cart: CartCodes, code: string): string[] | null {
  const current = (cart?.discountCodes ?? []).map(d => d.code);
  if (current.some(c => c.toUpperCase() === code)) return null;
  return [...current, code];
}
export function affiliateCodeApplied(cart: CartCodes, code: string): boolean {
  return !!cart?.discountCodes?.some(d => d.code.toUpperCase() === code && d.applicable);
}
