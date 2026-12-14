import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { prismaLifecycleStore } from "../../lib/lifecycle/store";
import { prismaTransactionalEmailStore } from "../../lib/orders/webhooks/store";
import { prismaReviewDataStore } from "../../lib/reviews/store";
import { runLifecycleJob, type LifecycleJobDeps } from "../../lib/lifecycle/job";
import { hashEmailForSuppression } from "../../lib/reviews/config";
import { lifecycleConfig } from "../../lib/lifecycle/config";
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

// Adapted from both reviewers' real-Postgres RED schedules. Proxies only pause
// between statements; all reads, writes and predicates execute in independent pools.
for (const kind of ["lifecycle_usage", "lifecycle_reminder"] as const) {
  test(`fix R1 ${kind}: uncertainty arriving after terminalization never reclaims`, { skip, timeout: 10_000 }, async () => {
    const a = prismaTransactionalEmailStore(db, () => current);
    const input = { kind, dedupeKey: `interleaving-${kind}`, orderId: DELIVERY.orderId, staleAfterMs: 300_000 };
    const first = await a.claim(input); assert.ok(first.claimed);
    let release!: () => void, reached!: () => void;
    const paused = new Promise<void>(resolve => { reached = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    let scheduled = false;
    const table = new Proxy(db2.transactionalEmail, { get(target, property) {
      if (property === "updateMany") return async (args: Parameters<typeof target.updateMany>[0]) => {
        const value = await target.updateMany(args);
        if (!scheduled && args?.data.lastError === "lifecycle_send_uncertain") {
          scheduled = true; assert.equal(value.count, 0); reached(); await resume;
        }
        return value;
      };
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const b = prismaTransactionalEmailStore(new Proxy(db2, { get(target, property) {
      return property === "transactionalEmail" ? table : Reflect.get(target, property);
    } }), () => current);
    const pending = b.claim(input);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([paused, pending.then(() => { throw new Error("schedule boundary not reached"); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("schedule timeout")), 5000); })]);
      await a.markFailed(kind, input.dedupeKey, first.token, "provider_uncertain", true);
      const before = await db.transactionalEmail.findUniqueOrThrow({ where: { kind_dedupeKey: { kind, dedupeKey: input.dedupeKey } } });
      assert.equal(before.status, "failed"); assert.equal(before.sendUncertain, true);
    } finally { clearTimeout(timer); release(); }
    const second = await pending;
    const row = await db.transactionalEmail.findUniqueOrThrow({ where: { kind_dedupeKey: { kind, dedupeKey: input.dedupeKey } } });
    assert.equal(second.claimed, false); assert.equal(row.sendUncertain, true); assert.equal(row.attempts, 1);
    assert.equal((await b.claim(input)).claimed, false);
    assert.equal((await db.transactionalEmail.findUniqueOrThrow({ where: { kind_dedupeKey: { kind, dedupeKey: input.dedupeKey } } })).status, "sent_unconfirmed");
  });
}

test("fix R1 lifecycle stale refusal and certain retries preserve order/review uncertainty semantics", { skip }, async () => {
  for (const kind of ["lifecycle_usage", "lifecycle_reminder", "order_confirmation", "shipping_confirmation", "review_request", "review_reminder", "review_backfill"] as const) {
    const lifecycle = kind.startsWith("lifecycle_");
    for (const mode of ["certain", "uncertain", "stale", "expired"] as const) {
      current = new Date(NOW);
      const store = prismaTransactionalEmailStore(db, () => current);
      const input = { kind, dedupeKey: `${kind}-${mode}`, orderId: DELIVERY.orderId, staleAfterMs: 300_000 };
      const first = await store.claim(input); assert.ok(first.claimed);
      if (mode !== "stale") await store.markFailed(kind, input.dedupeKey, first.token, "synthetic", mode !== "certain");
      current = new Date(NOW.getTime() + (mode === "expired" ? 24 * 3600_000 : 6 * 60_000));
      const second = await store.claim(input);
      assert.equal(second.claimed, mode === "certain" || (!lifecycle && mode !== "expired"), `${kind}/${mode}`);
      if (second.claimed) assert.equal(second.sendUncertain, mode !== "certain");
      else assert.equal(second.status, "sent_unconfirmed");
    }
  }
});

async function reminderSetup(sender = new FakeSender()) {
  const d = dependencies(db, sender); d.env.LIFECYCLE_USAGE_ENABLED = "false";
  const pref = await d.store.ensure(DELIVERY, hashEmailForSuppression(EMAIL));
  assert.equal(await d.store.consent(pref.id, 0, { product: DELIVERY.products[0], start: "2026-12-10", due: "2027-02-08" }, NOW), true);
  current = new Date("2027-02-08T12:00:00.000Z");
  return { d, sender, pref };
}

test("fix R1 reminder SQL and job reject missing invalid or future activation", { skip }, async () => {
  const { d, sender } = await reminderSetup();
  for (const cutoff of [undefined, "invalid", "2027-02-08", "2027-02-30T00:00:00Z", "2027-02-08T00:00:00-05:00", "2027-02-09T00:00:00Z"]) {
    d.env.LIFECYCLE_REMINDERS_NOT_BEFORE = cutoff;
    assert.deepEqual(await d.store.due(current, lifecycleConfig(d.env).remindersNotBefore), []);
    assert.equal((await runLifecycleJob(d)).status, 503);
  }
  assert.equal(sender.attempts.length, 0);
  assert.equal(await db.transactionalEmail.count({ where: { kind: "lifecycle_reminder" } }), 0);
});

for (const scenario of ["initial activation", "pause/re-enable"] as const) {
 test(`fix R1 ${scenario} cannot release historical requested dates`, { skip }, async () => {
  const { d, sender, pref } = await reminderSetup();
  current = new Date("2027-02-07T12:00:00Z");
  if (scenario === "pause/re-enable") {
    assert.equal((await runLifecycleJob(d)).status, 200);
    assert.equal(sender.attempts.length, 0);
  }
  d.env.LIFECYCLE_REMINDERS_ENABLED = "false";
  current = new Date("2027-02-08T12:00:00Z");
  await runLifecycleJob(d);
  current = new Date("2027-02-09T12:00:00Z");
  await runLifecycleJob(d);
  d.env.LIFECYCLE_REMINDERS_ENABLED = "true";
  for (const activation of ["2027-02-09T00:00:00Z", "2026-12-01T00:00:00Z"]) {
    d.env.LIFECYCLE_REMINDERS_NOT_BEFORE = activation;
    assert.deepEqual(await d.store.due(current, new Date(activation)), []);
    assert.equal((await runLifecycleJob(d)).status, 200);
  }
  current = new Date("2027-04-08T12:00:00Z");
  d.env.LIFECYCLE_REMINDERS_NOT_BEFORE = "2027-04-08T12:00:00Z";
  assert.equal((await runLifecycleJob(d)).status, 200);
  assert.equal(sender.attempts.length, 0);
  const saved = await d.store.get(pref.id);
  assert.equal(saved!.selection!.due, "2027-02-08"); assert.equal(saved!.due_at!.toISOString(), "2027-02-08T00:00:00.000Z");
 });
}

test("fix R1 current UTC day positive control and exact activation boundary", { skip }, async () => {
  const { d, sender, pref } = await reminderSetup();
  d.env.LIFECYCLE_REMINDERS_NOT_BEFORE = "2027-02-08T00:00:00.001Z";
  assert.deepEqual(await d.store.due(current, new Date(d.env.LIFECYCLE_REMINDERS_NOT_BEFORE)), []);
  await runLifecycleJob(d); assert.equal(sender.attempts.length, 0);
  d.env.LIFECYCLE_REMINDERS_NOT_BEFORE = "2027-02-08T00:00:00Z";
  assert.deepEqual((await d.store.due(current, new Date(d.env.LIFECYCLE_REMINDERS_NOT_BEFORE))).map(p => p.id), [pref.id]);
  current = new Date("2027-02-08T23:59:59.999Z");
  assert.equal((await runLifecycleJob(d)).status, 200); assert.equal(sender.sent.length, 1);
});

for (const change of ["midnight", "restart", "missing", "disabled"] as const) {
  test(`fix R1 final reminder gate refuses ${change} after SQL selection`, { skip }, async () => {
    const { d, sender, pref } = await reminderSetup();
    let changed = false;
    // The second suppression read is the final awaited operation before dispatch.
    let reads = 0;
    d.reviews.isSuppressed = async () => {
      if (++reads === 2) {
        changed = true;
        if (change === "midnight") current = new Date("2027-02-09T00:00:00Z");
        if (change === "restart") d.env.LIFECYCLE_REMINDERS_NOT_BEFORE = "2027-02-08T12:00:00Z";
        if (change === "missing") delete d.env.LIFECYCLE_REMINDERS_NOT_BEFORE;
        if (change === "disabled") d.env.LIFECYCLE_REMINDERS_ENABLED = "false";
      }
      return false;
    };
    assert.equal((await runLifecycleJob(d)).status, 200); assert.equal(changed, true); assert.equal(sender.attempts.length, 0);
    const row = await db.transactionalEmail.findUniqueOrThrow({ where: { kind_dedupeKey: { kind: "lifecycle_reminder", dedupeKey: pref.id } } });
    assert.equal(row.status, "skipped"); assert.equal(row.lastError, "lifecycle_final_gate");
  });
}

for (const channel of ["usage", "reminder"] as const) {
  test(`fix R1 dispatch refuses an uncertain ${channel} claim defensively`, { skip }, async () => {
    const { d, sender } = await reminderSetup();
    if (channel === "usage") { current = new Date(NOW); d.env.LIFECYCLE_USAGE_ENABLED = "true"; d.env.LIFECYCLE_REMINDERS_ENABLED = "false"; }
    const claim = d.ledger.claim.bind(d.ledger);
    d.ledger.claim = async input => { const result = await claim(input); return result.claimed ? { ...result, sendUncertain: true } : result; };
    assert.equal((await runLifecycleJob(d)).status, 200); assert.equal(sender.attempts.length, 0);
    const row = await db.transactionalEmail.findFirstOrThrow({ where: { kind: `lifecycle_${channel}` } });
    assert.equal(row.status, "failed"); assert.equal(row.sendUncertain, true); assert.equal(row.lastError, "lifecycle_send_uncertain");
  });
}
