import { randomUUID } from "node:crypto";
import { hashEmailForSuppression, formatDefaultDisplayName } from "../../lib/reviews/config";
import { groupLedgerCandidates, ordersHandledWithoutBackfill, BACKLOG_SKIP_REASON, type ReviewDataStore, type StoredProductReview, type UpsertReviewInput, type UpsertReviewResult, type BackfillOrderSeed, type ReviewStatus, type ModerationRejectionReason, type RawLedgerEntry, type RecentReviewRequestRecord, type ReviewEmailLedgerSnapshot } from "../../lib/reviews/store";
import type { OrderStatusLookup, OrderLiveStatus } from "../../lib/reviews/shopify-orders";
import { MemoryStore } from "../orders/memory";
/** In-memory ReviewDataStore connected directly to `MemoryStore` ledger rows. */
export class MemoryReviewDataStore implements ReviewDataStore {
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
export function paidLookup(calls: string[][] = []): OrderStatusLookup {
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

export function seedShippedOrder(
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
