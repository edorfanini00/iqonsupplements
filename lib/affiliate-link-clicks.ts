/**
 * Share-link click counting on IQON Daily (docs/affiliate-links.md). Pure helpers, Edge/Node/browser safe: which
 * requests are a person following the link, and the one-hour repeat cookie. The same rules as IQON Health
 * (iqon-health lib/affiliates/link-clicks.ts), so both links are counted alike. Health's database is the single
 * store; Daily only reports each counted click through the signed relay (lib/affiliate-link-clicks.server.ts).
 *
 * Unique clicks (T56, owner Dec 17): a person counts once per hour per link. A person is this browser's repeat cookie
 * OR, for a cookie-less in-app browser or private tab, a one-hour keyed hash Health keeps (Daily sends only the hash
 * of IP and user agent, never the raw values; see visitorHash in lib/affiliate-link-clicks.server.ts).
 *
 * Privacy: a click is a counter increment per affiliate, day, store and capture source. No raw IP address or user
 * agent is sent or stored; the user agent is only read in memory here to skip link-preview bots.
 */
export type LinkClickSource = "r" | "query";

/** Same browser re-clicking the same code within one hour is one click. */
export const LINK_CLICK_SEEN_COOKIE = "iqon_aff_seen";
export const LINK_CLICK_DEDUPE_SECONDS = 60 * 60;
/** The plain line under the unique clicks figure, the same words as IQON Health. */
export const UNIQUE_CLICKS_RULE = "A person counts once per hour per link.";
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

/** True when this browser already counted a click for this code in the last hour. */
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

/**
 * Link tracking starts from zero on this New York day (owner, 2026-12-16: "everything needs to start from zero for the
 * links"). IQON Health counts only clicks and code orders on or after it (its lib/affiliates/link-clicks.ts
 * LINK_TRACKING_START), so the numbers this portal relays already respect it; the copy here says so. "All time" means
 * since this day.
 */
export const LINK_TRACKING_START_DAY = "2026-12-16";
export const LINK_TRACKING_START_LABEL = "Since Dec 16, 2026";

/** What a conversion or sign up rate slot shows when the link has no clicks yet (IQON Health's CONVERSION_NO_CLICKS). */
export const CONVERSION_NO_CLICKS = "No clicks yet";
export const MEASURE_UNAVAILABLE = "Not available";
/** The conversion definition both portals show (IQON Health's wording). */
export const CONVERSION_DEFINITION = "Conversion is orders divided by unique clicks.";

/**
 * Orders with code per unique click as "9.1%" (one decimal), the same rule as IQON Health (owner requirement): shown from
 * the first click, no minimum and no cap. It can pass 100% ("3,200.0%" for 2 clicks and 64 orders) because orders with
 * the code also come from people who typed the code at checkout without clicking. Null only with no clicks (or a
 * measure that is not a count).
 */
export function conversionPercent(clicks: number, orders: number): string | null {
  if (!(clicks > 0) || !(orders >= 0)) return null;
  const pct = (orders / clicks) * 100;
  return `${pct.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/** What a conversion slot shows: the rate ("0.0%" with clicks and no orders), "No clicks yet", or "Not available" when a measure could not be read. */
export function conversionLabel(clicks: number | null, orders: number | null): string {
  if (clicks === null || orders === null) return MEASURE_UNAVAILABLE;
  return conversionPercent(clicks, orders) ?? CONVERSION_NO_CLICKS;
}

/**
 * Sign ups per unique click (T42), exactly the conversion rule (IQON Health's signupRatePercent reuses its percent
 * function): from the first click, no minimum, no cap. A sign up is a new account created after arriving through the
 * link, counted once per account by IQON Health.
 */
export const signupRatePercent = conversionPercent;
/** What a sign up rate slot shows: the rate, "No clicks yet", or "Not available" when a measure could not be read. */
export function signupRateLabel(clicks: number | null, signups: number | null): string {
  if (clicks === null || signups === null) return MEASURE_UNAVAILABLE;
  return signupRatePercent(clicks, signups) ?? CONVERSION_NO_CLICKS;
}

/** Exact count with thousands separators, never rounded or abbreviated ("1", "9,999", "12,345"). */
export function formatCount(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 0, useGrouping: true });
}

/** Singular label for an exact count of 1 ("1 click"), plural otherwise. */
export function countLabel(value: number, one: string, many: string): string {
  return value === 1 ? one : many;
}

/** Sum one window over several counters; null (unavailable) as soon as one counter could not be read, never a partial total. */
export function sumCounts(entries: readonly (WindowCounts | null | undefined)[], period: LinkPeriod): number | null {
  let total = 0;
  for (const e of entries) {
    if (!e) return null;
    total += e[period];
  }
  return total;
}
