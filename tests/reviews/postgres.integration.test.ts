/**
 * Real Postgres integration proof for IQON Daily review requests and submissions:
 *  1. Concurrent job runs across independent connection pools send exactly once.
 *  2. Uncertain sends (timeout / lost markSent) retry within 23h with the identical
 *     Resend idempotency key AND identical rendered HTML/text body, then expire to
 *     terminal `sent_unconfirmed`.
 *  3. Public review submission endpoint is idempotent under concurrency, supports
 *     token-bound edits with moderation re-evaluation, and locks human-rejected rows.
 *  4. One-click unsubscribe suppresses both pending reminders and future orders.
 *
 * Follows `tests/orders/store.integration.test.ts`: runs only when
 * `ORDER_EMAILS_TEST_DATABASE_URL` points at a throwaway local Postgres.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { handleShopifyOrderWebhook } from "../../lib/orders/webhooks/handler";
import { prismaTransactionalEmailStore } from "../../lib/orders/webhooks/store";
import { runReviewBackfill } from "../../lib/reviews/backfill";
import { DAY_MS } from "../../lib/reviews/config";
import { runReviewRequestsJob } from "../../lib/reviews/job";
import { queryPublishedReviewsFromStore } from "../../lib/reviews/public";
import type { AdminHistoricalOrder, OrderStatusLookup } from "../../lib/reviews/shopify-orders";
import { prismaReviewDataStore } from "../../lib/reviews/store";
import { handleReviewSubmit } from "../../lib/reviews/submit";
import { signReviewToken, signUnsubscribeToken } from "../../lib/reviews/token";
import { handleUnsubscribePost } from "../../lib/reviews/unsubscribe";
import { BRAND, SECRET, fulfillmentPayload, orderPaidPayload, webhookHeaders } from "../orders/fixtures";
import { FakeSender } from "../orders/memory";

function unsafeTestDatabase(testUrl: string, env: Record<string, string | undefined> = process.env): string | null {
  if (env.ORDER_EMAILS_TEST_ALLOW_REMOTE === "1") return null;
  if (env.SUPPLEMENTS_DATABASE_URL?.trim() && env.SUPPLEMENTS_DATABASE_URL.trim() === testUrl.trim()) {
    return "equals SUPPLEMENTS_DATABASE_URL";
  }
  let host: string;
  try {
    host = new URL(testUrl).hostname;
  } catch {
    return "unparseable URL";
  }
  return ["localhost", "127.0.0.1", "[::1]", ""].includes(host) ? null : `host ${host} is not local`;
}

const url = process.env.ORDER_EMAILS_TEST_DATABASE_URL;
const skip = url ? false : "ORDER_EMAILS_TEST_DATABASE_URL not set";
const REVIEW_SECRET = "postgres-integration-test-review-token-secret-2026";

const MIGRATIONS = [
  "20261005000000_supplements_transactional_emails",
  "20261006000000_transactional_emails_send_uncertain",
  "20261213000000_supplements_product_reviews",
].map((name) => new URL(`../../prisma/migrations/${name}/migration.sql`, import.meta.url));

let clients: PrismaClient[] = [];

/** Shopify Admin stub: every order is paid, not cancelled, not refunded (live sends require it). */
const paidLookup: OrderStatusLookup = async (orderIds) =>
  new Map(
    orderIds.map((orderId) => [
      orderId,
      { orderId, orderName: null, test: false, cancelled: false, financialStatus: "paid" as const, isRenewal: false, lineItems: [] },
    ]),
  );

before(async () => {
  if (!url) return;
  const unsafe = unsafeTestDatabase(url);
  if (unsafe) {
    throw new Error(
      `Refusing to drop tables on ORDER_EMAILS_TEST_DATABASE_URL (${unsafe}). Set ORDER_EMAILS_TEST_ALLOW_REMOTE=1 to override.`,
    );
  }
  clients = Array.from({ length: 4 }, () => new PrismaClient({ datasourceUrl: url }));
  const admin = clients[0]!;
  await admin.$executeRawUnsafe('DROP TABLE IF EXISTS "supplements_review_rate_limits"');
  await admin.$executeRawUnsafe('DROP TABLE IF EXISTS "supplements_review_email_suppressions"');
  await admin.$executeRawUnsafe('DROP TABLE IF EXISTS "supplements_product_reviews"');
  await admin.$executeRawUnsafe('DROP TABLE IF EXISTS "supplements_transactional_emails"');
  for (const migration of MIGRATIONS) {
    const statements = readFileSync(migration, "utf8")
      .replace(/--.*$/gm, "")
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const statement of statements) {
      await admin.$executeRawUnsafe(statement);
    }
  }
  // Review sending was first enabled before every fixture order shipped (not pre-enable backlog).
  await admin.transactionalEmail.create({
    data: {
      kind: "review_requests_enabled",
      dedupeKey: "first_enabled",
      status: "skipped",
      lastError: "review_sending_enabled_marker",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
  });
});

after(async () => {
  await Promise.all(clients.map((c) => c.$disconnect()));
});

async function ingestPaidAndShippedOrder(
  client: PrismaClient,
  opts: { orderId: number; fulfillmentId: number; email: string; shippedAt: Date },
) {
  const orderStore = prismaTransactionalEmailStore(client, () => opts.shippedAt);
  const webhookSender = new FakeSender();
  const paidBody = JSON.stringify(
    orderPaidPayload({
      id: opts.orderId,
      admin_graphql_api_id: `gid://shopify/Order/${opts.orderId}`,
      name: `#${opts.orderId}`,
      email: opts.email,
      contact_email: opts.email,
      customer: { id: 1, first_name: "Ava", last_name: "Morgan", email: opts.email },
    }),
  );
  await handleShopifyOrderWebhook(paidBody, webhookHeaders("orders/paid", paidBody), {
    env: { SUPPLEMENTS_SHOPIFY_WEBHOOK_SECRET: SECRET },
    store: orderStore,
    sender: webhookSender,
    imageLookup: null,
    adminOrderLookup: null,
    brand: BRAND,
    log: () => {},
  });

  const shipBody = JSON.stringify(
    fulfillmentPayload({
      id: opts.fulfillmentId,
      admin_graphql_api_id: `gid://shopify/Fulfillment/${opts.fulfillmentId}`,
      order_id: opts.orderId,
      email: opts.email,
    }),
  );
  await handleShopifyOrderWebhook(shipBody, webhookHeaders("fulfillments/create", shipBody), {
    env: { SUPPLEMENTS_SHOPIFY_WEBHOOK_SECRET: SECRET },
    store: orderStore,
    sender: webhookSender,
    imageLookup: null,
    adminOrderLookup: null,
    brand: BRAND,
    log: () => {},
  });
}

test("Postgres concurrency: 8 parallel job invocations send review_request exactly once", { skip }, async () => {
  const tShip = new Date("2026-11-01T12:00:00Z");
  await ingestPaidAndShippedOrder(clients[0]!, {
    orderId: 910001,
    fulfillmentId: 920001,
    email: "concurrent@example.com",
    shippedAt: tShip,
  });

  const tDue = new Date(tShip.getTime() + 14 * DAY_MS);
  const sharedSender = new FakeSender([], 35);

  const runs = await Promise.all(
    Array.from({ length: 8 }, (_, i) => {
      const c = clients[i % clients.length]!;
      return runReviewRequestsJob({
        env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
        emailStore: prismaTransactionalEmailStore(c, () => tDue),
        reviewStore: prismaReviewDataStore(c, () => tDue),
        sender: sharedSender,
        imageLookup: null,
        orderStatusLookup: paidLookup,
        now: () => tDue,
        log: () => {},
      });
    }),
  );

  assert.equal(sharedSender.sent.length, 1);
  assert.equal(sharedSender.sent[0]!.idempotencyKey, "review-request/910001");
  const totalReported = runs.reduce(
    (sum, r) => sum + ((r.body as { sentRequests?: number }).sentRequests ?? 0),
    0,
  );
  assert.equal(totalReported, 1);
});

test("Postgres uncertain send: timeout retries with identical idempotency key and identical HTML body", { skip }, async () => {
  const tShip = new Date("2026-11-02T12:00:00Z");
  await ingestPaidAndShippedOrder(clients[0]!, {
    orderId: 910002,
    fulfillmentId: 920002,
    email: "uncertain@example.com",
    shippedAt: tShip,
  });

  let now = new Date(tShip.getTime() + 14 * DAY_MS);
  const flakySender = new FakeSender([
    { ok: false, retryable: true, uncertain: true, error: "resend_timeout" },
  ]);

  // Attempt 1 times out -> row marked failed + send_uncertain = true
  const first = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[0]!, () => now),
    reviewStore: prismaReviewDataStore(clients[0]!, () => now),
    sender: flakySender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal((first.body as { failedSends: number }).failedSends, 1);
  assert.equal(flakySender.attempts.length, 1);

  // Attempt 2 runs 2 hours later (different timestamp!) -> MUST reuse same key AND exact stored HTML
  now = new Date(now.getTime() + 2 * 3600_000);
  const second = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[1]!, () => now),
    reviewStore: prismaReviewDataStore(clients[1]!, () => now),
    sender: flakySender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal((second.body as { sentRequests: number }).sentRequests, 1);
  assert.equal(flakySender.attempts.length, 2);
  assert.equal(flakySender.attempts[0]!.idempotencyKey, "review-request/910002");
  assert.equal(flakySender.attempts[1]!.idempotencyKey, "review-request/910002");
  assert.equal(flakySender.attempts[1]!.html, flakySender.attempts[0]!.html);
  assert.equal(flakySender.attempts[1]!.text, flakySender.attempts[0]!.text);
});

test("Postgres submission endpoint: concurrent duplicate POSTs are idempotent, edits re-moderate, and reminder is suppressed", { skip }, async () => {
  const tShip = new Date("2026-11-03T12:00:00Z");
  await ingestPaidAndShippedOrder(clients[0]!, {
    orderId: 910003,
    fulfillmentId: 920003,
    email: "reviewer@example.com",
    shippedAt: tShip,
  });

  let now = new Date(tShip.getTime() + 14 * DAY_MS);
  const sender = new FakeSender();
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[0]!, () => now),
    reviewStore: prismaReviewDataStore(clients[0]!, () => now),
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);

  const token = signReviewToken(
    { orderId: "910003", productIds: ["creatine-monohydrate", "nmn"], issuedAtMs: now.getTime() },
    REVIEW_SECRET,
  );

  // 10 concurrent identical review submissions across 4 Prisma pools -> 1 row, zero 500s
  const payload = JSON.stringify({
    token,
    productId: "creatine-monohydrate",
    rating: 5,
    title: "Mixes cleanly",
    body: "Unflavored powder dissolves right away in cold water every morning.",
    displayName: "Ava M.",
  });

  const responses = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      handleReviewSubmit(
        new Request("https://www.iqondaily.com/api/reviews/submit", {
          method: "POST",
          headers: {
            origin: "https://www.iqondaily.com",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: payload,
        }),
        {
          env: { REVIEW_TOKEN_SECRET: REVIEW_SECRET },
          reviewStore: prismaReviewDataStore(clients[i % clients.length]!, () => now),
          now: () => now.getTime(),
          clientIp: `198.51.100.${i + 1}`,
        },
      ),
    ),
  );

  assert.ok(responses.every((r) => r.status === 201 || r.status === 200));
  const stored = await clients[0]!.productReview.findMany({ where: { orderId: "910003" } });
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.status, "published");

  const publicReviews = await queryPublishedReviewsFromStore(prismaReviewDataStore(clients[0]!), {
    productId: "creatine-monohydrate",
  });
  assert.equal(publicReviews.length, 1);
  assert.equal(publicReviews[0]!.author, "Ava M.");

  // 7 days later: reminder MUST be suppressed for order 910003 because it has a submitted review
  now = new Date(now.getTime() + 7 * DAY_MS);
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[0]!, () => now),
    reviewStore: prismaReviewDataStore(clients[0]!, () => now),
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal(
    sender.sent.filter((m) => m.to === "reviewer@example.com").length,
    1,
    "reviewer@example.com received only the initial request, never a reminder",
  );
  const reminderRow = await clients[0]!.transactionalEmail.findUniqueOrThrow({
    where: { kind_dedupeKey: { kind: "review_reminder", dedupeKey: "910003" } },
  });
  assert.equal(reminderRow.status, "skipped");
  assert.equal(reminderRow.lastError, "already_reviewed");

  // Editing within token lifetime re-runs moderation; human rejection locks further edits with 409
  const flaggedEdit = await handleReviewSubmit(
    new Request("https://www.iqondaily.com/api/reviews/submit", {
      method: "POST",
      headers: {
        origin: "https://www.iqondaily.com",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        token,
        productId: "creatine-monohydrate",
        rating: 5,
        title: "Miracle",
        body: "This powder cured my arthritis in two weeks.",
        displayName: "Ava M.",
      }),
    }),
    {
      env: { REVIEW_TOKEN_SECRET: REVIEW_SECRET },
      reviewStore: prismaReviewDataStore(clients[0]!, () => now),
      now: () => now.getTime(),
      clientIp: "198.51.100.99",
    },
  );
  assert.equal(flaggedEdit.status, 200);
  const afterEdit = await clients[0]!.productReview.findUniqueOrThrow({
    where: { orderId_productId: { orderId: "910003", productId: "creatine-monohydrate" } },
  });
  assert.equal(afterEdit.status, "pending");

  // Moderator rejects for objective disease claim -> subsequent edit attempt returns 409
  await prismaReviewDataStore(clients[0]!, () => now).rejectReview(afterEdit.id, "disease_or_medical_claim");
  const lockedEdit = await handleReviewSubmit(
    new Request("https://www.iqondaily.com/api/reviews/submit", {
      method: "POST",
      headers: {
        origin: "https://www.iqondaily.com",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: payload,
    }),
    {
      env: { REVIEW_TOKEN_SECRET: REVIEW_SECRET },
      reviewStore: prismaReviewDataStore(clients[0]!, () => now),
      now: () => now.getTime(),
      clientIp: "198.51.100.99",
    },
  );
  assert.equal(lockedEdit.status, 409);
});

test("Postgres unsubscribe: suppresses pending reminder AND future orders for the same customer email", { skip }, async () => {
  const tShip = new Date("2026-11-04T12:00:00Z");
  await ingestPaidAndShippedOrder(clients[0]!, {
    orderId: 910004,
    fulfillmentId: 920004,
    email: "unsub.customer@example.com",
    shippedAt: tShip,
  });

  let now = new Date(tShip.getTime() + 14 * DAY_MS);
  const sender = new FakeSender();
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[0]!, () => now),
    reviewStore: prismaReviewDataStore(clients[0]!, () => now),
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);

  // Customer clicks RFC 8058 one-click unsubscribe
  const unsubToken = signUnsubscribeToken({ orderId: "910004", issuedAtMs: now.getTime() }, REVIEW_SECRET);
  const unsubRes = await handleUnsubscribePost(
    new Request(`https://www.iqondaily.com/api/reviews/unsubscribe?token=${encodeURIComponent(unsubToken)}`, {
      method: "POST",
    }),
    {
      env: { REVIEW_TOKEN_SECRET: REVIEW_SECRET },
      reviewStore: prismaReviewDataStore(clients[0]!, () => now),
      now: () => now.getTime(),
    },
  );
  assert.equal(unsubRes.status, 200);

  // 7 days later: reminder on order 910004 is suppressed
  now = new Date(now.getTime() + 7 * DAY_MS);
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[0]!, () => now),
    reviewStore: prismaReviewDataStore(clients[0]!, () => now),
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);

  // Customer places a brand-new order 910005 -> 14 days after shipment, review_request is ALSO suppressed!
  const secondShip = now;
  await ingestPaidAndShippedOrder(clients[0]!, {
    orderId: 910005,
    fulfillmentId: 920005,
    email: "UNSUB.CUSTOMER@example.com",
    shippedAt: secondShip,
  });
  now = new Date(secondShip.getTime() + 14 * DAY_MS);
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(clients[0]!, () => now),
    reviewStore: prismaReviewDataStore(clients[0]!, () => now),
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);
});

test("Postgres B-B1: candidate scan returns distinct due orders oldest first and is never crowded out by completed orders", { skip }, async () => {
  const db = clients[0]!;
  const now = new Date("2026-12-10T14:00:00Z");
  const base = new Date("2026-10-01T00:00:00Z").getTime();
  // 600 completed orders (shipment + sent request + sent reminder = 1800 trigger-window rows),
  // inserted first so they sit first in heap order, as a real ledger would after months of sends.
  const rows: Parameters<typeof db.transactionalEmail.createMany>[0]["data"] = [];
  for (let i = 0; i < 600; i += 1) {
    const orderId = String(930000 + i);
    const at = new Date(base + i * 60_000);
    rows.push(
      { kind: "shipping_confirmation", dedupeKey: `ful_${orderId}`, orderId, status: "sent", createdAt: at, sentAt: at },
      { kind: "review_request", dedupeKey: orderId, orderId, status: "sent", createdAt: at, sentAt: at },
      { kind: "review_reminder", dedupeKey: orderId, orderId, status: "sent", createdAt: at, sentAt: at },
    );
  }
  // Skipped request (e.g. cancelled): also complete.
  rows.push(
    { kind: "shipping_confirmation", dedupeKey: "ful_939998", orderId: "939998", status: "sent", createdAt: new Date(base), sentAt: new Date(base) },
    { kind: "review_request", dedupeKey: "939998", orderId: "939998", status: "skipped", lastError: "cancelled", createdAt: new Date(base) },
  );
  await db.transactionalEmail.createMany({ data: rows });

  // Two newly due orders with two shipments each (distinctness), the later one inserted first.
  await ingestPaidAndShippedOrder(db, { orderId: 939002, fulfillmentId: 949002, email: "due.b@example.com", shippedAt: new Date("2026-11-20T12:00:00Z") });
  await ingestPaidAndShippedOrder(db, { orderId: 939001, fulfillmentId: 949001, email: "due.a@example.com", shippedAt: new Date("2026-11-19T12:00:00Z") });
  await ingestPaidAndShippedOrder(db, { orderId: 939001, fulfillmentId: 949011, email: "due.a@example.com", shippedAt: new Date("2026-11-21T12:00:00Z") });

  const store = prismaReviewDataStore(db, () => now);
  const candidates = await store.listCandidateOrders(new Date(now.getTime() - 90 * DAY_MS));
  const ids = candidates.map((c) => c.orderId);
  assert.equal(new Set(ids).size, ids.length, "order ids are distinct");
  assert.ok(ids.includes("939001") && ids.includes("939002"), "newly due orders are scanned");
  assert.ok(ids.indexOf("939001") < ids.indexOf("939002"), "oldest first");
  assert.ok(!ids.some((id) => Number(id) >= 930000 && Number(id) < 930600), "completed orders excluded");
  assert.ok(!ids.includes("939998"), "skipped request excluded");
  assert.equal(candidates.find((c) => c.orderId === "939001")!.shipments.length, 2);

  const sender = new FakeSender();
  const run = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
    emailStore: prismaTransactionalEmailStore(db, () => now),
    reviewStore: store,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup,
    now: () => now,
    log: () => {},
  });
  assert.equal(run.status, 200);
  const sentKeys = sender.sent.map((m) => m.idempotencyKey);
  assert.ok(sentKeys.includes("review-request/939001") && sentKeys.includes("review-request/939002"), JSON.stringify(sentKeys));
});

test("Postgres NEW-B1: backfill seeds webhook-shipped pre-enable orders, replaces shipped_before_enable placeholders, and the live run sends them", { skip }, async () => {
  const db = clients[0]!;
  const T = new Date("2026-12-14T14:00:00Z");
  const marker = { kind_dedupeKey: { kind: "review_requests_enabled", dedupeKey: "first_enabled" } };
  const originalMarker = await db.transactionalEmail.findUniqueOrThrow({ where: marker, select: { createdAt: true } });
  // First live run happened at T, so everything shipped at T-20d is pre-enable backlog.
  await db.transactionalEmail.update({ where: marker, data: { createdAt: T } });
  try {
    const shippedOld = new Date(T.getTime() - 20 * DAY_MS);
    const shippedNew = new Date(T.getTime() - 1 * DAY_MS);
    const ids = { plain: 940001, placeholder: 940002, cancelled: 940003, postCutoff: 940004, nullError: 940005, split: 940006, race: 940007 };
    for (const [i, id] of Object.values(ids).entries()) {
      await ingestPaidAndShippedOrder(db, {
        orderId: id,
        fulfillmentId: 950001 + i,
        email: `backlog.${id}@example.com`,
        shippedAt: id === ids.postCutoff ? shippedNew : shippedOld,
      });
    }
    // Split order: second part ships after the cutoff (T-48h); the job still uses the first part.
    await ingestPaidAndShippedOrder(db, { orderId: ids.split, fulfillmentId: 950101, email: `backlog.${ids.split}@example.com`, shippedAt: shippedNew });
    // Race order: a seed exists, but a cron run working from a stale list wrote the placeholder.
    await db.transactionalEmail.create({
      data: {
        kind: "review_backfill",
        dedupeKey: String(ids.race),
        orderId: String(ids.race),
        status: "skipped",
        attempts: 1,
        lastError: "backfill_seed",
        createdAt: T,
        snapshot: {
          orderId: String(ids.race), orderName: `#${ids.race}`, email: `backlog.${ids.race}@example.com`, customerId: null,
          firstName: "Ava", fullName: "Ava Morgan", test: false, isRenewal: false, firstShippedAt: shippedOld.toISOString(), lineItems: [],
        },
      },
    });
    const skipRow = (orderId: number, lastError: string | null) => ({
      kind: "review_request",
      dedupeKey: String(orderId),
      orderId: String(orderId),
      status: "skipped",
      attempts: 1,
      lastError,
      createdAt: T,
    });
    await db.transactionalEmail.createMany({
      data: [
        skipRow(ids.placeholder, "shipped_before_enable"),
        skipRow(ids.cancelled, "cancelled"),
        skipRow(ids.nullError, null),
        skipRow(ids.race, "shipped_before_enable"),
      ],
    });

    const historical: AdminHistoricalOrder[] = Object.values(ids).map((id) => ({
      orderId: String(id),
      orderName: `#${id}`,
      email: `backlog.${id}@example.com`,
      customerId: null,
      firstName: "Ava",
      fullName: "Ava Morgan",
      test: false,
      cancelled: false,
      financialStatus: "paid",
      isRenewal: false,
      firstShippedAt: id === ids.postCutoff ? shippedNew : shippedOld,
      shippedLineItems: [
        {
          id: `${id}01`,
          productId: null,
          variantId: null,
          title: "Creatine Monohydrate",
          variantTitle: null,
          quantity: 1,
          unitPrice: "39.00",
          lineTotal: "39.00",
          sellingPlanName: null,
          requiresShipping: true,
          imageUrl: null,
        },
      ],
    }));

    const now = new Date(T.getTime() + DAY_MS);
    const report = await runReviewBackfill({
      dryRun: false,
      now,
      reviewStore: prismaReviewDataStore(db, () => now),
      fetchHistoricalOrders: async () => historical,
    });
    assert.equal(report.enqueued, 4, JSON.stringify(report));
    assert.equal(report.alreadyInLedger, 3, JSON.stringify(report));
    const requestRow = (id: number) =>
      db.transactionalEmail.findUnique({ where: { kind_dedupeKey: { kind: "review_request", dedupeKey: String(id) } } });
    assert.equal(await requestRow(ids.placeholder), null, "placeholder skip deleted with the seed");
    assert.equal((await requestRow(ids.cancelled))?.lastError, "cancelled");
    assert.equal((await requestRow(ids.nullError))?.status, "skipped");
    const seeds = await db.transactionalEmail.findMany({ where: { kind: "review_backfill" }, select: { orderId: true } });
    assert.deepEqual(seeds.map((s) => s.orderId).sort(), [ids.plain, ids.placeholder, ids.split, ids.race].map(String));
    assert.equal(await requestRow(ids.race), null, "race placeholder removed; existing seed kept");

    const sender = new FakeSender();
    const run = await runReviewRequestsJob({
      env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: REVIEW_SECRET },
      emailStore: prismaTransactionalEmailStore(db, () => now),
      reviewStore: prismaReviewDataStore(db, () => now),
      sender,
      imageLookup: null,
      orderStatusLookup: paidLookup,
      now: () => now,
      log: () => {},
    });
    assert.equal(run.status, 200);
    const sentKeys = sender.sent.map((m) => m.idempotencyKey);
    assert.ok(sentKeys.includes(`review-request/${ids.plain}`), JSON.stringify(sentKeys));
    assert.ok(sentKeys.includes(`review-request/${ids.placeholder}`), JSON.stringify(sentKeys));
    assert.equal((await requestRow(ids.plain))?.status, "sent");
    assert.equal((await requestRow(ids.placeholder))?.status, "sent");
    for (const id of [ids.split, ids.race]) {
      assert.ok(sentKeys.includes(`review-request/${id}`), JSON.stringify(sentKeys));
      assert.equal((await requestRow(id))?.status, "sent");
    }
    assert.equal((await requestRow(ids.postCutoff)), null, "post-cutoff order is simply not due yet");
  } finally {
    await db.transactionalEmail.update({ where: marker, data: { createdAt: originalMarker.createdAt } });
  }
});
