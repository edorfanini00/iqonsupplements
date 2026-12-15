import type { PrismaClient } from "@prisma/client";
import type { EmailLineItem, OrderSnapshot, ShipmentDetails } from "../orders/emails/types";
import type { EmailStatus, ShipmentLedgerSnapshot } from "../orders/webhooks/store";
import { formatDefaultDisplayName, hashEmailForSuppression, normalizeCustomerEmail } from "./config";

export type ReviewStatus = "pending" | "published" | "rejected";

/**
 * FTC 16 CFR Part 465 compliant objective rejection reasons only.
 * Sentiment, star rating, or product dissatisfaction are never valid rejection reasons.
 */
export const OBJECTIVE_REJECTION_REASONS = [
  "profanity_or_harassment",
  "personal_data",
  "off_topic",
  "spam",
  "disease_or_medical_claim",
] as const;

export type ModerationRejectionReason = (typeof OBJECTIVE_REJECTION_REASONS)[number];

export function isObjectiveRejectionReason(value: unknown): value is ModerationRejectionReason {
  return typeof value === "string" && (OBJECTIVE_REJECTION_REASONS as readonly string[]).includes(value);
}

export interface StoredProductReview {
  id: string;
  productId: string;
  orderId: string;
  rating: number;
  title: string;
  body: string;
  displayName: string;
  verifiedPurchase: boolean;
  status: ReviewStatus;
  moderationFlags: string[];
  rejectionReason: string | null;
  publishedAt: Date | null;
  moderatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertReviewInput {
  orderId: string;
  productId: string;
  rating: number;
  title: string;
  body: string;
  displayName: string;
  status: "published" | "pending";
  moderationFlags: string[];
}

export type UpsertReviewResult =
  | { outcome: "created" | "updated" | "unchanged"; review: StoredProductReview }
  | { outcome: "locked_rejected"; review: StoredProductReview };

/** Stored in supplements_transactional_emails.snapshot for review_request and review_reminder rows. */
export interface ReviewEmailLedgerSnapshot {
  orderId: string;
  orderName: string;
  email: string;
  emailHash: string;
  customerId?: string | null;
  firstName: string | null;
  defaultDisplayName: string;
  productIds: string[];
  products: {
    productId: string;
    title: string;
    variantTitle: string | null;
    imageUrl: string | null;
  }[];
  /** Present once rendered so uncertain retries replay the exact body for Resend's 24h key window. */
  rendered?: {
    subject: string;
    preheader: string;
    html: string;
    text: string;
    unsubscribeApiUrl: string;
  };
}

/** Stored in supplements_transactional_emails (kind = "review_backfill") when backfilling pre-webhook orders. */
export interface BackfillOrderSeed {
  orderId: string;
  orderName: string;
  email: string;
  customerId?: string | null;
  firstName: string | null;
  fullName: string | null;
  test: boolean;
  isRenewal: boolean;
  firstShippedAt: string; // ISO UTC timestamp
  lineItems: EmailLineItem[];
}

export interface LedgerEmailState {
  status: EmailStatus;
  lastError: string | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  sendUncertain: boolean;
  snapshot: unknown;
}

export interface ObservedShipmentState {
  status: "observed" | "observed_inactive";
  snapshot: unknown;
}
export interface LedgerOrderCandidate {
  orderId: string;
  orderConfirmation: LedgerEmailState | null;
  orderObservation?: { snapshot: unknown } | null;
  observedShipments?: ObservedShipmentState[];
  shipments: LedgerEmailState[];
  backfillSeed: BackfillOrderSeed | null;
  reviewRequest: LedgerEmailState | null;
  reviewReminder: LedgerEmailState | null;
}

export interface RecentReviewRequestRecord {
  orderId: string;
  emailHash: string | null;
  customerId: string | null;
  productIds: string[];
  sentAt: Date;
  status: EmailStatus;
}

export interface OrderRecipientContext {
  orderId: string;
  email: string | null;
  emailHash: string | null;
  firstName: string | null;
  fullName: string | null;
  defaultDisplayName: string;
}

export interface RateLimitCheck {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface ReviewDataStore {
  upsertReview(input: UpsertReviewInput): Promise<UpsertReviewResult>;
  listReviewsForOrder(orderId: string): Promise<StoredProductReview[]>;
  hasAnyReviewForOrder(orderId: string): Promise<boolean>;
  listPublishedReviews(opts?: { productId?: string; productIds?: string[]; limit?: number }): Promise<StoredProductReview[]>;
  listModerationQueue(opts?: { status?: ReviewStatus; limit?: number }): Promise<StoredProductReview[]>;
  approveReview(id: string): Promise<StoredProductReview | null>;
  rejectReview(id: string, reason: ModerationRejectionReason): Promise<StoredProductReview | null>;
  suppressReviewEmails(input: { orderId: string; emailHash?: string | null; source: string }): Promise<void>;
  isSuppressed(input: { orderId: string; emailHash?: string | null }): Promise<boolean>;
  checkRateLimit(key: string, maxCount: number, windowMs: number): Promise<RateLimitCheck>;
  /**
   * Distinct order ids with a shipment, backfill seed or in-flight review_request inside the
   * lookback window, oldest first, excluding orders whose review lifecycle is complete.
   */
  listCandidateOrders(sinceDate: Date, futureOnly?: Date): Promise<LedgerOrderCandidate[]>;
  /** When live review sending was first enabled, or null if it never has been. */
  getReviewSendingEnabledAt(): Promise<Date | null>;
  /** Records the first enable time (insert-if-absent) and returns the stored value. */
  recordReviewSendingEnabled(at: Date): Promise<Date>;
  listRecentReviewRequests(sinceDate: Date): Promise<RecentReviewRequestRecord[]>;
  getOrderRecipientContext(orderId: string): Promise<OrderRecipientContext | null>;
  /**
   * Writes a `review_backfill` seed unless the order is already handled
   * (`ordersHandledWithoutBackfill`). In the same transaction it deletes a placeholder
   * `review_request` skipped only as `shipped_before_enable`, so the order is scanned and
   * evaluated again. Returns "enqueued" when it seeded or re-armed the order.
   */
  enqueueBackfillOrder(seed: BackfillOrderSeed, backlogCutoff: Date | null): Promise<"enqueued" | "already_exists">;
  /** Subset of `orderIds` the review lifecycle already handles without a seed (see `ordersHandledWithoutBackfill`). */
  findOrdersInLedger(orderIds: string[], backlogCutoff: Date | null): Promise<Set<string>>;
}

/** Max distinct orders scanned per job run. */
export const CANDIDATE_SCAN_LIMIT = 1000;
/**
 * Ledger row recording the first live (kill switch on) run. Orders that shipped before it are the
 * pre-enable backlog and are not emailed unless explicitly seeded by the backfill script.
 */
export const REVIEW_ENABLED_MARKER_KIND = "review_requests_enabled";
export const REVIEW_ENABLED_MARKER_KEY = "first_enabled";

/** `review_request.last_error` of the terminal skip given to pre-enable backlog orders. */
export const BACKLOG_SKIP_REASON = "shipped_before_enable";

export type BackfillLedgerRow = {
  orderId: string | null;
  kind: string;
  status: string;
  lastError: string | null;
  sentAt: Date | null;
  createdAt: Date;
};

const BACKFILL_LEDGER_KINDS = ["review_backfill", "review_request", "shipping_confirmation"];

function isBacklogPlaceholder(row: BackfillLedgerRow): boolean {
  return row.kind === "review_request" && row.status === "skipped" && row.lastError === BACKLOG_SKIP_REASON;
}

/**
 * Orders (among `rows`' order ids) whose review lifecycle needs no backfill seed:
 *  - a `review_request` row other than the `shipped_before_enable` placeholder skip, or
 *  - no placeholder, and either a `review_backfill` seed or an EARLIEST delivered shipment at or
 *    after the backlog cutoff (the job uses the earliest shipment, so a later part-shipment
 *    after the cutoff does not make a pre-cutoff order "handled").
 * Pre-cutoff webhook shipments therefore never block seeding, and a placeholder always lets
 * backfill re-arm the order (including one that already has a seed after a backfill/job race).
 */
export function ordersHandledWithoutBackfill(rows: BackfillLedgerRow[], backlogCutoff: Date | null): Set<string> {
  type Facts = { request: boolean; placeholder: boolean; seed: boolean; firstShippedMs: number | null };
  const byOrder = new Map<string, Facts>();
  for (const row of rows) {
    if (!row.orderId) continue;
    const f = byOrder.get(row.orderId) ?? { request: false, placeholder: false, seed: false, firstShippedMs: null };
    byOrder.set(row.orderId, f);
    if (row.kind === "review_backfill") f.seed = true;
    else if (row.kind === "review_request") {
      if (isBacklogPlaceholder(row)) f.placeholder = true;
      else f.request = true;
    } else if (row.kind === "shipping_confirmation" && (row.status === "sent" || row.status === "sent_unconfirmed")) {
      const ms = (row.sentAt ?? row.createdAt).getTime();
      if (f.firstShippedMs === null || ms < f.firstShippedMs) f.firstShippedMs = ms;
    }
  }
  const handled = new Set<string>();
  for (const [orderId, f] of byOrder) {
    const shippedAfterCutoff =
      backlogCutoff !== null && f.firstShippedMs !== null && f.firstShippedMs >= backlogCutoff.getTime();
    if (f.request || (!f.placeholder && (f.seed || shippedAfterCutoff))) handled.add(orderId);
  }
  return handled;
}

function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { code?: string }).code === "P2002";
}

function parseFlags(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function mapPrismaReview(row: {
  id: string;
  productId: string;
  orderId: string;
  rating: number;
  title: string;
  body: string;
  displayName: string;
  verifiedPurchase: boolean;
  status: string;
  moderationFlags: unknown;
  rejectionReason: string | null;
  publishedAt: Date | null;
  moderatedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): StoredProductReview {
  return {
    id: row.id,
    productId: row.productId,
    orderId: row.orderId,
    rating: row.rating,
    title: row.title,
    body: row.body,
    displayName: row.displayName,
    verifiedPurchase: row.verifiedPurchase,
    status: row.status as ReviewStatus,
    moderationFlags: parseFlags(row.moderationFlags),
    rejectionReason: row.rejectionReason,
    publishedAt: row.publishedAt,
    moderatedAt: row.moderatedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function extractRecipientFromSnapshots(
  orderId: string,
  snapshots: { kind: string; snapshot: unknown }[],
): OrderRecipientContext | null {
  if (!snapshots.length) return null;
  let email: string | null = null;
  let emailHash: string | null = null;
  let firstName: string | null = null;
  let fullName: string | null = null;
  let explicitDisplay: string | null = null;

  for (const { kind, snapshot } of snapshots) {
    if (!snapshot || typeof snapshot !== "object") continue;
    if (kind === "review_request" || kind === "review_reminder") {
      const s = snapshot as Partial<ReviewEmailLedgerSnapshot>;
      email ??= normalizeCustomerEmail(s.email);
      if (typeof s.emailHash === "string" && s.emailHash) emailHash ??= s.emailHash;
      if (typeof s.firstName === "string" && s.firstName) firstName ??= s.firstName;
      if (typeof s.defaultDisplayName === "string" && s.defaultDisplayName) explicitDisplay ??= s.defaultDisplayName;
    } else if (kind === "order_confirmation" || kind === "order_observation") {
      const s = snapshot as Partial<OrderSnapshot>;
      email ??= normalizeCustomerEmail(s.email);
      if (typeof s.firstName === "string" && s.firstName) firstName ??= s.firstName;
      if (s.shippingAddress?.name) fullName ??= s.shippingAddress.name;
    } else if (kind === "shipping_confirmation") {
      const s = (snapshot as Partial<ShipmentLedgerSnapshot>)?.shipment as Partial<ShipmentDetails> | undefined;
      if (s && typeof s === "object") {
        email ??= normalizeCustomerEmail(s.email);
        if (typeof s.firstName === "string" && s.firstName) firstName ??= s.firstName;
        if (s.shippingAddress?.name) fullName ??= s.shippingAddress.name;
      }
    } else if (kind === "review_backfill") {
      const s = snapshot as Partial<BackfillOrderSeed>;
      email ??= normalizeCustomerEmail(s.email);
      if (typeof s.firstName === "string" && s.firstName) firstName ??= s.firstName;
      if (typeof s.fullName === "string" && s.fullName) fullName ??= s.fullName;
    }
  }

  if (email && !emailHash) emailHash = hashEmailForSuppression(email);
  const defaultDisplayName = explicitDisplay || formatDefaultDisplayName(firstName, fullName);
  return { orderId, email, emailHash, firstName, fullName, defaultDisplayName };
}

export function prismaReviewDataStore(
  prisma: PrismaClient,
  now: () => Date = () => new Date(),
): ReviewDataStore {
  return {
    async upsertReview(input) {
      const at = now();
      const applyExisting = async (): Promise<UpsertReviewResult | null> => {
        const existing = await prisma.productReview.findUnique({
          where: { orderId_productId: { orderId: input.orderId, productId: input.productId } },
        });
        if (!existing) return null;
        if (existing.status === "rejected" && existing.moderatedAt !== null) {
          return { outcome: "locked_rejected", review: mapPrismaReview(existing) };
        }
        if (
          existing.rating === input.rating &&
          existing.title === input.title &&
          existing.body === input.body &&
          existing.displayName === input.displayName
        ) {
          return { outcome: "unchanged", review: mapPrismaReview(existing) };
        }
        const updated = await prisma.productReview.update({
          where: { id: existing.id },
          data: {
            rating: input.rating,
            title: input.title,
            body: input.body,
            displayName: input.displayName,
            status: input.status,
            moderationFlags: input.moderationFlags,
            rejectionReason: null,
            moderatedAt: null,
            publishedAt: input.status === "published" ? existing.publishedAt ?? at : null,
            updatedAt: at,
          },
        });
        return { outcome: "updated", review: mapPrismaReview(updated) };
      };

      const pre = await applyExisting();
      if (pre) return pre;

      try {
        const created = await prisma.productReview.create({
          data: {
            orderId: input.orderId,
            productId: input.productId,
            rating: input.rating,
            title: input.title,
            body: input.body,
            displayName: input.displayName,
            verifiedPurchase: true,
            status: input.status,
            moderationFlags: input.moderationFlags,
            publishedAt: input.status === "published" ? at : null,
            createdAt: at,
            updatedAt: at,
          },
        });
        return { outcome: "created", review: mapPrismaReview(created) };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const raced = await applyExisting();
        if (raced) return raced;
        throw error;
      }
    },

    async listReviewsForOrder(orderId) {
      const rows = await prisma.productReview.findMany({
        where: { orderId },
        orderBy: { createdAt: "asc" },
      });
      return rows.map(mapPrismaReview);
    },

    async hasAnyReviewForOrder(orderId) {
      const count = await prisma.productReview.count({ where: { orderId } });
      return count > 0;
    },

    async listPublishedReviews(opts = {}) {
      const where: Record<string, unknown> = { status: "published" };
      if (opts.productId) where.productId = opts.productId;
      else if (opts.productIds) where.productId = { in: opts.productIds };
      const rows = await prisma.productReview.findMany({
        where,
        orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
        take: opts.limit ?? 200,
      });
      return rows.map(mapPrismaReview);
    },

    async listModerationQueue(opts = {}) {
      const rows = await prisma.productReview.findMany({
        where: opts.status ? { status: opts.status } : undefined,
        orderBy: { createdAt: "asc" },
        take: opts.limit ?? 200,
      });
      return rows.map(mapPrismaReview);
    },

    async approveReview(id) {
      const at = now();
      const existing = await prisma.productReview.findUnique({ where: { id } });
      if (!existing) return null;
      const updated = await prisma.productReview.update({
        where: { id },
        data: {
          status: "published",
          rejectionReason: null,
          publishedAt: existing.publishedAt ?? at,
          moderatedAt: at,
          updatedAt: at,
        },
      });
      return mapPrismaReview(updated);
    },

    async rejectReview(id, reason) {
      const at = now();
      const existing = await prisma.productReview.findUnique({ where: { id } });
      if (!existing) return null;
      const updated = await prisma.productReview.update({
        where: { id },
        data: {
          status: "rejected",
          rejectionReason: reason,
          publishedAt: null,
          moderatedAt: at,
          updatedAt: at,
        },
      });
      return mapPrismaReview(updated);
    },

    async suppressReviewEmails({ orderId, emailHash, source }) {
      const at = now();
      const keys = [`order:${orderId}`, ...(emailHash ? [`email:${emailHash}`] : [])];
      for (const scopeKey of keys) {
        await prisma.reviewEmailSuppression.upsert({
          where: { scopeKey },
          create: { scopeKey, source, createdAt: at },
          update: {},
        });
      }
    },

    async isSuppressed({ orderId, emailHash }) {
      const keys = [`order:${orderId}`, ...(emailHash ? [`email:${emailHash}`] : [])];
      const count = await prisma.reviewEmailSuppression.count({
        where: { scopeKey: { in: keys } },
      });
      return count > 0;
    },

    async checkRateLimit(key, maxCount, windowMs) {
      const at = now();
      const nextExpiry = new Date(at.getTime() + windowMs);
      // Opportunistically clear expired rows occasionally without blocking on errors.
      await prisma.reviewRateLimit.deleteMany({ where: { key, expiresAt: { lte: at } } });
      try {
        await prisma.reviewRateLimit.create({
          data: { key, count: 1, expiresAt: nextExpiry },
        });
        return { allowed: true, remaining: Math.max(0, maxCount - 1), retryAfterSec: 0 };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
      const updated = await prisma.reviewRateLimit.update({
        where: { key },
        data: { count: { increment: 1 } },
      });
      if (updated.expiresAt.getTime() <= at.getTime()) {
        const reset = await prisma.reviewRateLimit.update({
          where: { key },
          data: { count: 1, expiresAt: nextExpiry },
        });
        return { allowed: reset.count <= maxCount, remaining: Math.max(0, maxCount - reset.count), retryAfterSec: 0 };
      }
      const allowed = updated.count <= maxCount;
      const retryAfterSec = allowed ? 0 : Math.max(1, Math.ceil((updated.expiresAt.getTime() - at.getTime()) / 1000));
      return { allowed, remaining: Math.max(0, maxCount - updated.count), retryAfterSec };
    },

    async listCandidateOrders(sinceDate, futureOnly) {
      // Distinct order ids, oldest trigger first, skipping orders whose review lifecycle is
      // finished (request skipped, or reminder sent/skipped/sent_unconfirmed). Completed orders
      // can therefore never crowd newly due orders out of the capped scan. created_at is a UTC
      // TIMESTAMP(3), so the bound is converted explicitly instead of relying on session TimeZone.
      const futureCutoff = (futureOnly ?? sinceDate).toISOString();
      const triggerRows = await prisma.$queryRaw<{ order_id: string }[]>`
        SELECT t."order_id"
        FROM "supplements_transactional_emails" t
        WHERE t."order_id" IS NOT NULL
          AND t."created_at" >= (${sinceDate.toISOString()}::timestamptz AT TIME ZONE 'UTC')
          AND (
            (t."kind" = 'shipping_confirmation' AND t."status" IN ('sent', 'sent_unconfirmed'))
            OR (t."kind" = 'fulfillment_observation' AND t."status" = 'observed')
            OR t."kind" = 'review_backfill'
            OR (t."kind" = 'review_request' AND t."status" IN ('sent', 'sent_unconfirmed', 'failed', 'sending'))
          )
          AND (${!futureOnly} OR EXISTS (
            SELECT 1 FROM "supplements_transactional_emails" observed
            WHERE observed."order_id" = t."order_id" AND observed."kind" = 'order_observation'
              AND observed."status" = 'observed'
              AND observed."created_at" >= (${futureCutoff}::timestamptz AT TIME ZONE 'UTC')
          ))
          AND NOT EXISTS (
            SELECT 1
            FROM "supplements_transactional_emails" done
            WHERE done."order_id" = t."order_id"
              AND (
                (done."kind" = 'review_request' AND done."status" = 'skipped')
                OR (done."kind" = 'review_reminder' AND done."status" IN ('sent', 'skipped', 'sent_unconfirmed'))
              )
          )
        GROUP BY t."order_id"
        ORDER BY MIN(t."created_at") ASC, t."order_id" ASC
        LIMIT ${CANDIDATE_SCAN_LIMIT}
      `;
      const orderIds = triggerRows.map((r) => r.order_id);
      if (!orderIds.length) return [];

      const allRows = await prisma.transactionalEmail.findMany({
        where: { orderId: { in: orderIds } },
        orderBy: { createdAt: "asc" },
      });

      return groupLedgerCandidates(orderIds, allRows.map((row) => ({
        kind: row.kind,
        orderId: row.orderId ?? "",
        status: row.status as EmailStatus,
        lastError: row.lastError,
        sentAt: row.sentAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        sendUncertain: row.sendUncertain,
        snapshot: row.snapshot,
      })));
    },

    async getReviewSendingEnabledAt() {
      const row = await prisma.transactionalEmail.findUnique({
        where: { kind_dedupeKey: { kind: REVIEW_ENABLED_MARKER_KIND, dedupeKey: REVIEW_ENABLED_MARKER_KEY } },
        select: { createdAt: true },
      });
      return row?.createdAt ?? null;
    },

    async recordReviewSendingEnabled(at) {
      try {
        const created = await prisma.transactionalEmail.create({
          data: {
            kind: REVIEW_ENABLED_MARKER_KIND,
            dedupeKey: REVIEW_ENABLED_MARKER_KEY,
            orderId: null,
            status: "skipped",
            attempts: 1,
            lastError: "review_sending_enabled_marker",
            createdAt: at,
          },
          select: { createdAt: true },
        });
        return created.createdAt;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const existing = await prisma.transactionalEmail.findUniqueOrThrow({
          where: { kind_dedupeKey: { kind: REVIEW_ENABLED_MARKER_KIND, dedupeKey: REVIEW_ENABLED_MARKER_KEY } },
          select: { createdAt: true },
        });
        return existing.createdAt;
      }
    },

    async listRecentReviewRequests(sinceDate) {
      const rows = await prisma.transactionalEmail.findMany({
        where: {
          kind: "review_request",
          status: { in: ["sent", "sending", "sent_unconfirmed"] },
          createdAt: { gte: sinceDate },
        },
        orderBy: { createdAt: "desc" },
        take: 2000,
      });
      return rows.map((row) => {
        const snap = (row.snapshot ?? {}) as Partial<ReviewEmailLedgerSnapshot>;
        const normalizedEmail = normalizeCustomerEmail(snap.email);
        const emailHash =
          (typeof snap.emailHash === "string" && snap.emailHash) ||
          (normalizedEmail ? hashEmailForSuppression(normalizedEmail) : null);
        return {
          orderId: row.orderId ?? row.dedupeKey,
          emailHash,
          customerId: typeof snap.customerId === "string" ? snap.customerId : null,
          productIds: Array.isArray(snap.productIds) ? snap.productIds.filter((p): p is string => typeof p === "string") : [],
          sentAt: row.sentAt ?? row.createdAt,
          status: row.status as EmailStatus,
        };
      });
    },

    async getOrderRecipientContext(orderId) {
      const rows = await prisma.transactionalEmail.findMany({
        where: { orderId },
        select: { kind: true, snapshot: true },
        orderBy: { createdAt: "desc" },
      });
      return extractRecipientFromSnapshots(orderId, rows);
    },

    async findOrdersInLedger(orderIds, backlogCutoff) {
      if (!orderIds.length) return new Set<string>();
      const rows = await prisma.transactionalEmail.findMany({
        where: { orderId: { in: orderIds }, kind: { in: BACKFILL_LEDGER_KINDS } },
        select: { orderId: true, kind: true, status: true, lastError: true, sentAt: true, createdAt: true },
      });
      return ordersHandledWithoutBackfill(rows, backlogCutoff);
    },

    async enqueueBackfillOrder(seed, backlogCutoff) {
      const at = now();
      try {
        return await prisma.$transaction(async (tx) => {
          const rows = await tx.transactionalEmail.findMany({
            where: { orderId: seed.orderId, kind: { in: BACKFILL_LEDGER_KINDS } },
            select: { orderId: true, kind: true, status: true, lastError: true, sentAt: true, createdAt: true },
          });
          if (ordersHandledWithoutBackfill(rows, backlogCutoff).has(seed.orderId)) return "already_exists" as const;
          // Re-arm the order: drop the placeholder skip so the candidate scan and eligibility see it again.
          await tx.transactionalEmail.deleteMany({
            where: {
              kind: "review_request",
              dedupeKey: seed.orderId,
              orderId: seed.orderId,
              status: "skipped",
              lastError: BACKLOG_SKIP_REASON,
            },
          });
          // A seed may already exist if a cron run wrote the placeholder after an earlier seed
          // (backfill/job race); removing the placeholder is then the whole repair.
          if (!rows.some((r) => r.kind === "review_backfill")) {
            await tx.transactionalEmail.create({
              data: {
                kind: "review_backfill",
                dedupeKey: seed.orderId,
                orderId: seed.orderId,
                status: "skipped",
                attempts: 1,
                lastError: "backfill_seed",
                snapshot: JSON.parse(JSON.stringify(seed)) as object,
                createdAt: at,
              },
            });
          }
          return "enqueued" as const;
        });
      } catch (error) {
        // A concurrent seed for the same order rolls this transaction back (placeholder kept).
        if (isUniqueViolation(error)) return "already_exists";
        throw error;
      }
    },
  };
}

export interface RawLedgerEntry {
  kind: string;
  orderId: string;
  status: EmailStatus;
  lastError: string | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  sendUncertain: boolean;
  snapshot: unknown;
}

export function groupLedgerCandidates(orderIds: string[], entries: RawLedgerEntry[]): LedgerOrderCandidate[] {
  const byOrder = new Map<string, LedgerOrderCandidate>();
  for (const orderId of orderIds) {
    byOrder.set(orderId, {
      orderId,
      orderConfirmation: null,
      shipments: [],
      backfillSeed: null,
      reviewRequest: null,
      reviewReminder: null,
    });
  }
  for (const row of entries) {
    const bucket = byOrder.get(row.orderId);
    if (!bucket) continue;
    if (row.kind === "order_observation" && (row.status as string) === "observed") {
      bucket.orderObservation = { snapshot: row.snapshot };
      continue;
    }
    if (row.kind === "fulfillment_observation") {
      (bucket.observedShipments ??= []).push({ status: row.status as unknown as ObservedShipmentState["status"], snapshot: row.snapshot });
      continue;
    }
    const state: LedgerEmailState = {
      status: row.status,
      lastError: row.lastError,
      sentAt: row.sentAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      sendUncertain: row.sendUncertain,
      snapshot: row.snapshot,
    };
    if (row.kind === "order_confirmation") bucket.orderConfirmation = state;
    else if (row.kind === "shipping_confirmation") bucket.shipments.push(state);
    else if (row.kind === "review_backfill" && row.snapshot && typeof row.snapshot === "object") {
      bucket.backfillSeed = row.snapshot as BackfillOrderSeed;
    } else if (row.kind === "review_request") bucket.reviewRequest = state;
    else if (row.kind === "review_reminder") bucket.reviewReminder = state;
  }
  return [...byOrder.values()];
}

export { extractRecipientFromSnapshots };
