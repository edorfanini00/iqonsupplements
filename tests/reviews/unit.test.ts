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
import {
  mapAdminBackfillOrder,
  type AdminHistoricalOrder,
  type OrderLiveStatus,
  type OrderStatusLookup,
} from "../../lib/reviews/shopify-orders";
import {
  BACKLOG_SKIP_REASON,
  groupLedgerCandidates,
  ordersHandledWithoutBackfill,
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
import { readFileSync } from "node:fs";
import { FakeSender, MemoryStore } from "../orders/memory";

const TOKEN_SECRET = "unit-test-review-token-secret-high-entropy-2026";
const CRON_SECRET = "unit-test-cron-secret-value-123456";

/** In-memory ReviewDataStore connected directly to `MemoryStore` ledger rows. */
class MemoryReviewDataStore implements ReviewDataStore {
  reviews = new Map<string, StoredProductReview>();
  suppressions = new Set<string>();
  rateLimits = new Map<string, { count: number; expiresAt: number }>();
  backfills = new Map<string, { seed: BackfillOrderSeed; createdAt: number }>();
  /** First live-run marker (mirrors the `review_requests_enabled` ledger row). */
  sendingEnabledAt: Date | null = null;
  /** Records each listCandidateOrders call result order for assertions. */
  lastCandidateOrderIds: string[] = [];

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

  /** Mirrors the Postgres query: distinct ids, oldest trigger first, completed lifecycles excluded. */
  async listCandidateOrders(sinceDate: Date) {
    const entries = this.rawLedgerEntries();
    const completed = new Set(
      entries
        .filter(
          (e) =>
            (e.kind === "review_request" && e.status === "skipped") ||
            (e.kind === "review_reminder" && ["sent", "skipped", "sent_unconfirmed"].includes(e.status)),
        )
        .map((e) => e.orderId),
    );
    const firstTrigger = new Map<string, number>();
    for (const e of entries) {
      if (!e.orderId || completed.has(e.orderId) || e.createdAt.getTime() < sinceDate.getTime()) continue;
      const trigger =
        (e.kind === "shipping_confirmation" && ["sent", "sent_unconfirmed"].includes(e.status)) ||
        e.kind === "review_backfill" ||
        (e.kind === "review_request" && ["sent", "sent_unconfirmed", "failed", "sending"].includes(e.status));
      if (!trigger) continue;
      const prev = firstTrigger.get(e.orderId);
      if (prev === undefined || e.createdAt.getTime() < prev) firstTrigger.set(e.orderId, e.createdAt.getTime());
    }
    const orderIds = [...firstTrigger.entries()]
      .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
      .slice(0, 1000)
      .map(([id]) => id);
    this.lastCandidateOrderIds = orderIds;
    return groupLedgerCandidates(orderIds, entries);
  }

  async getReviewSendingEnabledAt() {
    return this.sendingEnabledAt;
  }

  async recordReviewSendingEnabled(at: Date) {
    this.sendingEnabledAt ??= at;
    return this.sendingEnabledAt;
  }

  async findOrdersInLedger(orderIds: string[], backlogCutoff: Date | null) {
    return ordersHandledWithoutBackfill(
      this.rawLedgerEntries().filter((e) => orderIds.includes(e.orderId)),
      backlogCutoff,
    );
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

  /** Mirrors the Prisma transaction: same per-order rule, placeholder skip removed, seed added if missing. */
  async enqueueBackfillOrder(seed: BackfillOrderSeed, backlogCutoff: Date | null) {
    const rows = this.rawLedgerEntries().filter((e) => e.orderId === seed.orderId);
    if (ordersHandledWithoutBackfill(rows, backlogCutoff).has(seed.orderId)) return "already_exists";
    const placeholder = this.emailStore.get("review_request", seed.orderId);
    if (placeholder?.status === "skipped" && placeholder.lastError === BACKLOG_SKIP_REASON) {
      this.emailStore.rows.delete(this.emailStore.key("review_request", seed.orderId));
    }
    if (!this.backfills.has(seed.orderId)) this.backfills.set(seed.orderId, { seed, createdAt: this.clock() });
    return "enqueued";
  }
}

/** Shopify Admin stub: every requested order is paid, not cancelled, not refunded. */
function paidLookup(calls: string[][] = []): OrderStatusLookup {
  return async (orderIds) => {
    calls.push([...orderIds]);
    return new Map(
      orderIds.map((orderId) => [
        orderId,
        {
          orderId,
          orderName: null,
          test: false,
          cancelled: false,
          financialStatus: "paid",
          isRenewal: false,
          lineItems: [],
        } satisfies OrderLiveStatus,
      ]),
    );
  };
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
  // Sending was first enabled before these orders shipped, so they are not pre-enable backlog.
  reviewStore.sendingEnabledAt = new Date(t0 - DAY_MS);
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
    orderStatusLookup: paidLookup(),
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
    orderStatusLookup: paidLookup(),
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
    orderStatusLookup: paidLookup(),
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
    orderStatusLookup: paidLookup(),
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
    orderStatusLookup: paidLookup(),
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal(sender.sent.length, 3);
});

test("delayed first request (e.g. first sent at day 25) still waits a full 7 days before reminder", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  let now = t0 + 25 * DAY_MS;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  // Sending was first enabled before these orders shipped, so they are not pre-enable backlog.
  reviewStore.sendingEnabledAt = new Date(t0 - DAY_MS);
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "4001", shippedAtMs: t0, titles: ["Creatine Monohydrate"] });

  // Day 25: sends first request only
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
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
    orderStatusLookup: paidLookup(),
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
    orderStatusLookup: paidLookup(),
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

// ---------------------------------------------------------------------------------------------
// Fix round 1 (PR #57): regression tests for review findings A-B1, B-B1, B-B2, B-NB1, A-N1..N9.
// ---------------------------------------------------------------------------------------------

function creatineLine(id: string) {
  return {
    id,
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
  };
}

function seedBackfill(
  reviewStore: MemoryReviewDataStore,
  opts: { orderId: string; isRenewal: boolean; shippedAtMs: number; createdAtMs: number; email?: string },
) {
  reviewStore.backfills.set(opts.orderId, {
    createdAt: opts.createdAtMs,
    seed: {
      orderId: opts.orderId,
      orderName: `#${opts.orderId}`,
      email: opts.email ?? "subscriber@example.com",
      customerId: "771",
      firstName: "Riley",
      fullName: "Riley Chen",
      test: false,
      isRenewal: opts.isRenewal,
      firstShippedAt: new Date(opts.shippedAtMs).toISOString(),
      lineItems: [creatineLine(`${opts.orderId}01`)],
    },
  });
}

test("A-B1: live sending fails CLOSED when the Shopify Admin status lookup is unconfigured or errors", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  const now = t0 + 14 * DAY_MS;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  reviewStore.sendingEnabledAt = new Date(t0 - DAY_MS);
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "9101", shippedAtMs: t0, titles: ["Creatine Monohydrate"] });
  const events: Record<string, unknown>[] = [];
  const base = {
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    now: () => new Date(now),
    log: (e: Record<string, unknown>) => events.push(e),
  };

  // 1. Admin credentials missing -> no send, reason recorded, 503 for cron monitoring.
  const missing = await runReviewRequestsJob({ ...base, orderStatusLookup: null });
  assert.equal(missing.status, 503);
  const missingBody = missing.body as { ok: boolean; sentRequests: number; liveStatusUnavailable?: string; skippedByReason: Record<string, number> };
  assert.equal(missingBody.ok, false);
  assert.equal(missingBody.liveStatusUnavailable, "missing_shopify_admin");
  assert.equal(missingBody.sentRequests, 0);
  assert.equal(missingBody.skippedByReason["request:live_status_unverified"], 1);
  assert.equal(sender.attempts.length, 0);
  assert.ok(events.some((e) => e.event === "not_configured" && e.reason === "missing_shopify_admin"));
  // Not terminal: no ledger row, so the order is sent once the lookup is configured.
  assert.equal(emailStore.get("review_request", "9101"), undefined);

  // 2. Admin lookup throws -> same fail-closed behaviour.
  const failing = await runReviewRequestsJob({
    ...base,
    orderStatusLookup: async () => {
      throw new Error("shopify_admin_http_502");
    },
  });
  assert.equal(failing.status, 503);
  assert.equal((failing.body as { liveStatusUnavailable?: string }).liveStatusUnavailable, "shopify_lookup_failed");
  assert.equal((failing.body as { sentRequests: number }).sentRequests, 0);
  assert.equal(sender.attempts.length, 0);

  // 3. Admin says cancelled -> terminal skip recorded, still no send.
  seedShippedOrder(emailStore, { orderId: "9102", shippedAtMs: t0, titles: ["NMN"] });
  const cancelledLookup: OrderStatusLookup = async (ids) =>
    new Map(ids.map((orderId) => [orderId, {
      orderId, orderName: null, test: false, cancelled: orderId === "9102", financialStatus: "paid" as const, isRenewal: false, lineItems: [],
    }]));
  const mixed = await runReviewRequestsJob({ ...base, orderStatusLookup: cancelledLookup });
  assert.equal(mixed.status, 200);
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0]!.idempotencyKey, "review-request/9101");
  assert.equal(emailStore.get("review_request", "9102")?.status, "skipped");
  assert.equal(emailStore.get("review_request", "9102")?.lastError, "cancelled");

  // 4. Dry run (kill switch off) still reports counts without Admin credentials.
  const dry = await runReviewRequestsJob({ ...base, env: { REVIEW_REQUESTS_ENABLED: "false" }, orderStatusLookup: null });
  assert.equal(dry.status, 200);
});

test("B-B2: job evaluates oldest shipment first so an initial subscription order blocks same-run renewals (120d)", async () => {
  const T = Date.UTC(2026, 11, 1, 14, 0, 0);
  const emailStore = new MemoryStore(() => T);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => T);
  const sender = new FakeSender();
  // Seeds enqueued in one backfill pass share created_at; ids sort renewals ahead of the initial order.
  seedBackfill(reviewStore, { orderId: "5001", isRenewal: true, shippedAtMs: T - 45 * DAY_MS, createdAtMs: T - DAY_MS });
  seedBackfill(reviewStore, { orderId: "5002", isRenewal: true, shippedAtMs: T - 15 * DAY_MS, createdAtMs: T - DAY_MS });
  seedBackfill(reviewStore, { orderId: "5003", isRenewal: false, shippedAtMs: T - 75 * DAY_MS, createdAtMs: T - DAY_MS });

  const run = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(T),
    log: () => {},
  });
  assert.equal(run.status, 200);
  assert.equal(sender.sent.length, 1, "one review request per product per customer within 120 days");
  assert.equal(sender.sent[0]!.idempotencyKey, "review-request/5003");
  assert.equal((run.body as { skippedByReason: Record<string, number> }).skippedByReason["request:renewal_cooldown_120d"], 2);
});

test("B-B2: backfill walks orders oldest first and accumulates simulated requests (dry-run and apply honour 120d cooldown)", async () => {
  const T = Date.UTC(2026, 11, 13, 12, 0, 0);
  const emailStore = new MemoryStore(() => T);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => T);
  const order = (orderId: string, isRenewal: boolean, daysAgo: number): AdminHistoricalOrder => ({
    orderId,
    orderName: `#${orderId}`,
    email: "subscriber@example.com",
    customerId: "771",
    firstName: "Riley",
    fullName: "Riley Chen",
    test: false,
    cancelled: false,
    financialStatus: "paid",
    isRenewal,
    firstShippedAt: new Date(T - daysAgo * DAY_MS),
    shippedLineItems: [creatineLine(`${orderId}01`)],
  });
  // Shopify Admin returns newest first (sortKey CREATED_AT, reverse: true).
  const historical = [order("8103", true, 15), order("8102", true, 45), order("8101", false, 75)];

  const dry = await runReviewBackfill({ now: new Date(T), reviewStore, fetchHistoricalOrders: async () => historical });
  assert.equal(dry.eligibleToEnqueue, 1);
  assert.equal(dry.ineligibleByReason.renewal_cooldown_120d, 2);

  const applied = await runReviewBackfill({ dryRun: false, now: new Date(T), reviewStore, fetchHistoricalOrders: async () => historical });
  assert.equal(applied.enqueued, 1);
  assert.deepEqual([...reviewStore.backfills.keys()], ["8101"]);
});

test("B-NB1: a skipped review_request is terminal and is never re-queried against Shopify Admin", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  const now = t0 + 14 * DAY_MS;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  reviewStore.sendingEnabledAt = new Date(t0 - DAY_MS);
  seedShippedOrder(emailStore, { orderId: "9201", shippedAtMs: t0, titles: ["NMN"] });
  seedShippedOrder(emailStore, { orderId: "9202", shippedAtMs: t0, titles: ["NMN"] });
  emailStore.rows.set("review_request:9201", {
    kind: "review_request",
    dedupeKey: "9201",
    orderId: "9201",
    status: "skipped",
    attempts: 1,
    claimToken: "tok",
    claimedAt: now - DAY_MS,
    createdAt: now - DAY_MS,
    sendUncertain: false,
    messageId: null,
    lastError: "cancelled",
    snapshot: null,
  });
  // Even if a store returned the finished order, the job must not spend an Admin call on it.
  reviewStore.listCandidateOrders = async (sinceDate: Date) => {
    void sinceDate;
    return groupLedgerCandidates(["9201", "9202"], (reviewStore as unknown as { rawLedgerEntries(): RawLedgerEntry[] }).rawLedgerEntries());
  };
  const calls: string[][] = [];
  await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender: new FakeSender(),
    imageLookup: null,
    orderStatusLookup: paidLookup(calls),
    now: () => new Date(now),
    log: () => {},
  });
  assert.deepEqual(calls, [["9202"]]);
});

test("B-B1 (memory mirror): candidates are distinct, oldest first, and exclude completed lifecycles", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  const emailStore = new MemoryStore(() => t0);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => t0);
  seedShippedOrder(emailStore, { orderId: "9502", shippedAtMs: t0 + DAY_MS, titles: ["NMN"] });
  seedShippedOrder(emailStore, { orderId: "9501", shippedAtMs: t0 + 2 * DAY_MS, titles: ["NMN"] });
  seedShippedOrder(emailStore, { orderId: "9503", shippedAtMs: t0, titles: ["NMN"] });
  emailStore.rows.set("review_reminder:9503", {
    kind: "review_reminder", dedupeKey: "9503", orderId: "9503", status: "sent", attempts: 1, claimToken: "t",
    claimedAt: t0, createdAt: t0, sendUncertain: false, messageId: "m", lastError: null, snapshot: null,
  });
  const candidates = await reviewStore.listCandidateOrders(new Date(t0 - DAY_MS));
  assert.deepEqual(candidates.map((c) => c.orderId), ["9502", "9501"]);
});

test("A-N1: first enabled run does not email the pre-enable backlog; post-enable orders and explicit backfill seeds are sent", async () => {
  const T = Date.UTC(2026, 11, 1, 14, 0, 0);
  let now = T;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "9301", shippedAtMs: T - 20 * DAY_MS, titles: ["Creatine Monohydrate"] });
  seedBackfill(reviewStore, { orderId: "9302", isRenewal: false, shippedAtMs: T - 20 * DAY_MS, createdAtMs: T - DAY_MS, email: "seeded@example.com" });
  const deps = () => ({
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(now),
    log: () => {},
  });

  // Dry run previews "enable now": only the explicit seed would send; nothing is recorded.
  const dry = await runReviewRequestsJob({ ...deps(), env: { REVIEW_REQUESTS_ENABLED: "false" } });
  const dryBody = dry.body as { eligibleRequests: number; skippedByReason: Record<string, number> };
  assert.equal(dryBody.eligibleRequests, 1);
  assert.equal(dryBody.skippedByReason["request:shipped_before_enable"], 1);
  assert.equal(reviewStore.sendingEnabledAt, null);

  // First live run records the enable time and sends only the seeded order.
  const live = await runReviewRequestsJob({ ...deps(), env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET } });
  assert.equal(live.status, 200);
  assert.equal(reviewStore.sendingEnabledAt?.getTime(), T);
  assert.deepEqual(sender.sent.map((m) => m.idempotencyKey), ["review-request/9302"]);
  assert.equal(emailStore.get("review_request", "9301")?.lastError, "shipped_before_enable");

  // An order shipped after enable is sent when due.
  seedShippedOrder(emailStore, { orderId: "9303", email: "fresh@example.com", shippedAtMs: T + DAY_MS, titles: ["NMN"] });
  now = T + 15 * DAY_MS;
  await runReviewRequestsJob({ ...deps(), env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET } });
  assert.deepEqual(
    sender.sent.map((m) => m.idempotencyKey).filter((k) => k?.startsWith("review-request/")),
    ["review-request/9302", "review-request/9303"],
  );
  assert.equal(reviewStore.sendingEnabledAt?.getTime(), T, "enable marker is never moved by later runs");
});

test("A-N5: job stops starting new sends once the wall-clock send budget is spent", async () => {
  const t0 = Date.UTC(2026, 10, 1, 14, 0, 0);
  const now = t0 + 14 * DAY_MS;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  reviewStore.sendingEnabledAt = new Date(t0 - DAY_MS);
  for (const id of ["9401", "9402", "9403"]) {
    seedShippedOrder(emailStore, { orderId: id, email: `c${id}@example.com`, shippedAtMs: t0, titles: ["NMN"] });
  }
  let wall = 0;
  const sender = new FakeSender();
  const originalSend = sender.send.bind(sender);
  sender.send = async (...args: Parameters<FakeSender["send"]>) => {
    wall += 25_000;
    return originalSend(...args);
  };
  const run = await runReviewRequestsJob({
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET },
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    sendBudgetMs: 40_000,
    elapsedClock: () => wall,
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal((run.body as { eligibleRequests: number }).eligibleRequests, 3);
  assert.equal(sender.sent.length, 2);
  // The unsent order has no claim, so tomorrow's run picks it up normally.
  assert.equal(emailStore.get("review_request", "9403"), undefined);
});

test("A-N8: unsubscribe body read is bounded (oversized body rejected without suppressing)", async () => {
  const t0 = Date.UTC(2026, 11, 13, 12, 0, 0);
  const emailStore = new MemoryStore(() => t0);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => t0);
  const token = signUnsubscribeToken({ orderId: "7101", issuedAtMs: t0 }, TOKEN_SECRET);
  const res = await handleUnsubscribePost(
    new Request("https://www.iqondaily.com/api/reviews/unsubscribe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, pad: "x".repeat(8192) }),
    }),
    { env: { REVIEW_TOKEN_SECRET: TOKEN_SECRET }, reviewStore, now: () => t0 },
  );
  assert.equal(res.status, 413);
  assert.equal(await reviewStore.isSuppressed({ orderId: "7101" }), false);

  // A normal form POST from the confirm page still works.
  const ok = await handleUnsubscribePost(
    new Request("https://www.iqondaily.com/api/reviews/unsubscribe", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    }),
    { env: { REVIEW_TOKEN_SECRET: TOKEN_SECRET }, reviewStore, now: () => t0 },
  );
  assert.equal(ok.status, 200);
  assert.equal(await reviewStore.isSuppressed({ orderId: "7101" }), true);
});

test("A-N2/A-N3: unsubscribe GET never mutates; review pages keep the token away from Meta and referrers", async () => {
  const page = readFileSync(new URL("../../app/review/unsubscribe/[token]/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /suppressReviewEmails|prismaReviewDataStore/);
  const client = readFileSync(new URL("../../app/review/unsubscribe/[token]/unsubscribe-client.tsx", import.meta.url), "utf8");
  assert.match(client, /<form method="post" action="\/api\/reviews\/unsubscribe"/);
  // No automatic POST on mount: the only fetch is inside the submit handler.
  assert.doesNotMatch(client, /useEffect\(\(\) => \{[^}]*postUnsubscribe/);
  for (const file of ["../../app/review/[token]/review-form.tsx", "../../app/review/unsubscribe/[token]/unsubscribe-client.tsx"]) {
    assert.match(readFileSync(new URL(file, import.meta.url), "utf8"), /stripReviewTokenFromUrl\(\)/);
  }
  const { default: nextConfig } = await import("../../next.config");
  const rules = (await nextConfig.headers!()) as { source: string; headers: { key: string; value: string }[] }[];
  for (const source of ["/review", "/review/:path*"]) {
    const rule = rules.find((r) => r.source === source && r.headers.some((h) => h.key === "Referrer-Policy"));
    assert.equal(rule?.headers.find((h) => h.key === "Referrer-Policy")?.value, "no-referrer", source);
  }
});

test("A-N9: rating must be a number or numeric string (boolean true is not a 1-star rating)", () => {
  const base = { token: "t".repeat(40), productId: "nmn", title: "", body: "Ten characters at least here.", displayName: "Sam M." };
  assert.equal(validateReviewSubmission({ ...base, rating: true }).ok, false);
  assert.equal(validateReviewSubmission({ ...base, rating: "" }).ok, false);
  assert.equal(validateReviewSubmission({ ...base, rating: 4 }).ok, true);
  assert.equal(validateReviewSubmission({ ...base, rating: "4" }).ok, true);
});

function historicalOrderFor(orderId: string, shippedAtMs: number, email: string): AdminHistoricalOrder {
  return {
    orderId,
    orderName: `#${orderId}`,
    email,
    customerId: null,
    firstName: "Sam",
    fullName: "Sam Morgan",
    test: false,
    cancelled: false,
    financialStatus: "paid",
    isRenewal: false,
    firstShippedAt: new Date(shippedAtMs),
    shippedLineItems: [creatineLine(`${orderId}01`)],
  };
}

const LIVE_ENV = { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: TOKEN_SECRET };

test("NEW-B1 (a): backfill seeds a webhook-shipped pre-enable order and the first live run sends it", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  const emailStore = new MemoryStore(() => T);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => T);
  const sender = new FakeSender();
  // The fulfillment webhook already wrote a shipping_confirmation row 20 days before enable.
  seedShippedOrder(emailStore, { orderId: "9601", email: "webhook@example.com", shippedAtMs: T - 20 * DAY_MS, titles: ["Creatine Monohydrate"] });

  const report = await runReviewBackfill({
    dryRun: false,
    now: new Date(T),
    reviewStore,
    fetchHistoricalOrders: async () => [historicalOrderFor("9601", T - 20 * DAY_MS, "webhook@example.com")],
  });
  assert.equal(report.alreadyInLedger, 0);
  assert.equal(report.enqueued, 1);

  const live = await runReviewRequestsJob({
    env: LIVE_ENV,
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(T),
    log: () => {},
  });
  const body = live.body as { sentRequests: number; skippedByReason: Record<string, number> };
  assert.equal(live.status, 200);
  assert.equal(body.sentRequests, 1);
  assert.equal(body.skippedByReason["request:shipped_before_enable"], undefined);
  assert.deepEqual(sender.sent.map((m) => m.idempotencyKey), ["review-request/9601"]);
  assert.equal(emailStore.get("review_request", "9601")?.status, "sent");
});

test("NEW-B1 (a2): backfill replaces a shipped_before_enable placeholder skip but keeps every other terminal request", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  let now = T;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "9621", email: "late@example.com", shippedAtMs: T - 20 * DAY_MS, titles: ["Creatine Monohydrate"] });
  seedShippedOrder(emailStore, { orderId: "9622", email: "gone@example.com", shippedAtMs: T - 20 * DAY_MS, titles: ["Creatine Monohydrate"] });
  const deps = () => ({
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(now),
    log: () => {},
  });

  // First live run without a backfill: both are pre-enable backlog and are skipped terminally.
  await runReviewRequestsJob({ ...deps(), env: LIVE_ENV });
  assert.equal(emailStore.get("review_request", "9621")?.lastError, "shipped_before_enable");
  // A request skipped for a real reason (here: cancelled) must stay terminal.
  Object.assign(emailStore.get("review_request", "9622")!, { lastError: "cancelled" });

  now = T + DAY_MS;
  const report = await runReviewBackfill({
    dryRun: false,
    now: new Date(now),
    reviewStore,
    fetchHistoricalOrders: async () => [
      historicalOrderFor("9621", T - 20 * DAY_MS, "late@example.com"),
      historicalOrderFor("9622", T - 20 * DAY_MS, "gone@example.com"),
    ],
  });
  assert.equal(report.enqueued, 1);
  assert.equal(report.alreadyInLedger, 1);
  assert.equal(emailStore.get("review_request", "9621"), undefined, "placeholder skip removed with the seed");
  assert.equal(emailStore.get("review_request", "9622")?.lastError, "cancelled");

  const live = await runReviewRequestsJob({ ...deps(), env: LIVE_ENV });
  assert.equal((live.body as { sentRequests: number }).sentRequests, 1);
  assert.deepEqual(sender.sent.map((m) => m.idempotencyKey), ["review-request/9621"]);
});

test("NEW-B1 (b): an order shipped 2h before the first live run is not marked skipped and is sent when due", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  let now = T;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  const sender = new FakeSender();
  // Shipped after the owner flipped REVIEW_REQUESTS_ENABLED but before the next daily cron run.
  seedShippedOrder(emailStore, { orderId: "9611", email: "fresh@example.com", shippedAtMs: T - 2 * 3600_000, titles: ["Creatine Monohydrate"] });
  const deps = () => ({
    env: LIVE_ENV,
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(now),
    log: () => {},
  });

  const first = await runReviewRequestsJob(deps());
  const firstBody = first.body as { skippedByReason: Record<string, number> };
  assert.equal(reviewStore.sendingEnabledAt?.getTime(), T);
  assert.equal(firstBody.skippedByReason["request:shipped_before_enable"], undefined);
  assert.equal(firstBody.skippedByReason["request:not_due_yet"], 1);
  assert.equal(emailStore.get("review_request", "9611"), undefined, "no terminal skip row");

  now = T + 14 * DAY_MS;
  const due = await runReviewRequestsJob(deps());
  assert.equal((due.body as { sentRequests: number }).sentRequests, 1);
  assert.deepEqual(sender.sent.map((m) => m.idempotencyKey), ["review-request/9611"]);
});

test("NEW-B1: REVIEW_REQUESTS_ENABLED_AT sets the backlog cutoff explicitly but never later than the first live run", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  const run = async (enabledAt: string | undefined, shippedDaysBefore: number) => {
    // First live run was at T; evaluate 20 days later, when the order is due.
    const now = T + 20 * DAY_MS;
    const emailStore = new MemoryStore(() => now);
    const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
    reviewStore.sendingEnabledAt = new Date(T);
    seedShippedOrder(emailStore, { orderId: "9631", shippedAtMs: T - shippedDaysBefore * DAY_MS, titles: ["NMN"] });
    const res = await runReviewRequestsJob({
      env: { ...LIVE_ENV, ...(enabledAt === undefined ? {} : { REVIEW_REQUESTS_ENABLED_AT: enabledAt }) },
      emailStore,
      reviewStore,
      sender: new FakeSender(),
      imageLookup: null,
      orderStatusLookup: paidLookup(),
      now: () => new Date(now),
      log: () => {},
    });
    return (res.body as { skippedByReason: Record<string, number> }).skippedByReason["request:shipped_before_enable"] ?? 0;
  };
  // Default grace: 48h before the first live run.
  assert.equal(await run(undefined, 1.5), 0);
  assert.equal(await run(undefined, 3), 1);
  // Explicit flip time 5 days earlier: an order shipped 3 days ago is not backlog, 6 days ago is.
  const fiveDaysAgo = new Date(T - 5 * DAY_MS).toISOString();
  assert.equal(await run(fiveDaysAgo, 3), 0);
  assert.equal(await run(fiveDaysAgo, 6), 1);
  // A value later than the first live run is clamped to it; garbage falls back to the grace.
  assert.equal(await run(new Date(T + 10 * DAY_MS).toISOString(), 1), 1);
  assert.equal(await run("not-a-date", 1.5), 0);
  // A typo far in the past is clamped to 7 days before the first live run.
  assert.equal(await run("2025-01-01T00:00:00Z", 6), 0);
  assert.equal(await run("2025-01-01T00:00:00Z", 8), 1);
});

test("NEW-B1 (review): a split shipment straddling the cutoff is still seeded; NULL sent_at uses created_at", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  let now = T;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  reviewStore.sendingEnabledAt = new Date(T); // first live run at T, cutoff T-48h
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "9651", email: "split@example.com", shippedAtMs: T - 20 * DAY_MS, titles: ["Creatine Monohydrate"] });
  // Second part ships after the cutoff.
  const part1 = emailStore.get("shipping_confirmation", "ful_9651")!;
  emailStore.rows.set("shipping_confirmation:ful_9651b", { ...part1, dedupeKey: "ful_9651b", createdAt: T + DAY_MS, claimedAt: T + DAY_MS });
  // Post-cutoff single shipment: handled by the job without a seed.
  seedShippedOrder(emailStore, { orderId: "9652", email: "post@example.com", shippedAtMs: T + DAY_MS, titles: ["Creatine Monohydrate"] });

  assert.deepEqual(
    [...ordersHandledWithoutBackfill(
      [
        { orderId: "x", kind: "shipping_confirmation", status: "sent", lastError: null, sentAt: null, createdAt: new Date(T) },
        { orderId: "y", kind: "shipping_confirmation", status: "sent", lastError: null, sentAt: null, createdAt: new Date(T - 3 * DAY_MS) },
      ],
      new Date(T - 2 * DAY_MS),
    )],
    ["x"],
  );

  now = T + 2 * DAY_MS;
  const report = await runReviewBackfill({
    dryRun: false,
    now: new Date(now),
    reviewStore,
    fetchHistoricalOrders: async () => [
      historicalOrderFor("9651", T - 20 * DAY_MS, "split@example.com"),
      historicalOrderFor("9652", T + DAY_MS, "post@example.com"),
    ],
  });
  assert.equal(report.enqueued, 1);
  assert.equal(report.alreadyInLedger, 1);
  assert.deepEqual([...reviewStore.backfills.keys()], ["9651"]);

  const live = await runReviewRequestsJob({
    env: LIVE_ENV,
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(now),
    log: () => {},
  });
  assert.equal((live.body as { sentRequests: number }).sentRequests, 1);
  assert.deepEqual(sender.sent.map((m) => m.idempotencyKey), ["review-request/9651"]);
});

test("NEW-B1 (review): a placeholder written by a cron run racing an earlier seed is repaired by re-running backfill", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  const now = T + DAY_MS;
  const emailStore = new MemoryStore(() => now);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => now);
  reviewStore.sendingEnabledAt = new Date(T);
  const sender = new FakeSender();
  seedShippedOrder(emailStore, { orderId: "9661", email: "race@example.com", shippedAtMs: T - 20 * DAY_MS, titles: ["Creatine Monohydrate"] });
  // Race outcome: seed committed, but the job (working from a stale candidate list) wrote the placeholder.
  seedBackfill(reviewStore, { orderId: "9661", isRenewal: false, shippedAtMs: T - 20 * DAY_MS, createdAtMs: now, email: "race@example.com" });
  emailStore.rows.set("review_request:9661", {
    kind: "review_request", dedupeKey: "9661", orderId: "9661", status: "skipped", attempts: 1, claimToken: null,
    claimedAt: now, createdAt: now, sendUncertain: false, messageId: null, lastError: "shipped_before_enable", snapshot: null,
  });

  const report = await runReviewBackfill({
    dryRun: false,
    now: new Date(now),
    reviewStore,
    fetchHistoricalOrders: async () => [historicalOrderFor("9661", T - 20 * DAY_MS, "race@example.com")],
  });
  assert.equal(report.enqueued, 1);
  assert.equal(emailStore.get("review_request", "9661"), undefined);
  assert.equal(reviewStore.backfills.size, 1);

  const live = await runReviewRequestsJob({
    env: LIVE_ENV,
    emailStore,
    reviewStore,
    sender,
    imageLookup: null,
    orderStatusLookup: paidLookup(),
    now: () => new Date(now),
    log: () => {},
  });
  assert.deepEqual(sender.sent.map((m) => m.idempotencyKey), ["review-request/9661"]);
  assert.equal((live.body as { sentRequests: number }).sentRequests, 1);
});

test("B-NB2: backfill resolves a shipped line by its Shopify product handle when the title does not match the catalog", async () => {
  const T = Date.UTC(2026, 11, 14, 14, 0, 0);
  const order = mapAdminBackfillOrder({
    id: "gid://shopify/Order/9641",
    name: "#9641",
    email: "handle@example.com",
    test: false,
    displayFinancialStatus: "PAID",
    fulfillments: [
      {
        status: "SUCCESS",
        createdAt: new Date(T - 20 * DAY_MS).toISOString(),
        trackingInfo: [{ number: "1Z999AA10123456784" }],
        fulfillmentLineItems: {
          nodes: [
            {
              quantity: 1,
              lineItem: {
                id: "gid://shopify/LineItem/964101",
                title: "Starter Bundle Item",
                currentQuantity: 1,
                product: { id: "gid://shopify/Product/1", handle: "creatine-monohydrate" },
              },
            },
          ],
        },
      },
    ],
  });
  assert.equal(order?.shippedLineItems[0]?.productHandle, "creatine-monohydrate");
  const emailStore = new MemoryStore(() => T);
  const reviewStore = new MemoryReviewDataStore(emailStore, () => T);
  const report = await runReviewBackfill({ dryRun: false, now: new Date(T), reviewStore, fetchHistoricalOrders: async () => [order!] });
  assert.equal(report.ineligibleByReason.no_eligible_products, undefined);
  assert.equal(report.enqueued, 1);
});
