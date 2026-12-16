/** Server-only: verify an affiliate code against Shopify (read-only Admin API) and set the share-link cookie. */
import { NextResponse } from "next/server";
import { shopifyAdmin, shopifyAdminConfigured } from "./affiliates/shopify-admin";
import {
  AFFILIATE_CODE_COOKIE, affiliateCookieOptions, evaluateAffiliateDiscount, normalizeAffiliateCode, safeReturnPath,
  type AffiliateCodeCheck, type AffiliateDiscountNode,
} from "./affiliate-links";
import { LINK_CLICK_SEEN_COOKIE, isCountableClick, isRepeatClick, linkClickSeenCookieOptions, readCookie, type LinkClickSource } from "./affiliate-link-clicks";
import { reportLinkClickAfterResponse, type ClickReporter } from "./affiliate-link-clicks.server";

/**
 * Read-only lookup of the exact ownership signals Health writes when it provisions a creator's Daily code:
 * the iqon.affiliate_owner metafield and the "IQON <id> <token> v<n>" title. A query document, never a mutation.
 */
export const AFFILIATE_DISCOUNT_QUERY = `query IQONAffiliateLinkCode($code: String!) {
  codeDiscountNodeByCode(code: $code) {
    id
    metafield(namespace: "iqon", key: "affiliate_owner") { value }
    codeDiscount { __typename ... on DiscountCodeBasic { title status codes(first: 10) { nodes { code } } } }
  }
}`;

export type AdminReader = <T>(query: string, variables: Record<string, unknown>) => Promise<T>;
export type AffiliateLookup = (raw: unknown) => Promise<AffiliateCodeCheck>;

export async function lookupAffiliateCode(raw: unknown, admin: AdminReader = shopifyAdmin, configured: () => boolean = shopifyAdminConfigured): Promise<AffiliateCodeCheck> {
  const code = normalizeAffiliateCode(raw);
  if (!code) return { valid: false, reason: "unknown" };
  // No Admin credentials on this deployment: the link still lands normally, it just cannot store a code.
  if (!configured()) return { valid: false, reason: "unavailable" };
  try {
    const data = await admin<{ codeDiscountNodeByCode: AffiliateDiscountNode }>(AFFILIATE_DISCOUNT_QUERY, { code });
    return evaluateAffiliateDiscount(code, data.codeDiscountNodeByCode);
  } catch {
    return { valid: false, reason: "unavailable" };
  }
}

/**
 * Land on a same-origin path. A verified ACTIVE affiliate code earns the 30 day cookie (the last valid link wins);
 * an unknown, paused or non-affiliate code sets nothing and shows no error. Never indexed, never cached.
 *
 * Click counting: a person's GET navigation (no HEAD, prefetch, subresource or link-preview bot), once per browser
 * and code per 30 minutes, is reported to IQON Health after the response is sent. Codes Shopify says are paused,
 * unknown or not an affiliate's are never reported; when Shopify cannot be asked ("unavailable") the click is still
 * reported and Health counts it only for a confirmed code of an active affiliate.
 */
export async function captureAffiliateLink(
  request: Request,
  rawCode: unknown,
  rawTo: unknown,
  lookup: AffiliateLookup = lookupAffiliateCode,
  options: { source?: LinkClickSource; report?: ClickReporter } = {},
): Promise<NextResponse> {
  const url = new URL(request.url);
  const response = NextResponse.redirect(new URL(safeReturnPath(rawTo), url.origin), 302);
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  const result = await lookup(rawCode);
  const secure = url.protocol === "https:";
  if (result.valid) response.cookies.set(AFFILIATE_CODE_COOKIE, result.code, affiliateCookieOptions(secure));
  const code = result.valid ? result.code : result.reason === "unavailable" ? normalizeAffiliateCode(rawCode) : null;
  if (code && isCountableClick(request) && !isRepeatClick(readCookie(request.headers.get("cookie"), LINK_CLICK_SEEN_COOKIE), code)) {
    response.cookies.set(LINK_CLICK_SEEN_COOKIE, code, linkClickSeenCookieOptions(secure));
    try {
      (options.report ?? reportLinkClickAfterResponse)(code, options.source ?? "r");
    } catch {
      // Counting never breaks the landing.
    }
  }
  return response;
}
