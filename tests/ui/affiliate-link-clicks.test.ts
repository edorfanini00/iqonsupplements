// Share-link click counting on IQON Daily (docs/affiliate-links.md): which landings are reported to IQON Health,
// the one-hour repeat cookie, the visitor hash (T56 unique clicks), and the signed, fire-and-forget report itself. Synthetic codes; no network.
import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AffiliateCodeCheck } from "../../lib/affiliate-links";

// The shared limiter is Postgres-backed; here it is a controllable stub (no database).
const limiter = vi.hoisted(() => ({
  limited: false,
  error: null as Error | null,
  hang: false,
  calls: [] as Array<{ ip: string | null; key: string; limit: number; windowMs: number }>,
}));
vi.mock("../../lib/affiliates/rate-limit", () => ({
  enforceRateLimit: vi.fn(async (request: Request, key: string, limit: number, windowMs: number) => {
    limiter.calls.push({ ip: request.headers.get("x-vercel-forwarded-for"), key, limit, windowMs });
    if (limiter.error) throw limiter.error;
    if (limiter.hang) return new Promise(() => {});
    return limiter.limited ? { allowed: false, remaining: 0, retryAfterSec: 60 } : { allowed: true, remaining: 1 };
  }),
}));
const { captureAffiliateLink } = await import("../../lib/affiliate-links.server");
const {
  CONVERSION_DEFINITION, CONVERSION_NO_CLICKS, conversionLabel, conversionPercent, countLabel, formatCount, isCountableClick, isRepeatClick, LINK_CLICK_SEEN_COOKIE,
  LINK_TRACKING_START_DAY, LINK_TRACKING_START_LABEL, readCookie, signupRateLabel, signupRatePercent, sumCounts,
} = await import("../../lib/affiliate-link-clicks");
const {
  clickCountAllowed, clickVisitorHash, normalizeUserAgent, visitorHash, reportLinkClick, reportLinkClickWithinBudget, reportLinkSignup, reportLinkSignupWithinBudget, signClickRelay, signupAccountKey, signupEmailHmac,
  LINK_SIGNUP_REPORT_PATH, LINK_CLICK_IP_LIMIT, LINK_CLICK_IP_WINDOW_MS, LINK_CLICK_LIMITER_BUDGET_MS, LINK_CLICK_RATE_KEY, LINK_CLICK_REPORT_TIMEOUT_MS, LINK_CLICK_WRITE_BUDGET_MS,
} = await import("../../lib/affiliate-link-clicks.server");

const ORIGIN = "https://www.iqondaily.com";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 312.0";
const BROWSER = { "user-agent": IPHONE, "sec-fetch-dest": "document" };
const checks: Record<string, AffiliateCodeCheck> = {
  GRACIE10: { valid: true, code: "GRACIE10" },
  MAYA10: { valid: true, code: "MAYA10" },
  PAUSED10: { valid: false, reason: "inactive" },
  SPRING10: { valid: false, reason: "not-affiliate" },
  NOPE10: { valid: false, reason: "unknown" },
  DOWN10: { valid: false, reason: "unavailable" },
};
const lookup = async (raw: unknown) => checks[String(raw).toUpperCase()] ?? { valid: false as const, reason: "unknown" as const };
const land = async (code: string, headers: Record<string, string> = BROWSER, source: "r" | "query" = "r", method = "GET", report?: (c: string, s: string) => unknown) => {
  const reported: [string, string][] = [];
  const response = await captureAffiliateLink(new Request(`${ORIGIN}/r/${code}`, { method, headers }), code, null, lookup, {
    source,
    report: (c, s) => { reported.push([c, s]); return report?.(c, s); },
  });
  return { response, reported, cookies: response.headers.getSetCookie() };
};
const seenOf = (cookies: string[]) => cookies.find((c) => c.startsWith(`${LINK_CLICK_SEEN_COOKIE}=`));

afterEach(() => {
  limiter.limited = false;
  limiter.error = null;
  limiter.hang = false;
  limiter.calls = [];
});

describe("which landings count", () => {
  it("a person's GET for an active affiliate code is reported once with its source, and the one-hour cookie is set", async () => {
    const { response, reported, cookies } = await land("gracie10");
    expect(response.status).toBe(302);
    expect(reported).toEqual([["GRACIE10", "r"]]);
    const seen = cookies.find((c) => c.startsWith(`${LINK_CLICK_SEEN_COOKIE}=`))!;
    expect(seen).toMatch(/^iqon_aff_seen=GRACIE10;/);
    expect(seen).toMatch(/Max-Age=3600/i);
    expect(seen).toMatch(/HttpOnly/i);
    expect(seen).toMatch(/SameSite=lax/i);
    expect(seen).toMatch(/Secure/i);
    expect((await land("gracie10", BROWSER, "query")).reported).toEqual([["GRACIE10", "query"]]);
  });
  it("the same browser re-clicking the same code within the hour is not reported again; another code is", async () => {
    expect((await land("gracie10", { ...BROWSER, cookie: "iqon_aff_seen=GRACIE10" })).reported).toEqual([]);
    expect((await land("maya10", { ...BROWSER, cookie: "iqon_aff_seen=GRACIE10" })).reported).toEqual([["MAYA10", "r"]]);
  });
  it("paused, unknown and marketing codes are never reported; a Shopify outage still reports (Health verifies)", async () => {
    for (const code of ["paused10", "spring10", "nope10", "bad code", ""]) {
      const { reported, cookies } = await land(code);
      expect(reported, code).toEqual([]);
      expect(cookies, code).toEqual([]);
    }
    const down = await land("down10");
    expect(down.reported).toEqual([["DOWN10", "r"]]);
    expect(down.cookies.some((c) => c.startsWith("iqon_affiliate_code="))).toBe(false); // no code stored without verification
  });
  it("HEAD, prefetch, subresource loads and link-preview bots still land with the code cookie but are not reported", async () => {
    for (const [headers, method] of [
      [BROWSER, "HEAD"],
      [{ ...BROWSER, "sec-purpose": "prefetch" }, "GET"],
      [{ ...BROWSER, purpose: "prefetch" }, "GET"],
      [{ ...BROWSER, "next-router-prefetch": "1" }, "GET"],
      [{ ...BROWSER, "sec-fetch-dest": "image" }, "GET"],
      [{ "user-agent": "facebookexternalhit/1.1" }, "GET"],
      [{ "user-agent": "WhatsApp/2.23.20.0" }, "GET"],
      [{ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0.0.0 Safari/537.36" }, "GET"],
      [{}, "GET"],
    ] as const) {
      const { reported, cookies, response } = await land("gracie10", headers as Record<string, string>, "r", method);
      expect(response.status).toBe(302);
      expect(reported, JSON.stringify(headers)).toEqual([]);
      if (method === "GET") expect(cookies.some((c) => c.startsWith("iqon_affiliate_code=GRACIE10;"))).toBe(true);
    }
  });
  it("bot rule: crawlers ending in 'bot' are skipped, a CUBOT phone is a person (review T31 #8)", () => {
    const get = (ua: string) => new Request(`${ORIGIN}/r/GRACIE10`, { headers: { "user-agent": ua, "sec-fetch-dest": "document" } });
    expect(isCountableClick(get("Mozilla/5.0 (Linux; Android 11; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36"))).toBe(true);
    for (const ua of ["Mozilla/5.0 (compatible; Googlebot/2.1)", "Slackbot-LinkExpanding 1.0", "Mozilla/5.0 (compatible; YandexBot/3.0)", "Some Crawler bot"]) {
      expect(isCountableClick(get(ua)), ua).toBe(false);
    }
  });
  it("a reporter that throws never breaks the landing", async () => {
    const response = await captureAffiliateLink(new Request(`${ORIGIN}/r/GRACIE10`, { headers: BROWSER }), "GRACIE10", "/collections/all", lookup, {
      report: () => {
        throw new Error("boom");
      },
    });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/collections/all`);
  });
  it("display helpers match IQON Health's rules (T39, T56): tracking start copy, conversion from the first click with no cap, exact counts, 1 click", () => {
    expect(LINK_TRACKING_START_DAY).toBe("2026-12-16");
    expect(LINK_TRACKING_START_LABEL).toBe("Since Dec 16, 2026");
    // T56: orders with the code also come from people who typed it at checkout, so the real rate can pass 100%.
    expect(conversionPercent(2, 64)).toBe("3,200.0%");
    expect(conversionLabel(2, 64)).toBe("3,200.0%");
    expect(conversionLabel(20, 21)).toBe("105.0%");
    expect(conversionPercent(19, 1)).toBe("5.3%");
    expect(conversionPercent(20, 2)).toBe("10.0%");
    expect(conversionPercent(20, 20)).toBe("100.0%");
    // From the first click: clicks and no orders is a real 0.0%, no clicks says so in words.
    expect(conversionLabel(1, 0)).toBe("0.0%");
    expect(conversionLabel(1, 1)).toBe("100.0%");
    expect(conversionPercent(0, 0)).toBeNull();
    expect(conversionLabel(0, 0)).toBe("No clicks yet");
    expect(conversionLabel(0, 3)).toBe("No clicks yet");
    expect(CONVERSION_NO_CLICKS).toBe("No clicks yet");
    expect(conversionLabel(null, 1)).toBe("Not available");
    expect(conversionLabel(5, null)).toBe("Not available");
    expect(CONVERSION_DEFINITION).toBe("Conversion is orders divided by unique clicks.");
    expect(formatCount(1)).toBe("1");
    expect(formatCount(9999)).toBe("9,999");
    expect(countLabel(1, "click", "clicks")).toBe("click");
    expect(countLabel(2, "click", "clicks")).toBe("clicks");
    const a = { today: 1, d7: 2, d30: 3, all: 4 };
    expect(sumCounts([a, a], "all")).toBe(8);
    expect(sumCounts([a, null], "all")).toBeNull();
  });
  it("sign up rate (T42) follows the conversion rule exactly (T56): from the first click, no cap, 'No clicks yet', 'Not available' for a missing measure", () => {
    expect(signupRatePercent).toBe(conversionPercent);
    expect(signupRatePercent(19, 5)).toBe("26.3%");
    expect(signupRatePercent(20, 5)).toBe("25.0%");
    expect(signupRatePercent(20, 20)).toBe("100.0%");
    expect(signupRateLabel(20, 21)).toBe("105.0%");
    expect(signupRateLabel(2, 64)).toBe("3,200.0%");
    expect(signupRateLabel(1, 0)).toBe("0.0%");
    expect(signupRateLabel(0, 0)).toBe("No clicks yet");
    expect(signupRateLabel(null, 3)).toBe("Not available");
    expect(signupRateLabel(40, null)).toBe("Not available");
    expect(signupRateLabel(40, 1)).toBe("2.5%");
  });
  it("pure helpers match IQON Health's rules", () => {
    expect(isCountableClick({ method: "GET", headers: new Headers(BROWSER) })).toBe(true);
    expect(isCountableClick({ method: "GET", headers: new Headers({ "user-agent": `${IPHONE} Snapchat/13.20.0.45` }) })).toBe(true);
    expect(isCountableClick({ method: "GET", headers: new Headers({ "user-agent": "Pinterestbot/1.0" }) })).toBe(false);
    expect(isRepeatClick("gracie10", "GRACIE10")).toBe(true);
    expect(readCookie("a=1; iqon_aff_seen=GRACIE10; b=2", LINK_CLICK_SEEN_COOKIE)).toBe("GRACIE10");
    expect(readCookie(null, LINK_CLICK_SEEN_COOKIE)).toBeUndefined();
  });
});

describe("per-IP click cap (T36, review T31 #3)", () => {
  const FLOOD = { ...BROWSER, "x-vercel-forwarded-for": "203.0.113.9" };

  it("asks the shared limiter once per countable click, keyed for the share route, with the cap and window", async () => {
    const { reported } = await land("gracie10", FLOOD);
    expect(reported).toEqual([["GRACIE10", "r"]]);
    expect(limiter.calls).toEqual([{ ip: "203.0.113.9", key: LINK_CLICK_RATE_KEY, limit: LINK_CLICK_IP_LIMIT, windowMs: LINK_CLICK_IP_WINDOW_MS }]);
    expect(LINK_CLICK_IP_LIMIT).toBeGreaterThanOrEqual(30); // a person never comes near it
  });

  it("over the limit: the shopper still lands with the code cookie, nothing is reported and no repeat cookie is set", async () => {
    limiter.limited = true;
    for (const source of ["r", "query"] as const) {
      const { response, reported, cookies } = await land("gracie10", FLOOD, source);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
      expect(cookies.some((c) => c.startsWith("iqon_affiliate_code=GRACIE10;"))).toBe(true);
      expect(reported).toEqual([]);
      expect(seenOf(cookies)).toBeUndefined();
    }
    // Back under the limit, reporting resumes.
    limiter.limited = false;
    expect((await land("gracie10", FLOOD)).reported).toEqual([["GRACIE10", "r"]]);
  });

  it("the limiter is not consulted for HEAD, bots, non-document loads, repeats or malformed codes (no slot spent on them)", async () => {
    await land("gracie10", FLOOD, "r", "HEAD");
    await land("gracie10", { ...FLOOD, "user-agent": "facebookexternalhit/1.1" });
    await land("gracie10", { ...FLOOD, "sec-fetch-dest": "image" });
    await land("gracie10", { ...FLOOD, cookie: "iqon_aff_seen=GRACIE10" });
    await land("bad code", FLOOD);
    expect(limiter.calls).toEqual([]);
  });

  it("fails open: a limiter that throws still lets the click be reported", async () => {
    limiter.error = new Error("limiter store unavailable");
    const { response, reported, cookies } = await land("gracie10", FLOOD);
    expect(response.status).toBe(302);
    expect(reported).toEqual([["GRACIE10", "r"]]);
    expect(seenOf(cookies)).toMatch(/^iqon_aff_seen=GRACIE10;/);
    expect(await clickCountAllowed(new Request(`${ORIGIN}/r/x`, { headers: FLOOD }), async () => { throw new Error("boom"); })).toBe(true);
    // A synchronously throwing allow hook is contained too.
    const sync = await captureAffiliateLink(new Request(`${ORIGIN}/r/GRACIE10`, { headers: FLOOD }), "GRACIE10", null, lookup, { allow: () => { throw new Error("sync"); }, report: () => true });
    expect(sync.status).toBe(302);
    expect(seenOf(sync.headers.getSetCookie())).toMatch(/^iqon_aff_seen=GRACIE10;/);
  });

  it("fails open: a limiter that does not answer within its budget still lets the click count, and the landing is not held", async () => {
    expect(LINK_CLICK_LIMITER_BUDGET_MS).toBeLessThan(LINK_CLICK_WRITE_BUDGET_MS);
    limiter.hang = true;
    vi.useFakeTimers();
    try {
      let done = false;
      const pending = land("gracie10", FLOOD).then((r) => { done = true; return r; });
      await vi.advanceTimersByTimeAsync(LINK_CLICK_LIMITER_BUDGET_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const { response, reported } = await pending;
      expect(response.status).toBe(302);
      expect(reported).toEqual([["GRACIE10", "r"]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("repeat cookie only for an accepted click (T36, review T31 #5)", () => {
  it("a report Health rejected or that failed sets no repeat cookie; the landing and code cookie are unchanged", async () => {
    for (const outcome of [() => false, () => Promise.resolve(false), () => Promise.reject(new Error("relay down")), () => { throw new Error("sync boom"); }]) {
      const { response, reported, cookies } = await land("gracie10", BROWSER, "r", "GET", outcome);
      expect(response.status).toBe(302);
      expect(reported).toEqual([["GRACIE10", "r"]]);
      expect(cookies.some((c) => c.startsWith("iqon_affiliate_code=GRACIE10;"))).toBe(true);
      expect(seenOf(cookies)).toBeUndefined();
    }
    // Accepted (true, or a reporter that answers nothing) sets it.
    expect(seenOf((await land("gracie10", BROWSER, "r", "GET", () => Promise.resolve(true))).cookies)).toMatch(/^iqon_aff_seen=GRACIE10;/);
    expect(seenOf((await land("gracie10", BROWSER, "r", "GET", () => undefined)).cookies)).toMatch(/^iqon_aff_seen=GRACIE10;/);
  });

  it("the default reporter answers false at the write budget when Health is slow, and the POST keeps running", async () => {
    expect(LINK_CLICK_WRITE_BUDGET_MS).toBe(600); // T36b: a shopper landing never waits longer than this on Health.
    const env = { SHARED_AFFILIATE_HEALTH_ORIGIN: "https://health.test", SHARED_AFFILIATE_PORTAL_ORIGIN: ORIGIN, SHARED_AFFILIATE_RELAY_SECRET: "s".repeat(32) };
    let release!: (r: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    vi.useFakeTimers();
    try {
      let answer: boolean | undefined;
      const pending = reportLinkClickWithinBudget("GRACIE10", "r", { env, fetch: fetcher as never }).then((a) => { answer = a; return a; });
      await vi.advanceTimersByTimeAsync(LINK_CLICK_WRITE_BUDGET_MS - 1);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
      release(new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 })); // the late answer is swallowed
      await vi.advanceTimersByTimeAsync(LINK_CLICK_REPORT_TIMEOUT_MS);
    } finally {
      vi.useRealTimers();
    }
    // A prompt 202 counted:true is accepted; a 202 counted:false (unknown or paused code, repeat, queued), a bodiless 202 and a non-202 are not.
    const answer = (status: number, body: string | null) => (async () => new Response(body, { status })) as never;
    expect(await reportLinkClickWithinBudget("GRACIE10", "r", { env, fetch: answer(202, JSON.stringify({ ok: true, counted: true })) })).toBe(true);
    expect(await reportLinkClickWithinBudget("GRACIE10", "r", { env, fetch: answer(202, JSON.stringify({ ok: true, counted: false })) })).toBe(false);
    expect(await reportLinkClickWithinBudget("GRACIE10", "r", { env, fetch: answer(202, null) })).toBe(false);
    expect(await reportLinkClickWithinBudget("GRACIE10", "r", { env, fetch: answer(503, null) })).toBe(false);
  });
});

describe("the signed report to IQON Health", () => {
  const env = {
    NODE_ENV: "production",
    SHARED_AFFILIATE_HEALTH_ORIGIN: "https://www.iqonhealth.com",
    SHARED_AFFILIATE_PORTAL_ORIGIN: "https://www.iqondaily.com",
    SHARED_AFFILIATE_RELAY_SECRET: "synthetic-relay-credential-at-least-32-chars",
  };
  const NOW = Date.UTC(2026, 11, 16, 18, 0, 0);
  afterEach(() => vi.useRealTimers());

  it("POSTs {code, source} only, with the relay identity and an HMAC of the timestamped body", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const ok = await reportLinkClick("GRACIE10", "query", {
      env,
      now: () => NOW,
      fetch: async (url, init) => {
        seen = { url: String(url), init: init! };
        return new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 });
      },
    });
    expect(ok).toBe(true);
    const { url, init } = seen!;
    expect(url).toBe("https://www.iqonhealth.com/api/integrations/body/link-clicks");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.body).toBe('{"code":"GRACIE10","source":"query"}');
    const h = new Headers(init.headers);
    expect(h.get("x-iqon-portal")).toBe("https://www.iqondaily.com");
    expect(h.get("origin")).toBe("https://www.iqondaily.com");
    expect(h.get("x-iqon-relay-secret")).toBe(env.SHARED_AFFILIATE_RELAY_SECRET);
    expect(h.get("content-type")).toBe("application/json");
    const ts = String(Math.floor(NOW / 1000));
    expect(h.get("x-iqon-click-timestamp")).toBe(ts);
    const expected = createHmac("sha256", env.SHARED_AFFILIATE_RELAY_SECRET).update(`${ts}\n${init.body}`).digest("hex");
    expect(h.get("x-iqon-click-signature")).toBe(expected);
    expect(signClickRelay(env.SHARED_AFFILIATE_RELAY_SECRET, ts, String(init.body))).toBe(expected);
    // Nothing about the visitor travels: no cookie, IP or user agent header.
    for (const name of ["cookie", "x-forwarded-for", "user-agent", "x-real-ip"]) expect(h.get(name), name).toBeNull();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(LINK_CLICK_REPORT_TIMEOUT_MS).toBe(3000);
  });
  it("never throws: network errors, timeouts and rejections resolve false", async () => {
    expect(await reportLinkClick("GRACIE10", "r", { env, fetch: async () => { throw new Error("ECONNREFUSED"); } })).toBe(false);
    expect(await reportLinkClick("GRACIE10", "r", { env, fetch: async () => new Response("no", { status: 401 }) })).toBe(false);
    expect(
      await reportLinkClick("GRACIE10", "r", {
        env,
        fetch: (_u, init) => new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("timeout")))),
      }),
    ).toBe(false);
  }, 10000);
  it("does nothing when the relay is not configured (no request at all)", async () => {
    const fetcher = vi.fn();
    expect(await reportLinkClick("GRACIE10", "r", { env: { NODE_ENV: "production" }, fetch: fetcher })).toBe(false);
    expect(await reportLinkClick("GRACIE10", "r", { env: { ...env, SHARED_AFFILIATE_RELAY_SECRET: "short" }, fetch: fetcher })).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("the signed sign up report to IQON Health (T42)", () => {
  const env = {
    NODE_ENV: "production",
    SHARED_AFFILIATE_HEALTH_ORIGIN: "https://www.iqonhealth.com",
    SHARED_AFFILIATE_PORTAL_ORIGIN: "https://www.iqondaily.com",
    SHARED_AFFILIATE_RELAY_SECRET: "synthetic-relay-credential-at-least-32-chars",
  };
  const NOW = Date.UTC(2026, 11, 17, 18, 0, 0);
  const GID = "gid://shopify/Customer/7003";
  const EMAIL = "  New.Synthetic@Example.test ";
  const answer = (status: number, body: string | null) => async () => new Response(body, { status });

  it("POSTs {accountKey, code, emailHmac} only: a hash of the customer gid and an HMAC of the lowercased email, never the values", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const ok = await reportLinkSignup("GRACIE10", GID, EMAIL, {
      env,
      now: () => NOW,
      fetch: async (url, init) => {
        seen = { url: String(url), init: init! };
        return new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 });
      },
    });
    expect(ok).toBe(true);
    const { url, init } = seen!;
    expect(url).toBe(`https://www.iqonhealth.com${LINK_SIGNUP_REPORT_PATH}`);
    expect(LINK_SIGNUP_REPORT_PATH).toBe("/api/integrations/body/link-signups");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    const accountKey = createHash("sha256").update(`daily:${GID}`).digest("hex");
    const emailHmac = createHmac("sha256", env.SHARED_AFFILIATE_RELAY_SECRET).update("new.synthetic@example.test").digest("hex");
    expect(init.body).toBe(JSON.stringify({ accountKey, code: "GRACIE10", emailHmac }));
    expect(signupAccountKey(GID)).toBe(accountKey);
    expect(signupEmailHmac(env.SHARED_AFFILIATE_RELAY_SECRET, EMAIL)).toBe(emailHmac);
    expect(String(init.body)).not.toMatch(/7003|shopify|synthetic|@/i);
    expect(String(init.body).length).toBeLessThanOrEqual(512);
    const h = new Headers(init.headers);
    expect(h.get("x-iqon-portal")).toBe("https://www.iqondaily.com");
    expect(h.get("origin")).toBe("https://www.iqondaily.com");
    expect(h.get("x-iqon-relay-secret")).toBe(env.SHARED_AFFILIATE_RELAY_SECRET);
    expect(h.get("content-type")).toBe("application/json");
    const ts = String(Math.floor(NOW / 1000));
    expect(h.get("x-iqon-click-timestamp")).toBe(ts);
    expect(h.get("x-iqon-click-signature")).toBe(signClickRelay(env.SHARED_AFFILIATE_RELAY_SECRET, ts, String(init.body)));
    for (const name of ["cookie", "x-forwarded-for", "user-agent", "x-real-ip"]) expect(h.get(name), name).toBeNull();
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("no email -> emailHmac null (Health then cannot refuse the affiliate's own account by email, only by its code owner rules)", async () => {
    let body = "";
    await reportLinkSignup("GRACIE10", GID, null, { env, now: () => NOW, fetch: async (_u, init) => { body = String(init!.body); return new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 }); } });
    expect(JSON.parse(body)).toEqual({ accountKey: signupAccountKey(GID), code: "GRACIE10", emailHmac: null });
    await reportLinkSignup("GRACIE10", GID, "   ", { env, now: () => NOW, fetch: async (_u, init) => { body = String(init!.body); return new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 }); } });
    expect(JSON.parse(body).emailHmac).toBeNull();
  });
  it("counts only on 202 counted:true; 202 counted:false (duplicate, own account, unknown code), other statuses, errors and timeouts resolve false and never throw", async () => {
    expect(await reportLinkSignup("GRACIE10", GID, null, { env, fetch: answer(202, JSON.stringify({ ok: true, counted: true })) })).toBe(true);
    expect(await reportLinkSignup("GRACIE10", GID, null, { env, fetch: answer(202, JSON.stringify({ ok: true, counted: false })) })).toBe(false);
    expect(await reportLinkSignup("GRACIE10", GID, null, { env, fetch: answer(202, "not json") })).toBe(false);
    expect(await reportLinkSignup("GRACIE10", GID, null, { env, fetch: answer(400, JSON.stringify({ error: "Invalid sign up" })) })).toBe(false);
    expect(await reportLinkSignup("GRACIE10", GID, null, { env, fetch: answer(503, null) })).toBe(false);
    expect(await reportLinkSignup("GRACIE10", GID, null, { env, fetch: async () => { throw new Error("ECONNREFUSED"); } })).toBe(false);
    expect(
      await reportLinkSignup("GRACIE10", GID, null, {
        env,
        fetch: (_u, init) => new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("timeout")))),
      }),
    ).toBe(false);
  }, 10000);
  it("does nothing when the relay is not configured, and the budgeted variant answers false when Health is slow while the POST keeps running", async () => {
    const fetcher = vi.fn();
    expect(await reportLinkSignup("GRACIE10", GID, EMAIL, { env: { NODE_ENV: "production" }, fetch: fetcher })).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    let release!: () => void;
    const slow = vi.fn(() => new Promise<Response>((resolve) => { release = () => resolve(new Response(JSON.stringify({ ok: true, counted: true }), { status: 202 })); }));
    const accepted = await reportLinkSignupWithinBudget("GRACIE10", GID, EMAIL, { env, fetch: slow as never, budgetMs: 20 });
    expect(accepted).toBe(false);
    expect(slow).toHaveBeenCalledTimes(1);
    release();
    expect(await reportLinkSignupWithinBudget("GRACIE10", GID, EMAIL, { env, fetch: answer(202, JSON.stringify({ ok: true, counted: true })) })).toBe(true);
  });
});

describe("relayed read of the counters", () => {
  it("GET /api/affiliates/link-clicks is relayed to Health's integration route with the session cookie only", async () => {
    const { relayAffiliateRequest } = await import("../../lib/affiliates/shared-relay");
    const env = { NODE_ENV: "production", SHARED_AFFILIATE_HEALTH_ORIGIN: "https://health.test", SHARED_AFFILIATE_PORTAL_ORIGIN: "https://body.test", SHARED_AFFILIATE_RELAY_SECRET: "synthetic-test-credential-at-least-32" };
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Response.json({ health: null });
    };
    const res = await relayAffiliateRequest(new Request("https://body.test/api/affiliates/link-clicks", { headers: { cookie: "other=x; iqon_affiliate_wp_jwt=fixture" } }), { env, fetch: fetcher });
    expect(res.status).toBe(200);
    expect(calls[0].url).toBe("https://health.test/api/integrations/body/link-clicks");
    expect(new Headers(calls[0].init?.headers).get("cookie")).toBe("iqon_affiliate_wp_jwt=fixture");
    const post = await relayAffiliateRequest(new Request("https://body.test/api/affiliates/link-clicks", { method: "POST", headers: { origin: "https://body.test" }, body: "{}" }), { env, fetch: fetcher });
    expect(post.status).not.toBe(200);
    expect(calls).toHaveLength(1);
  });
  it("GET /api/affiliates/admin/link-clicks is relayed with its query string (period, CSV export); POST is not", async () => {
    const { relayAffiliateRequest } = await import("../../lib/affiliates/shared-relay");
    const env = { NODE_ENV: "production", SHARED_AFFILIATE_HEALTH_ORIGIN: "https://health.test", SHARED_AFFILIATE_PORTAL_ORIGIN: "https://body.test", SHARED_AFFILIATE_RELAY_SECRET: "synthetic-test-credential-at-least-32" };
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher = async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response("Affiliate,Code\n", { status: 200, headers: { "content-type": "text/csv", "content-disposition": 'attachment; filename="link-clicks-d30-2026-12-16.csv"', "x-upstream": "never" } });
    };
    const res = await relayAffiliateRequest(new Request("https://body.test/api/affiliates/admin/link-clicks?format=csv&period=d30", { headers: { cookie: "iqon_affiliate_wp_jwt=fixture" } }), { env, fetch: fetcher });
    expect(res.status).toBe(200);
    expect(calls[0].url).toBe("https://health.test/api/affiliates/admin/link-clicks?format=csv&period=d30");
    expect(new Headers(calls[0].init?.headers).get("cookie")).toBe("iqon_affiliate_wp_jwt=fixture");
    // The CSV download keeps Health's filename (T32 R9); nothing else from upstream is reflected.
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="link-clicks-d30-2026-12-16.csv"');
    expect(res.headers.get("x-upstream")).toBeNull();
    // A filename outside the known shape, or any other path, is dropped.
    const odd = async (url: string | URL, init?: RequestInit) => { calls.push({ url: String(url), init }); return new Response("{}", { status: 200, headers: { "content-disposition": 'attachment; filename="evil.html"' } }); };
    expect((await relayAffiliateRequest(new Request("https://body.test/api/affiliates/admin/link-clicks?format=csv&period=d30", { headers: { cookie: "iqon_affiliate_wp_jwt=fixture" } }), { env, fetch: odd })).headers.get("content-disposition")).toBeNull();
    const other = async (url: string | URL, init?: RequestInit) => { calls.push({ url: String(url), init }); return new Response("{}", { status: 200, headers: { "content-disposition": 'attachment; filename="link-clicks-d30-2026-12-16.csv"' } }); };
    expect((await relayAffiliateRequest(new Request("https://body.test/api/affiliates/admin/export?type=orders", { headers: { cookie: "iqon_affiliate_wp_jwt=fixture" } }), { env, fetch: other })).headers.get("content-disposition")).toBeNull();
    calls.length = 1;
    const post = await relayAffiliateRequest(new Request("https://body.test/api/affiliates/admin/link-clicks", { method: "POST", headers: { origin: "https://body.test" }, body: "{}" }), { env, fetch: fetcher });
    expect(post.status).not.toBe(200);
    expect(calls).toHaveLength(1);
  });
  it("the proxy ?code= capture reports with source 'query' (wired)", async () => {
    // Wiring check only: the proxy passes source 'query'; with no relay configured the report sends nothing.
    const src = await import("node:fs").then((fs) => fs.readFileSync("proxy.ts", "utf8"));
    expect(src).toContain("{source: 'query'}");
    const route = await import("node:fs").then((fs) => fs.readFileSync("app/r/[code]/route.ts", "utf8"));
    expect(route).toContain('{ source: "r" }');
    expect(new NextRequest(`${ORIGIN}/?code=x`).nextUrl.searchParams.get("code")).toBe("x");
  });
});

describe("unique clicks: the visitor hash Health dedupes on (T56, a person counts once per hour per link)", () => {
  // The same vector is pinned in IQON Health (lib/affiliates/__tests__/link-clicks-route.test.ts), so both stores
  // compute the identical hash: a change on one side alone turns one of the two suites red.
  const SECRET = "r".repeat(48);
  const IP = "203.0.113.7";
  const UA = "  Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)   Instagram 312.0 ";
  const VISITOR = "73ef1ce76275ad6a93f8c4bc261afc1991d7848258b015c2caec4ec1af4eca6c";
  afterEach(() => vi.unstubAllEnvs());

  it("is HMAC-SHA256 of the label, IP and normalized user agent with the relay secret, identical to Health's", () => {
    expect(normalizeUserAgent(UA)).toBe("mozilla/5.0 (iphone; cpu iphone os 17_0 like mac os x) instagram 312.0");
    expect(visitorHash(SECRET, IP, UA)).toBe(VISITOR);
    expect(visitorHash(SECRET, ` ${IP} `, UA.toUpperCase())).toBe(VISITOR);
    expect(visitorHash(SECRET, IP, "Mozilla/5.0 (Linux; Android 14; Pixel 8)")).not.toBe(VISITOR);
    expect(visitorHash(SECRET, "198.51.100.4", UA)).not.toBe(VISITOR);
  });

  it("reads the client IP like the shared limiter (Vercel's header first, then x-real-ip); null without the relay secret", () => {
    const env = { SHARED_AFFILIATE_RELAY_SECRET: SECRET };
    const req = (h: Record<string, string>) => new Request(`${ORIGIN}/r/GRACIE10`, { headers: { "user-agent": UA, ...h } });
    expect(clickVisitorHash(req({ "x-vercel-forwarded-for": `${IP}, 10.0.0.1`, "x-real-ip": "198.51.100.4" }), env)).toBe(VISITOR);
    expect(clickVisitorHash(req({ "x-real-ip": IP }), env)).toBe(VISITOR);
    expect(clickVisitorHash(req({ "x-vercel-forwarded-for": IP }), {})).toBeNull();
    expect(clickVisitorHash(req({ "x-vercel-forwarded-for": IP }), { SHARED_AFFILIATE_RELAY_SECRET: "short" })).toBeNull();
  });

  it("the landing hands the reporter the visitor hash of this person; never the raw IP or user agent", async () => {
    vi.stubEnv("SHARED_AFFILIATE_RELAY_SECRET", SECRET);
    const seen: unknown[][] = [];
    await captureAffiliateLink(new Request(`${ORIGIN}/r/GRACIE10`, { headers: { ...BROWSER, "user-agent": UA, "x-vercel-forwarded-for": IP } }), "GRACIE10", null, lookup, {
      report: (...args) => { seen.push(args); return true; },
    });
    expect(seen).toEqual([["GRACIE10", "r", VISITOR]]);
    vi.stubEnv("SHARED_AFFILIATE_RELAY_SECRET", "");
    seen.length = 0;
    await captureAffiliateLink(new Request(`${ORIGIN}/r/GRACIE10`, { headers: BROWSER }), "GRACIE10", null, lookup, { report: (...args) => { seen.push(args); return true; } });
    expect(seen).toEqual([["GRACIE10", "r", null]]);
  });

  it("the signed body carries {code, source, visitor}; a malformed visitor is left out; a repeat (counted:false) is not accepted", async () => {
    const env = {
      NODE_ENV: "production",
      SHARED_AFFILIATE_HEALTH_ORIGIN: "https://www.iqonhealth.com",
      SHARED_AFFILIATE_PORTAL_ORIGIN: "https://www.iqondaily.com",
      SHARED_AFFILIATE_RELAY_SECRET: SECRET,
    };
    const bodies: string[] = [];
    const fetcher = (answer: unknown) => async (_url: string | URL, init?: RequestInit) => {
      bodies.push(String(init!.body));
      const h = new Headers(init!.headers);
      expect(h.get("x-iqon-click-signature")).toBe(createHmac("sha256", SECRET).update(`${h.get("x-iqon-click-timestamp")}\n${init!.body}`).digest("hex"));
      return new Response(JSON.stringify(answer), { status: 202 });
    };
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: fetcher({ ok: true, counted: true }) })).toBe(true);
    expect(bodies[0]).toBe(`{"code":"GRACIE10","source":"r","visitor":"${VISITOR}"}`);
    for (const part of [IP, "mozilla", "iphone", "instagram"]) expect(bodies[0].toLowerCase()).not.toContain(part);
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: IP, fetch: fetcher({ ok: true, counted: true }) })).toBe(true);
    expect(bodies[1]).toBe('{"code":"GRACIE10","source":"r"}');
    expect(await reportLinkClickWithinBudget("GRACIE10", "r", { env, visitor: VISITOR, fetch: fetcher({ ok: true, counted: false, repeat: true }) })).toBe(false);
  });

  it("a repeat Health answers for (same person within the hour) earns no repeat cookie and the landing is unchanged", async () => {
    const { response, reported, cookies } = await land("gracie10", BROWSER, "r", "GET", () => false);
    expect(response.status).toBe(302);
    expect(reported).toEqual([["GRACIE10", "r"]]);
    expect(seenOf(cookies)).toBeUndefined();
    expect(cookies.some((c) => c.startsWith("iqon_affiliate_code=GRACIE10;"))).toBe(true);
  });
});

describe("click reports never fail silently (T56 review M3) and survive a Health rollback", () => {
  const SECRET = "q".repeat(48);
  const IP = "203.0.113.9";
  const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Instagram 312.0";
  const VISITOR = visitorHash(SECRET, IP, UA);
  const env = {
    NODE_ENV: "production",
    SHARED_AFFILIATE_HEALTH_ORIGIN: "https://www.iqonhealth.com",
    SHARED_AFFILIATE_PORTAL_ORIGIN: "https://www.iqondaily.com",
    SHARED_AFFILIATE_RELAY_SECRET: SECRET,
  };
  type Call = { url: string; init: RequestInit };
  /** A fake Health that answers each POST in turn and records it. */
  const health = (...answers: Array<{ status: number; body?: unknown } | Error>) => {
    const calls: Call[] = [];
    const fetcher = async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init! });
      const next = answers[Math.min(calls.length, answers.length) - 1];
      if (next instanceof Error) throw next;
      return new Response(next.body === undefined ? null : JSON.stringify(next.body), { status: next.status });
    };
    return { calls, fetcher };
  };
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  const lines = () => [...warn.mock.calls, ...error.mock.calls].map((args) => args.map(String).join(" "));
  const expectNothingSensitive = () => {
    for (const line of lines()) {
      for (const secretish of [SECRET, VISITOR, IP, UA, "mozilla", "iphone"]) expect(line.toLowerCase(), line).not.toContain(secretish.toLowerCase());
    }
  };
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    expectNothingSensitive();
    vi.restoreAllMocks();
  });

  it("relay not configured: one warning, no request, not counted (clicks and sign ups)", async () => {
    const fetcher = vi.fn();
    expect(await reportLinkClick("GRACIE10", "r", { env: { NODE_ENV: "production" }, visitor: VISITOR, fetch: fetcher })).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toBe("[affiliate-link-clicks] relay not configured, click not reported");
    expect(error).not.toHaveBeenCalled();
    expect(await reportLinkSignup("GRACIE10", "gid://shopify/Customer/7003", null, { env: { NODE_ENV: "production" }, fetch: fetcher })).toBe(false);
    expect(String(warn.mock.calls[1][0])).toBe("[affiliate-link-clicks] relay not configured, sign up not reported");
  });

  it("a non-202 answer logs one error with the path and status and is not counted", async () => {
    const { calls, fetcher } = health({ status: 503, body: { error: "Click counting is not available" } });
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: fetcher })).toBe(false);
    expect(calls).toHaveLength(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toBe("[affiliate-link-clicks] /api/integrations/body/link-clicks answered 503, click GRACIE10 not counted");
    expect(warn).not.toHaveBeenCalled();
    for (const status of [401, 403, 413, 415]) {
      error.mockClear();
      expect(await reportLinkClick("GRACIE10", "r", { env, fetch: health({ status }).fetcher })).toBe(false);
      expect(String(error.mock.calls[0][0])).toContain(`answered ${status}`);
    }
  });

  it("a thrown fetch or a timeout logs one error with the error name and message, never the secret", async () => {
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: health(new TypeError("fetch failed: ECONNREFUSED")).fetcher })).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toBe("[affiliate-link-clicks] /api/integrations/body/link-clicks failed (TypeError: fetch failed: ECONNREFUSED), click GRACIE10 not counted");
    const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    expect(await reportLinkClick("GRACIE10", "r", { env, fetch: health(timeout as unknown as Error).fetcher })).toBe(false);
    expect(String(error.mock.calls[1][0])).toContain("failed (TimeoutError: The operation was aborted due to timeout)");
    // An error message that somehow carried the secret or the visitor hash is cut before it is logged.
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: health(new Error(`bad ${SECRET} ${VISITOR}`)).fetcher })).toBe(false);
    expect(String(error.mock.calls[2][0])).toContain("failed (Error: bad [redacted] [redacted])");
    expect(warn).not.toHaveBeenCalled();
  });

  it("an older Health that refuses `visitor` (400) gets exactly one signed resend without it, which counts", async () => {
    const { calls, fetcher } = health({ status: 400, body: { error: "Invalid click" } }, { status: 202, body: { ok: true, counted: true } });
    expect(await reportLinkClick("GRACIE10", "query", { env, visitor: VISITOR, fetch: fetcher })).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].init.body).toBe(`{"code":"GRACIE10","source":"query","visitor":"${VISITOR}"}`);
    expect(calls[1].url).toBe("https://www.iqonhealth.com/api/integrations/body/link-clicks");
    expect(calls[1].init.body).toBe('{"code":"GRACIE10","source":"query"}');
    const h = new Headers(calls[1].init.headers);
    expect(h.get("x-iqon-click-signature")).toBe(signClickRelay(SECRET, h.get("x-iqon-click-timestamp")!, String(calls[1].init.body)));
    // Both attempts share the one 3 s timeout signal: the resend never stretches the report past it.
    expect(calls[1].init.signal).toBe(calls[0].init.signal);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toBe("[affiliate-link-clicks] /api/integrations/body/link-clicks answered 400 to a report with the visitor field (an older Health refuses it), resending GRACIE10 once without it");
    expect(error).not.toHaveBeenCalled();
  });

  it("the resend is tried once only: a second 400 is logged as an error and not counted", async () => {
    const { calls, fetcher } = health({ status: 400 }, { status: 400 }, { status: 202, body: { ok: true, counted: true } });
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: fetcher })).toBe(false);
    expect(calls).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain("answered 400, click GRACIE10 not counted");
  });

  it("a 400 to a body without `visitor` is not resent, and sign up reports are never resent", async () => {
    const click = health({ status: 400 }, { status: 202, body: { ok: true, counted: true } });
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: null, fetch: click.fetcher })).toBe(false);
    expect(click.calls).toHaveLength(1);
    expect(click.calls[0].init.body).toBe('{"code":"GRACIE10","source":"r"}');
    const signup = health({ status: 400 }, { status: 202, body: { ok: true, counted: true } });
    expect(await reportLinkSignup("GRACIE10", "gid://shopify/Customer/7003", "new@example.test", { env, fetch: signup.fetcher })).toBe(false);
    expect(signup.calls).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
    expect(error.mock.calls.map((c) => String(c[0]))).toEqual([
      "[affiliate-link-clicks] /api/integrations/body/link-clicks answered 400, click GRACIE10 not counted",
      "[affiliate-link-clicks] /api/integrations/body/link-signups answered 400, sign up GRACIE10 not counted",
    ]);
  });

  it("expected 202 answers log nothing: counted, repeat within the hour, unknown or paused code, queued for Health to finish", async () => {
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: health({ status: 202, body: { ok: true, counted: true } }).fetcher })).toBe(true);
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: health({ status: 202, body: { ok: true, counted: false, repeat: true } }).fetcher })).toBe(false);
    expect(await reportLinkClick("NOPE10", "r", { env, visitor: VISITOR, fetch: health({ status: 202, body: { ok: true, counted: false } }).fetcher })).toBe(false);
    expect(await reportLinkClick("GRACIE10", "r", { env, visitor: VISITOR, fetch: health({ status: 202, body: { ok: true, counted: false, queued: true } }).fetcher })).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    // A 202 without a readable answer is not expected: one error line.
    expect(await reportLinkClick("GRACIE10", "r", { env, fetch: health({ status: 202 }).fetcher })).toBe(false);
    expect(String(error.mock.calls[0][0])).toBe("[affiliate-link-clicks] /api/integrations/body/link-clicks answered 202 without a readable answer, click GRACIE10 not counted");
  });
});
