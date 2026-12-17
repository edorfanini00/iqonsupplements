/**
 * Server-only: report one counted IQON Daily share-link click to IQON Health, the single store for click counts.
 * Uses the existing server-to-server relay identity (x-iqon-portal + Origin + shared secret, the same credential the
 * affiliate relay uses) plus an HMAC-SHA256 of the timestamped body with that secret, so Health accepts it only from
 * this storefront and only fresh. The landing waits at most LINK_CLICK_WRITE_BUDGET_MS (600 ms) for Health's answer so
 * the 30-minute repeat cookie is set only for a click Health accepted; past the budget the shopper is redirected without
 * the repeat cookie (fail open) and the report keeps running after the response (next/server after), never awaited
 * further. Every error swallowed. The body is {code, source}: no IP, user agent or visitor id.
 *
 * Flood guard (T36): one IP may count at most LINK_CLICK_IP_LIMIT clicks per LINK_CLICK_IP_WINDOW_MS through the
 * shared affiliates limiter (lib/affiliates/rate-limit.ts, Postgres-backed so it holds across instances). Over the cap
 * the shopper still lands normally with the code cookie; the click is just not reported, so a flood on this storefront
 * cannot become a flood of signed POSTs to Health. A limiter error or a limiter slower than its budget fails open.
 */
import { createHash, createHmac } from "node:crypto";
import { after } from "next/server";
import { sharedRelayConfig } from "./affiliates/shared-relay";
import type { RateLimitResult } from "./affiliates/rate-limit";
import type { LinkClickSource } from "./affiliate-link-clicks";

type Env = Record<string, string | undefined>;
type Transport = (input: string | URL, init?: RequestInit) => Promise<Response>;

export const LINK_CLICK_REPORT_PATH = "/api/integrations/body/link-clicks";
/** Sign ups from share links (T42): one NEW Shopify customer created while the visitor carried the link cookie. */
export const LINK_SIGNUP_REPORT_PATH = "/api/integrations/body/link-signups";
export const CLICK_RELAY_TIMESTAMP_HEADER = "x-iqon-click-timestamp";
export const CLICK_RELAY_SIGNATURE_HEADER = "x-iqon-click-signature";
export const LINK_CLICK_REPORT_TIMEOUT_MS = 3000;
/**
 * Longest the landing waits for Health's answer before redirecting without the repeat cookie. 600 ms (T36b): a shopper's
 * landing must not hang on a slow Health; Health itself gives its own database write 1.5 s, but that wait is Health's, not
 * this storefront's. A slower report still counts on Health (the POST finishes in `after`); only the repeat cookie is lost.
 */
export const LINK_CLICK_WRITE_BUDGET_MS = 600;

/** Counted clicks allowed per IP per window; a person clicking share links never comes near it (same cap as Health). */
export const LINK_CLICK_IP_LIMIT = 60;
export const LINK_CLICK_IP_WINDOW_MS = 10 * 60 * 1000;
export const LINK_CLICK_RATE_KEY = "share-link-click";
/** Longest the landing waits for the limiter's answer before counting anyway. */
export const LINK_CLICK_LIMITER_BUDGET_MS = 250;

export type ClickLimiter = (request: Request, routeKey: string, limit: number, windowMs: number) => Promise<RateLimitResult>;

/** Resolves `fallback` when `promise` has not settled within `ms`; the promise itself keeps running. */
function withinBudget<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([promise, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(fallback), ms); })]).finally(() => clearTimeout(timer));
}

/**
 * Whether this click may be counted: true under the cap, true when the limiter throws or is slower than its budget
 * (fail open), false only when the limiter answered "over the limit" in time. Never throws.
 */
export async function clickCountAllowed(request: Request, limiter?: ClickLimiter): Promise<boolean> {
  try {
    // Loaded on first use: the shared limiter pulls in the Prisma client, which the proxy bundle (every ?code= landing
    // and every /api/affiliates relay call) should not instantiate at module load. An import failure fails open too.
    const enforce = limiter ?? (await import("./affiliates/rate-limit")).enforceRateLimit;
    const result = await withinBudget(enforce(request, LINK_CLICK_RATE_KEY, LINK_CLICK_IP_LIMIT, LINK_CLICK_IP_WINDOW_MS), LINK_CLICK_LIMITER_BUDGET_MS, null);
    return result === null ? true : result.allowed;
  } catch {
    return true;
  }
}

export function signClickRelay(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}\n${body}`).digest("hex");
}

/** One signed POST to Health's relay; resolves true only on `202 {counted:true}`. Never throws, never waits longer than 3 s. */
async function postSignedReport(path: string, payload: Record<string, unknown>, options: { env?: Env; fetch?: Transport; now?: () => number } = {}): Promise<boolean> {
  let config: ReturnType<typeof sharedRelayConfig>;
  try {
    config = sharedRelayConfig(options.env ?? process.env);
  } catch {
    return false; // Relay not configured on this deployment: nothing to report to.
  }
  try {
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor((options.now ?? Date.now)() / 1000));
    const response = await (options.fetch ?? fetch)(new URL(path, config.health), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: config.portal,
        "x-iqon-portal": config.portal,
        "x-iqon-relay-secret": config.secret,
        [CLICK_RELAY_TIMESTAMP_HEADER]: timestamp,
        [CLICK_RELAY_SIGNATURE_HEADER]: signClickRelay(config.secret, timestamp, body),
      },
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(LINK_CLICK_REPORT_TIMEOUT_MS),
    });
    if (response.status !== 202) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const answer = (await response.json().catch(() => null)) as { counted?: unknown } | null;
    return answer?.counted === true;
  } catch {
    return false;
  }
}

/**
 * POST the click to Health. Resolves true only when Health answered 202 with counted:true (its own write succeeded);
 * a 202 with counted:false (Health's write failed, or the code is not a confirmed affiliate code) is not a stored
 * click and must not earn the repeat cookie. Never throws, never waits longer than 3 s.
 */
export async function reportLinkClick(
  code: string,
  source: LinkClickSource,
  options: { env?: Env; fetch?: Transport; now?: () => number } = {},
): Promise<boolean> {
  return postSignedReport(LINK_CLICK_REPORT_PATH, { code, source }, options);
}

/*
 * Sign ups from share links (T42, owner ask Dec 17: "how many sign up from each affiliate's link"). A sign up on this
 * storefront is the native /account passwordless first login that CREATED a new Shopify customer while the browser
 * carried the affiliate link cookie (lib/customer-account/link-signup.ts decides). Health keeps the count under the
 * same attribution rules as its own signup form (active affiliate's code, never the affiliate themselves, never before
 * the tracking start, once per account). Privacy: the body carries the code, a SHA-256 of the Shopify customer gid
 * (never the gid) and an HMAC of the account email with the relay secret so Health can refuse the affiliate's own
 * account without ever receiving the email; Health stores only the hash. No name, IP or user agent travels.
 */

/** SHA-256 hex of `daily:<customer gid>`: the once-per-account key Health stores (its signupAccountKey("daily", gid)). */
export function signupAccountKey(customerGid: string): string {
  return createHash("sha256").update(`daily:${customerGid}`).digest("hex");
}

/** HMAC-SHA256 hex of the lowercased, trimmed email with the shared relay secret (Health computes the same for the affiliate). */
export function signupEmailHmac(secret: string, email: string): string {
  return createHmac("sha256", secret).update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Report one new customer to Health. Resolves true only when Health counted it (202 counted:true); an unknown or paused
 * code, the affiliate's own account and an already counted account all answer counted:false. Never throws.
 */
export async function reportLinkSignup(
  code: string,
  customerGid: string,
  email: string | null,
  options: { env?: Env; fetch?: Transport; now?: () => number } = {},
): Promise<boolean> {
  let secret: string;
  try {
    secret = sharedRelayConfig(options.env ?? process.env).secret;
  } catch {
    return false;
  }
  const emailHmac = email && email.trim() ? signupEmailHmac(secret, email) : null;
  return postSignedReport(LINK_SIGNUP_REPORT_PATH, { accountKey: signupAccountKey(customerGid), code, emailHmac }, options);
}

/**
 * Report a sign up without holding the sign-in redirect for more than LINK_CLICK_WRITE_BUDGET_MS: a slower report is
 * handed to next/server `after` so it still finishes (3 s timeout). The answer is only logged; nothing depends on it.
 */
export async function reportLinkSignupWithinBudget(
  code: string,
  customerGid: string,
  email: string | null,
  options: Parameters<typeof reportLinkSignup>[3] & { budgetMs?: number } = {},
): Promise<boolean> {
  const pending = reportLinkSignup(code, customerGid, email, options);
  let settled = false;
  const markSettled = () => { settled = true; };
  void pending.then(markSettled, markSettled);
  const accepted = await withinBudget(pending, options.budgetMs ?? LINK_CLICK_WRITE_BUDGET_MS, false);
  if (!settled) {
    try {
      after(() => pending.then(() => undefined));
    } catch {
      void pending.catch(() => {});
    }
  }
  return accepted;
}

/** Resolves whether Health accepted the click within the budget; anything else (void, true) counts as accepted. */
export type ClickReporter = (code: string, source: LinkClickSource) => unknown;

/**
 * Default reporter: POSTs to Health and answers within LINK_CLICK_WRITE_BUDGET_MS. A report still in flight at the
 * budget resolves false (no repeat cookie) and is handed to next/server `after` so the function stays alive until
 * its own 3 s timeout; outside a request scope it simply finishes in the background.
 */
export async function reportLinkClickWithinBudget(
  code: string,
  source: LinkClickSource,
  options: Parameters<typeof reportLinkClick>[2] & { budgetMs?: number } = {},
): Promise<boolean> {
  const pending = reportLinkClick(code, source, options);
  let settled = false;
  const markSettled = () => { settled = true; };
  void pending.then(markSettled, markSettled);
  const accepted = await withinBudget(pending, options.budgetMs ?? LINK_CLICK_WRITE_BUDGET_MS, false);
  if (!settled) {
    try {
      after(() => pending.then(() => undefined));
    } catch {
      void pending.catch(() => {});
    }
  }
  return accepted;
}
