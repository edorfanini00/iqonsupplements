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
  };
}
