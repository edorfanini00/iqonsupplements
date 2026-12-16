/**
 * Share-link click counting on IQON Daily (docs/affiliate-links.md). Pure helpers, Edge/Node/browser safe: which
 * requests are a person following the link, and the 30-minute repeat cookie. The same rules as IQON Health
 * (iqon-health lib/affiliates/link-clicks.ts), so both links are counted alike. Health's database is the single
 * store; Daily only reports each counted click through the signed relay (lib/affiliate-link-clicks.server.ts).
 *
 * Privacy: a click is a counter increment per affiliate, day, store and capture source. No IP address, user agent or
 * visitor id is sent or stored; the user agent is only read in memory here to skip link-preview bots.
 */
export type LinkClickSource = "r" | "query";

/** Same browser re-clicking the same code within 30 minutes is one click. */
export const LINK_CLICK_SEEN_COOKIE = "iqon_aff_seen";
export const LINK_CLICK_DEDUPE_SECONDS = 30 * 60;
export function linkClickSeenCookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: "lax" as const, path: "/", maxAge: LINK_CLICK_DEDUPE_SECONDS };
}

/**
 * Link-preview fetchers, crawlers and HTTP libraries. A message app that unfurls a pasted link requests it once per
 * chat without any person clicking. In-app browsers (Instagram, TikTok, Snapchat, Pinterest, Facebook) are people and
 * count; their preview fetchers carry "bot", "preview" or facebookexternalhit.
 * (?<!cu): CUBOT phones ("Android 11; CUBOT X30") are people.
 */
export const BOT_USER_AGENT_RE =
  /(?<!cu)bot\b|bot\/|crawler|spider|crawling|preview|facebookexternalhit|facebot|meta-externalagent|twitterbot|slackbot|slack-imgproxy|discordbot|whatsapp|telegrambot|linkedinbot|skypeuripreview|embedly|redditbot|vkshare|applebot|googlebot|google-inspectiontool|adsbot|bingbot|bingpreview|baiduspider|duckduckbot|line-poker|kakaotalk-scrap|iframely|outbrain|quora link preview|nuzzel|bitlybot|w3c_validator|headlesschrome|lighthouse|curl\/|wget\/|python-requests|python-urllib|aiohttp|go-http-client|java\/|okhttp|axios\/|node-fetch|undici|libwww-perl|httpclient|postman/i;

export type ClickRequestLike = { method: string; headers: { get(name: string): string | null } };

/**
 * A person's click: a GET document navigation from a browser. HEAD, speculative prefetch/prerender, router prefetch,
 * subresource loads and known bots or link-preview fetchers still get the normal redirect and cookie, never a count.
 */
export function isCountableClick(request: ClickRequestLike): boolean {
  if (request.method.toUpperCase() !== "GET") return false;
  const h = request.headers;
  const purpose = `${h.get("purpose") ?? ""} ${h.get("sec-purpose") ?? ""} ${h.get("x-purpose") ?? ""} ${h.get("x-moz") ?? ""}`.toLowerCase();
  if (/prefetch|prerender|preview/.test(purpose)) return false;
  if (h.get("next-router-prefetch") !== null || h.get("rsc") !== null) return false;
  const dest = h.get("sec-fetch-dest");
  if (dest && dest !== "document") return false;
  const ua = h.get("user-agent")?.trim() ?? "";
  if (!ua) return false;
  return !BOT_USER_AGENT_RE.test(ua);
}

/** True when this browser already counted a click for this code in the last 30 minutes. */
export function isRepeatClick(seenCookieValue: string | null | undefined, code: string): boolean {
  return typeof seenCookieValue === "string" && seenCookieValue.toUpperCase() === code.toUpperCase();
}

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * Owner wording (steer 2026-12-16): the two share links are named by what they
 * sell, not by brand, wherever affiliates or staff see links and clicks. The
 * domain stays as small secondary text. Same labels as IQON Health.
 */
export const LINK_LABELS = {
  health: { label: "Peptides", domain: "iqonhealth.com" },
  daily: { label: "Supplements & Skincare", domain: "iqondaily.com" },
} as const;

/** Counts per window as IQON Health returns them (New York days). */
export type WindowCounts = { today: number; d7: number; d30: number; all: number };
export type LinkPeriod = keyof WindowCounts;

/** The one period switcher (owner steer 2026-12-16): Today / 7 days / 30 days / All time drives every number shown. */
export const LINK_PERIODS: readonly { key: LinkPeriod; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "d7", label: "7 days" },
  { key: "d30", label: "30 days" },
  { key: "all", label: "All time" },
];
export const DEFAULT_LINK_PERIOD: LinkPeriod = "d30";

export const isWindowCounts = (v: unknown): v is WindowCounts =>
  !!v && typeof v === "object" && LINK_PERIODS.every((p) => Number.isFinite((v as Record<string, unknown>)[p.key]));

/** Orders per click as "9.1%" (one decimal); null when there were no clicks. Not capped: several orders per click is a real reading. */
export function conversionPercent(clicks: number, orders: number): string | null {
  if (!(clicks > 0)) return null;
  return `${((orders / clicks) * 100).toFixed(1)}%`;
}
