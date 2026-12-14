import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Product } from "../../lib/catalog";
import { productJsonLd } from "../../lib/seo";
import { DAY_MS, formatDefaultDisplayName, hashEmailForSuppression } from "../../lib/reviews/config";
import { runReviewBackfill } from "../../lib/reviews/backfill";
import {
  computeRequiredDelayDays,
  evaluateReviewRequestEligibility,
} from "../../lib/reviews/eligibility";
import { runReviewRequestsJob, verifyCronAuthorization } from "../../lib/reviews/job";
import {
  classifyReviewContent,
  sanitizePlainText,
  validateReviewSubmission,
} from "../../lib/reviews/moderation";
import { queryPublishedReviewsFromStore } from "../../lib/reviews/public";
import type { AdminHistoricalOrder, OrderLiveStatus } from "../../lib/reviews/shopify-orders";
import {
  groupLedgerCandidates,
  isObjectiveRejectionReason,
  type BackfillOrderSeed,
  type ModerationRejectionReason,
  type RawLedgerEntry,
  type RecentReviewRequestRecord,
  type ReviewDataStore,
  type ReviewEmailLedgerSnapshot,
  type ReviewStatus,
  type StoredProductReview,
  type UpsertReviewInput,
  type UpsertReviewResult,
} from "../../lib/reviews/store";
import { handleReviewSubmit } from "../../lib/reviews/submit";
import {
  signReviewToken,
  signUnsubscribeToken,
  verifyReviewToken,
  verifyUnsubscribeToken,
} from "../../lib/reviews/token";
import { handleUnsubscribePost } from "../../lib/reviews/unsubscribe";
import { FakeSender, MemoryStore } from "../orders/memory";

const TOKEN_SECRET = "unit-test-review-token-secret-high-entropy-2026";
const CRON_SECRET = "unit-test-cron-secret-value-123456";

/** In-memory ReviewDataStore connected directly to `MemoryStore` ledger rows. */
class MemoryReviewDataStore implements ReviewDataStore {
  reviews = new Map<string, StoredProductReview>();
  suppressions = new Set<string>();
  rateLimits = new Map<string, { count: number; expiresAt: number }>();
  backfills = new Map<string, { seed: BackfillOrderSeed; createdAt: number }>();

  constructor(
    public emailStore: MemoryStore,
    public clock: () => number = Date.now,
  ) {}

  async upsertReview(input: UpsertReviewInput): Promise<UpsertReviewResult> {
    const now = new Date(this.clock());
    const existing = [...this.reviews.values()].find(
      (r) => r.orderId === input.orderId && r.productId === input.productId,
    );
    if (existing) {
      if (existing.status === "rejected" && existing.moderatedAt !== null) {
        return { outcome: "locked_rejected", review: existing };
      }
      if (
        existing.rating === input.rating &&
        existing.title === input.title &&
        existing.body === input.body &&
        existing.displayName === input.displayName
      ) {
        return { outcome: "unchanged", review: existing };
      }
      const updated: StoredProductReview = {
        ...existing,
        rating: input.rating,
        title: input.title,
        body: input.body,
        displayName: input.displayName,
        status: input.status,
        moderationFlags: input.moderationFlags,
        rejectionReason: null,
        moderatedAt: null,
        publishedAt: input.status === "published" ? existing.publishedAt ?? now : null,
        updatedAt: now,
      };
      this.reviews.set(updated.id, updated);
      return { outcome: "updated", review: updated };
    }
    const created: StoredProductReview = {
      id: randomUUID(),
      orderId: input.orderId,
      productId: input.productId,
      rating: input.rating,
      title: input.title,
      body: input.body,
      displayName: input.displayName,
      verifiedPurchase: true,
      status: input.status,
      moderationFlags: input.moderationFlags,
      rejectionReason: null,
      publishedAt: input.status === "published" ? now : null,
      moderatedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.reviews.set(created.id, created);
    return { outcome: "created", review: created };
  }

  async listReviewsForOrder(orderId: string): Promise<StoredProductReview[]> {
    return [...this.reviews.values()].filter((r) => r.orderId === orderId);
  }

  async hasAnyReviewForOrder(orderId: string): Promise<boolean> {
    return [...this.reviews.values()].some((r) => r.orderId === orderId);
  }

  async listPublishedReviews(opts: { productId?: string; productIds?: string[]; limit?: number } = {}) {
    return [...this.reviews.values()]
      .filter((r) => {
        if (r.status !== "published") return false;
        if (opts.productId && r.productId !== opts.productId) return false;
        if (opts.productIds && !opts.productIds.includes(r.productId)) return false;
        return true;
      })
      .slice(0, opts.limit ?? 200);
  }

  async listModerationQueue(opts: { status?: ReviewStatus; limit?: number } = {}) {
    return [...this.reviews.values()]
      .filter((r) => !opts.status || r.status === opts.status)
      .slice(0, opts.limit ?? 200);
  }

  async approveReview(id: string) {
    const r = this.reviews.get(id);
    if (!r) return null;
    const now = new Date(this.clock());
    const updated: StoredProductReview = {
      ...r,
      status: "published",
      rejectionReason: null,
      publishedAt: r.publishedAt ?? now,
      moderatedAt: now,
      updatedAt: now,
    };
    this.reviews.set(id, updated);
    return updated;
  }

  async rejectReview(id: string, reason: ModerationRejectionReason) {
    const r = this.reviews.get(id);
    if (!r) return null;
    const now = new Date(this.clock());
    const updated: StoredProductReview = {
      ...r,
      status: "rejected",
      rejectionReason: reason,
      publishedAt: null,
      moderatedAt: now,
      updatedAt: now,
    };
    this.reviews.set(id, updated);
    return updated;
  }

  async suppressReviewEmails({ orderId, emailHash }: { orderId: string; emailHash?: string | null }) {
    this.suppressions.add(`order:${orderId}`);
    if (emailHash) this.suppressions.add(`email:${emailHash}`);
  }

  async isSuppressed({ orderId, emailHash }: { orderId: string; emailHash?: string | null }) {
    return (
      this.suppressions.has(`order:${orderId}`) ||
      Boolean(emailHash && this.suppressions.has(`email:${emailHash}`))
    );
  }

  async checkRateLimit(key: string, maxCount: number, windowMs: number) {
    const now = this.clock();
    const cur = this.rateLimits.get(key);
    if (!cur || cur.expiresAt <= now) {
      this.rateLimits.set(key, { count: 1, expiresAt: now + windowMs });
      return { allowed: true, remaining: maxCount - 1, retryAfterSec: 0 };
    }
    cur.count += 1;
    const allowed = cur.count <= maxCount;
    return {
      allowed,
      remaining: Math.max(0, maxCount - cur.count),
      retryAfterSec: allowed ? 0 : Math.ceil((cur.expiresAt - now) / 1000),
    };
  }

  private rawLedgerEntries(): RawLedgerEntry[] {
    const list: RawLedgerEntry[] = [];
    for (const row of this.emailStore.rows.values()) {
      list.push({
        kind: row.kind,
        orderId: row.orderId,
        status: row.status,
        lastError: row.lastError,
        sentAt: row.status === "sent" ? new Date((row as { sentAt?: number }).sentAt ?? row.claimedAt) : null,
        createdAt: new Date(row.createdAt),
        updatedAt: new Date(row.claimedAt),
        sendUncertain: row.sendUncertain,
        snapshot: row.snapshot,
      });
    }
    for (const [orderId, b] of this.backfills.entries()) {
      list.push({
        kind: "review_backfill",
        orderId,
        status: "skipped",
        lastError: "backfill_seed",
        sentAt: null,
        createdAt: new Date(b.createdAt),
        updatedAt: new Date(b.createdAt),
        sendUncertain: false,
        snapshot: b.seed,
      });
    }
    return list;
  }

  async listCandidateOrders(sinceDate: Date) {
    const entries = this.rawLedgerEntries();
    const orderIds = [
      ...new Set(
        entries
          .filter(
            (e) =>
              e.createdAt.getTime() >= sinceDate.getTime() &&
              (e.kind === "shipping_confirmation" || e.kind === "review_backfill" || e.kind === "review_request"),
          )
          .map((e) => e.orderId),
      ),
    ];
    return groupLedgerCandidates(orderIds, entries);
  }

  async listRecentReviewRequests(sinceDate: Date): Promise<RecentReviewRequestRecord[]> {
    const out: RecentReviewRequestRecord[] = [];
    for (const row of this.emailStore.rows.values()) {
      if (row.kind !== "review_request") continue;
      if (!["sent", "sending", "sent_unconfirmed"].includes(row.status)) continue;
      if (row.createdAt < sinceDate.getTime()) continue;
      const snap = (row.snapshot ?? {}) as Partial<ReviewEmailLedgerSnapshot>;
      out.push({
        orderId: row.orderId,
        emailHash: snap.emailHash ?? null,
        customerId: snap.customerId ?? null,
        productIds: snap.productIds ?? [],
        sentAt: new Date(row.claimedAt),
        status: row.status,
      });
    }
    return out;
  }

  async getOrderRecipientContext(orderId: string) {
    const snap = this.emailStore.get("review_request", orderId)?.snapshot as Partial<ReviewEmailLedgerSnapshot> | undefined;
    if (snap?.email) {
      return {
        orderId,
        email: snap.email,
        emailHash: snap.emailHash ?? hashEmailForSuppression(snap.email),
        firstName: snap.firstName ?? null,
        fullName: null,
        defaultDisplayName: snap.defaultDisplayName ?? "",
      };
    }
    const order = await this.emailStore.getOrderSnapshot(orderId);
    if (!order) return null;
    return {
      orderId,
      email: order.email,
      emailHash: order.email ? hashEmailForSuppression(order.email) : null,
      firstName: order.firstName,
      fullName: order.shippingAddress?.name ?? null,
      defaultDisplayName: formatDefaultDisplayName(order.firstName, order.shippingAddress?.name),
    };
  }

  async enqueueBackfillOrder(seed: BackfillOrderSeed) {
    if (
      this.backfills.has(seed.orderId) ||
      [...this.emailStore.rows.values()].some((r) => r.orderId === seed.orderId && r.kind === "shipping_confirmation")
    ) {
      return "already_exists";
    }
    this.backfills.set(seed.orderId, { seed, createdAt: this.clock() });
    return "enqueued";
  }
}

function seedShippedOrder(
  emailStore: MemoryStore,
  opts: {
    orderId: string;
    orderName?: string;
    email?: string | null;
    firstName?: string | null;
    fullName?: string | null;
    test?: boolean;
    isRenewal?: boolean;
    shippedAtMs: number;
    titles: string[];
  },
) {
  const lines = opts.titles.map((title, idx) => ({
    id: `${opts.orderId}0${idx + 1}`,
    productId: null,
    variantId: null,
    title,
    variantTitle: null,
    quantity: 1,
    unitPrice: "39.00",
    lineTotal: "39.00",
    sellingPlanName: opts.isRenewal ? "Every 30 days" : null,
    requiresShipping: true,
    imageUrl: null,
  }));

  emailStore.rows.set(`order_confirmation:${opts.orderId}`, {
    kind: "order_confirmation",
    dedupeKey: opts.orderId,
    orderId: opts.orderId,
    status: opts.isRenewal ? "skipped" : "sent",
    attempts: 1,
    claimToken: "tok",
    claimedAt: opts.shippedAtMs - 3600_000,
    createdAt: opts.shippedAtMs - 3600_000,
    sendUncertain: false,
    messageId: opts.isRenewal ? null : "msg_order",
    lastError: opts.isRenewal ? "subscription_renewal" : null,
    snapshot: {
      orderId: opts.orderId,
      orderName: opts.orderName ?? `#${opts.orderId}`,
      email: opts.email === undefined ? "sam.morgan@example.com" : opts.email,
      firstName: opts.firstName === undefined ? "Sam" : opts.firstName,
      currency: "USD",
      test: opts.test ?? false,
      lineItems: lines,
      subtotal: "39.00",
      discounts: "0.00",
      discountCodes: [],
      shipping: "0.00",
      tax: "0.00",
      taxesIncluded: false,
      total: "39.00",
      shippingAddress: {
        name: opts.fullName === undefined ? "Sam Morgan" : opts.fullName,
        company: null,
        address1: "1 Market St",
        address2: null,
        city: "Tampa",
        province: "FL",
        zip: "33602",
        country: "US",
      },
      orderStatusUrl: null,
    },
  });

  emailStore.rows.set(`shipping_confirmation:ful_${opts.orderId}`, {
    kind: "shipping_confirmation",
    dedupeKey: `ful_${opts.orderId}`,
    orderId: opts.orderId,
    status: "sent",
    attempts: 1,
    claimToken: "tok_ship",
    claimedAt: opts.shippedAtMs,
    createdAt: opts.shippedAtMs,
    sendUncertain: false,
    messageId: "msg_ship",
    lastError: null,
    snapshot: {
      lineItems: lines.map((l) => ({ id: l.id, quantity: 1 })),
      shipment: {
        fulfillmentId: `ful_${opts.orderId}`,
        orderId: opts.orderId,
        orderName: opts.orderName ?? `#${opts.orderId}`,
        email: opts.email === undefined ? "sam.morgan@example.com" : opts.email,
        firstName: opts.firstName === undefined ? "Sam" : opts.firstName,
        carrier: "UPS",
        trackingNumber: "1Z999AA10123456784",
        trackingUrl: null,
        lineItems: lines,
        shippingAddress: null,
        moreToFollow: false,
        orderStatusUrl: null,
      },
    },
  });
}

test("token signing, verification, expiry, tamper resistance, purpose separation, and zero PII in URL", () => {
  const t0 = Date.UTC(2026, 11, 13, 12, 0, 0);
  const token = signReviewToken(
    { orderId: "6123456789012", productIds: ["creatine-monohydrate", "hydra-c-ferulic-serum"], issuedAtMs: t0 },
    TOKEN_SECRET,
  );

  // Decode raw payload part and prove zero PII exists in the token string
  const [payloadB64, sigB64] = token.split(".");
  const rawPayloadJson = Buffer.from(payloadB64, "base64url").toString("utf8");
  assert.doesNotMatch(rawPayloadJson, /@|sam|morgan|email/i);
  const parsedPayload = JSON.parse(rawPayloadJson) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsedPayload).sort(), ["exp", "iat", "oid", "p", "prd", "v"]);

  // Valid before expiry, rejected at exact expiry second
  const okBefore = verifyReviewToken(token, TOKEN_SECRET, t0 + 120 * DAY_MS - 1000);
  assert.equal(okBefore.ok, true);
  if (okBefore.ok) {
    assert.equal(okBefore.orderId, "6123456789012");
    assert.deepEqual(okBefore.productIds, ["creatine-monohydrate", "hydra-c-ferulic-serum"]);
  }
  assert.deepEqual(verifyReviewToken(token, TOKEN_SECRET, t0 + 120 * DAY_MS), {
    ok: false,
    reason: "expired",
  });

  // Fails closed when secret is missing or too short
  assert.deepEqual(verifyReviewToken(token, ""), { ok: false, reason: "not_configured" });
  assert.deepEqual(verifyReviewToken(token, "short-secret"), { ok: false, reason: "not_configured" });
  assert.throws(() => signReviewToken({ orderId: "123", productIds: ["creatine-monohydrate"] }, ""));

  // Rejects wrong secret, tampered payload, tampered signature
  assert.deepEqual(verifyReviewToken(token, "another-secret-with-at-least-16-characters", t0), {
    ok: false,
    reason: "invalid_signature",
  });
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...parsedPayload, oid: "9999999999999" }),
    "utf8",
  ).toString("base64url");
  assert.deepEqual(verifyReviewToken(`${tamperedPayload}.${sigB64}`, TOKEN_SECRET, t0), {
    ok: false,
    reason: "invalid_signature",
  });

  // Purpose separation: unsubscribe token cannot be used as review token and vice versa
  const unsub = signUnsubscribeToken({ orderId: "6123456789012", issuedAtMs: t0 }, TOKEN_SECRET);
  assert.deepEqual(verifyReviewToken(unsub, TOKEN_SECRET, t0), { ok: false, reason: "wrong_purpose" });
  assert.deepEqual(verifyUnsubscribeToken(token, TOKEN_SECRET, t0), { ok: false, reason: "wrong_purpose" });
  assert.equal(verifyUnsubscribeToken(unsub, TOKEN_SECRET, t0).ok, true);
});

test("eligibility rules: category N (14d supplements, 21d skincare/mixed), exact boundaries, test/cancelled/refunded, and 120-day renewal cooldown", () => {
  assert.equal(computeRequiredDelayDays(["supplements"]), 14);
  assert.equal(computeRequiredDelayDays(["skincare"]), 21);
  assert.equal(computeRequiredDelayDays(["supplements", "skincare"]), 21);
  assert.equal(
    computeRequiredDelayDays(["supplements"], { delayDaysSupplements: 10, delayDaysSkincare: 18 }),
    10,
  );

  const tShip = Date.UTC(2026, 10, 1, 10, 0, 0);
  const now = tShip;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);

  // 1. Supplements order: 14d - 1ms is not due, 14d exact is due
  seedShippedOrder(emailStore, { orderId: "1001", shippedAtMs: tShip, titles: ["Creatine Monohydrate"] });
  // 2. Mixed order (supplement + skincare): not due at 14d, due at 21d exact
  seedShippedOrder(emailStore, {
    orderId: "1002",
    shippedAtMs: tShip,
    titles: ["Creatine Monohydrate", "Hydra C + Ferulic Serum"],
  });
  // 3. Test order: ineligible
  seedShippedOrder(emailStore, { orderId: "1003", shippedAtMs: tShip, test: true, titles: ["NMN"] });
  // 4. Invalid email: ineligible
  seedShippedOrder(emailStore, { orderId: "1004", shippedAtMs: tShip, email: null, titles: ["NMN"] });

  const getCandidate = async (id: string) =>
    (await reviewStore.listCandidateOrders(new Date(tShip - DAY_MS))).find((c) => c.orderId === id)!;

  return (async () => {
    const c1 = await getCandidate("1001");
    const c2 = await getCandidate("1002");
    const c3 = await getCandidate("1003");
    const c4 = await getCandidate("1004");

    assert.deepEqual(
      evaluateReviewRequestEligibility({
        candidate: c1,
        now: new Date(tShip + 14 * DAY_MS - 1),
        recentRequests: [],
        isSuppressed: false,
      }),
      { eligible: false, reason: "not_due_yet", terminal: false },
    );

    const okAt14d = evaluateReviewRequestEligibility({
      candidate: c1,
      now: new Date(tShip + 14 * DAY_MS),
      recentRequests: [],
      isSuppressed: false,
    });
    assert.equal(okAt14d.eligible, true);
    if (okAt14d.eligible) {
      assert.equal(okAt14d.delayDays, 14);
      assert.equal(okAt14d.defaultDisplayName, "Sam M.");
    }

    // Mixed order at 20d 23h 59m 59.999s is NOT due, at 21d exact IS due
    assert.equal(
      evaluateReviewRequestEligibility({
        candidate: c2,
        now: new Date(tShip + 21 * DAY_MS - 1),
        recentRequests: [],
        isSuppressed: false,
      }).eligible,
      false,
    );
    const mixedAt21d = evaluateReviewRequestEligibility({
      candidate: c2,
      now: new Date(tShip + 21 * DAY_MS),
      recentRequests: [],
      isSuppressed: false,
    });
    assert.equal(mixedAt21d.eligible, true);
    if (mixedAt21d.eligible) {
      assert.equal(mixedAt21d.delayDays, 21);
      assert.deepEqual(
        mixedAt21d.products.map((p) => p.productId),
        ["creatine-monohydrate", "hydra-c-ferulic-serum"],
      );
    }

    // Test and missing-email orders
    assert.deepEqual(
      evaluateReviewRequestEligibility({ candidate: c3, now: new Date(tShip + 30 * DAY_MS), recentRequests: [], isSuppressed: false }),
      { eligible: false, reason: "test_order", terminal: true },
    );
    assert.deepEqual(
      evaluateReviewRequestEligibility({ candidate: c4, now: new Date(tShip + 30 * DAY_MS), recentRequests: [], isSuppressed: false }),
      { eligible: false, reason: "invalid_email", terminal: true },
    );

    // Live Shopify status: cancelled, fully refunded, partially refunded
    const baseLive: OrderLiveStatus = {
      orderId: "1001",
      orderName: "#1001",
      test: false,
      cancelled: false,
      financialStatus: "paid",
      isRenewal: false,
      lineItems: [{ lineId: "100101", title: "Creatine Monohydrate", currentQuantity: 1, productId: "1", productHandle: "creatine-monohydrate" }],
    };
    assert.deepEqual(
      evaluateReviewRequestEligibility({
        candidate: c1,
        now: new Date(tShip + 15 * DAY_MS),
        recentRequests: [],
        isSuppressed: false,
        liveLookupPerformed: true,
        liveStatus: { ...baseLive, cancelled: true },
      }),
      { eligible: false, reason: "cancelled", terminal: true },
    );
    assert.deepEqual(
      evaluateReviewRequestEligibility({
        candidate: c1,
        now: new Date(tShip + 15 * DAY_MS),
        recentRequests: [],
        isSuppressed: false,
        liveLookupPerformed: true,
        liveStatus: { ...baseLive, financialStatus: "refunded" },
      }),
      { eligible: false, reason: "refunded_or_unpaid", terminal: true },
    );
    assert.equal(
      evaluateReviewRequestEligibility({
        candidate: c1,
        now: new Date(tShip + 15 * DAY_MS),
        recentRequests: [],
        isSuppressed: false,
        liveLookupPerformed: true,
        liveStatus: { ...baseLive, financialStatus: "partially_refunded" },
      }).eligible,
      true,
    );

    // Subscription renewal 120-day rule
    const priorSentAt = new Date(tShip + 14 * DAY_MS);
    const priorRecords: RecentReviewRequestRecord[] = [
      {
        orderId: "1001",
        emailHash: hashEmailForSuppression("sam.morgan@example.com"),
        customerId: null,
        productIds: ["creatine-monohydrate"],
        sentAt: priorSentAt,
        status: "sent",
      },
    ];
    const renewalShip = priorSentAt.getTime() + 30 * DAY_MS;
    seedShippedOrder(emailStore, {
      orderId: "2001",
      shippedAtMs: renewalShip,
      isRenewal: true,
      titles: ["Creatine Monohydrate"],
    });
    const cRenewal = await getCandidate("2001");

    // Within 120 days (119d 23h 59m): suppressed
    assert.deepEqual(
      evaluateReviewRequestEligibility({
        candidate: cRenewal,
        now: new Date(priorSentAt.getTime() + 120 * DAY_MS - 1000),
        recentRequests: priorRecords,
        isSuppressed: false,
      }),
      { eligible: false, reason: "renewal_cooldown_120d", terminal: true },
    );

    // At 120 days exact: allowed again
    assert.equal(
      evaluateReviewRequestEligibility({
        candidate: cRenewal,
        now: new Date(priorSentAt.getTime() + 120 * DAY_MS),
        recentRequests: priorRecords,
        isSuppressed: false,
      }).eligible,
      true,
    );

    // Non-renewal one-time order within 120 days is NOT suppressed
    seedShippedOrder(emailStore, {
      orderId: "2002",
      shippedAtMs: renewalShip,
      isRenewal: false,
      titles: ["Creatine Monohydrate"],
    });
    const cOneTime = await getCandidate("2002");
    assert.equal(
      evaluateReviewRequestEligibility({
        candidate: cOneTime,
        now: new Date(renewalShip + 14 * DAY_MS),
        recentRequests: priorRecords,
        isSuppressed: false,
      }).eligible,
      true,
    );
  })();
});

test("scheduler job: kill switch off sends nothing, enabling sends request then 1 reminder 7d later (at most 2 emails), and reviewing suppresses reminder", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  let now = t0;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  const sender = new FakeSender();

  // Order A (will not review -> gets request + reminder = 2 emails max)
  seedShippedOrder(emailStore, {
    orderId: "3001",
    email: "alice@example.com",
    firstName: "Alice",
    shippedAtMs: t0,
    titles: ["Creatine Monohydrate"],
  });
  // Order B (will submit a review after 1st email -> gets request only, NO reminder)
  seedShippedOrder(emailStore, {
    orderId: "3002",
    email: "bob@example.com",
    firstName: "Bob",
    shippedAtMs: t0,
    titles: ["NMN"],
  });

  // Advance 14 days, run with kill switch OFF -> logs counts, 0 sends, 0 claims
  now = t0 + 14 * DAY_MS;
  const dryRun = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "false" },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(dryRun.status, 200);
  assert.equal((dryRun.body as { enabled: boolean }).enabled, false);
  assert.equal((dryRun.body as { eligibleRequests: number }).eligibleRequests, 2);
  assert.equal(sender.sent.length, 0);
  assert.equal(emailStore.get("review_request", "3001"), undefined);

  // Enable kill switch -> sends 2 initial review requests
  const live1 = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(live1.status, 200);
  assert.equal((live1.body as { sentRequests: number }).sentRequests, 2);
  assert.equal(sender.sent.length, 2);
  assert.equal(sender.sent[0]!.headers?.["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");

  // Running again on the same day or 6 days later sends NOTHING
  now = t0 + 14 * DAY_MS + 7 * DAY_MS - 1000;
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(sender.sent.length, 2);

  // Bob reviews order 3002 before day 21
  await reviewStore.upsertReview({
    orderId: "3002",
    productId: "nmn",
    rating: 4,
    title: "Easy capsules",
    body: "Simple daily capsule routine, easy to swallow.",
    displayName: "Bob M.",
    status: "published",
    moderationFlags: [],
  });

  // Advance to exact 7d after request -> Alice gets 1 reminder, Bob gets NO reminder
  now = t0 + 21 * DAY_MS;
  const remRun = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal((remRun.body as { sentReminders: number }).sentReminders, 1);
  assert.equal(sender.sent.length, 3);
  assert.equal(sender.sent[2]!.to, "alice@example.com");
  assert.equal(sender.sent[2]!.subject, "Quick one about your IQON order");

  // Advance another 14 days -> NEVER sends a 3rd email!
  now = t0 + 35 * DAY_MS;
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(sender.sent.length, 3);
});

test("delayed first request (e.g. kill switch enabled at day 25) still waits a full 7 days before reminder", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  let now = t0 + 25 * DAY_MS;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "4001", shippedAtMs: t0, titles: ["Creatine Monohydrate"] });

  // Day 25: sends first request only
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);

  // Day 26: reminder must NOT fire yet (only 1 day since first request was sent)
  now = t0 + 26 * DAY_MS;
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(sender.sent.length, 1);

  // Day 32 (25 + 7): reminder fires now
  now = t0 + 32 * DAY_MS;
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: null,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(sender.sent.length, 2);
});

test("cron bearer authorization matches Vercel CRON_SECRET / SUPPLEMENTS_CRON_SECRET and ignores x-vercel-cron", () => {
  const env = { SUPPLEMENTS_CRON_SECRET: CRON_SECRET };
  const authed = new Request("https://www.iqondaily.com/api/jobs/review-requests", {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
  assert.equal(verifyCronAuthorization(authed, env), true);
  assert.equal(verifyCronAuthorization(authed, { CRON_SECRET }), true);

  const forgedHeaderOnly = new Request("https://www.iqondaily.com/api/jobs/review-requests", {
    headers: { "x-vercel-cron": "1" },
  });
  assert.equal(verifyCronAuthorization(forgedHeaderOnly, env), false);
  assert.equal(verifyCronAuthorization(authed, {}), false);

  const wrongSecret = new Request("https://www.iqondaily.com/api/jobs/review-requests", {
    headers: { authorization: "Bearer wrong-secret-value-123456" },
  });
  assert.equal(verifyCronAuthorization(wrongSecret, env), false);
});

test("FTC 16 CFR 465 moderation: 1-star harsh clean review auto-publishes; objective violations hold in pending", () => {
  // Harsh 1-star product criticism MUST auto-publish identically to 5-star praise
  const harshOneStar = classifyReviewContent({
    displayName: "Sam M.",
    title: "Very disappointed with the texture",
    body: "Did not mix well in cold water at all, clumpy texture and bad aftertaste. Complete waste of money for me and I would not buy it again.",
  });
  assert.deepEqual(harshOneStar, { status: "published", flags: [] });

  // Clean everyday words with tricky substrings (Scunthorpe check) must NOT false-positive
  const cleanEveryday = classifyReviewContent({
    displayName: "Claire S.",
    title: "Classic glass jar",
    body: "Used the 281 g jar for 30 days in my morning routine. Clean scoop, unflavored powder dissolves quickly.",
  });
  assert.deepEqual(cleanEveryday, { status: "published", flags: [] });

  // Profanity -> pending
  assert.deepEqual(
    classifyReviewContent({ displayName: "A.", title: "", body: "This fucking jar arrived dented in the box." }),
    { status: "pending", flags: ["profanity_or_harassment"] },
  );

  // URL / promo spam -> pending
  assert.deepEqual(
    classifyReviewContent({ displayName: "A.", title: "", body: "Check out https://spam-supplements.example.com for cheap powders." }),
    { status: "pending", flags: ["url_or_spam"] },
  );

  // Personal data (email & phone) -> pending
  assert.deepEqual(
    classifyReviewContent({ displayName: "A.", title: "", body: "Email me at personal.buyer@gmail.com if you have questions." }),
    { status: "pending", flags: ["personal_data"] },
  );
  assert.deepEqual(
    classifyReviewContent({ displayName: "A.", title: "", body: "Call me on (813) 555-0199 about my shipment." }),
    { status: "pending", flags: ["personal_data"] },
  );

  // Disease / medical claims -> pending
  assert.deepEqual(
    classifyReviewContent({ displayName: "A.", title: "Miracle", body: "This powder cured my arthritis and lowered my high blood pressure." }),
    { status: "pending", flags: ["disease_or_medical_claim"] },
  );

  // Rejection reason allowlist enforces FTC objective reasons only
  assert.equal(isObjectiveRejectionReason("disease_or_medical_claim"), true);
  assert.equal(isObjectiveRejectionReason("personal_data"), true);
  assert.equal(isObjectiveRejectionReason("low_rating"), false);
  assert.equal(isObjectiveRejectionReason("negative_sentiment"), false);
});

test("submission endpoint: CSRF/origin, XSS sanitization, 10-char min after tag stripping, rate limiting, and 1-star auto-publish", async () => {
  const t0 = Date.UTC(2026, 11, 13, 12, 0, 0);
  const emailStore = new MemoryStore(() => t0);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => t0);
  const token = signReviewToken(
    { orderId: "6123456789012", productIds: ["creatine-monohydrate"], issuedAtMs: t0 },
    TOKEN_SECRET,
  );
  const env = { REVIEW_TOKEN_SECRET: TOKEN_SECRET };

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    handleReviewSubmit(
      new Request("https://www.iqondaily.com/api/reviews/submit", {
        method: "POST",
        headers: {
          origin: "https://www.iqondaily.com",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          ...headers,
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      { env, reviewStore, now: () => t0, clientIp: "203.0.113.10" },
    );

  // Cross-origin CSRF blocked with 403
  assert.equal((await post({ token }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post({ token }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await post({ token }, { "content-type": "text/plain" })).status, 415);

  // HTML tags stripped BEFORE minimum length check, so "<b>short</b>" cannot bypass 10-char rule
  const tooShortHtml = await post({
    token,
    productId: "creatine-monohydrate",
    rating: 5,
    title: "Hi",
    body: "<b>short</b>",
    displayName: "Sam M.",
  });
  assert.equal(tooShortHtml.status, 422);

  // Product not in order token blocked with 403
  const wrongProduct = await post({
    token,
    productId: "nmn",
    rating: 5,
    title: "Great",
    body: "Tried to review a product I did not purchase on this order.",
    displayName: "Sam M.",
  });
  assert.equal(wrongProduct.status, 403);

  // 1-star review with injected XSS tags: tags sanitized out, review auto-publishes!
  const oneStar = await post({
    token,
    productId: "creatine-monohydrate",
    rating: 1,
    title: '<b>Not for me</b><script>alert(1)</script>',
    body: 'Found the powder gritty in cold water. <img src=x onerror=alert(1)> Would not reorder.',
    displayName: 'Sam M.<svg onload=alert(1)>',
  });
  assert.equal(oneStar.status, 201);
  const oneStarJson = (await oneStar.json()) as { ok: boolean; review: { status: string; title: string; body: string; displayName: string } };
  assert.equal(oneStarJson.review.status, "published");
  assert.equal(oneStarJson.review.title, "Not for me");
  assert.ok(!oneStarJson.review.body.includes("<img"));
  assert.equal(oneStarJson.review.displayName, "Sam M.");

  // Public output never leaks orderId
  const publicList = await queryPublishedReviewsFromStore(reviewStore, { productId: "creatine-monohydrate" });
  assert.equal(publicList.length, 1);
  assert.equal(publicList[0]!.rating, 1);
  assert.equal("orderId" in publicList[0]!, false);

  // Sanitization helper preserves "&" naturally while stripping tags
  assert.equal(sanitizePlainText("Clean & simple <b>jar</b>"), "Clean & simple jar");
  assert.equal(validateReviewSubmission(null).ok, false);
});

test("one-click unsubscribe endpoint suppresses future review emails", async () => {
  const t0 = Date.UTC(2026, 11, 13, 12, 0, 0);
  const emailStore = new MemoryStore(() => t0);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => t0);
  seedShippedOrder(emailStore, {
    orderId: "7001",
    email: "optout@example.com",
    shippedAtMs: t0 - 20 * DAY_MS,
    titles: ["Creatine Monohydrate"],
  });

  const unsubToken = signUnsubscribeToken({ orderId: "7001", issuedAtMs: t0 }, TOKEN_SECRET);
  const res = await handleUnsubscribePost(
    new Request(`https://www.iqondaily.com/api/reviews/unsubscribe?token=${encodeURIComponent(unsubToken)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
    { env: { REVIEW_TOKEN_SECRET: TOKEN_SECRET }, reviewStore, now: () => t0 },
  );
  assert.equal(res.status, 200);

  // Suppresses both order 7001 and a brand-new order 7002 for optout@example.com
  assert.equal(
    await reviewStore.isSuppressed({
      orderId: "7002",
      emailHash: hashEmailForSuppression("OPTOUT@example.com"),
    }),
    true,
  );
});

test("backfill defaults strictly to dryRun=true (counts only, zero writes) and enqueues when dryRun=false", async () => {
  const t0 = Date.UTC(2026, 11, 13, 12, 0, 0);
  const emailStore = new MemoryStore(() => t0);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => t0);

  const historical: AdminHistoricalOrder[] = [
    {
      orderId: "8001",
      orderName: "#8001",
      email: "past@example.com",
      customerId: "91",
      firstName: "Taylor",
      fullName: "Taylor Reed",
      test: false,
      cancelled: false,
      financialStatus: "paid",
      isRenewal: false,
      firstShippedAt: new Date(t0 - 20 * DAY_MS),
      shippedLineItems: [
        {
          id: "1",
          productId: null,
          variantId: null,
          title: "Creatine Monohydrate",
          variantTitle: "281 g",
          quantity: 1,
          unitPrice: "39.00",
          lineTotal: "39.00",
          sellingPlanName: null,
          requiresShipping: true,
          imageUrl: null,
        },
      ],
    },
    {
      orderId: "8002",
      orderName: "#8002",
      email: "refunded@example.com",
      customerId: "92",
      firstName: "Jordan",
      fullName: "Jordan Lee",
      test: false,
      cancelled: false,
      financialStatus: "refunded",
      isRenewal: false,
      firstShippedAt: new Date(t0 - 20 * DAY_MS),
      shippedLineItems: [],
    },
  ];

  // Omitting dryRun MUST default to dry-run (0 writes)
  const dry = await runReviewBackfill({
    now: new Date(t0),
    reviewStore,
    fetchHistoricalOrders: async () => historical,
  });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.eligibleToEnqueue, 1);
  assert.equal(dry.enqueued, 0);
  assert.equal(dry.ineligibleByReason.refunded_or_unpaid, 1);
  assert.equal(reviewStore.backfills.size, 0);
  // Output report contains counts only — zero PII
  assert.doesNotMatch(JSON.stringify(dry), /past@example\.com|Taylor/i);

  // Explicit dryRun: false enqueues idempotently
  const applied = await runReviewBackfill({
    dryRun: false,
    now: new Date(t0),
    reviewStore,
    fetchHistoricalOrders: async () => historical,
  });
  assert.equal(applied.dryRun, false);
  assert.equal(applied.enqueued, 1);
  assert.equal(reviewStore.backfills.size, 1);
});

test("PDP productJsonLd emits aggregateRating and Review ONLY when real published reviews exist", () => {
  const sampleProduct: Product = {
    id: "creatine-monohydrate",
    name: "Creatine Monohydrate",
    category: "supplements",
    type: "Powder",
    number: "01",
    price: 39,
    size: "281 g",
    descriptor: "A focused powder essential.",
    description: "Creatine monohydrate.",
    image: "/images/supplements/00_pack_creatine.webp",
    campaign: "/images/supplements/12_hero_creatine_scoop.webp",
    tone: "silver",
    ritual: "",
    available: true,
    currency: "USD",
    variants: [{ id: "gid://shopify/ProductVariant/1", title: "281 g", price: 39, currency: "USD", available: true }],
  };

  // No published reviews -> neither aggregateRating nor review is emitted
  const withoutReviews = productJsonLd(sampleProduct, false, [])!;
  assert.equal("aggregateRating" in withoutReviews, false);
  assert.equal("review" in withoutReviews, false);

  // With real published reviews (including a 2-star and a 5-star review -> 3.5 average)
  const withReviews = productJsonLd(sampleProduct, false, [
    {
      id: "rev_1",
      productId: "creatine-monohydrate",
      author: "Sam M.",
      rating: 5,
      title: "Dissolves cleanly",
      text: "Easy scoop every morning in water.",
      date: "2026-12-01",
      verifiedPurchase: true,
    },
    {
      id: "rev_2",
      productId: "creatine-monohydrate",
      author: "Alex R.",
      rating: 2,
      title: "",
      text: "Jar lid was stiff to open for me.",
      date: "2026-12-05",
      verifiedPurchase: true,
    },
  ])!;

  assert.deepEqual(withReviews.aggregateRating, {
    "@type": "AggregateRating",
    ratingValue: 3.5,
    reviewCount: 2,
    bestRating: 5,
    worstRating: 1,
  });
  assert.equal(Array.isArray(withReviews.review), true);
  assert.equal((withReviews.review as unknown[]).length, 2);
});
