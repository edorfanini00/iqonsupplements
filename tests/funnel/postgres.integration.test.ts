// Real-Postgres tests for the funnel count table: atomic upsert, stored shape, constraints, reversible migration.
// Runs only against a local *_test database (CI's disposable Postgres service).
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { handleFunnelIngest, prismaFunnelStore } from "../../lib/funnel-counts.server";

const url = process.env.FUNNEL_TEST_DATABASE_URL;
const skip = url ? false : "FUNNEL_TEST_DATABASE_URL not set";
const DIR = "prisma/migrations/20261215000000_supplements_funnel_daily_counts";
const ORIGIN = "https://www.iqondaily.com";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const NOW = new Date("2026-12-15T12:00:00.000Z");
const ENABLED = { FUNNEL_COUNTS_ENABLED: "1" };
let db: PrismaClient, db2: PrismaClient;

const statements = (file: string) => readFileSync(`${DIR}/${file}`, "utf8").split("\n").filter(line => !line.trim().startsWith("--")).join("\n")
  .split(";").map(s => s.trim()).filter(Boolean);
async function tableExists() {
  const rows = await db.$queryRaw<{ name: string | null }[]>`SELECT to_regclass('supplements_funnel_daily_counts')::text AS name`;
  return !!rows[0]?.name;
}
before(async () => {
  if (!url) return;
  const parsed = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test") || url === process.env.SUPPLEMENTS_DATABASE_URL) throw new Error("Refusing nonlocal or production test database");
  db = new PrismaClient({ datasources: { db: { url } } });
  db2 = new PrismaClient({ datasources: { db: { url } } });
  // CI already ran `prisma migrate deploy`; a fresh local fixture applies the committed migration itself.
  if (!(await tableExists())) for (const sql of statements("migration.sql")) await db.$executeRawUnsafe(sql);
});
beforeEach(async () => { if (url) await db.$executeRaw`TRUNCATE "supplements_funnel_daily_counts"`; });
after(async () => { if (db) await db.$disconnect(); if (db2) await db2.$disconnect(); });

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/api/funnel`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: ORIGIN, "content-type": "application/json", "sec-fetch-site": "same-origin", "user-agent": CHROME, ...headers } });
}
async function send(body: unknown, { client = db, env = ENABLED as Record<string, string>, headers = {} as Record<string, string> } = {}) {
  const response = await handleFunnelIngest(post(body, headers), { env, store: prismaFunnelStore(client), now: () => NOW });
  assert.equal(response.status, 204);
}
const rows = () => db.$queryRaw<{ row: Record<string, unknown> }[]>`SELECT row_to_json(t) AS row FROM "supplements_funnel_daily_counts" t ORDER BY "date", "handle", "step"`.then(r => r.map(x => x.row));

test("flag off, invalid step or handle, bot UA and cross-origin requests write no row", { skip }, async () => {
  await send({ handle: "retinol-rx", step: "landing" }, { env: {} });
  await send({ handle: "retinol-rx", step: "landing" }, { env: { FUNNEL_COUNTS_ENABLED: "true" } });
  await send({ handle: "retinol-rx", step: "purchase" });
  await send({ handle: "not-a-catalog-handle", step: "landing" });
  await send({ handle: "retinol-rx", step: "landing" }, { headers: { "user-agent": "Googlebot/2.1" } });
  await send({ handle: "retinol-rx", step: "landing" }, { headers: { origin: "https://evil.example" } });
  assert.deepEqual(await rows(), []);
});

test("a valid event is exactly one increment, and the stored row holds only date, handle, step and count", { skip }, async () => {
  await send({ handle: "retinol-rx", step: "product_view", gclid: "Cj0-synthetic", email: "synthetic@example.test", url: "/products/retinol-rx?gclid=1", ip: "203.0.113.9" },
    { headers: { referer: `${ORIGIN}/products/retinol-rx?gclid=synthetic`, cookie: "iqon_shopify_cart=synthetic" } });
  const stored = await rows();
  assert.deepEqual(stored, [{ date: "2026-12-15", handle: "retinol-rx", step: "product_view", count: 1 }]);
  assert.deepEqual(Object.keys(stored[0]).sort(), ["count", "date", "handle", "step"]);
  const serialized = JSON.stringify(stored);
  for (const forbidden of ["gclid", "Cj0", "synthetic", "example", "203.0.113", "Mozilla", "iqondaily", "?"]) assert.ok(!serialized.includes(forbidden), forbidden);
  const columns = await db.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name = 'supplements_funnel_daily_counts' ORDER BY column_name`;
  assert.deepEqual(columns.map(c => c.column_name), ["count", "date", "handle", "step"]);
  await send({ handle: "retinol-rx", step: "product_view" });
  assert.deepEqual(await rows(), [{ date: "2026-12-15", handle: "retinol-rx", step: "product_view", count: 2 }]);
});

test("concurrent requests from independent pools are counted exactly (atomic upsert, no lost update)", { skip }, async () => {
  const work: Promise<void>[] = [];
  for (let i = 0; i < 40; i++) {
    work.push(send({ handle: "retinol-rx", step: "add_to_cart" }, { client: i % 2 ? db : db2 }));
    if (i % 4 === 0) work.push(send({ handle: "gut-health", step: "handoff_click" }, { client: i % 8 ? db2 : db }));
  }
  await Promise.all(work);
  assert.deepEqual(await rows(), [
    { date: "2026-12-15", handle: "gut-health", step: "handoff_click", count: 10 },
    { date: "2026-12-15", handle: "retinol-rx", step: "add_to_cart", count: 40 },
  ]);
});

test("read returns daily rows for an inclusive UTC range", { skip }, async () => {
  const store = prismaFunnelStore(db);
  for (const [date, step] of [["2026-12-13", "landing"], ["2026-12-14", "landing"], ["2026-12-14", "landing"], ["2026-12-15", "handoff_click"], ["2026-12-16", "landing"]] as const)
    await store.increment(date, "retinol-rx", step);
  assert.deepEqual(await store.daily("2026-12-14", "2026-12-15"), [
    { date: "2026-12-14", handle: "retinol-rx", step: "landing", count: 2 },
    { date: "2026-12-15", handle: "retinol-rx", step: "handoff_click", count: 1 },
  ]);
});

test("table constraints reject arbitrary steps, handles and negative counts even outside the endpoint", { skip }, async () => {
  for (const [handle, step, count] of [["retinol-rx", "purchase", 1], ["https://x.test/?gclid=1", "landing", 1], ["Retinol", "landing", 1], ["retinol-rx", "landing", -1]] as const)
    await assert.rejects(db.$executeRaw`INSERT INTO "supplements_funnel_daily_counts" ("date", "handle", "step", "count") VALUES ('2026-12-15', ${handle}, ${step}, ${count})`);
  assert.deepEqual(await rows(), []);
});

test("the migration is reversible: down.sql drops only this table and migration.sql recreates it", { skip }, async () => {
  const before = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = current_schema()`;
  for (const sql of statements("down.sql")) await db.$executeRawUnsafe(sql);
  assert.equal(await tableExists(), false);
  const dropped = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = current_schema()`;
  assert.equal(Number(dropped[0].n), Number(before[0].n) - 1, "only the funnel table is dropped");
  for (const sql of statements("migration.sql")) await db.$executeRawUnsafe(sql);
  assert.equal(await tableExists(), true);
  await send({ handle: "retinol-rx", step: "landing" });
  assert.deepEqual(await rows(), [{ date: "2026-12-15", handle: "retinol-rx", step: "landing", count: 1 }]);
});
