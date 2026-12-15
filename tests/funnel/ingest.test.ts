// Endpoint unit tests for the first-party daily funnel counts. Synthetic requests and an in-memory store only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleFunnelIngest, handleFunnelRead, isBotUserAgent, parseFunnelEvent, funnelCountsEnabled, type FunnelRow, type FunnelStore } from "../../lib/funnel-counts.server";
import { FUNNEL_HANDLES, FUNNEL_STEPS, type FunnelStep } from "../../lib/funnel-counts";

const ORIGIN = "https://www.iqondaily.com";
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const NOW = new Date("2026-12-15T23:59:59.999Z");
const ENABLED = { FUNNEL_COUNTS_ENABLED: "1" };

class MemoryStore implements FunnelStore {
  calls: unknown[][] = [];
  rows: FunnelRow[] = [];
  fail = false;
  async increment(...args: [string, string, FunnelStep]) {
    if (this.fail) throw Object.assign(new Error(`synthetic failure for ${args.join(",")}`), { code: "P1001" });
    this.calls.push(args);
  }
  async daily(from: string, to: string) { this.calls.push(["daily", from, to]); return this.rows; }
}

function request(body: unknown, headers: Record<string, string | null> = {}, method = "POST") {
  const merged: Record<string, string | null> = { origin: ORIGIN, "content-type": "application/json", "sec-fetch-site": "same-origin", "user-agent": CHROME, ...headers };
  const init: RequestInit = { method, headers: Object.fromEntries(Object.entries(merged).filter((e): e is [string, string] => e[1] !== null)) };
  if (method !== "GET" && method !== "HEAD") init.body = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(`${ORIGIN}/api/funnel`, init);
}
async function ingest(store: MemoryStore, req: Request, env: Record<string, string | undefined> = ENABLED) {
  const response = await handleFunnelIngest(req, { env, store, now: () => NOW });
  assert.equal(response.status, 204, "always 204, never an oracle");
  assert.equal(await response.text(), "");
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  return response;
}
const valid = { handle: "retinol-rx", step: "product_view" };

test("flag off (absent, empty, 'true', '0') writes nothing; only the exact value 1 enables", async () => {
  for (const env of [{}, { FUNNEL_COUNTS_ENABLED: "" }, { FUNNEL_COUNTS_ENABLED: "true" }, { FUNNEL_COUNTS_ENABLED: "0" }, { FUNNEL_COUNTS_ENABLED: " 1" }]) {
    const store = new MemoryStore();
    await ingest(store, request(valid), env);
    assert.deepEqual(store.calls, [], JSON.stringify(env));
    assert.equal(funnelCountsEnabled(env), false);
  }
  assert.equal(funnelCountsEnabled(ENABLED), true);
  assert.equal(funnelCountsEnabled({}), false, "absent means off");
});

test("a valid same-origin event is exactly one increment of (UTC date, handle, step)", async () => {
  const store = new MemoryStore();
  await ingest(store, request(valid));
  assert.deepEqual(store.calls, [["2026-12-15", "retinol-rx", "product_view"]]);
  // UTC day boundary, never local time.
  const next = new MemoryStore();
  await handleFunnelIngest(request(valid), { env: ENABLED, store: next, now: () => new Date("2026-12-16T00:00:00.000Z") });
  assert.deepEqual(next.calls, [["2026-12-16", "retinol-rx", "product_view"]]);
  for (const step of FUNNEL_STEPS) {
    const s = new MemoryStore();
    await ingest(s, request({ handle: "gut-health", step }));
    assert.deepEqual(s.calls, [["2026-12-15", "gut-health", step]]);
  }
});

test("invalid step or handle writes nothing", async () => {
  const bad: unknown[] = [
    { handle: "retinol-rx", step: "purchase" }, { handle: "retinol-rx", step: "LANDING" }, { handle: "retinol-rx" },
    { handle: "retinol-rx", step: ["landing"] }, { handle: "unknown-product", step: "landing" }, { handle: "Retinol-Rx", step: "landing" },
    { handle: "retinol-rx?gclid=abc", step: "landing" }, { handle: "../retinol-rx", step: "landing" }, { handle: "x".repeat(80), step: "landing" },
    { handle: "anti-aging-cleanser-with-peptides", step: "landing" }, { handle: 1, step: "landing" }, { step: "landing" },
    [valid], null, "retinol-rx", 7, "{not json", "",
  ];
  for (const body of bad) {
    const store = new MemoryStore();
    await ingest(store, request(body));
    assert.deepEqual(store.calls, [], JSON.stringify(body));
  }
});

test("bot or missing user agents write nothing; the user agent is never passed to storage", async () => {
  for (const ua of ["Googlebot/2.1 (+http://www.google.com/bot.html)", "Mozilla/5.0 (compatible; bingbot/2.0)", "Mozilla/5.0 HeadlessChrome/131.0.0.0",
    "facebookexternalhit/1.1", "curl/8.4.0", "python-requests/2.32", "node-fetch/1.0", "Chrome-Lighthouse", "AdsBot-Google", null, ""]) {
    const store = new MemoryStore();
    await ingest(store, request(valid, { "user-agent": ua }));
    assert.deepEqual(store.calls, [], String(ua));
  }
  assert.equal(isBotUserAgent(CHROME), false);
  assert.equal(isBotUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"), false);
});

test("cross-origin, cross-site fetch metadata, wrong content type and non-POST write nothing", async () => {
  const cases: Request[] = [
    request(valid, { origin: "https://evil.example" }), request(valid, { origin: null }), request(valid, { origin: "null" }),
    request(valid, { "sec-fetch-site": "cross-site" }), request(valid, { "sec-fetch-site": "same-site" }),
    request(valid, { "content-type": "text/plain" }), request(valid, { "content-type": null }), request(valid, { "content-type": "application/x-www-form-urlencoded" }),
    request(valid, {}, "PUT"), request(valid, {}, "GET"),
  ];
  for (const req of cases) {
    const store = new MemoryStore();
    await ingest(store, req);
    assert.deepEqual(store.calls, []);
  }
  // Absent Sec-Fetch-Site (older browsers) with the exact Origin is accepted, like the cart route.
  const store = new MemoryStore();
  await ingest(store, request(valid, { "sec-fetch-site": null }));
  assert.equal(store.calls.length, 1);
});

test("bodies over the cap write nothing, whether declared or streamed", async () => {
  const padded = JSON.stringify({ ...valid, pad: "x".repeat(300) });
  for (const req of [request(padded), request(valid, { "content-length": "9999" }), request(valid, { "content-length": "abc" })]) {
    const store = new MemoryStore();
    await ingest(store, req);
    assert.deepEqual(store.calls, []);
  }
  const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode(`{"handle":"retinol-rx","step":"landing","x":"`)); c.enqueue(new Uint8Array(400).fill(97)); c.enqueue(new TextEncoder().encode(`"}`)); c.close(); } });
  const streamed = new Request(`${ORIGIN}/api/funnel`, { method: "POST", body: stream, duplex: "half", headers: { origin: ORIGIN, "content-type": "application/json", "user-agent": CHROME } } as RequestInit);
  const store = new MemoryStore();
  await ingest(store, streamed);
  assert.deepEqual(store.calls, []);
});

test("extra fields are ignored and never reach storage", async () => {
  const store = new MemoryStore();
  const body = { handle: "retinol-rx", step: "add_to_cart", gclid: "Cj0KCQ-synthetic", email: "synthetic@example.test", url: "/products/retinol-rx?gbraid=1", ip: "203.0.113.9", skin: "synthetic" };
  await ingest(store, request(body, { referer: `${ORIGIN}/products/retinol-rx?gclid=synthetic`, cookie: "iqon_shopify_cart=synthetic" }));
  assert.deepEqual(store.calls, [["2026-12-15", "retinol-rx", "add_to_cart"]]);
  assert.deepEqual(parseFunnelEvent(JSON.stringify(body)), { handle: "retinol-rx", step: "add_to_cart" });
  assert.deepEqual(Object.keys(parseFunnelEvent(JSON.stringify(body))!), ["handle", "step"]);
});

test("no database or a failing store still returns 204 and logs no body, handle or request data", async () => {
  const response = await handleFunnelIngest(request(valid), { env: ENABLED, store: null });
  assert.equal(response.status, 204);
  const store = new MemoryStore(); store.fail = true;
  const logged: unknown[][] = [];
  const original = { error: console.error, log: console.log, info: console.info, warn: console.warn };
  console.error = console.log = console.info = console.warn = (...args: unknown[]) => { logged.push(args); };
  try { await ingest(store, request({ ...valid, email: "synthetic@example.test" })); } finally { Object.assign(console, original); }
  const text = JSON.stringify(logged);
  assert.equal(logged.length, 1);
  assert.match(text, /count not stored \(P1001\)/);
  for (const secret of ["retinol-rx", "product_view", "synthetic", "Mozilla", ORIGIN]) assert.ok(!text.includes(secret), secret);
});

test("every catalog handle is a lowercase slug the table's check constraint accepts", () => {
  assert.ok(FUNNEL_HANDLES.length >= 19);
  assert.ok(FUNNEL_HANDLES.includes("retinol-rx"));
  const migration = readFileSync("prisma/migrations/20261215000000_supplements_funnel_daily_counts/migration.sql", "utf8");
  const pattern = new RegExp(/"handle" ~ '([^']+)'/.exec(migration)![1]);
  for (const handle of FUNNEL_HANDLES) { assert.match(handle, pattern); assert.ok(handle.length <= 100); }
  for (const step of FUNNEL_STEPS) assert.ok(migration.includes(`'${step}'`));
});

test("read requires the existing admin session and validates the UTC date range", async () => {
  const store = new MemoryStore();
  store.rows = [{ date: "2026-12-15", handle: "retinol-rx", step: "landing", count: 3 }];
  const read = (query: string, authorize: () => Promise<unknown> = async () => ({ role: "admin" }), s: FunnelStore | null = store) =>
    handleFunnelRead(new Request(`${ORIGIN}/api/funnel/daily${query}`), { store: s, authorize });
  const denied = await read("?from=2026-12-01&to=2026-12-15", async () => Response.json({ ok: false }, { status: 401 }));
  assert.equal(denied.status, 401);
  assert.equal((await read("?from=2026-12-01&to=2026-12-15", async () => Response.json({ ok: false }, { status: 403 }))).status, 403);
  assert.equal((await read("?from=2026-12-01&to=2026-12-15", async () => null)).status, 401);
  assert.deepEqual(store.calls, [], "no read before authorization");
  for (const query of ["", "?from=2026-12-15", "?from=2026-12-16&to=2026-12-15", "?from=2026-02-30&to=2026-03-01", "?from=2026-1-1&to=2026-12-01", "?from=2025-01-01&to=2026-12-15", "?from=2026-12-01T00:00&to=2026-12-15"])
    assert.equal((await read(query)).status, 400, query);
  assert.equal((await read("?from=2026-12-01&to=2026-12-15", undefined, null)).status, 503);
  const ok = await read("?from=2026-12-01&to=2026-12-15");
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control") ?? "", /no-store/);
  assert.deepEqual(await ok.json(), { ok: true, from: "2026-12-01", to: "2026-12-15", rows: store.rows });
  assert.deepEqual(store.calls, [["daily", "2026-12-01", "2026-12-15"]]);
  store.daily = async () => { throw new Error("synthetic"); };
  assert.equal((await read("?from=2026-12-01&to=2026-12-15")).status, 503);
});

test("routes: ingest is POST-only and unauthenticated-but-flagged; read reuses requireAdminSession; nothing else is mounted", () => {
  const ingestRoute = readFileSync("app/api/funnel/route.ts", "utf8");
  assert.match(ingestRoute, /export function POST/);
  assert.doesNotMatch(ingestRoute, /export (async )?function (GET|PUT|PATCH|DELETE)/);
  const readRoute = readFileSync("app/api/funnel/daily/route.ts", "utf8");
  assert.match(readRoute, /import \{ requireAdminSession \} from "@\/lib\/affiliates\/auth-guards"/);
  assert.match(readRoute, /authorize: requireAdminSession/);
  assert.doesNotMatch(readRoute, /export (async )?function (POST|PUT|PATCH|DELETE)/);
  // proxy.ts relays /api/affiliates/* to Health; these routes must stay outside its matcher.
  assert.doesNotMatch(readFileSync("proxy.ts", "utf8"), /\/api\/funnel/);
});
