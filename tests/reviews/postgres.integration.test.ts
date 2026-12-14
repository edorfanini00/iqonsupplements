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
import { DAY_MS } from "../../lib/reviews/config";
import { runReviewRequestsJob } from "../../lib/reviews/job";
import { queryPublishedReviewsFromStore } from "../../lib/reviews/public";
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
        orderStatusLookup: null,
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
    orderStatusLookup: null,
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
    orderStatusLookup: null,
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
    orderStatusLookup: null,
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
    orderStatusLookup: null,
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
    orderStatusLookup: null,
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
    orderStatusLookup: null,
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
    orderStatusLookup: null,
    now: () => now,
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);
});
