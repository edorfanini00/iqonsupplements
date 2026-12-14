/**
 * One-off backfill for past eligible IQON Daily orders.
 *
 * Defaults strictly to `dryRun: true` and returns counts only (zero customer PII).
 * When `dryRun: false` (`--apply` on the CLI), writes `review_backfill` seed rows
 * into `supplements_transactional_emails` without sending any email directly; the
 * daily `/api/jobs/review-requests` job then sends them once `REVIEW_REQUESTS_ENABLED=true`.
 */
import {
  DAY_MS,
  REVIEW_MAX_SHIPMENT_AGE_DAYS,
  REVIEW_RENEWAL_COOLDOWN_DAYS,
  hashEmailForSuppression,
  normalizeCustomerEmail,
  reviewBacklogCutoff,
  type Env,
} from "./config";
import { resolveCatalogProductForLine } from "./eligibility";
import type { AdminHistoricalOrder, BackfillLineItem } from "./shopify-orders";
import type { BackfillOrderSeed, RecentReviewRequestRecord, ReviewDataStore } from "./store";

export interface BackfillOptions {
  dryRun?: boolean; // defaults to true!
  sinceDays?: number;
  now?: Date;
  reviewStore: ReviewDataStore;
  fetchHistoricalOrders: (opts: { sinceDate: Date; maxOrders?: number }) => Promise<AdminHistoricalOrder[]>;
  maxOrders?: number;
  /** Reads REVIEW_REQUESTS_ENABLED_AT for the backlog cutoff (defaults to process.env). */
  env?: Env;
}

export interface BackfillCountsReport {
  dryRun: boolean;
  sinceDays: number;
  scannedShopifyOrders: number;
  existingLedgerCandidates: number;
  eligibleToEnqueue: number;
  enqueued: number;
  alreadyInLedger: number;
  ineligibleByReason: Record<string, number>;
}

/** Shopify's product handle wins over title matching, as in the live job. */
const catalogProductFor = (line: BackfillLineItem) => resolveCatalogProductForLine(line, line.productHandle);

function inc(map: Record<string, number>, key: string) {
  map[key] = (map[key] ?? 0) + 1;
}

export async function runReviewBackfill(opts: BackfillOptions): Promise<BackfillCountsReport> {
  const dryRun = opts.dryRun !== false; // MUST default to true
  const now = opts.now ?? new Date();
  const sinceDays = opts.sinceDays ?? REVIEW_MAX_SHIPMENT_AGE_DAYS;
  const sinceDate = new Date(now.getTime() - sinceDays * DAY_MS);
  const renewalSince = new Date(now.getTime() - REVIEW_RENEWAL_COOLDOWN_DAYS * DAY_MS);

  const [existingCandidates, initialRecentRequests, fetchedOrders, firstLiveRunAt] = await Promise.all([
    opts.reviewStore.listCandidateOrders(sinceDate),
    opts.reviewStore.listRecentReviewRequests(renewalSince),
    opts.fetchHistoricalOrders({ sinceDate, maxOrders: opts.maxOrders ?? 500 }),
    opts.reviewStore.getReviewSendingEnabledAt(),
  ]);
  // Same cutoff the job applies. Webhook-recorded shipments before it are backlog the job will
  // skip, so they still need a seed; shipments at/after it are sent by the job without one.
  const backlogCutoff = reviewBacklogCutoff(firstLiveRunAt, opts.env ?? process.env);

  // Shopify returns newest first. Walk oldest shipment first and record each eligible order as a
  // simulated request, so a renewal is checked against the initial order (and earlier renewals)
  // of the same product within this run: dry-run counts and --apply seeds both honour the 120d
  // cooldown. Unshipped orders sort last; they are skipped below anyway.
  const shippedMs = (o: AdminHistoricalOrder) => o.firstShippedAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const historicalOrders = [...fetchedOrders].sort(
    (a, b) => shippedMs(a) - shippedMs(b) || a.orderId.localeCompare(b.orderId),
  );
  const recentRequests: RecentReviewRequestRecord[] = [...initialRecentRequests];

  // listCandidateOrders omits completed orders, so check ledger presence explicitly.
  const existingOrderIds = await opts.reviewStore.findOrdersInLedger(
    historicalOrders.map((o) => o.orderId),
    backlogCutoff,
  );
  const ineligibleByReason: Record<string, number> = {};
  let alreadyInLedger = 0;
  let eligibleToEnqueue = 0;
  let enqueued = 0;

  for (const order of historicalOrders) {
    if (existingOrderIds.has(order.orderId)) {
      alreadyInLedger += 1;
      continue;
    }
    if (order.test) {
      inc(ineligibleByReason, "test_order");
      continue;
    }
    if (order.cancelled) {
      inc(ineligibleByReason, "cancelled");
      continue;
    }
    if (order.financialStatus !== "paid" && order.financialStatus !== "partially_refunded") {
      inc(ineligibleByReason, "refunded_or_unpaid");
      continue;
    }
    if (!order.firstShippedAt) {
      inc(ineligibleByReason, "unshipped");
      continue;
    }
    if (order.firstShippedAt.getTime() < sinceDate.getTime()) {
      inc(ineligibleByReason, "older_than_window");
      continue;
    }
    const email = normalizeCustomerEmail(order.email);
    if (!email) {
      inc(ineligibleByReason, "invalid_or_missing_email");
      continue;
    }
    const emailHash = hashEmailForSuppression(email);
    if (await opts.reviewStore.isSuppressed({ orderId: order.orderId, emailHash })) {
      inc(ineligibleByReason, "unsubscribed");
      continue;
    }

    const catalogLines = order.shippedLineItems.filter((line) => Boolean(catalogProductFor(line)));
    if (!catalogLines.length) {
      inc(ineligibleByReason, "no_eligible_products");
      continue;
    }

    if (order.isRenewal) {
      const cooldownMs = REVIEW_RENEWAL_COOLDOWN_DAYS * DAY_MS;
      // The job sends seeds at roughly the same time, so a simulated request recorded at `now`
      // blocks a later renewal of the same product exactly as the live job would.
      const recentProducts = new Set<string>();
      for (const req of recentRequests) {
        if (now.getTime() - req.sentAt.getTime() >= cooldownMs) continue;
        if (
          (req.emailHash && req.emailHash === emailHash) ||
          (order.customerId && req.customerId && req.customerId === order.customerId)
        ) {
          for (const pid of req.productIds) recentProducts.add(pid);
        }
      }
      const remaining = catalogLines.filter((line) => {
        const p = catalogProductFor(line);
        return p && !recentProducts.has(p.id);
      });
      if (!remaining.length) {
        inc(ineligibleByReason, "renewal_cooldown_120d");
        continue;
      }
    }

    eligibleToEnqueue += 1;
    recentRequests.push({
      orderId: order.orderId,
      emailHash,
      customerId: order.customerId,
      productIds: [
        ...new Set(catalogLines.flatMap((line) => {
          const p = catalogProductFor(line);
          return p ? [p.id] : [];
        })),
      ],
      sentAt: now,
      status: "sent",
    });

    if (!dryRun) {
      const seed: BackfillOrderSeed = {
        orderId: order.orderId,
        orderName: order.orderName,
        email,
        customerId: order.customerId,
        firstName: order.firstName,
        fullName: order.fullName,
        test: false,
        isRenewal: order.isRenewal,
        firstShippedAt: order.firstShippedAt.toISOString(),
        lineItems: catalogLines,
      };
      const status = await opts.reviewStore.enqueueBackfillOrder(seed, backlogCutoff);
      if (status === "enqueued") enqueued += 1;
      else alreadyInLedger += 1;
    }
  }

  return {
    dryRun,
    sinceDays,
    scannedShopifyOrders: historicalOrders.length,
    existingLedgerCandidates: existingCandidates.length,
    eligibleToEnqueue,
    enqueued,
    alreadyInLedger,
    ineligibleByReason,
  };
}
