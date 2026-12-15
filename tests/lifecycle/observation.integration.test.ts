import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { handleShopifyOrderWebhook, type WebhookDeps } from "../../lib/orders/webhooks/handler";
import { mapObservation, prismaObservationStore, type RawObservationOrder } from "../../lib/orders/webhooks/observation";
import { prismaTransactionalEmailStore } from "../../lib/orders/webhooks/store";
import { prismaLifecycleStore } from "../../lib/lifecycle/store";
import { prismaReviewDataStore } from "../../lib/reviews/store";
import { hashEmailForSuppression } from "../../lib/reviews/config";
import { runLifecycleJob } from "../../lib/lifecycle/job";
import { runReviewRequestsJob } from "../../lib/reviews/job";
import { mapDeliveries } from "../../lib/lifecycle/delivery";
import { mapAdminOrderStatus } from "../../lib/reviews/shopify-orders";
import { BRAND, SECRET, webhookHeaders, orderPaidPayload } from "../orders/fixtures";
import { FakeSender } from "../orders/memory";

const url = process.env.LIFECYCLE_TEST_DATABASE_URL;
const skip = url ? false : "LIFECYCLE_TEST_DATABASE_URL not set";
const T = "2026-12-15T03:00:00.000Z", ORDER = "6123456789012", FULFILLMENT = "92001", LINE = "93001";
const DAY = 86400000;
let db: PrismaClient, db2: PrismaClient, now: Date, raw: RawObservationOrder, sender: FakeSender;
const env = { SUPPLEMENTS_SHOPIFY_WEBHOOK_SECRET: SECRET, SUPPLEMENTS_ORDER_WEBHOOK_MODE: "observe", SUPPLEMENTS_ORDER_OBSERVE_NOT_BEFORE: T,
  REVIEW_REQUESTS_ENABLED: "true", REVIEW_REQUESTS_ENABLED_AT: T, REVIEW_TOKEN_SECRET: "synthetic-review-secret-at-least-32-characters",
  SUPPLEMENTS_LIFECYCLE_ENABLED: "true", LIFECYCLE_USAGE_ENABLED: "true", LIFECYCLE_REMINDERS_ENABLED: "true",
  LIFECYCLE_USAGE_NOT_BEFORE: T, LIFECYCLE_REMINDERS_NOT_BEFORE: T, LIFECYCLE_TOKEN_SECRET: "synthetic-lifecycle-secret-at-least-32-characters" };
function order(): RawObservationOrder {
  return { id: `gid://shopify/Order/${ORDER}`, name: "#synthetic", email: "future@example.test", createdAt: "2026-12-15T04:00:00.000Z", updatedAt: "2026-12-15T04:00:00.000Z",
    test: false, cancelledAt: null, displayFinancialStatus: "PAID", sourceName: "web", tags: [], currencyCode: "USD", taxesIncluded: false,
    currentSubtotalPriceSet: { shopMoney: { amount: "36.00" } }, currentTotalDiscountsSet: { shopMoney: { amount: "0.00" } },
    totalShippingPriceSet: { shopMoney: { amount: "0.00" } }, currentTotalTaxSet: { shopMoney: { amount: "0.00" } }, currentTotalPriceSet: { shopMoney: { amount: "36.00" } },
    customer: { id: "gid://shopify/Customer/94001", firstName: "Synthetic" },
    lineItems: { pageInfo: { hasNextPage: false }, nodes: [{ id: `gid://shopify/LineItem/${LINE}`, title: "NMN", currentQuantity: 1, requiresShipping: true,
      originalUnitPriceSet: { shopMoney: { amount: "36.00" } }, product: { id: "gid://shopify/Product/95001", handle: "nmn" } }] }, fulfillments: [] };
}
function fulfill(delivered = false) {
  raw.updatedAt = now.toISOString();
  raw.fulfillments = [{ id: `gid://shopify/Fulfillment/${FULFILLMENT}`, status: "SUCCESS", createdAt: "2026-12-16T04:00:00.000Z", updatedAt: now.toISOString(),
    deliveredAt: delivered ? now.toISOString() : null, displayStatus: delivered ? "DELIVERED" : "IN_TRANSIT",
    fulfillmentLineItems: { pageInfo: { hasNextPage: false }, nodes: [{ quantity: 1, lineItem: { id: `gid://shopify/LineItem/${LINE}` } }] } }];
}
function hookDeps(client = db, config = env): WebhookDeps {
  return { env: config, store: prismaTransactionalEmailStore(client, () => now), sender, imageLookup: null, adminOrderLookup: null, brand: BRAND, now: () => now.getTime(), log: () => {},
    observationStore: prismaObservationStore(client), observationLookup: async (id, at) => mapObservation(raw, id, at) } as WebhookDeps;
}
async function hook(topic = "orders/paid", event = randomUUID(), overrides: Record<string, string | null> = {}, client = db, config = env) {
  const payload = topic === "orders/paid" ? orderPaidPayload({ email: "future@example.test" }) : { id: FULFILLMENT, order_id: ORDER };
  const body = JSON.stringify(payload);
  return handleShopifyOrderWebhook(body, webhookHeaders(topic, body, { "x-shopify-event-id": event, "x-shopify-triggered-at": now.toISOString(), ...overrides }), hookDeps(client, config));
}
function deliveryLookup() {
  return mapDeliveries({ ...raw, fulfillments: raw.fulfillments?.map(f => ({ ...f, deliveredAt: f.deliveredAt ?? undefined,
    fulfillmentLineItems: { ...f.fulfillmentLineItems, nodes: f.fulfillmentLineItems?.nodes?.map(fl => ({ ...fl, lineItem: raw.lineItems?.nodes?.find(l => l.id === fl.lineItem?.id) })) } })) }, ORDER, now);
}
async function statuses() { return new Map([[ORDER, mapAdminOrderStatus(raw)]]); }
async function lifecycle(config = env) {
  return runLifecycleJob({ env: config, store: prismaLifecycleStore(db), ledger: prismaTransactionalEmailStore(db, () => now), reviews: prismaReviewDataStore(db),
    deliveryLookup: async () => deliveryLookup(), statusLookup: statuses, sender, now: () => now });
}
async function reviews(config = env) {
  return runReviewRequestsJob({ env: config, emailStore: prismaTransactionalEmailStore(db, () => now), reviewStore: prismaReviewDataStore(db),
    sender, imageLookup: null, orderStatusLookup: statuses, now: () => now, log: () => {} });
}
before(async () => {
  if (!url) return;
  const u = new URL(url);
  if (!/^postgresql:\/\/(?:[^/@]+@)?(?:127\.0\.0\.1|localhost):\d+\/[a-z0-9_]+_test$/.test(url) || u.search || u.hash || url === process.env.SUPPLEMENTS_DATABASE_URL || Object.keys(process.env).some(k => k.startsWith("PG"))) throw new Error("Unsafe observation fixture database");
  db = new PrismaClient({ datasources: { db: { url } } }); db2 = new PrismaClient({ datasources: { db: { url } } });
  for (const name of ["20261005000000_supplements_transactional_emails", "20261006000000_transactional_emails_send_uncertain", "20261213000000_supplements_product_reviews", "20261214000000_supplements_lifecycle"]) {
    const table = name.includes("lifecycle") ? "supplements_lifecycle_preferences" : name.includes("product_reviews") ? "supplements_product_reviews" : "supplements_transactional_emails";
    const exists = await db.$queryRaw<{ name: string | null }[]>`SELECT to_regclass(${table})::text AS name`;
    if (name.includes("send_uncertain")) { const cols = await db.$queryRaw`SELECT column_name FROM information_schema.columns WHERE table_name='supplements_transactional_emails' AND column_name='send_uncertain'`; if ((cols as unknown[]).length) continue; }
    else if (exists[0]?.name) continue;
    for (const sql of readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8").split(";").map(s => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(sql);
  }
});
beforeEach(async () => {
  if (!url) return;
  await db.$executeRaw`TRUNCATE supplements_transactional_emails, supplements_lifecycle_preferences, supplements_lifecycle_suppressions, supplements_lifecycle_scan, supplements_review_email_suppressions, supplements_product_reviews`;
  now = new Date("2026-12-15T05:00:00.000Z"); raw = order(); sender = new FakeSender();
});
after(async () => { if (db) await db.$disconnect(); if (db2) await db2.$disconnect(); });

test("future observation: paid -> fulfilled -> delivered -> usage -> 14-day review -> explicit reorder", { skip }, async () => {
  assert.equal((await hook()).status, 200);
  assert.equal(sender.attempts.length, 0, "observer must never dispatch a custom confirmation");
  assert.deepEqual(await prismaLifecycleStore(db).scanOrders(new Date(T)), [ORDER]);
  await lifecycle(); await reviews(); assert.equal(sender.attempts.length, 0, "paid is not delivered or shipped");
  now = new Date("2026-12-16T05:00:00.000Z"); fulfill(); await hook("fulfillments/create");
  const candidates = await prismaReviewDataStore(db).listCandidateOrders(new Date(T)); assert.equal(candidates.length, 1);
  await prismaLifecycleStore(db).advanceScan(""); await lifecycle(); await reviews(); assert.equal(sender.attempts.length, 0, "shipped is not delivered or review-due");
  now = new Date("2026-12-18T05:00:00.000Z"); fulfill(true); await hook("fulfillment_events/create");
  await prismaLifecycleStore(db).advanceScan(""); assert.equal((await lifecycle()).body.sentUsage, 1);
  await prismaLifecycleStore(db).advanceScan(""); await lifecycle(); assert.equal(sender.attempts.length, 1);
  const facts = await db.transactionalEmail.findMany({ where: { status: { startsWith: "observed" } } });
  assert.ok(facts.length >= 5); assert.ok(facts.every(r => !r.sentAt && !r.resendMessageId && r.attempts === 0 && !r.claimToken));
  assert.equal(await db.transactionalEmail.count({ where: { kind: { in: ["order_confirmation", "shipping_confirmation", "review_backfill"] } } }), 0);
  now = new Date("2026-12-30T04:00:00.000Z"); const review = await reviews(); assert.equal(review.status, 200); assert.equal((review.body as { sentRequests: number }).sentRequests, 1);
  const pref = await db.$queryRaw<{ id: string; version: number }[]>`SELECT id, version FROM supplements_lifecycle_preferences`;
  now = new Date("2027-01-10T10:00:00.000Z"); await lifecycle(); assert.equal(sender.sent.filter(s => s.tag === "lifecycle_reminder").length, 0);
  assert.equal(await prismaLifecycleStore(db).consent(pref[0].id, pref[0].version, { product: { handle: "nmn", lineId: LINE, quantity: 1 }, start: "2026-12-15", due: "2027-01-10" }, now), true);
  assert.equal((await lifecycle()).body.sentReminders, 1); await lifecycle(); assert.equal(sender.sent.filter(s => s.tag === "lifecycle_reminder").length, 1);
  assert.ok(sender.sent.every(s => !["order_confirmation", "shipping_confirmation"].includes(s.tag)));
});

test("future observation: invalid signature/shop, history, missing cutoff/event fail before writes", { skip }, async () => {
  assert.equal((await hook("orders/paid", randomUUID(), { "x-shopify-hmac-sha256": "bad" })).status, 401);
  assert.equal((await hook("orders/paid", randomUUID(), { "x-shopify-shop-domain": "wrong.myshopify.com" })).status, 401);
  assert.equal((await hook("orders/paid", randomUUID(), { "x-shopify-event-id": null })).status, 400);
  for (const value of ["", "2026-12-15", "2026-02-30T03:00:00.000Z", "2027-01-01T00:00:00.000Z"]) {
    assert.equal((await hook("orders/paid", randomUUID(), {}, db, { ...env, SUPPLEMENTS_ORDER_OBSERVE_NOT_BEFORE: value })).status, 503);
  }
  assert.equal((await hook("orders/paid", randomUUID(), { "x-shopify-triggered-at": "2026-12-14T03:00:00.000Z" })).body.reason, "before_activation");
  raw.createdAt = "2026-12-14T05:00:00.000Z"; assert.equal((await hook()).body.reason, "before_activation");
  assert.equal(await db.transactionalEmail.count(), 0); assert.equal(sender.attempts.length, 0);
});

test("future observation: fulfillment first, exact duplicate race, out-of-order update and cancellation", { skip }, async () => {
  now = new Date("2026-12-18T05:00:00.000Z"); fulfill(true);
  const id = randomUUID(); const both = await Promise.all([hook("fulfillments/update", id), hook("fulfillments/update", id, {}, db2)]);
  assert.ok(both.every(r => r.status === 200)); assert.equal(await db.transactionalEmail.count({ where: { kind: "shopify_observation_event" } }), 1);
  assert.deepEqual(await prismaLifecycleStore(db).scanOrders(new Date(T)), [ORDER]);
  const original = await db.transactionalEmail.findFirstOrThrow({ where: { kind: "fulfillment_observation" } });
  raw.updatedAt = "2026-12-16T05:00:00.000Z"; raw.fulfillments![0].updatedAt = raw.updatedAt; raw.fulfillments![0].displayStatus = "IN_TRANSIT"; raw.fulfillments![0].deliveredAt = null;
  await hook("fulfillments/create"); assert.deepEqual((await db.transactionalEmail.findUniqueOrThrow({ where: { id: original.id } })).snapshot, original.snapshot);
  raw.cancelledAt = now.toISOString(); await lifecycle(); await reviews(); assert.equal(sender.attempts.length, 0);
});


test("future observation: mixed skincare shipment waits 21 days and preserves actual partial quantities", { skip }, async () => {
  raw.lineItems!.nodes!.push({ ...raw.lineItems!.nodes![0], id: "gid://shopify/LineItem/93002", title: "Retinol Rx", currentQuantity: 3, product: { id: "gid://shopify/Product/95002", handle: "retinol-rx" } });
  now = new Date("2026-12-16T05:00:00.000Z"); fulfill();
  raw.fulfillments![0].fulfillmentLineItems!.nodes!.push({ quantity: 2, lineItem: { id: "gid://shopify/LineItem/93002" } });
  await hook("fulfillments/update");
  const fact = await db.transactionalEmail.findFirstOrThrow({ where: { kind: "fulfillment_observation" } });
  assert.equal((fact.snapshot as { lineItems: { quantity: number }[] }).lineItems[1].quantity, 2);
  now = new Date("2026-12-30T04:00:00.000Z"); await reviews(); assert.equal(sender.sent.length, 0);
  now = new Date("2027-01-06T03:59:59.999Z"); await reviews(); assert.equal(sender.sent.length, 0);
  now = new Date("2027-01-06T04:00:00.000Z"); await reviews(); assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].tag, "review_request");
});

test("future observation: refunded, removed, suppression and cancelled fulfillment cannot dispatch", { skip }, async () => {
  now = new Date("2026-12-18T05:00:00.000Z"); fulfill(true); await hook("fulfillments/update");
  raw.displayFinancialStatus = "REFUNDED";
  await lifecycle(); now = new Date("2026-12-30T04:00:00.000Z"); await reviews(); assert.equal(sender.sent.length, 0);
  // Clear only this fixture's terminal test attempt for independent final gates.
  await db.transactionalEmail.deleteMany({ where: { kind: "review_request" } });
  raw.displayFinancialStatus = "PAID"; raw.lineItems!.nodes![0].currentQuantity = 0;
  await reviews(); assert.equal(sender.sent.length, 0);
  await db.transactionalEmail.deleteMany({ where: { kind: "review_request" } });
  raw.lineItems!.nodes![0].currentQuantity = 1;
  await prismaReviewDataStore(db).suppressReviewEmails({ orderId: ORDER, source: "synthetic-test" });
  await prismaLifecycleStore(db).advanceScan(""); await lifecycle(); await reviews(); assert.equal(sender.sent.length, 0);
  await db.$executeRaw`TRUNCATE supplements_review_email_suppressions`;
  await db.transactionalEmail.deleteMany({ where: { kind: "review_request" } });
  raw.fulfillments![0].status = "CANCELLED"; raw.fulfillments![0].updatedAt = now.toISOString(); raw.updatedAt = now.toISOString();
  await hook("fulfillments/update"); await reviews(); assert.equal(sender.sent.length, 0);
  assert.equal((await db.transactionalEmail.findFirstOrThrow({ where: { kind: "fulfillment_observation" } })).status, "observed_inactive");
});

test("future observation: late delivery remains discoverable past the 120-day scan window; no legacy seed leaks", { skip }, async () => {
  now = new Date(new Date(T).getTime() + 130 * DAY); fulfill(true); await hook("fulfillment_events/create");
  const store = prismaLifecycleStore(db);
  assert.deepEqual(await store.scanOrders(new Date(now.getTime() - 120 * DAY), new Date(T)), [ORDER]);
  assert.equal((await lifecycle()).body.sentUsage, 1);
  await db.transactionalEmail.create({ data: { kind: "order_confirmation", dedupeKey: "11111", orderId: "11111", status: "sent", createdAt: now, snapshot: {} } });
  await db.transactionalEmail.create({ data: { kind: "review_backfill", dedupeKey: "11111", orderId: "11111", status: "skipped", createdAt: now, snapshot: {} } });
  await store.advanceScan(""); assert.deepEqual(await store.scanOrders(new Date(T), new Date(T)), [ORDER]);
  assert.ok((await prismaReviewDataStore(db).listCandidateOrders(new Date(T), new Date(T))).every(c => c.orderId === ORDER));
});

test("future observation: transaction rollback keeps exact event retryable and sender flags remain independent", { skip }, async () => {
  const body = JSON.stringify(orderPaidPayload({ email: "future@example.test" })), event = randomUUID();
  const headers = webhookHeaders("orders/paid", body, { "x-shopify-event-id": event, "x-shopify-triggered-at": now.toISOString() });
  const bad = hookDeps();
  bad.observationLookup = async () => ({ ...mapObservation(raw, ORDER, now)!, updatedAt: "invalid" });
  assert.equal((await handleShopifyOrderWebhook(body, headers, bad)).status, 503);
  assert.equal(await db.transactionalEmail.count(), 0);
  const disabledSending = { ...env, REVIEW_REQUESTS_ENABLED: "false", SUPPLEMENTS_LIFECYCLE_ENABLED: "false", LIFECYCLE_USAGE_ENABLED: "false", LIFECYCLE_REMINDERS_ENABLED: "false" };
  const good = hookDeps(db, disabledSending); good.sender = null;
  assert.equal((await handleShopifyOrderWebhook(body, headers, good)).status, 200);
  assert.equal(await db.transactionalEmail.count({ where: { kind: "shopify_observation_event" } }), 1);
  assert.equal(sender.attempts.length, 0);
  assert.equal((await lifecycle(disabledSending)).body.sentUsage, 0);
  await reviews(disabledSending); assert.equal(sender.attempts.length, 0);
});


test("future observation: changed recipient cannot reuse a delivery preference for the previous address", { skip }, async () => {
  now = new Date("2026-12-18T05:00:00.000Z"); fulfill(true); await hook("fulfillments/update");
  await prismaLifecycleStore(db).ensure(deliveryLookup()[0], hashEmailForSuppression("future@example.test"));
  now = new Date(now.getTime() + 60000); raw.email = "changed@example.test"; raw.updatedAt = now.toISOString();
  await hook("orders/paid"); await lifecycle();
  assert.equal(sender.attempts.length, 0);
});

test("future observation: incomplete pagination and wrong identity never become facts", { skip }, async () => {
  for (const change of [
    (r: RawObservationOrder) => { r.id = "gid://shopify/Order/99999"; },
    (r: RawObservationOrder) => { r.lineItems!.pageInfo!.hasNextPage = true; },
    (r: RawObservationOrder) => { r.updatedAt = "2027-01-01T00:00:00.000Z"; },
  ]) {
    raw = order(); change(raw); assert.equal((await hook()).status, 503);
    assert.equal(await db.transactionalEmail.count(), 0);
  }
  raw = order(); now = new Date("2026-12-16T05:00:00.000Z"); fulfill();
  raw.fulfillments![0].fulfillmentLineItems!.pageInfo!.hasNextPage = true;
  assert.equal((await hook("fulfillments/update")).status, 503); assert.equal(await db.transactionalEmail.count(), 0);
  assert.equal(sender.attempts.length, 0);
});

test("future observation: equal-version cancellation wins and stale success cannot resurrect it", { skip }, async () => {
  now = new Date("2026-12-16T05:00:00.000Z"); fulfill(); await hook("fulfillments/create");
  raw.fulfillments![0].status = "CANCELLED"; await hook("fulfillments/update");
  raw.fulfillments![0].status = "SUCCESS"; await hook("fulfillments/create");
  assert.equal((await db.transactionalEmail.findFirstOrThrow({ where: { kind: "fulfillment_observation" } })).status, "observed_inactive");
  now = new Date("2026-12-30T04:00:00.000Z"); await reviews(); assert.equal(sender.sent.length, 0);
});

test("future observation: bounded cursor reaches observed orders beyond the first 25", { skip }, async () => {
  const facts = mapObservation(raw, ORDER, now)!;
  for (let i = 0; i < 27; i++) {
    const id = String(70000 + i);
    await prismaObservationStore(db).record("orders/paid", randomUUID(), { ...facts, orderId: id, snapshot: { ...facts.snapshot, orderId: id } }, new Date(T), now);
  }
  const store = prismaLifecycleStore(db), first = await store.scanOrders(new Date(T), new Date(T));
  assert.equal(first.length, 25); await store.advanceScan(first.at(-1)!);
  const second = await store.scanOrders(new Date(T), new Date(T)); assert.equal(second.length, 2);
  assert.equal(new Set([...first, ...second]).size, 27); await store.advanceScan(second.at(-1)!);
  assert.deepEqual(await store.scanOrders(new Date(T), new Date(T)), []);
  await store.advanceScan(""); assert.deepEqual(await store.scanOrders(new Date(T), new Date(T)), first);
});


test("future observation: advancing only the usage cutoff excludes older observed orders despite a fresh delivery", { skip }, async () => {
  now = new Date("2026-12-18T05:00:00.000Z"); fulfill(true); await hook("fulfillments/update");
  const result = await lifecycle({ ...env, LIFECYCLE_USAGE_NOT_BEFORE: "2026-12-17T00:00:00.000Z" });
  assert.equal(result.status, 200); assert.equal(result.body.scanned, 0); assert.equal(sender.sent.length, 0);
});

// Fix round 1 (A1): an observed cancellation after the initial request must not be bypassed by the
// legacy request-snapshot fallback; legitimate reminders for active fulfillments are unchanged.
async function reminderSnapshotProductIds() {
  const row = await db.transactionalEmail.findUnique({ where: { kind_dedupeKey: { kind: "review_reminder", dedupeKey: ORDER } } });
  return (row?.snapshot as { productIds?: string[] } | null)?.productIds ?? null;
}

test("fix-r1 A1 (a): initial request, then a newer cancelled fulfillment -> zero review reminders", { skip }, async () => {
  now = new Date("2026-12-16T05:00:00.000Z"); fulfill(); assert.equal((await hook("fulfillments/create")).status, 200);
  now = new Date("2026-12-30T04:00:00.000Z"); assert.equal((await reviews()).status, 200);
  assert.deepEqual(sender.sent.map(s => s.tag), ["review_request"]);
  now = new Date("2026-12-31T05:00:00.000Z");
  raw.updatedAt = now.toISOString(); raw.fulfillments![0].status = "CANCELLED"; raw.fulfillments![0].updatedAt = now.toISOString();
  assert.equal((await hook("fulfillments/update")).status, 200);
  assert.equal((await db.transactionalEmail.findFirstOrThrow({ where: { kind: "fulfillment_observation" } })).status, "observed_inactive");
  // Order is still paid and uncancelled with quantity intact: only the fulfillment fact changed.
  now = new Date("2027-01-10T05:00:00.000Z");
  const result = await reviews(); assert.equal(result.status, 200);
  assert.equal((result.body as { eligibleReminders: number }).eligibleReminders, 0);
  assert.equal((result.body as { skippedByReason: Record<string, number> }).skippedByReason["reminder:no_eligible_products"], 1);
  const reminder = await db.transactionalEmail.findUniqueOrThrow({ where: { kind_dedupeKey: { kind: "review_reminder", dedupeKey: ORDER } } });
  assert.equal(reminder.status, "skipped"); assert.equal(reminder.lastError, "no_eligible_products");
  now = new Date("2027-01-20T05:00:00.000Z"); await reviews();
  assert.deepEqual(sender.sent.map(s => s.tag), ["review_request"]);
  assert.equal(sender.attempts.filter(a => a.tag === "review_reminder").length, 0);
});

test("fix-r1 A1 (b): unchanged active observed fulfillment -> exactly one legitimate reminder", { skip }, async () => {
  now = new Date("2026-12-16T05:00:00.000Z"); fulfill(); assert.equal((await hook("fulfillments/create")).status, 200);
  now = new Date("2026-12-30T04:00:00.000Z"); await reviews();
  now = new Date("2027-01-06T03:59:59.999Z"); await reviews(); assert.deepEqual(sender.sent.map(s => s.tag), ["review_request"]);
  now = new Date("2027-01-10T05:00:00.000Z");
  assert.equal(((await reviews()).body as { sentReminders: number }).sentReminders, 1);
  now = new Date("2027-01-20T05:00:00.000Z"); await reviews();
  assert.deepEqual(sender.sent.map(s => s.tag), ["review_request", "review_reminder"]);
  assert.deepEqual(await reminderSnapshotProductIds(), ["nmn"]);
});

test("fix-r1 A1 (c): mixed shipments, one cancelled -> reminder only for the product still on an active fulfillment", { skip }, async () => {
  raw.lineItems!.nodes!.push({ ...raw.lineItems!.nodes![0], id: "gid://shopify/LineItem/93002", title: "Creatine Monohydrate",
    product: { id: "gid://shopify/Product/95002", handle: "creatine-monohydrate" } });
  now = new Date("2026-12-16T05:00:00.000Z"); fulfill();
  raw.fulfillments!.push({ ...raw.fulfillments![0], id: "gid://shopify/Fulfillment/92002",
    fulfillmentLineItems: { pageInfo: { hasNextPage: false }, nodes: [{ quantity: 1, lineItem: { id: "gid://shopify/LineItem/93002" } }] } });
  assert.equal((await hook("fulfillments/create")).status, 200);
  assert.equal(await db.transactionalEmail.count({ where: { kind: "fulfillment_observation", status: "observed" } }), 2);
  now = new Date("2026-12-30T04:00:00.000Z"); await reviews();
  const request = await db.transactionalEmail.findUniqueOrThrow({ where: { kind_dedupeKey: { kind: "review_request", dedupeKey: ORDER } } });
  assert.deepEqual([...(request.snapshot as { productIds: string[] }).productIds].sort(), ["creatine-monohydrate", "nmn"]);
  now = new Date("2026-12-31T05:00:00.000Z");
  raw.updatedAt = now.toISOString(); raw.fulfillments![1].status = "CANCELLED"; raw.fulfillments![1].updatedAt = now.toISOString();
  assert.equal((await hook("fulfillments/update")).status, 200);
  assert.equal(await db.transactionalEmail.count({ where: { kind: "fulfillment_observation", status: "observed_inactive" } }), 1);
  now = new Date("2027-01-10T05:00:00.000Z");
  assert.equal(((await reviews()).body as { sentReminders: number }).sentReminders, 1);
  assert.deepEqual(sender.sent.map(s => s.tag), ["review_request", "review_reminder"]);
  assert.deepEqual(await reminderSnapshotProductIds(), ["nmn"]);
});
