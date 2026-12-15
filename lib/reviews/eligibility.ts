import type { ObservedShipment } from "../orders/webhooks/observation";
import { findProduct, type Category, type Product } from "../catalog";
import { catalogHandleForTitle } from "../orders/emails/images";
import type { EmailLineItem, OrderSnapshot, ShipmentDetails } from "../orders/emails/types";
import { TERMINAL_STATUSES, type ShipmentLedgerSnapshot } from "../orders/webhooks/store";
import { legacySkincareProduct } from "../new-skincare";
import {
  DAY_MS,
  REVIEW_DELAY_DAYS_SKINCARE,
  REVIEW_DELAY_DAYS_SUPPLEMENTS,
  REVIEW_REMINDER_DELAY_DAYS,
  REVIEW_RENEWAL_COOLDOWN_DAYS,
  formatDefaultDisplayName,
  hashEmailForSuppression,
  normalizeCustomerEmail,
} from "./config";
import type { OrderLiveStatus } from "./shopify-orders";
import type { LedgerOrderCandidate, RecentReviewRequestRecord, ReviewEmailLedgerSnapshot } from "./store";

export interface ScheduleConfig {
  delayDaysSupplements: number;
  delayDaysSkincare: number;
  reminderDelayDays: number;
  renewalCooldownDays: number;
}

export const DEFAULT_SCHEDULE_CONFIG: ScheduleConfig = {
  delayDaysSupplements: REVIEW_DELAY_DAYS_SUPPLEMENTS,
  delayDaysSkincare: REVIEW_DELAY_DAYS_SKINCARE,
  reminderDelayDays: REVIEW_REMINDER_DELAY_DAYS,
  renewalCooldownDays: REVIEW_RENEWAL_COOLDOWN_DAYS,
};

export interface ResolvedCatalogProduct {
  productId: string;
  title: string;
  category: Category;
  variantTitle: string | null;
  imageUrl: string | null;
  sourceLineItem: EmailLineItem;
}

export function resolveCatalogProductForLine(
  line: Pick<EmailLineItem, "id" | "productId" | "variantId" | "title" | "variantTitle" | "imageUrl">,
  explicitHandle?: string | null,
): Product | null {
  if (explicitHandle) {
    const direct = findProduct(explicitHandle) ?? legacySkincareProduct(explicitHandle);
    if (direct) return direct;
  }
  const byTitleHandle = catalogHandleForTitle(line.title);
  if (byTitleHandle) return findProduct(byTitleHandle) ?? legacySkincareProduct(byTitleHandle) ?? null;

  // Handle Shopify titles prefixed with "IQON " (e.g. "IQON Creatine Monohydrate").
  const stripped = line.title.replace(/^iqon\s+/i, "").trim();
  const strippedHandle = stripped ? catalogHandleForTitle(stripped) : null;
  if (strippedHandle) return findProduct(strippedHandle) ?? legacySkincareProduct(strippedHandle) ?? null;

  return null;
}

/**
 * Computes required wait N (days after first shipment) for an order.
 * Default N = 14 for supplements, 21 for skincare; mixed orders use the longer value.
 */
export function computeRequiredDelayDays(
  categories: Iterable<Category>,
  config: Pick<ScheduleConfig, "delayDaysSupplements" | "delayDaysSkincare"> = DEFAULT_SCHEDULE_CONFIG,
): number {
  let hasSkincare = false;
  for (const cat of categories) {
    if (cat === "skincare") hasSkincare = true;
  }
  return hasSkincare
    ? Math.max(config.delayDaysSkincare, config.delayDaysSupplements)
    : config.delayDaysSupplements;
}

export type RequestIneligibleReason =
  | "already_sent_or_terminal"
  | "claim_in_progress"
  | "unshipped"
  | "test_order"
  | "cancelled"
  | "refunded_or_unpaid"
  | "order_not_found"
  | "invalid_email"
  | "no_eligible_products"
  | "not_due_yet"
  | "renewal_cooldown_120d"
  | "unsubscribed"
  | "live_status_unverified"
  | "shipped_before_enable";

export type RequestEligibilityDecision =
  | {
      eligible: true;
      orderId: string;
      orderName: string;
      email: string;
      emailHash: string;
      customerId: string | null;
      firstName: string | null;
      defaultDisplayName: string;
      isRenewal: boolean;
      firstShippedAt: Date;
      delayDays: number;
      dueAt: Date;
      products: ResolvedCatalogProduct[];
      isRetry: boolean;
    }
  | {
      eligible: false;
      reason: RequestIneligibleReason;
      /** True when this skip reason is permanent and safe to record on the ledger. */
      terminal: boolean;
    };

export type ReminderIneligibleReason =
  | "request_not_sent"
  | "already_sent_or_terminal"
  | "claim_in_progress"
  | "reminder_not_due_yet"
  | "already_reviewed"
  | "unsubscribed"
  | "cancelled"
  | "refunded_or_unpaid"
  | "order_not_found"
  | "invalid_email"
  | "no_eligible_products"
  | "live_status_unverified";

export type ReminderEligibilityDecision =
  | {
      eligible: true;
      orderId: string;
      orderName: string;
      email: string;
      emailHash: string;
      customerId: string | null;
      firstName: string | null;
      defaultDisplayName: string;
      requestSentAt: Date;
      dueAt: Date;
      products: ResolvedCatalogProduct[];
      isRetry: boolean;
    }
  | {
      eligible: false;
      reason: ReminderIneligibleReason;
      terminal: boolean;
    };

function extractOrderFacts(
  candidate: LedgerOrderCandidate,
  liveStatus?: OrderLiveStatus | null,
): {
  orderName: string;
  email: string | null;
  customerId: string | null;
  firstName: string | null;
  fullName: string | null;
  test: boolean;
  isRenewal: boolean;
  firstShippedAt: Date | null;
  shippedLines: EmailLineItem[];
  allOrderLines: EmailLineItem[];
  /**
   * True when authenticated Shopify observation facts exist for this order. Those facts are the
   * authoritative shipment record: an observed fulfillment that is now inactive (cancelled etc.)
   * contributes no lines, and nothing may restore them through legacy seeds or snapshots.
   */
  hasObservationFacts: boolean;
} {
  const orderSnap = (candidate.orderObservation?.snapshot ?? candidate.orderConfirmation?.snapshot ?? null) as (Partial<OrderSnapshot> & { customerId?: string | null; isRenewal?: boolean }) | null;
  const backfill = candidate.backfillSeed;
  const observationFacts = hasObservationFacts(candidate);
  const observedFulfillmentIds = new Set(
    (candidate.observedShipments ?? []).map((row) => (row.snapshot as Partial<ObservedShipment> | null)?.fulfillmentId),
  );

  const validShipments = candidate.shipments.filter(
    (s) => s.status === "sent" || s.status === "sent_unconfirmed",
  );

  let firstShippedAt: Date | null = null;
  const shippedLines: EmailLineItem[] = [];
  let shipmentEmail: string | null = null;
  let shipmentFirstName: string | null = null;
  let shipmentFullName: string | null = null;
  let shipmentOrderName: string | null = null;

  for (const s of validShipments) {
    const snap = s.snapshot as Partial<ShipmentLedgerSnapshot> | null;
    const detail = snap?.shipment as Partial<ShipmentDetails> | undefined;
    // An observation fact for the same fulfillment (active or inactive) supersedes the shipment
    // facts of its legacy confirmation row, so a later cancellation cannot be bypassed.
    const superseded = Boolean(detail?.fulfillmentId && observedFulfillmentIds.has(detail.fulfillmentId));
    const ts = s.sentAt ?? s.createdAt;
    if (!superseded && (!firstShippedAt || ts.getTime() < firstShippedAt.getTime())) {
      firstShippedAt = ts;
    }
    if (detail && typeof detail === "object") {
      shipmentEmail ??= detail.email ?? null;
      shipmentFirstName ??= detail.firstName ?? null;
      shipmentFullName ??= detail.shippingAddress?.name ?? null;
      shipmentOrderName ??= detail.orderName ?? null;
      if (!superseded && Array.isArray(detail.lineItems)) {
        for (const item of detail.lineItems) shippedLines.push(item);
      }
    }
  }

  for (const row of candidate.observedShipments ?? []) {
    const fact = row.snapshot as ObservedShipment | null;
    if (row.status !== "observed" || fact?.status !== "SUCCESS" || !Array.isArray(fact.lineItems)) continue;
    const ms = Date.parse(fact.shippedAt);
    if (!Number.isFinite(ms)) continue;
    if (!firstShippedAt || ms < firstShippedAt.getTime()) firstShippedAt = new Date(ms);
    shippedLines.push(...fact.lineItems);
  }

  // A backfill seed is an operator-imported legacy shipment summary. Its shipment facts must never
  // stand in for (or rescue) an order whose shipments are known from observation facts, e.g. one
  // whose only observed fulfillment was cancelled. Seed identity/flags below remain usable.
  if (!observationFacts && !firstShippedAt && backfill?.firstShippedAt) {
    const parsed = new Date(backfill.firstShippedAt);
    if (!Number.isNaN(parsed.getTime())) firstShippedAt = parsed;
  }
  if (!observationFacts && !shippedLines.length && backfill?.lineItems?.length) {
    shippedLines.push(...backfill.lineItems);
  }

  const allOrderLines: EmailLineItem[] = [
    ...(Array.isArray(orderSnap?.lineItems) ? orderSnap!.lineItems : []),
    ...shippedLines,
  ];

  const isLedgerRenewal =
    candidate.orderConfirmation?.status === "skipped" &&
    candidate.orderConfirmation?.lastError === "subscription_renewal";

  const email = normalizeCustomerEmail(
    orderSnap?.email ?? shipmentEmail ?? backfill?.email ?? null,
  );
  const firstName = orderSnap?.firstName ?? shipmentFirstName ?? backfill?.firstName ?? null;
  const fullName = orderSnap?.shippingAddress?.name ?? shipmentFullName ?? backfill?.fullName ?? null;
  const orderName =
    liveStatus?.orderName ??
    orderSnap?.orderName ??
    shipmentOrderName ??
    backfill?.orderName ??
    `#${candidate.orderId}`;

  return {
    orderName,
    email,
    customerId: orderSnap?.customerId ?? backfill?.customerId ?? null,
    firstName,
    fullName,
    test: Boolean(orderSnap?.test || backfill?.test || liveStatus?.test),
    isRenewal: Boolean(orderSnap?.isRenewal || isLedgerRenewal || backfill?.isRenewal || liveStatus?.isRenewal),
    firstShippedAt,
    shippedLines,
    allOrderLines,
    hasObservationFacts: observationFacts,
  };
}

/** Whether any authenticated Shopify observation fact (order or fulfillment, active or not) exists. */
function hasObservationFacts(candidate: LedgerOrderCandidate): boolean {
  return Boolean(candidate.orderObservation) || (candidate.observedShipments?.length ?? 0) > 0;
}

function resolveDistinctShippedProducts(
  shippedLines: EmailLineItem[],
  allOrderLines: EmailLineItem[],
  liveStatus?: OrderLiveStatus | null,
): { shippedProducts: ResolvedCatalogProduct[]; allCategories: Set<Category> } {
  const handleByLineId = new Map<string, string>();
  const liveQtyByLineId = new Map<string, number>();
  if (liveStatus) {
    for (const li of liveStatus.lineItems) {
      if (li.productHandle) handleByLineId.set(li.lineId, li.productHandle);
      liveQtyByLineId.set(li.lineId, li.currentQuantity);
    }
  }

  const allCategories = new Set<Category>();
  for (const line of allOrderLines) {
    const p = resolveCatalogProductForLine(line, handleByLineId.get(line.id));
    if (p) allCategories.add(p.category);
  }
  if (liveStatus) {
    for (const li of liveStatus.lineItems) {
      const p = resolveCatalogProductForLine(
        { id: li.lineId, productId: li.productId, variantId: null, title: li.title, variantTitle: null, imageUrl: null },
        li.productHandle,
      );
      if (p) allCategories.add(p.category);
    }
  }

  const distinct = new Map<string, ResolvedCatalogProduct>();
  for (const line of shippedLines) {
    // If live Shopify status indicates this specific line item was fully refunded/removed, exclude it.
    if (liveQtyByLineId.has(line.id) && (liveQtyByLineId.get(line.id) ?? 0) <= 0) {
      continue;
    }
    const product = resolveCatalogProductForLine(line, handleByLineId.get(line.id) ?? (line as EmailLineItem & { productHandle?: string }).productHandle);
    if (!product) continue;
    allCategories.add(product.category);
    if (!distinct.has(product.id)) {
      distinct.set(product.id, {
        productId: product.id,
        title: product.name,
        category: product.category,
        variantTitle: line.variantTitle ?? (product.size || null),
        imageUrl: line.imageUrl,
        sourceLineItem: line,
      });
    }
  }

  return { shippedProducts: [...distinct.values()], allCategories };
}

type LiveGateFailure = "order_not_found" | "cancelled" | "refunded_or_unpaid" | "test_order" | "live_status_unverified";

function checkLiveOrderFinancialAndCancel(
  liveStatus: OrderLiveStatus | null | undefined,
  liveLookupPerformed: boolean,
  requireLiveStatus: boolean,
): { ok: true } | { ok: false; reason: LiveGateFailure; terminal: boolean } {
  if (!liveLookupPerformed) {
    // The ledger never learns about later cancellations or refunds, so a live send
    // must not proceed without a fresh Shopify Admin answer. Not terminal: the
    // order is re-evaluated once the lookup is configured and reachable again.
    return requireLiveStatus ? { ok: false, reason: "live_status_unverified", terminal: false } : { ok: true };
  }
  if (!liveStatus) return { ok: false, reason: "order_not_found", terminal: true };
  if (liveStatus.test) return { ok: false, reason: "test_order", terminal: true };
  if (liveStatus.cancelled) return { ok: false, reason: "cancelled", terminal: true };
  if (liveStatus.financialStatus !== "paid" && liveStatus.financialStatus !== "partially_refunded") {
    return { ok: false, reason: "refunded_or_unpaid", terminal: liveStatus.financialStatus === "refunded" || liveStatus.financialStatus === "voided" };
  }
  return { ok: true };
}

export function evaluateReviewRequestEligibility(input: {
  candidate: LedgerOrderCandidate;
  now: Date;
  recentRequests: RecentReviewRequestRecord[];
  isSuppressed: boolean;
  liveStatus?: OrderLiveStatus | null;
  liveLookupPerformed?: boolean;
  /** When true (live sending), a missing Shopify Admin answer blocks the request (fail closed). */
  requireLiveStatus?: boolean;
  /**
   * Backlog cutoff (`reviewBacklogCutoff`, never later than the owner's enable flip). Orders that
   * first shipped before it are the pre-enable backlog and are skipped once due, unless an
   * explicit `review_backfill` seed exists.
   */
  backlogCutoff?: Date | null;
  config?: ScheduleConfig;
}): RequestEligibilityDecision {
  const {
    candidate,
    now,
    recentRequests,
    isSuppressed,
    liveStatus,
    liveLookupPerformed = false,
    requireLiveStatus = false,
    backlogCutoff = null,
    config = DEFAULT_SCHEDULE_CONFIG,
  } = input;

  if (candidate.reviewRequest) {
    if ((TERMINAL_STATUSES as readonly string[]).includes(candidate.reviewRequest.status)) {
      return { eligible: false, reason: "already_sent_or_terminal", terminal: true };
    }
  }

  const facts = extractOrderFacts(candidate, liveStatus);
  if (facts.test) return { eligible: false, reason: "test_order", terminal: true };

  const liveGate = checkLiveOrderFinancialAndCancel(liveStatus, liveLookupPerformed, requireLiveStatus);
  if (!liveGate.ok) return { eligible: false, reason: liveGate.reason, terminal: liveGate.terminal };

  if (!facts.firstShippedAt) return { eligible: false, reason: "unshipped", terminal: false };
  if (!facts.email) return { eligible: false, reason: "invalid_email", terminal: true };

  const emailHash = hashEmailForSuppression(facts.email);
  if (isSuppressed) return { eligible: false, reason: "unsubscribed", terminal: true };

  const { shippedProducts, allCategories } = resolveDistinctShippedProducts(
    facts.shippedLines,
    facts.allOrderLines,
    liveStatus,
  );
  if (!shippedProducts.length) {
    return { eligible: false, reason: "no_eligible_products", terminal: true };
  }

  const delayDays = computeRequiredDelayDays(allCategories, config);
  const dueAt = new Date(facts.firstShippedAt.getTime() + delayDays * DAY_MS);
  if (now.getTime() < dueAt.getTime()) {
    return { eligible: false, reason: "not_due_yet", terminal: false };
  }
  // Checked only once due, so the terminal skip never lands on a fresh order, and a later
  // backfill seed (which replaces this placeholder skip) can still rescue a backlog order.
  if (
    backlogCutoff &&
    !candidate.backfillSeed &&
    facts.firstShippedAt.getTime() < backlogCutoff.getTime()
  ) {
    return { eligible: false, reason: "shipped_before_enable", terminal: true };
  }

  let eligibleProducts = shippedProducts;
  if (facts.isRenewal) {
    const cooldownMs = config.renewalCooldownDays * DAY_MS;
    const recentlyRequestedProducts = new Set<string>();
    for (const prior of recentRequests) {
      if (prior.orderId === candidate.orderId) continue;
      if (now.getTime() - prior.sentAt.getTime() >= cooldownMs) continue;
      const sameEmail = Boolean(prior.emailHash && prior.emailHash === emailHash);
      const sameCustomer = Boolean(facts.customerId && prior.customerId && prior.customerId === facts.customerId);
      if (sameEmail || sameCustomer) {
        for (const pid of prior.productIds) recentlyRequestedProducts.add(pid);
      }
    }
    eligibleProducts = shippedProducts.filter((p) => !recentlyRequestedProducts.has(p.productId));
    if (!eligibleProducts.length) {
      return { eligible: false, reason: "renewal_cooldown_120d", terminal: true };
    }
  }

  return {
    eligible: true,
    orderId: candidate.orderId,
    orderName: facts.orderName,
    email: facts.email,
    emailHash,
    customerId: facts.customerId,
    firstName: facts.firstName,
    defaultDisplayName: formatDefaultDisplayName(facts.firstName, facts.fullName),
    isRenewal: facts.isRenewal,
    firstShippedAt: facts.firstShippedAt,
    delayDays,
    dueAt,
    products: eligibleProducts,
    isRetry: candidate.reviewRequest !== null,
  };
}

export function evaluateReviewReminderEligibility(input: {
  candidate: LedgerOrderCandidate;
  now: Date;
  hasAnyReview: boolean;
  isSuppressed: boolean;
  liveStatus?: OrderLiveStatus | null;
  liveLookupPerformed?: boolean;
  /** When true (live sending), a missing Shopify Admin answer blocks the reminder (fail closed). */
  requireLiveStatus?: boolean;
  config?: ScheduleConfig;
}): ReminderEligibilityDecision {
  const {
    candidate,
    now,
    hasAnyReview,
    isSuppressed,
    liveStatus,
    liveLookupPerformed = false,
    requireLiveStatus = false,
    config = DEFAULT_SCHEDULE_CONFIG,
  } = input;

  const req = candidate.reviewRequest;
  if (!req || (req.status !== "sent" && req.status !== "sent_unconfirmed")) {
    return { eligible: false, reason: "request_not_sent", terminal: false };
  }

  if (candidate.reviewReminder) {
    if ((TERMINAL_STATUSES as readonly string[]).includes(candidate.reviewReminder.status)) {
      return { eligible: false, reason: "already_sent_or_terminal", terminal: true };
    }
  }

  if (hasAnyReview) return { eligible: false, reason: "already_reviewed", terminal: true };
  if (isSuppressed) return { eligible: false, reason: "unsubscribed", terminal: true };

  const liveGate = checkLiveOrderFinancialAndCancel(liveStatus, liveLookupPerformed, requireLiveStatus);
  if (!liveGate.ok) {
    if (liveGate.reason === "test_order") {
      return { eligible: false, reason: "no_eligible_products", terminal: true };
    }
    return { eligible: false, reason: liveGate.reason, terminal: liveGate.terminal };
  }

  const requestSentAt = req.sentAt ?? req.createdAt;
  const dueAt = new Date(requestSentAt.getTime() + config.reminderDelayDays * DAY_MS);
  if (now.getTime() < dueAt.getTime()) {
    return { eligible: false, reason: "reminder_not_due_yet", terminal: false };
  }

  // Prefer the exact product list from the original review_request snapshot so the reminder
  // asks only about the products that were actually requested on the first email.
  const reqSnap = (req.snapshot ?? null) as Partial<ReviewEmailLedgerSnapshot> | null;
  const facts = extractOrderFacts(candidate, liveStatus);
  const email = normalizeCustomerEmail(reqSnap?.email ?? facts.email);
  if (!email) return { eligible: false, reason: "invalid_email", terminal: true };
  const emailHash = (typeof reqSnap?.emailHash === "string" && reqSnap.emailHash) || hashEmailForSuppression(email);

  const { shippedProducts } = resolveDistinctShippedProducts(
    facts.shippedLines,
    facts.allOrderLines,
    liveStatus,
  );
  const allowedIds = Array.isArray(reqSnap?.productIds) && reqSnap.productIds.length
    ? new Set(reqSnap.productIds)
    : null;
  let products = allowedIds
    ? shippedProducts.filter((p) => allowedIds.has(p.productId))
    : shippedProducts;

  // Fallback to snapshot products only for true legacy rows (older or backfilled shipments without
  // full line detail). An observed order's facts are authoritative: when none of its requested
  // products remain on an active observed shipment (e.g. the fulfillment was cancelled after the
  // request), the empty list is a real answer and must not be refilled from the request snapshot.
  if (!products.length && !facts.hasObservationFacts && Array.isArray(reqSnap?.products) && reqSnap.products.length) {
    products = reqSnap.products.flatMap((sp) => {
      const catProd = findProduct(sp.productId) ?? legacySkincareProduct(sp.productId);
      if (!catProd) return [];
      return [
        {
          productId: catProd.id,
          title: sp.title || catProd.name,
          category: catProd.category,
          variantTitle: sp.variantTitle ?? (catProd.size || null),
          imageUrl: sp.imageUrl ?? null,
          sourceLineItem: {
            id: sp.productId,
            productId: null,
            variantId: null,
            title: sp.title || catProd.name,
            variantTitle: sp.variantTitle ?? null,
            quantity: 1,
            unitPrice: "0.00",
            lineTotal: "0.00",
            sellingPlanName: null,
            requiresShipping: true,
            imageUrl: sp.imageUrl ?? null,
          },
        },
      ];
    });
  }

  if (!products.length) {
    return { eligible: false, reason: "no_eligible_products", terminal: true };
  }

  return {
    eligible: true,
    orderId: candidate.orderId,
    orderName: reqSnap?.orderName ?? facts.orderName,
    email,
    emailHash,
    customerId: reqSnap?.customerId ?? facts.customerId,
    firstName: reqSnap?.firstName ?? facts.firstName,
    defaultDisplayName:
      reqSnap?.defaultDisplayName || formatDefaultDisplayName(facts.firstName, facts.fullName),
    requestSentAt,
    dueAt,
    products,
    isRetry: candidate.reviewReminder !== null,
  };
}

/**
 * Earliest confirmed shipment time for a ledger candidate (falls back to the backfill seed).
 * Used to evaluate candidates oldest first so an initial order is recorded before its renewals.
 */
export function candidateFirstShippedAtMs(candidate: LedgerOrderCandidate): number {
  let first = Number.POSITIVE_INFINITY;
  for (const s of candidate.shipments) {
    if (s.status !== "sent" && s.status !== "sent_unconfirmed") continue;
    const ts = (s.sentAt ?? s.createdAt).getTime();
    if (ts < first) first = ts;
  }
  for (const row of candidate.observedShipments ?? []) {
    const fact = row.snapshot as ObservedShipment | null;
    if (row.status !== "observed" || fact?.status !== "SUCCESS") continue;
    const ms = Date.parse(fact.shippedAt);
    if (Number.isFinite(ms)) first = Math.min(first, ms);
  }
  if (first === Number.POSITIVE_INFINITY && !hasObservationFacts(candidate) && candidate.backfillSeed?.firstShippedAt) {
    const parsed = Date.parse(candidate.backfillSeed.firstShippedAt);
    if (!Number.isNaN(parsed)) first = parsed;
  }
  return first;
}
