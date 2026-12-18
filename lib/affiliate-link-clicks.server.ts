/**
 * Server-only: report one counted IQON Daily share-link click to IQON Health, the single store for click counts.
 * Uses the existing server-to-server relay identity (x-iqon-portal + Origin + shared secret, the same credential the
 * affiliate relay uses) plus an HMAC-SHA256 of the timestamped body with that secret, so Health accepts it only from
 * this storefront and only fresh. The landing waits at most LINK_CLICK_WRITE_BUDGET_MS (600 ms) for Health's answer so
 * the one-hour repeat cookie is set only for a click Health accepted; past the budget the shopper is redirected without
 * the repeat cookie (fail open) and the report keeps running after the response (next/server after), never awaited
 * further. Every error swallowed, never silently: each report that fails logs one line. The body is
 * {code, source, visitor}: `visitor` is a keyed hash of the shopper's IP and user agent (visitorHash below), so Health
 * can count a cookie-less person once per hour per link (T56). The raw IP and user agent never leave this storefront.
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

/**
 * Unique clicks (T56): one browser on one network as HMAC-SHA256(relay secret, "iqon-link-visitor-v1\n" + client IP +
 * "\n" + normalized user agent), hex. Byte-for-byte the same as IQON Health's visitorHash
 * (iqon-health lib/affiliates/link-click-dedupe.ts); Health keys it again with the code and keeps that key one hour.
 * Null without the relay secret (nothing is reported then anyway).
 */
const VISITOR_LABEL = "iqon-link-visitor-v1";

/** Lowercased, trimmed, inner whitespace collapsed, at most 512 characters (Health's normalizeUserAgent). */
export function normalizeUserAgent(ua: string | null | undefined): string {
  return (ua ?? "").trim().replace(/\s+/g, " ").toLowerCase().slice(0, 512);
}

export function visitorHash(secret: string, ip: string, userAgent: string | null | undefined): string {
  return createHmac("sha256", secret).update(`${VISITOR_LABEL}\n${ip.trim()}\n${normalizeUserAgent(userAgent)}`).digest("hex");
}

/**
 * The visitor hash for this landing. The client IP is read the same way as the shared limiter's getClientIp
 * (lib/affiliates/rate-limit.ts: Vercel's own x-vercel-forwarded-for, then x-real-ip), repeated here so the proxy
 * bundle does not load Prisma. Never throws.
 */
export function clickVisitorHash(request: Request, env: Env = process.env): string | null {
  const secret = env.SHARED_AFFILIATE_RELAY_SECRET;
  if (typeof secret !== "string" || secret.length < 32) return null;
  const ip = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  return visitorHash(secret, ip, request.headers.get("user-agent"));
}

export function signClickRelay(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}\n${body}`).digest("hex");
}

/** Prefix of every report log line (clicks and sign ups), so Vercel logs show each report Health did not count. */
const LOG_PREFIX = "[affiliate-link-clicks]";

type ReportOptions = { env?: Env; fetch?: Transport; now?: () => number };
type RelayConfig = ReturnType<typeof sharedRelayConfig>;
/** One POST's outcome: Health's status and parsed answer (null when not JSON), or the error that stopped it. */
type Attempt = { status: number; answer: Record<string, unknown> | null } | { error: unknown };

/**
 * The code as it may appear in a log line. An affiliate code is not a secret and here it is our own validated value;
 * IQON Health logs it on its click lines but leaves it out of its refusal lines, where the body is not trusted yet.
 */
const logCode = (code: unknown): string => String(code ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "(none)";

/** "TimeoutError: The operation was aborted due to timeout", with the secret and any visitor hash cut out. */
function errorText(error: unknown, secret: string): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";
  return raw.split(secret).join("[redacted]").replace(/[a-f0-9]{64}/gi, "[redacted]").slice(0, 200);
}

async function sendSignedReport(config: RelayConfig, path: string, payload: Record<string, unknown>, options: ReportOptions, signal: AbortSignal): Promise<Attempt> {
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
      signal,
    });
    if (response.status !== 202) {
      await response.body?.cancel().catch(() => {});
      return { status: response.status, answer: null };
    }
    const answer = (await response.json().catch(() => null)) as unknown;
    return { status: 202, answer: answer && typeof answer === "object" ? (answer as Record<string, unknown>) : null };
  } catch (error) {
    return { error };
  }
}

/**
 * Signed POSTs to Health's relay; resolves true only on `202 {counted:true}`. Never throws, and every attempt shares one
 * LINK_CLICK_REPORT_TIMEOUT_MS (3 s) signal, so a resend never stretches the report past 3 s. Never silent: a report
 * that is neither counted nor an expected 202 (counted:false for an unknown or paused code, a repeat within the hour, or
 * queued:true which Health finishes itself) logs one line with the path, the status or error and the code; never the
 * secret, the visitor hash, an IP or a user agent.
 *
 * Rollback safety (T56): an IQON Health build older than unique clicks answers 400 "Invalid click" to a body with the
 * `visitor` key. With `resendWithoutVisitor` such a 400 is resent once, at once, as {code, source} (signed again), so a
 * Health rollback loses the per-person rule, never the click.
 */
async function postSignedReport(
  path: string,
  payload: Record<string, unknown>,
  options: ReportOptions & { noun?: "click" | "sign up"; resendWithoutVisitor?: boolean } = {},
): Promise<boolean> {
  const noun = options.noun ?? "click";
  let config: RelayConfig;
  try {
    config = sharedRelayConfig(options.env ?? process.env);
  } catch {
    console.warn(`${LOG_PREFIX} relay not configured, ${noun} not reported`);
    return false;
  }
  const code = logCode(payload.code);
  const signal = AbortSignal.timeout(LINK_CLICK_REPORT_TIMEOUT_MS);
  let attempt = await sendSignedReport(config, path, payload, options, signal);
  if (options.resendWithoutVisitor && "status" in attempt && attempt.status === 400 && "visitor" in payload) {
    console.warn(`${LOG_PREFIX} ${path} answered 400 to a report with the visitor field (an older Health refuses it), resending ${code} once without it`);
    const withoutVisitor = { ...payload };
    delete withoutVisitor.visitor;
    attempt = await sendSignedReport(config, path, withoutVisitor, options, signal);
  }
  if ("error" in attempt) {
    console.error(`${LOG_PREFIX} ${path} failed (${errorText(attempt.error, config.secret)}), ${noun} ${code} not counted`);
    return false;
  }
  if (attempt.status !== 202) {
    console.error(`${LOG_PREFIX} ${path} answered ${attempt.status}, ${noun} ${code} not counted`);
    return false;
  }
  if (attempt.answer === null) {
    console.error(`${LOG_PREFIX} ${path} answered 202 without a readable answer, ${noun} ${code} not counted`);
    return false;
  }
  // 202 counted:false is expected (unknown or paused code, a repeat within the hour, queued for Health to finish): no log.
  return attempt.answer.counted === true;
}

/**
 * POST the click to Health. Resolves true only when Health answered 202 with counted:true (its own write succeeded);
 * a 202 with counted:false (an unknown or paused code, a repeat within the hour, or queued for Health to finish) is not
 * a stored click and must not earn the repeat cookie. A 400 to a body with `visitor` is resent once without it (an
 * older Health build). Never throws, never waits longer than 3 s in total.
 */
export async function reportLinkClick(
  code: string,
  source: LinkClickSource,
  options: ReportOptions & { visitor?: string | null } = {},
): Promise<boolean> {
  const { visitor, ...rest } = options;
  const payload = visitor && /^[a-f0-9]{64}$/.test(visitor) ? { code, source, visitor } : { code, source };
  return postSignedReport(LINK_CLICK_REPORT_PATH, payload, { ...rest, noun: "click", resendWithoutVisitor: true });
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
    console.warn(`${LOG_PREFIX} relay not configured, sign up not reported`);
    return false;
  }
  const emailHmac = email && email.trim() ? signupEmailHmac(secret, email) : null;
  return postSignedReport(LINK_SIGNUP_REPORT_PATH, { accountKey: signupAccountKey(customerGid), code, emailHmac }, { ...options, noun: "sign up" });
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
export type ClickReporter = (code: string, source: LinkClickSource, visitor: string | null) => unknown;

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
