import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { prismaLifecycleStore } from "../../lib/lifecycle/store";
import { prismaTransactionalEmailStore } from "../../lib/orders/webhooks/store";
import { prismaReviewDataStore } from "../../lib/reviews/store";
import { runLifecycleJob, type LifecycleJobDeps } from "../../lib/lifecycle/job";
import { hashEmailForSuppression } from "../../lib/reviews/config";
import { FakeSender } from "../orders/memory";
import { DELIVERY, LIVE, EMAIL, ENV, NOW } from "./fixtures";

const url = process.env.LIFECYCLE_TEST_DATABASE_URL;
const skip = url ? false : "LIFECYCLE_TEST_DATABASE_URL not set";
let db: PrismaClient, db2: PrismaClient;
let current = new Date(NOW);
before(async () => {
  if (!url) return;
  const parsed = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test") || url === process.env.SUPPLEMENTS_DATABASE_URL) throw new Error("Refusing nonlocal or production test database");
  db = new PrismaClient({ datasources: { db: { url } } }); db2 = new PrismaClient({ datasources: { db: { url } } });
  for (const name of ["20261005000000_supplements_transactional_emails", "20261006000000_transactional_emails_send_uncertain", "20261213000000_supplements_product_reviews", "20261214000000_supplements_lifecycle"]) {
    // CI already migrated; local fixture starts empty. Only create absent migration groups.
    const table = name.includes("lifecycle") ? "supplements_lifecycle_preferences" : name.includes("product_reviews") ? "supplements_product_reviews" : "supplements_transactional_emails";
    const exists = await db.$queryRaw<{ name: string | null }[]>`SELECT to_regclass(${table})::text AS name`;
    if (name.includes("send_uncertain")) {
      const cols = await db.$queryRaw<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_name='supplements_transactional_emails' AND column_name='send_uncertain'`;
      if (cols.length) continue;
    } else if (exists[0]?.name) continue;
    const sql = readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8");
    for (const statement of sql.split(";").map(s => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(statement);
  }
});
beforeEach(async () => {
  if (!url) return;
  current = new Date(NOW);
  await db.$executeRaw`TRUNCATE supplements_transactional_emails, supplements_lifecycle_preferences, supplements_lifecycle_suppressions, supplements_lifecycle_scan, supplements_review_email_suppressions`;
  await db.transactionalEmail.create({ data: { kind: "order_confirmation", dedupeKey: DELIVERY.orderId, orderId: DELIVERY.orderId, status: "sent", createdAt: new Date("2026-12-02"), snapshot: { orderId: DELIVERY.orderId, email: EMAIL, test: false, lineItems: [] } } });
});
after(async () => { if (db) await db.$disconnect(); if (db2) await db2.$disconnect(); });
function dependencies(client = db, sender = new FakeSender()): LifecycleJobDeps {
  return { env: { ...ENV }, store: prismaLifecycleStore(client), ledger: prismaTransactionalEmailStore(client, () => current), reviews: prismaReviewDataStore(client), sender,
    deliveryLookup: async () => [DELIVERY], statusLookup: async () => new Map([[DELIVERY.orderId, LIVE]]), now: () => current };
}

test("independent database pools race to one usage send per fulfillment", { skip }, async () => {
  const sender = new FakeSender([], 20);
  const results = await Promise.all([runLifecycleJob(dependencies(db, sender)), runLifecycleJob(dependencies(db2, sender))]);
  assert.ok(results.every(r => r.status === 200)); assert.equal(sender.sent.length, 1);
  assert.equal(await db.transactionalEmail.count({ where: { kind: "lifecycle_usage", status: "sent" } }), 1);
  const d = dependencies(db, sender); await d.store.advanceScan(""); await runLifecycleJob(d); assert.equal(sender.sent.length, 1);
});

test("uncertain provider outcome is never automatically repeated, inside or beyond 24h", { skip }, async () => {
  const sender = new FakeSender([{ ok: false, retryable: true, uncertain: true, error: "private provider text" }]);
  const d = dependencies(db, sender); assert.equal((await runLifecycleJob(d)).status, 200);
  await d.store.advanceScan(""); await runLifecycleJob(d);
  current = new Date(NOW.getTime() + 2 * 86400000); await d.store.advanceScan(""); await runLifecycleJob(d);
  assert.equal(sender.attempts.length, 1);
  const row = await db.transactionalEmail.findFirst({ where: { kind: "lifecycle_usage" } });
  assert.equal(row!.status, "sent_unconfirmed"); assert.ok(!row!.lastError?.includes("private"));
});

test("lost outcome persistence and stale claims do not resend", { skip }, async () => {
  const sender = new FakeSender(), d = dependencies(db, sender);
  d.ledger.markSent = async () => { throw new Error("synthetic lost commit"); };
  assert.equal((await runLifecycleJob(d)).status, 503); assert.equal(sender.sent.length, 1);
  current = new Date(NOW.getTime() + 6 * 60000); await runLifecycleJob(dependencies(db2, sender));
  assert.equal(sender.attempts.length, 1);
  assert.equal((await db.transactionalEmail.findFirst({ where: { kind: "lifecycle_usage" } }))!.status, "sent_unconfirmed");
});

test("certain rejection retries, while disabled flags cannot send", { skip }, async () => {
  const sender = new FakeSender([{ ok: false, retryable: true, uncertain: false, error: "rate_limit" }]);
  const d = dependencies(db, sender); await runLifecycleJob(d); await d.store.advanceScan("");
  d.env.LIFECYCLE_USAGE_ENABLED = "false"; await runLifecycleJob(d); assert.equal(sender.attempts.length, 1);
  d.env.LIFECYCLE_USAGE_ENABLED = "true"; await runLifecycleJob(d); assert.equal(sender.attempts.length, 2); assert.equal(sender.sent.length, 1);
});

test("live cancellation, partial refund, renewal and line removal block dispatch", { skip }, async () => {
  for (const change of [{ cancelled: true }, { financialStatus: "partially_refunded" as const }, { isRenewal: true }, { lineItems: [] }]) {
    await db.transactionalEmail.deleteMany({ where: { kind: "lifecycle_usage" } });
    const sender = new FakeSender(), d = dependencies(db, sender); await d.store.advanceScan("");
    d.statusLookup = async () => new Map([[DELIVERY.orderId, { ...LIVE, ...change }]]);
    assert.equal((await runLifecycleJob(d)).status, 200); assert.equal(sender.attempts.length, 0);
    assert.equal((await db.transactionalEmail.findFirst({ where: { kind: "lifecycle_usage" } }))!.lastError, "lifecycle_final_gate");
  }
});

test("delivery absence and missing readback fail closed; no guessed shipment dates", { skip }, async () => {
  const sender = new FakeSender(), d = dependencies(db, sender);
  d.deliveryLookup = async () => []; await runLifecycleJob(d); assert.equal(sender.sent.length, 0);
  d.deliveryLookup = null; assert.equal((await runLifecycleJob(d)).status, 503);
  d.deliveryLookup = async () => [DELIVERY]; d.env.LIFECYCLE_USAGE_NOT_BEFORE = ""; assert.equal((await runLifecycleJob(d)).status, 503);
  assert.equal(await db.transactionalEmail.count({ where: { kind: "lifecycle_usage" } }), 0);
});

test("preactivation orders cannot be implicitly backfilled", { skip }, async () => {
  await db.transactionalEmail.updateMany({ where: { kind: "order_confirmation" }, data: { createdAt: new Date("2026-11-01") } });
  const sender = new FakeSender(); await runLifecycleJob(dependencies(db, sender)); assert.equal(sender.attempts.length, 0);
});

test("consent CAS races have one winner; opt-out wins and cannot be reversed by an old page", { skip }, async () => {
  const a = prismaLifecycleStore(db), b = prismaLifecycleStore(db2), pref = await a.ensure(DELIVERY, hashEmailForSuppression(EMAIL));
  const s = { product: DELIVERY.products[0], start: "2026-12-10", due: "2027-02-08" };
  assert.deepEqual((await Promise.all([a.consent(pref.id, 0, s, NOW), b.consent(pref.id, 0, s, NOW)])).sort(), [false, true]);
  await Promise.all([a.consent(pref.id, 1, s, NOW), b.suppress(pref.email_hash)]);
  assert.equal((await a.get(pref.id))!.status, "opted_out"); assert.equal(await a.suppressed(pref.email_hash), true);
  assert.equal(await a.consent(pref.id, (await a.get(pref.id))!.version, s, NOW), false);
});

test("no reminder without consent; one due reminder despite concurrent jobs; claimed date cannot change", { skip }, async () => {
  const sender = new FakeSender([], 20), a = dependencies(db, sender), b = dependencies(db2, sender);
  a.env.LIFECYCLE_USAGE_ENABLED = "false"; b.env.LIFECYCLE_USAGE_ENABLED = "false";
  const pref = await a.store.ensure(DELIVERY, hashEmailForSuppression(EMAIL));
  await runLifecycleJob(a); assert.equal(sender.attempts.length, 0);
  await a.store.consent(pref.id, 0, { product: DELIVERY.products[0], start: "2026-12-10", due: "2027-02-08" }, NOW);
  await runLifecycleJob(a); assert.equal(sender.attempts.length, 0);
  current = new Date("2027-02-08T12:00:00Z");
  await Promise.all([runLifecycleJob(a), runLifecycleJob(b)]); assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].tag, "lifecycle_reminder");
  assert.equal(await a.store.consent(pref.id, 1, { product: DELIVERY.products[0], start: "2026-12-11", due: "2027-02-09" }, current), false);
});

test("unsubscribe during final status read and review suppressions stop the pending send", { skip }, async () => {
  const sender = new FakeSender(), d = dependencies(db, sender);
  d.statusLookup = async () => { await d.store.suppress(hashEmailForSuppression(EMAIL)); return new Map([[DELIVERY.orderId, LIVE]]); };
  await runLifecycleJob(d); assert.equal(sender.attempts.length, 0);
  await db.$executeRaw`TRUNCATE supplements_lifecycle_suppressions`;
  await prismaReviewDataStore(db).suppressReviewEmails({ orderId: DELIVERY.orderId, emailHash: hashEmailForSuppression(EMAIL), source: "synthetic" });
  await d.store.advanceScan(""); await runLifecycleJob(dependencies(db, sender)); assert.equal(sender.attempts.length, 0);
});

test("bounded rotating scans progress beyond the first batch; budget prevents dispatch", { skip }, async () => {
  const d = dependencies();
  for (let i = 0; i < 30; i++) await db.transactionalEmail.create({ data: { kind: "order_confirmation", dedupeKey: String(94000 + i), orderId: String(94000 + i), status: "sent", createdAt: NOW } });
  const first = await d.store.scanOrders(new Date("2026-12-01")); assert.equal(first.length, 25);
  await d.store.advanceScan(first.at(-1)!); const second = await d.store.scanOrders(new Date("2026-12-01")); assert.equal(second.length, 6);
  assert.equal(first.some(id => second.includes(id)), false);
  const sender = new FakeSender(), exhausted = dependencies(db, sender); let tick = 0; exhausted.clock = () => (tick++ === 0 ? 0 : 36_000);
  await runLifecycleJob(exhausted); assert.equal(sender.attempts.length, 0);
});
