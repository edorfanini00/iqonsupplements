/**
 * Sign ups from affiliate share links (T42): which native /account sign-ins count as a NEW customer created while the
 * browser carried the affiliate link cookie (lib/affiliate-links.ts AFFILIATE_CODE_COOKIE, set by a counted
 * iqondaily.com/r/<CODE> landing). Pure: the callback handler reads the customer and reports; this decides.
 *
 * Shopify creates the customer the moment the passwordless code is verified on its hosted page, moments before it
 * redirects to /account/callback, so a customer whose `creationDate` lies within the login transaction's lifetime
 * (TRANSACTION_TTL_SECONDS, 10 minutes) before the callback is a sign up; anything older is an existing customer
 * logging in and is never reported. Health applies the remaining rules (active affiliate, not the affiliate's own
 * email, after the tracking start, once per account).
 */
import { AFFILIATE_CODE_COOKIE, normalizeAffiliateCode } from "../affiliate-links";
import { readCookie } from "../affiliate-link-clicks";
import { TRANSACTION_TTL_SECONDS } from "./oauth";

/** The one extra read after sign-in, only when the link cookie is present: creation time and email, nothing else. */
export const LINK_SIGNUP_CUSTOMER = `query IQONLinkSignupCustomer { customer { id creationDate emailAddress { emailAddress } } }`;

export const LINK_SIGNUP_MAX_ACCOUNT_AGE_MS = TRANSACTION_TTL_SECONDS * 1000;
/**
 * Longest the sign-in callback waits for the one extra customer read (the Health report has its own 600 ms budget): a
 * slow Customer Account API loses a count, never holds the sign-in. Shopify answers this read in well under a second.
 */
export const LINK_SIGNUP_READ_BUDGET_MS = 1500;

export type LinkSignupCustomer = { id?: unknown; creationDate?: unknown; emailAddress?: { emailAddress?: unknown } | null } | null | undefined;

/** The link code from the request's cookies, or null when the browser carries none (no customer read is needed then). */
export function linkSignupCode(cookieHeader: string | null): string | null {
  const raw = readCookie(cookieHeader, AFFILIATE_CODE_COOKIE);
  if (!raw) return null;
  // The same rule as the landing (normalizeAffiliateCode); a malformed percent escape is not a code either.
  try {
    return normalizeAffiliateCode(decodeURIComponent(raw));
  } catch {
    return null;
  }
}

/**
 * Whether this sign-in created the customer: the customer the token reads as is the signed-in one and its
 * `creationDate` lies within the last LINK_SIGNUP_MAX_ACCOUNT_AGE_MS (a minute of clock skew into the future is
 * tolerated). Returns the account's email for Health's self-referral HMAC (null when Shopify did not return one).
 */
export function newAccountFromSignIn(customer: LinkSignupCustomer, signedInCustomerId: string, nowMs: number): { email: string | null } | null {
  if (!customer || customer.id !== signedInCustomerId) return null;
  const created = typeof customer.creationDate === "string" ? Date.parse(customer.creationDate) : NaN;
  if (!Number.isFinite(created)) return null;
  const age = nowMs - created;
  if (age > LINK_SIGNUP_MAX_ACCOUNT_AGE_MS || age < -60_000) return null;
  const email = customer.emailAddress?.emailAddress;
  return { email: typeof email === "string" && email.trim() ? email : null };
}
