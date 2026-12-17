// Share-link click counting on IQON Daily (docs/affiliate-links.md): which landings are reported to IQON Health,
// the 30-minute repeat cookie, and the signed, fire-and-forget report itself. Synthetic codes; no network.
import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { captureAffiliateLink } from "../../lib/affiliate-links.server";
import {
  conversionLabel,
  conversionPercent,
  countLabel,
  formatCount,
  isCountableClick,
  isRepeatClick,
  LINK_CLICK_SEEN_COOKIE,
  LINK_TRACKING_START_DAY,
  LINK_TRACKING_START_LABEL,
  readCookie,
  sumCounts,
} from "../../lib/affiliate-link-clicks";
import { reportLinkClick, signClickRelay, LINK_CLICK_REPORT_TIMEOUT_MS } from "../../lib/affiliate-link-clicks.server";
import type { AffiliateCodeCheck } from "../../lib/affiliate-links";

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
const land = async (code: string, headers: Record<string, string> = BROWSER, source: "r" | "query" = "r", method = "GET") => {
  const reported: [string, string][] = [];
  const response = await captureAffiliateLink(new Request(`${ORIGIN}/r/${code}`, { method, headers }), code, null, lookup, {
    source,
    report: (c, s) => reported.push([c, s]),
  });
  return { response, reported, cookies: response.headers.getSetCookie() };
};

describe("which landings count", () => {
  it("a person's GET for an active affiliate code is reported once with its source, and the 30-minute cookie is set", async () => {
    const { response, reported, cookies } = await land("gracie10");
    expect(response.status).toBe(302);
    expect(reported).toEqual([["GRACIE10", "r"]]);
    const seen = cookies.find((c) => c.startsWith(`${LINK_CLICK_SEEN_COOKIE}=`))!;
    expect(seen).toMatch(/^iqon_aff_seen=GRACIE10;/);
    expect(seen).toMatch(/Max-Age=1800/i);
    expect(seen).toMatch(/HttpOnly/i);
    expect(seen).toMatch(/SameSite=lax/i);
    expect(seen).toMatch(/Secure/i);
    expect((await land("gracie10", BROWSER, "query")).reported).toEqual([["GRACIE10", "query"]]);
  });
  it("the same browser re-clicking the same code within 30 minutes is not reported again; another code is", async () => {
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
  it("display helpers match IQON Health's rules (T39): tracking start copy, conversion floor 20 and cap 100%, exact counts, 1 click", () => {
    expect(LINK_TRACKING_START_DAY).toBe("2026-12-17");
    expect(LINK_TRACKING_START_LABEL).toBe("Since Dec 17, 2026");
    expect(conversionPercent(2, 64)).toBeNull(); // the live 3,200% shape
    expect(conversionLabel(2, 64)).toBe("Not enough clicks yet");
    expect(conversionPercent(19, 1)).toBeNull();
    expect(conversionPercent(20, 2)).toBe("10.0%");
    expect(conversionPercent(20, 20)).toBe("100.0%");
    expect(conversionPercent(20, 21)).toBeNull();
    expect(conversionLabel(1, 0)).toBe("Not enough clicks yet");
    expect(conversionLabel(null, 1)).toBe("Not available");
    expect(formatCount(1)).toBe("1");
    expect(formatCount(9999)).toBe("9,999");
    expect(countLabel(1, "click", "clicks")).toBe("click");
    expect(countLabel(2, "click", "clicks")).toBe("clicks");
    const a = { today: 1, d7: 2, d30: 3, all: 4 };
    expect(sumCounts([a, a], "all")).toBe(8);
    expect(sumCounts([a, null], "all")).toBeNull();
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
