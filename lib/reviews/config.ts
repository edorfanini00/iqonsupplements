import { observationCutoff } from "../orders/webhooks/observation";
import { createHash } from "node:crypto";
import { CANONICAL_ORIGIN } from "../seo";
import { DEFAULT_SUPPORT_EMAIL, safeHttpsUrl } from "../orders/emails/format";
import type { EmailBrandConfig } from "../orders/emails/types";
import {
  BUSINESS_MAILING_ADDRESS,
  DAY_MS,
  MIN_TOKEN_SECRET_LENGTH,
  REVIEW_DELAY_DAYS_SKINCARE,
  REVIEW_DELAY_DAYS_SUPPLEMENTS,
  REVIEW_MAX_BODY_CHARS,
  REVIEW_MAX_DISPLAY_NAME_CHARS,
  REVIEW_MAX_SHIPMENT_AGE_DAYS,
  REVIEW_MAX_SUBMIT_BYTES,
  REVIEW_MAX_TITLE_CHARS,
  REVIEW_MIN_BODY_CHARS,
  REVIEW_REMINDER_DELAY_DAYS,
  REVIEW_RENEWAL_COOLDOWN_DAYS,
  REVIEW_TOKEN_TTL_DAYS,
  REVIEW_UNSUBSCRIBE_TOKEN_TTL_DAYS,
} from "./constants";

export {
  BUSINESS_MAILING_ADDRESS,
  DAY_MS,
  MIN_TOKEN_SECRET_LENGTH,
  REVIEW_DELAY_DAYS_SKINCARE,
  REVIEW_DELAY_DAYS_SUPPLEMENTS,
  REVIEW_MAX_BODY_CHARS,
  REVIEW_MAX_DISPLAY_NAME_CHARS,
  REVIEW_MAX_SHIPMENT_AGE_DAYS,
  REVIEW_MAX_SUBMIT_BYTES,
  REVIEW_MAX_TITLE_CHARS,
  REVIEW_MIN_BODY_CHARS,
  REVIEW_REMINDER_DELAY_DAYS,
  REVIEW_RENEWAL_COOLDOWN_DAYS,
  REVIEW_TOKEN_TTL_DAYS,
  REVIEW_UNSUBSCRIBE_TOKEN_TTL_DAYS,
};

export type Env = Record<string, string | undefined>;

/** Kill switch: sending is strictly OFF unless REVIEW_REQUESTS_ENABLED is set to exact "true". */
export function isReviewRequestsEnabled(env: Env = process.env): boolean {
  return env.REVIEW_REQUESTS_ENABLED?.trim() === "true";
}

/**
 * Grace before the first live run inside which shipments are NOT pre-enable backlog. The cron
 * runs once a day, so the owner's flip of REVIEW_REQUESTS_ENABLED precedes the first live run
 * (the recorded marker) by up to ~24h; 48h also covers one missed or failed daily run.
 */
export const REVIEW_ENABLE_GRACE_MS = 48 * 60 * 60 * 1000;

/** How far before the first live run an explicit REVIEW_REQUESTS_ENABLED_AT may reach (typo guard). */
export const REVIEW_ENABLED_AT_MAX_LEAD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Backlog cutoff: orders first shipped before it are the pre-enable backlog and are only emailed
 * via an explicit `review_backfill` seed. It must never be later than the moment the owner
 * enabled sending: the first live run minus REVIEW_ENABLE_GRACE_MS, or, when the optional
 * REVIEW_REQUESTS_ENABLED_AT (ISO timestamp of the flip) is valid, that value clamped to
 * [first live run - 7d, first live run] so a typo cannot release the whole backlog.
 * Null before the first live run (nothing has been enabled yet).
 */
export function reviewBacklogCutoff(firstLiveRunAt: Date | null, env: Env = process.env): Date | null {
  if (env.SUPPLEMENTS_ORDER_WEBHOOK_MODE === "observe") return observationCutoff(env);
  if (!firstLiveRunAt) return null;
  const markerMs = firstLiveRunAt.getTime();
  const raw = env.REVIEW_REQUESTS_ENABLED_AT?.trim();
  const explicitMs = raw ? Date.parse(raw) : Number.NaN;
  if (!Number.isFinite(explicitMs)) return new Date(markerMs - REVIEW_ENABLE_GRACE_MS);
  return new Date(Math.min(markerMs, Math.max(explicitMs, markerMs - REVIEW_ENABLED_AT_MAX_LEAD_MS)));
}

/** Server-only HMAC secret for review and unsubscribe tokens. Fails closed (returns null) when missing or weak. */
export function reviewTokenSecret(env: Env = process.env): string | null {
  const secret = env.REVIEW_TOKEN_SECRET?.trim();
  if (!secret || secret.length < MIN_TOKEN_SECRET_LENGTH) return null;
  return secret;
}

/** Cron bearer secret. Matches Vercel's CRON_SECRET / repo's SUPPLEMENTS_CRON_SECRET contract. */
export function reviewCronSecret(env: Env = process.env): string | null {
  const secret = env.SUPPLEMENTS_CRON_SECRET?.trim() || env.CRON_SECRET?.trim();
  return secret || null;
}

function plausibleEmail(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v && v.length <= 320 && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v) ? v : null;
}

export function normalizeCustomerEmail(email: string | null | undefined): string | null {
  const valid = plausibleEmail(email);
  return valid ? valid.toLowerCase() : null;
}

export function hashEmailForSuppression(email: string): string {
  const normalized = email.trim().toLowerCase();
  return createHash("sha256").update(`iqon-review-email:v1:${normalized}`, "utf8").digest("hex");
}

export function hashRateLimitSubject(subject: string): string {
  return createHash("sha256").update(`iqon-review-rl:v1:${subject}`, "utf8").digest("hex");
}

export function reviewBrandConfig(env: Env = process.env): EmailBrandConfig {
  const candidate = safeHttpsUrl(env.SUPPLEMENTS_REVIEW_ORIGIN) ?? safeHttpsUrl(env.SUPPLEMENTS_EMAIL_ASSET_ORIGIN);
  const assetOrigin = candidate ? new URL(candidate).origin : CANONICAL_ORIGIN;
  return {
    assetOrigin,
    siteUrl: `${assetOrigin}/`,
    supportEmail: plausibleEmail(env.SUPPLEMENTS_SUPPORT_EMAIL) ?? DEFAULT_SUPPORT_EMAIL,
  };
}

function cleanNameToken(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/[-‐-―−﹘﹣－]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Formats "First L." from order customer/shipping names without exposing full surname.
 * Gracefully returns "First" when no surname is present, or "" when no name is available.
 */
export function formatDefaultDisplayName(
  firstName: string | null | undefined,
  lastNameOrFullName?: string | null | undefined,
): string {
  const cleanFirst = cleanNameToken(firstName).split(" ")[0] ?? "";
  const cleanOther = cleanNameToken(lastNameOrFullName);

  let first = cleanFirst;
  let lastInitial = "";

  if (!first && cleanOther) {
    const parts = cleanOther.split(" ").filter(Boolean);
    first = parts[0] ?? "";
    if (parts.length > 1) {
      const last = parts[parts.length - 1] ?? "";
      const match = last.match(/\p{L}/u);
      if (match) lastInitial = match[0].toUpperCase();
    }
  } else if (first && cleanOther) {
    const parts = cleanOther.split(" ").filter(Boolean);
    if (parts.length === 1 && parts[0].toLowerCase() !== first.toLowerCase()) {
      const match = parts[0].match(/\p{L}/u);
      if (match) lastInitial = match[0].toUpperCase();
    } else if (parts.length > 1) {
      const last = parts[parts.length - 1] ?? "";
      if (last.toLowerCase() !== first.toLowerCase()) {
        const match = last.match(/\p{L}/u);
        if (match) lastInitial = match[0].toUpperCase();
      }
    }
  }

  if (!first) return "";
  const formatted = lastInitial ? `${first} ${lastInitial}.` : first;
  return formatted.slice(0, REVIEW_MAX_DISPLAY_NAME_CHARS);
}
