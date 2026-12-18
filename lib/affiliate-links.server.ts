/** Server-only: verify an affiliate code against Shopify (read-only Admin API) and set the share-link cookie. */
import { NextResponse } from "next/server";
import { shopifyAdmin, shopifyAdminConfigured } from "./affiliates/shopify-admin";
import {
  AFFILIATE_CODE_COOKIE, affiliateCookieOptions, evaluateAffiliateDiscount, normalizeAffiliateCode, safeReturnPath,
  type AffiliateCodeCheck, type AffiliateDiscountNode,
} from "./affiliate-links";
import { LINK_CLICK_SEEN_COOKIE, isCountableClick, isRepeatClick, linkClickSeenCookieOptions, readCookie, type LinkClickSource } from "./affiliate-link-clicks";
import { clickCountAllowed, clickVisitorHash, reportLinkClickWithinBudget, type ClickReporter } from "./affiliate-link-clicks.server";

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
 * and code per hour and at most LINK_CLICK_IP_LIMIT per IP and window, is reported to IQON Health with the visitor
 * hash, so Health also counts a cookie-less person once per hour per link (T56). Codes
 * Shopify says are paused, unknown or not an affiliate's are never reported; when Shopify cannot be asked
 * ("unavailable") the click is still reported and Health counts it only for a confirmed code of an active affiliate.
 * The landing waits at most LINK_CLICK_WRITE_BUDGET_MS for Health; the one-hour repeat cookie is set only when Health
 * accepted the click in time, so a lost click never silences the browser. Over the per-IP cap, or when the report
 * fails, the shopper lands exactly the same; only the count is affected. Never throws for counting reasons.
 */
export async function captureAffiliateLink(
  request: Request,
  rawCode: unknown,
  rawTo: unknown,
  lookup: AffiliateLookup = lookupAffiliateCode,
  options: { source?: LinkClickSource; report?: ClickReporter; allow?: (request: Request) => Promise<boolean> } = {},
): Promise<NextResponse> {
  const url = new URL(request.url);
  const response = NextResponse.redirect(new URL(safeReturnPath(rawTo), url.origin), 302);
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  // The per-IP cap is checked alongside the Shopify lookup (not after it), so it adds at most its own 250 ms budget
  // when Shopify answers first. Any person's navigation carrying a well-formed, non-repeated code spends a slot
  // (Shopify has not answered yet); a bot, a repeat or a malformed code never asks the limiter.
  const candidate = normalizeAffiliateCode(rawCode);
  const countable = !!candidate && isCountableClick(request) && !isRepeatClick(readCookie(request.headers.get("cookie"), LINK_CLICK_SEEN_COOKIE), candidate);
  const allowed = countable ? Promise.resolve().then(() => (options.allow ?? clickCountAllowed)(request)).catch(() => true) : Promise.resolve(false);
  const result = await lookup(rawCode);
  const secure = url.protocol === "https:";
  if (result.valid) response.cookies.set(AFFILIATE_CODE_COOKIE, result.code, affiliateCookieOptions(secure));
  const code = result.valid ? result.code : result.reason === "unavailable" ? candidate : null;
  if (code && countable && (await allowed)) {
    let accepted = false;
    try {
      const visitor = clickVisitorHash(request);
      const report: ClickReporter = options.report ?? ((c, s, v) => reportLinkClickWithinBudget(c, s, { visitor: v }));
      accepted = (await report(code, options.source ?? "r", visitor)) !== false;
    } catch {
      // Counting never breaks the landing.
    }
    if (accepted) response.cookies.set(LINK_CLICK_SEEN_COOKIE, code, linkClickSeenCookieOptions(secure));
  }
  return response;
}
