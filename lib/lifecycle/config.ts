import type { Env } from "../reviews/config";
export const DAY = 86_400_000;
export const CONSENT_VERSION = "replenishment-v1";
export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
export function lifecycleConfig(env: Env) {
  // Independent permissions. Review approval cannot enable either channel.
  const master = env.SUPPLEMENTS_LIFECYCLE_ENABLED === "true";
  const secret = env.LIFECYCLE_TOKEN_SECRET?.trim();
  const activation = Date.parse(env.LIFECYCLE_USAGE_NOT_BEFORE ?? "");
  return {
    usage: master && env.LIFECYCLE_USAGE_ENABLED === "true",
    reminders: master && env.LIFECYCLE_REMINDERS_ENABLED === "true",
    secret: secret && secret.length >= 32 ? secret : null,
    notBefore: Number.isFinite(activation) ? new Date(activation) : null,
    remindersNotBefore: utcActivation(env.LIFECYCLE_REMINDERS_NOT_BEFORE),
  };
}

// Require an explicit UTC instant, rejecting date-only, offsets and normalized invalid dates.
function utcActivation(value: string | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) && at.toISOString() === (value.length === 20 ? value.replace("Z", ".000Z") : value) ? at : null;
}

export function reminderWindow(now: Date, activation: Date | null): { start: Date; end: Date } | null {
  if (!Number.isFinite(now.getTime()) || !activation || !Number.isFinite(activation.getTime()) || activation > now) return null;
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return { start: new Date(Math.max(midnight, activation.getTime())), end: now };
}

export function reminderEligible(due: Date | null, now: Date, activation: Date | null): boolean {
  const window = reminderWindow(now, activation);
  return !!window && !!due && due >= window.start && due <= window.end;
}
