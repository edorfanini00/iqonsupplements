// Affiliate share links (docs/affiliate-links.md): capture rules, cookie attributes, open-redirect rejection,
// the proxy's ?code= handling and the read-only Shopify lookup. Synthetic discounts only; no network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  AFFILIATE_CODE_COOKIE, AFFILIATE_CODE_MAX_AGE, affiliateCodeApplied, affiliateLinkUrl, codesWithAffiliate,
  evaluateAffiliateDiscount, normalizeAffiliateCode, safeReturnPath,
} from "../../lib/affiliate-links";
// The per-IP click limiter is Postgres-backed; stub it so these tests stay free of a database.
vi.mock("../../lib/affiliates/rate-limit", () => ({ enforceRateLimit: vi.fn(async () => ({ allowed: true, remaining: 1 })) }));
import { AFFILIATE_DISCOUNT_QUERY, captureAffiliateLink, lookupAffiliateCode } from "../../lib/affiliate-links.server";
import { GET as shareLink } from "../../app/r/[code]/route";
import { config as proxyConfig, proxy } from "../../proxy";

const ORIGIN = "https://www.iqondaily.com";
const TOKEN = "3f1c2b9e-7d4a-4c1e-9b2f-0a1b2c3d4e5f";
const basic = (title: string, status: string, code: string) => ({ __typename: "DiscountCodeBasic", title, status, codes: { nodes: [{ code }] } });
const discounts: Record<string, unknown> = {
  // Health's title convention, stored with the merchant's casing.
  GRACIE10: { id: "gid://shopify/DiscountCodeNode/1", metafield: null, codeDiscount: basic(`IQON clx1aff ${TOKEN} v1`, "ACTIVE", "Gracie10") },
  // Renamed by staff but still tagged with the owner metafield.
  TAGGED10: { id: "gid://shopify/DiscountCodeNode/2", metafield: { value: "clx1aff" }, codeDiscount: basic("Renamed by staff", "ACTIVE", "TAGGED10") },
  // Deactivated affiliate code.
  PAUSED10: { id: "gid://shopify/DiscountCodeNode/3", metafield: null, codeDiscount: basic(`IQON clx2aff ${TOKEN} v2`, "EXPIRED", "PAUSED10") },
  // An active marketing code that belongs to no affiliate.
  SPRING10: { id: "gid://shopify/DiscountCodeNode/4", metafield: null, codeDiscount: basic("Spring sale", "ACTIVE", "SPRING10") },
};
const admin = vi.fn(async (_query: string, variables: Record<string, unknown>) => ({ codeDiscountNodeByCode: discounts[String(variables.code)] ?? null }));
const lookup = (raw: unknown) => lookupAffiliateCode(raw, admin as never, () => true);
const capture = (path: string, code: unknown, to: unknown, origin = ORIGIN) => captureAffiliateLink(new Request(`${origin}${path}`), code, to, lookup);
const setCookie = (response: Response) => response.headers.get("set-cookie");
// Dot-segment and backslash forms that pass a raw-prefix check but normalize to the protocol-relative "//evil.com".
const NORMALIZED_OPEN_REDIRECTS = ["/.//evil.com", "/%2e//evil.com/login", "/x/..//evil.com", "/x/..\\/evil.com", "/.\\\\evil.com", "/./\\evil.com"];

afterEach(() => { admin.mockClear(); });

describe("pure helpers", () => {
  it("normalizes canonical codes and rejects everything else", () => {
    expect(normalizeAffiliateCode(" gracie10 ")).toBe("GRACIE10");
    for (const bad of ["", "a", "bad code", "GRACIE-10", "x".repeat(41), null, 7, ["GRACIE10"]]) expect(normalizeAffiliateCode(bad)).toBeNull();
  });
  it("builds the share link on the canonical host", () => {
    expect(affiliateLinkUrl("GRACIE10")).toBe("https://www.iqondaily.com/r/GRACIE10");
  });
  it("keeps same-origin landing paths and sends everything else home", () => {
    expect(safeReturnPath("/products/gut-health")).toBe("/products/gut-health");
    expect(safeReturnPath("/collections/all?code=GRACIE10&sort=price")).toBe("/collections/all?sort=price");
    expect(safeReturnPath("/checkout")).toBe("/checkout");
    for (const bad of ["https://evil.example", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "/api/cart", "/account/callback", "/affiliates/dashboard", "/r/OTHER10", "/_next/data", "/x\u0000y", "products", undefined, 3])
      expect(safeReturnPath(bad)).toBe("/");
    for (const bad of NORMALIZED_OPEN_REDIRECTS) expect(safeReturnPath(bad), bad).toBe("/");
    // Dot segments that stay on this origin still collapse to a normal storefront path.
    expect(safeReturnPath("/products/../collections/all")).toBe("/collections/all");
    expect(safeReturnPath("/%2Fevil.com")).toBe("/%2Fevil.com");
  });
  it("judges a Shopify discount node by ownership and ACTIVE status", () => {
    expect(evaluateAffiliateDiscount("GRACIE10", discounts.GRACIE10 as never)).toEqual({ valid: true, code: "GRACIE10" });
    expect(evaluateAffiliateDiscount("TAGGED10", discounts.TAGGED10 as never)).toEqual({ valid: true, code: "TAGGED10" });
    expect(evaluateAffiliateDiscount("PAUSED10", discounts.PAUSED10 as never)).toEqual({ valid: false, reason: "inactive" });
    expect(evaluateAffiliateDiscount("SPRING10", discounts.SPRING10 as never)).toEqual({ valid: false, reason: "not-affiliate" });
    expect(evaluateAffiliateDiscount("NOPE10", null)).toEqual({ valid: false, reason: "unknown" });
    expect(evaluateAffiliateDiscount("NOPE10", { id: "x", codeDiscount: null })).toEqual({ valid: false, reason: "unknown" });
  });
  it("adds the stored code to the bag's own codes once", () => {
    expect(codesWithAffiliate(null, "GRACIE10")).toEqual(["GRACIE10"]);
    expect(codesWithAffiliate({ discountCodes: [{ code: "SAVE10", applicable: true }] }, "GRACIE10")).toEqual(["SAVE10", "GRACIE10"]);
    expect(codesWithAffiliate({ discountCodes: [{ code: "gracie10", applicable: false }] }, "GRACIE10")).toBeNull();
    expect(affiliateCodeApplied({ discountCodes: [{ code: "Gracie10", applicable: true }] }, "GRACIE10")).toBe(true);
    expect(affiliateCodeApplied({ discountCodes: [{ code: "GRACIE10", applicable: false }] }, "GRACIE10")).toBe(false);
  });
});

describe("read-only lookup", () => {
  it("asks Shopify with a query document only, and never for a malformed code", async () => {
    expect(AFFILIATE_DISCOUNT_QUERY.trimStart().startsWith("query ")).toBe(true);
    expect(AFFILIATE_DISCOUNT_QUERY).not.toMatch(/\bmutation\b/);
    expect(await lookup("gracie10")).toEqual({ valid: true, code: "GRACIE10" });
    expect(admin).toHaveBeenCalledTimes(1);
    expect(admin.mock.calls[0][1]).toEqual({ code: "GRACIE10" });
    expect(await lookup("not a code")).toEqual({ valid: false, reason: "unknown" });
    expect(admin).toHaveBeenCalledTimes(1);
  });
  it("fails closed without credentials or when Shopify errors", async () => {
    expect(await lookupAffiliateCode("GRACIE10", admin as never, () => false)).toEqual({ valid: false, reason: "unavailable" });
    expect(admin).not.toHaveBeenCalled();
    const broken = vi.fn(async () => { throw new Error("SHOPIFY_REQUEST_FAILED"); });
    expect(await lookupAffiliateCode("GRACIE10", broken as never, () => true)).toEqual({ valid: false, reason: "unavailable" });
  });
});

describe("capture", () => {
  it("stores a verified active code for 30 days, HttpOnly, Lax, Secure, and lands on the requested page", async () => {
    const response = await capture("/r/gracie10?to=/products/gut-health", "gracie10", "/products/gut-health");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/products/gut-health`);
    const cookie = setCookie(response)!;
    expect(cookie).toMatch(new RegExp(`^${AFFILIATE_CODE_COOKIE}=GRACIE10;`));
    expect(cookie).toMatch(/;\s*Path=\/(;|$)/i);
    expect(cookie).toMatch(new RegExp(`;\\s*Max-Age=${AFFILIATE_CODE_MAX_AGE}(;|$)`, "i"));
    expect(cookie).toMatch(/;\s*HttpOnly(;|$)/i);
    expect(cookie).toMatch(/;\s*Secure(;|$)/i);
    expect(cookie).toMatch(/;\s*SameSite=lax(;|$)/i);
    expect(response.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
  it("sets no cookie and shows no error for paused, unknown or non-affiliate codes", async () => {
    for (const code of ["paused10", "nope10", "spring10", "", "bad code"]) {
      const response = await capture(`/r/${code}`, code, null);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
      expect(setCookie(response)).toBeNull();
    }
  });
  it("rejects open redirects: absolute, protocol-relative, backslash, dot-segment and API targets land on the home page", async () => {
    for (const to of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/api/cart", ...NORMALIZED_OPEN_REDIRECTS]) {
      const response = await capture("/r/gracie10", "gracie10", to);
      expect(response.headers.get("location"), to).toBe(`${ORIGIN}/`);
      expect(setCookie(response)).toMatch(/^iqon_affiliate_code=GRACIE10;/);
    }
    for (const to of NORMALIZED_OPEN_REDIRECTS) {
      const response = await capture("/r/notacode", "notacode", to);
      expect(response.headers.get("location"), to).toBe(`${ORIGIN}/`);
      expect(setCookie(response)).toBeNull();
    }
  });
  it("last valid link wins; a later invalid link leaves the stored code alone", async () => {
    expect(setCookie(await capture("/r/gracie10", "gracie10", null))).toMatch(/^iqon_affiliate_code=GRACIE10;/);
    expect(setCookie(await capture("/r/tagged10", "tagged10", null))).toMatch(/^iqon_affiliate_code=TAGGED10;/);
    expect(setCookie(await capture("/r/paused10", "paused10", null))).toBeNull();
  });
  it("omits Secure only on a plain http origin (local development)", async () => {
    const cookie = setCookie(await capture("/r/gracie10", "gracie10", null, "http://localhost:3000"))!;
    expect(cookie).not.toMatch(/Secure/i);
    expect(cookie).toMatch(/HttpOnly/i);
  });
});

describe("route and proxy with the real Admin adapter", () => {
  const env = { ...process.env };
  const calls: { url: string; init: RequestInit }[] = [];
  beforeEach(() => {
    calls.length = 0;
    delete process.env.SHOPIFY_STORE_DOMAIN;
    process.env.SUPPLEMENTS_SHOPIFY_STORE_DOMAIN = "nr9zd0-t5.myshopify.com";
    process.env.SUPPLEMENTS_SHOPIFY_CLIENT_ID = "synthetic-client";
    process.env.SUPPLEMENTS_SHOPIFY_CLIENT_SECRET = "synthetic-secret";
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      if (url === "https://nr9zd0-t5.myshopify.com/admin/oauth/access_token") return Response.json({ access_token: "synthetic-token", expires_in: 86399, scope: "read_discounts" });
      if (url === "https://nr9zd0-t5.myshopify.com/admin/api/2026-07/graphql.json") {
        const { query, variables } = JSON.parse(String(init.body));
        expect(query).not.toMatch(/\bmutation\b/);
        return Response.json({ data: { codeDiscountNodeByCode: discounts[String(variables.code)] ?? null } });
      }
      throw new Error(`unexpected request ${url}`);
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ["SHOPIFY_STORE_DOMAIN", "SUPPLEMENTS_SHOPIFY_STORE_DOMAIN", "SUPPLEMENTS_SHOPIFY_CLIENT_ID", "SUPPLEMENTS_SHOPIFY_CLIENT_SECRET"]) {
      if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    }
  });
  const graphqlCalls = () => calls.filter(c => c.url.endsWith("/graphql.json"));

  it("/r/<CODE> is case-insensitive and reads Shopify once with the access token", async () => {
    const response = await shareLink(new Request(`${ORIGIN}/r/gracie10?to=/collections/all`), { params: Promise.resolve({ code: "gracie10" }) });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/collections/all`);
    expect(setCookie(response)).toMatch(/^iqon_affiliate_code=GRACIE10;.*HttpOnly/i);
    expect(graphqlCalls()).toHaveLength(1);
    expect(new Headers(graphqlCalls()[0].init.headers).get("x-shopify-access-token")).toBe("synthetic-token");
  });
  it("/r/<CODE>?to= with a dot-segment or backslash bypass stays on this origin, for valid and invalid codes alike", async () => {
    for (const to of NORMALIZED_OPEN_REDIRECTS) {
      for (const [code, cookie] of [["GRACIE10", /^iqon_affiliate_code=GRACIE10;/], ["NOTACODE", null]] as const) {
        const url = new URL(`${ORIGIN}/r/${code}`);
        url.searchParams.set("to", to);
        const response = await shareLink(new Request(url), { params: Promise.resolve({ code }) });
        expect(response.status, `${code} ${to}`).toBe(302);
        expect(response.headers.get("location"), `${code} ${to}`).toBe(`${ORIGIN}/`);
        expect(new URL(response.headers.get("location")!).origin).toBe(ORIGIN);
        if (cookie) expect(setCookie(response)).toMatch(cookie); else expect(setCookie(response)).toBeNull();
      }
    }
    // The raw query string form (no percent-encoding of the slashes or backslashes) is rejected the same way.
    const raw = await shareLink(new Request(`${ORIGIN}/r/GRACIE10?to=/x/..\\/evil.com`), { params: Promise.resolve({ code: "GRACIE10" }) });
    expect(raw.headers.get("location")).toBe(`${ORIGIN}/`);
  });
  it("/r/<CODE> for a paused code lands normally without a cookie", async () => {
    const response = await shareLink(new Request(`${ORIGIN}/r/PAUSED10`), { params: Promise.resolve({ code: "PAUSED10" }) });
    expect(response.headers.get("location")).toBe(`${ORIGIN}/`);
    expect(setCookie(response)).toBeNull();
  });
  it("?code= on a storefront URL captures and lands on the same URL without the parameter", async () => {
    const response = await proxy(new NextRequest(`${ORIGIN}/collections/all?code=gracie10&sort=price`));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/collections/all?sort=price`);
    expect(setCookie(response)).toMatch(/^iqon_affiliate_code=GRACIE10;/);
    const unknown = await proxy(new NextRequest(`${ORIGIN}/products/gut-health?code=nope10`));
    expect(unknown.headers.get("location")).toBe(`${ORIGIN}/products/gut-health`);
    expect(setCookie(unknown)).toBeNull();
  });
  it("the proxy matcher never covers API routes, the account callback, the portal, static files or /r itself", () => {
    const storefront = proxyConfig.matcher.find((m): m is { source: string; has: { type: string; key: string }[] } => typeof m === "object")!;
    expect(storefront.has).toEqual([{ type: "query", key: "code" }]);
    for (const excluded of ["api/", "_next/", "account/", "affiliates/", "r/", ".*\\."]) expect(storefront.source).toContain(excluded);
    expect(proxyConfig.matcher).toEqual(expect.arrayContaining(["/api/affiliates/:path*", "/api/cron/:path*"]));
  });
  it("affiliate API relay and cron refusal are unchanged", async () => {
    const relay = await proxy(new NextRequest(`${ORIGIN}/api/affiliates/me`));
    expect(relay.status).toBe(503);
    expect(relay.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect((await proxy(new NextRequest(`${ORIGIN}/api/cron/affiliate-sync`))).status).toBe(410);
    expect(graphqlCalls()).toHaveLength(0);
  });
});
