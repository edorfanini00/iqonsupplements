import { observationCutoff } from "../orders/webhooks/observation";
import { timingSafeEqual } from "node:crypto";
import { reviewTelemetry, safeSenderError } from "./telemetry";
import { resolveLineItemImages, type StorefrontImageLookup } from "../orders/emails/images";
import type { EmailBrandConfig } from "../orders/emails/types";
import type { EmailSender, SendOutcome } from "../orders/webhooks/sender";
import type { TransactionalEmailStore } from "../orders/webhooks/store";
import {
  DAY_MS,
  REVIEW_MAX_SHIPMENT_AGE_DAYS,
  hashEmailForSuppression,
  isReviewRequestsEnabled,
  normalizeCustomerEmail,
  reviewBacklogCutoff,
  reviewBrandConfig,
  reviewCronSecret,
  reviewTokenSecret,
  type Env,
} from "./config";
import {
  DEFAULT_SCHEDULE_CONFIG,
  candidateFirstShippedAtMs,
  evaluateReviewReminderEligibility,
  evaluateReviewRequestEligibility,
  type ResolvedCatalogProduct,
  type ScheduleConfig,
} from "./eligibility";
import { renderReviewReminderEmail, renderReviewRequestEmail, type RenderedReviewEmail } from "./emails";
import type { OrderLiveStatus, OrderStatusLookup } from "./shopify-orders";
import type { RecentReviewRequestRecord, ReviewDataStore, ReviewEmailLedgerSnapshot } from "./store";
import { signReviewToken, signUnsubscribeToken } from "./token";

export const DEFAULT_JOB_STALE_CLAIM_MS = 5 * 60_000;
export const DEFAULT_SEND_TIMEOUT_MS = 8_000;
/**
 * Stop starting new sends after this much wall-clock time so the 60s Vercel function limit
 * cannot kill the job mid-send and strand a claim in `sending`.
 */
export const DEFAULT_SEND_BUDGET_MS = 40_000;
const IDEMPOTENT_CONFLICT = "resend_invalid_idempotent_request";

export interface ReviewRequestsJobDeps {
  env: Env;
  emailStore: TransactionalEmailStore | null;
  reviewStore: ReviewDataStore | null;
  sender: EmailSender | null;
  imageLookup: StorefrontImageLookup | null;
  orderStatusLookup: OrderStatusLookup | null;
  brand?: EmailBrandConfig;
  schedule?: ScheduleConfig;
  maxShipmentAgeDays?: number;
  maxSendsPerRun?: number;
  staleClaimMs?: number;
  sendTimeoutMs?: number;
  sendBudgetMs?: number;
  /** Wall clock for the send budget (defaults to Date.now; separate from the business `now`). */
  elapsedClock?: () => number;
  now?: () => Date;
  log?: (event: Record<string, unknown>) => void;
}

export interface ReviewRequestsJobSummary {
  ok: boolean;
  enabled: boolean;
  scannedOrders: number;
  eligibleRequests: number;
  eligibleReminders: number;
  sentRequests: number;
  sentReminders: number;
  failedSends: number;
  skippedByReason: Record<string, number>;
  /**
   * Set when sending is enabled but Shopify Admin could not confirm paid / cancelled / refunded
   * status. Every send was skipped (fail closed) and the job responds 503.
   */
  liveStatusUnavailable?: "missing_shopify_admin" | "shopify_lookup_failed";
}

export interface ReviewRequestsJobResult {
  status: number;
  body: ReviewRequestsJobSummary | { ok: false; error: string; reason?: string };
}

/**
 * Verifies Vercel Cron's `Authorization: Bearer <CRON_SECRET>` header (or
 * `SUPPLEMENTS_CRON_SECRET`) in constant time. Never trusts `x-vercel-cron`.
 */
export function verifyCronAuthorization(request: Request, env: Env = process.env): boolean {
  const secret = reviewCronSecret(env);
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const provided = Buffer.from(header, "utf8");
  const expected = Buffer.from(`Bearer ${secret}`, "utf8");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function increment(map: Record<string, number>, key: string) {
  map[key] = (map[key] ?? 0) + 1;
}

async function resolveProductsWithImages(
  products: ResolvedCatalogProduct[],
  brand: EmailBrandConfig,
  imageLookup: StorefrontImageLookup | null,
  log: (event: Record<string, unknown>) => void,
) {
  const resolvedLines = await resolveLineItemImages(
    products.map((p) => p.sourceLineItem),
    brand,
    imageLookup,
    log,
  );
  return products.map((p, idx) => ({
    productId: p.productId,
    title: p.title,
    variantTitle: p.variantTitle,
    imageUrl: resolvedLines[idx]?.imageUrl ?? p.imageUrl,
  }));
}

function storedRenderedEmail(snapshot: unknown): ReviewEmailLedgerSnapshot["rendered"] | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const r = (snapshot as Partial<ReviewEmailLedgerSnapshot>).rendered;
  if (
    r &&
    typeof r === "object" &&
    typeof r.subject === "string" &&
    typeof r.preheader === "string" &&
    typeof r.html === "string" &&
    typeof r.text === "string" &&
    typeof r.unsubscribeApiUrl === "string"
  ) {
    return r;
  }
  return null;
}

export async function runReviewRequestsJob(deps: ReviewRequestsJobDeps): Promise<ReviewRequestsJobResult> {
  const nowFn = deps.now ?? (() => new Date());
  const currentNow = nowFn();
  const enabled = isReviewRequestsEnabled(deps.env);
  const brand = deps.brand ?? reviewBrandConfig(deps.env);
  const schedule = deps.schedule ?? DEFAULT_SCHEDULE_CONFIG;
  const maxAgeDays = deps.maxShipmentAgeDays ?? REVIEW_MAX_SHIPMENT_AGE_DAYS;
  const maxSends = deps.maxSendsPerRun ?? 50;
  const staleAfterMs = deps.staleClaimMs ?? DEFAULT_JOB_STALE_CLAIM_MS;
  const sendTimeoutMs = deps.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS;
  const log = reviewTelemetry(deps.log);
  const elapsedClock = deps.elapsedClock ?? Date.now;
  const startedAtMs = elapsedClock();
  const sendBudgetMs = deps.sendBudgetMs ?? DEFAULT_SEND_BUDGET_MS;
  const canStartSend = () => elapsedClock() - startedAtMs < sendBudgetMs;

  if (!deps.reviewStore || (enabled && !deps.emailStore)) {
    log({ event: "not_configured", reason: "missing_database", enabled });
    return { status: 503, body: { ok: false, error: "Review job is not configured", reason: "missing_database" } };
  }

  const tokenSecret = reviewTokenSecret(deps.env);
  if (enabled) {
    if (!tokenSecret) {
      log({ event: "not_configured", reason: "missing_review_token_secret", enabled: true });
      return { status: 503, body: { ok: false, error: "Review job is not configured", reason: "missing_review_token_secret" } };
    }
    if (!deps.sender) {
      log({ event: "not_configured", reason: "missing_resend", enabled: true });
      return { status: 503, body: { ok: false, error: "Review job is not configured", reason: "missing_resend" } };
    }
  }

  const futureCutoff = deps.env.SUPPLEMENTS_ORDER_WEBHOOK_MODE === "observe" ? observationCutoff(deps.env) : null;
  if (deps.env.SUPPLEMENTS_ORDER_WEBHOOK_MODE === "observe" && (!futureCutoff || futureCutoff > currentNow)) {
    return { status: 503, body: { ok: false, error: "Review job is not configured", reason: "missing_observation_cutoff" } };
  }
  const candidateCutoff = new Date(currentNow.getTime() - maxAgeDays * DAY_MS);
  const renewalCutoff = new Date(currentNow.getTime() - schedule.renewalCooldownDays * DAY_MS);

  // Orders that shipped before the backlog cutoff are the pre-enable backlog: they are never
  // emailed implicitly (only explicit `review_backfill` seeds are). The cutoff is never later than
  // the owner's flip (explicit REVIEW_REQUESTS_ENABLED_AT, else first live run minus 48h grace),
  // so orders shipped between the flip and the first daily run are not stranded. Dry runs
  // preview "enable now".
  const firstLiveRunAt = enabled
    ? await deps.reviewStore.recordReviewSendingEnabled(currentNow)
    : (await deps.reviewStore.getReviewSendingEnabledAt()) ?? currentNow;
  const backlogCutoff = reviewBacklogCutoff(firstLiveRunAt, deps.env);

  const [unorderedCandidates, initialRecentRequests] = await Promise.all([
    deps.reviewStore.listCandidateOrders(candidateCutoff, futureCutoff ?? undefined),
    deps.reviewStore.listRecentReviewRequests(renewalCutoff),
  ]);

  // Oldest shipment first, so an initial subscription order is sent and recorded in
  // `recentRequests` before any later renewal of the same product is evaluated (120d cooldown).
  const candidates = [...unorderedCandidates].sort(
    (a, b) => candidateFirstShippedAtMs(a) - candidateFirstShippedAtMs(b) || a.orderId.localeCompare(b.orderId),
  );

  // Track recent requests live within this run too so two renewals for the same customer
  // in the same batch cannot both send.
  const recentRequests: RecentReviewRequestRecord[] = [...initialRecentRequests];

  // Query Shopify Admin live status ONLY for candidates that could potentially act today
  // (avoiding unnecessary Admin API calls for brand-new shipments or terminal rows).
  const needsLiveCheckIds = candidates
    .filter((c) => {
      // A skipped request is terminal: no request and therefore no reminder can follow it.
      if (c.reviewRequest?.status === "skipped") return false;
      const reqDone =
        c.reviewRequest &&
        (c.reviewRequest.status === "sent" || c.reviewRequest.status === "sent_unconfirmed");
      const remDone =
        c.reviewReminder &&
        (c.reviewReminder.status === "sent" ||
          c.reviewReminder.status === "skipped" ||
          c.reviewReminder.status === "sent_unconfirmed");
      if (reqDone && remDone) return false;
      return true;
    })
    .map((c) => c.orderId);

  let liveStatuses = new Map<string, OrderLiveStatus | null>();
  let liveLookupPerformed = false;
  let liveStatusUnavailable: ReviewRequestsJobSummary["liveStatusUnavailable"];
  if (!deps.orderStatusLookup) {
    if (enabled) {
      liveStatusUnavailable = "missing_shopify_admin";
      log({ event: "not_configured", reason: "missing_shopify_admin", enabled: true });
    }
  } else if (needsLiveCheckIds.length > 0) {
    try {
      liveStatuses = await deps.orderStatusLookup(needsLiveCheckIds);
      liveLookupPerformed = true;
    } catch {
      const msg = "shopify_lookup_failed";
      log({ event: "shopify_order_status_lookup_failed", enabled, error: msg });
      if (enabled) liveStatusUnavailable = "shopify_lookup_failed";
    }
  }
  const liveCheckedIds = new Set(liveLookupPerformed ? needsLiveCheckIds : []);
  // Live sends fail CLOSED: without a fresh Shopify Admin answer for an order (lookup missing,
  // failed, or not run for it) eligibility skips it as `live_status_unverified`, non-terminal.
  const requireLiveStatus = enabled;

  const skippedByReason: Record<string, number> = {};
  let eligibleRequests = 0;
  let eligibleReminders = 0;
  let sentRequests = 0;
  let sentReminders = 0;
  let failedSends = 0;

  for (const candidate of candidates) {
    // Extract emailHash for suppression pre-check.
    const orderEmail = normalizeCustomerEmail(
      (candidate.orderObservation?.snapshot as { email?: string } | null)?.email ??
        (candidate.orderConfirmation?.snapshot as { email?: string } | null)?.email ??
        ((candidate.shipments[0]?.snapshot as { shipment?: { email?: string } } | null)?.shipment?.email) ??
        candidate.backfillSeed?.email ??
        (candidate.reviewRequest?.snapshot as { email?: string } | null)?.email ??
        null,
    );
    const emailHash = orderEmail ? hashEmailForSuppression(orderEmail) : null;
    const isSuppressed = await deps.reviewStore.isSuppressed({ orderId: candidate.orderId, emailHash });
    const checkedLive = liveCheckedIds.has(candidate.orderId);
    const liveStatus = checkedLive ? liveStatuses.get(candidate.orderId) ?? null : undefined;

    // 1. Evaluate initial review_request if not yet sent/terminal.
    const reqDecision = evaluateReviewRequestEligibility({
      candidate,
      now: currentNow,
      recentRequests,
      isSuppressed,
      liveStatus,
      liveLookupPerformed: checkedLive,
      requireLiveStatus,
      backlogCutoff,
      config: schedule,
    });

    if (reqDecision.eligible) {
      eligibleRequests += 1;
      if (enabled && sentRequests + sentReminders < maxSends && canStartSend()) {
        const outcome = await dispatchReviewEmail({
          kind: "review_request",
          orderId: reqDecision.orderId,
          orderName: reqDecision.orderName,
          email: reqDecision.email,
          emailHash: reqDecision.emailHash,
          customerId: reqDecision.customerId,
          firstName: reqDecision.firstName,
          defaultDisplayName: reqDecision.defaultDisplayName,
          products: reqDecision.products,
          tokenSecret: tokenSecret!,
          brand,
          emailStore: deps.emailStore!,
          reviewStore: deps.reviewStore,
          sender: deps.sender!,
          imageLookup: deps.imageLookup,
          staleAfterMs,
          sendTimeoutMs,
          nowMs: currentNow.getTime(),
          log,
        });
        if (outcome === "sent") {
          sentRequests += 1;
          recentRequests.push({
            orderId: reqDecision.orderId,
            emailHash: reqDecision.emailHash,
            customerId: reqDecision.customerId,
            productIds: reqDecision.products.map((p) => p.productId),
            sentAt: currentNow,
            status: "sent",
          });
        } else if (outcome === "failed") {
          failedSends += 1;
        } else {
          increment(skippedByReason, `request:${outcome}`);
        }
      }
      // Never evaluate a reminder in the same pass as an eligible first request.
      continue;
    }

    if (reqDecision.reason !== "already_sent_or_terminal") {
      increment(skippedByReason, `request:${reqDecision.reason}`);
      // Record permanent skips (like 120d renewal cooldown or cancelled order) once sending is enabled
      // so future daily runs do not re-query Shopify Admin for them.
      if (enabled && reqDecision.terminal && !candidate.reviewRequest && deps.emailStore) {
        const skipClaim = await deps.emailStore.claim({
          kind: "review_request",
          dedupeKey: candidate.orderId,
          orderId: candidate.orderId,
          staleAfterMs,
        });
        if (skipClaim.claimed) {
          await deps.emailStore.markSkipped("review_request", candidate.orderId, skipClaim.token, reqDecision.reason);
        }
      }
      continue;
    }

    // 2. Initial review_request was already terminal; if it was sent, check reminder eligibility.
    if (
      candidate.reviewRequest?.status !== "sent" &&
      candidate.reviewRequest?.status !== "sent_unconfirmed"
    ) {
      continue;
    }

    const hasAnyReview = await deps.reviewStore.hasAnyReviewForOrder(candidate.orderId);
    const remDecision = evaluateReviewReminderEligibility({
      candidate,
      now: currentNow,
      hasAnyReview,
      isSuppressed,
      liveStatus,
      liveLookupPerformed: checkedLive,
      requireLiveStatus,
      config: schedule,
    });

    if (remDecision.eligible) {
      eligibleReminders += 1;
      if (enabled && sentRequests + sentReminders < maxSends && canStartSend()) {
        const outcome = await dispatchReviewEmail({
          kind: "review_reminder",
          orderId: remDecision.orderId,
          orderName: remDecision.orderName,
          email: remDecision.email,
          emailHash: remDecision.emailHash,
          customerId: remDecision.customerId,
          firstName: remDecision.firstName,
          defaultDisplayName: remDecision.defaultDisplayName,
          products: remDecision.products,
          tokenSecret: tokenSecret!,
          brand,
          emailStore: deps.emailStore!,
          reviewStore: deps.reviewStore,
          sender: deps.sender!,
          imageLookup: deps.imageLookup,
          staleAfterMs,
          sendTimeoutMs,
          nowMs: currentNow.getTime(),
          log,
        });
        if (outcome === "sent") sentReminders += 1;
        else if (outcome === "failed") failedSends += 1;
        else increment(skippedByReason, `reminder:${outcome}`);
      }
    } else if (remDecision.reason !== "already_sent_or_terminal") {
      increment(skippedByReason, `reminder:${remDecision.reason}`);
      if (enabled && remDecision.terminal && !candidate.reviewReminder && deps.emailStore) {
        const skipClaim = await deps.emailStore.claim({
          kind: "review_reminder",
          dedupeKey: candidate.orderId,
          orderId: candidate.orderId,
          staleAfterMs,
        });
        if (skipClaim.claimed) {
          await deps.emailStore.markSkipped("review_reminder", candidate.orderId, skipClaim.token, remDecision.reason);
        }
      }
    }
  }

  const summary: ReviewRequestsJobSummary = {
    ok: !liveStatusUnavailable,
    enabled,
    scannedOrders: candidates.length,
    eligibleRequests,
    eligibleReminders,
    sentRequests,
    sentReminders,
    failedSends,
    skippedByReason,
    ...(liveStatusUnavailable ? { liveStatusUnavailable } : {}),
  };

  log({
    event: enabled ? "review_job_completed" : "review_job_dry_run",
    ...summary,
  });

  // 503 makes a misconfigured or unreachable Shopify Admin visible in cron monitoring.
  return { status: liveStatusUnavailable ? 503 : 200, body: summary };
}

async function dispatchReviewEmail(input: {
  kind: "review_request" | "review_reminder";
  orderId: string;
  orderName: string;
  email: string;
  emailHash: string;
  customerId: string | null;
  firstName: string | null;
  defaultDisplayName: string;
  products: ResolvedCatalogProduct[];
  tokenSecret: string;
  brand: EmailBrandConfig;
  emailStore: TransactionalEmailStore;
  reviewStore: ReviewDataStore;
  sender: EmailSender;
  imageLookup: StorefrontImageLookup | null;
  staleAfterMs: number;
  sendTimeoutMs: number;
  nowMs: number;
  log: (event: Record<string, unknown>) => void;
}): Promise<"sent" | "failed" | "duplicate" | "claim_busy" | "unsubscribed" | "already_reviewed" | "permanent_rejection"> {
  const { kind, orderId, emailStore, reviewStore, sender, brand, log } = input;
  const productsWithImages = await resolveProductsWithImages(input.products, brand, input.imageLookup, log);
  const productIds = productsWithImages.map((p) => p.productId);

  const reviewToken = signReviewToken({ orderId, productIds, issuedAtMs: input.nowMs }, input.tokenSecret);
  const unsubscribeToken = signUnsubscribeToken({ orderId, issuedAtMs: input.nowMs }, input.tokenSecret);

  const renderedFresh: RenderedReviewEmail =
    kind === "review_request"
      ? renderReviewRequestEmail(
          {
            orderName: input.orderName,
            firstName: input.firstName,
            products: productsWithImages,
            reviewToken,
            unsubscribeToken,
          },
          brand,
        )
      : renderReviewReminderEmail(
          {
            orderName: input.orderName,
            firstName: input.firstName,
            products: productsWithImages,
            reviewToken,
            unsubscribeToken,
          },
          brand,
        );

  const snapshot: ReviewEmailLedgerSnapshot = {
    orderId,
    orderName: input.orderName,
    email: input.email,
    emailHash: input.emailHash,
    customerId: input.customerId,
    firstName: input.firstName,
    defaultDisplayName: input.defaultDisplayName,
    productIds,
    products: productsWithImages.map((p) => ({
      productId: p.productId,
      title: p.title,
      variantTitle: p.variantTitle ?? null,
      imageUrl: p.imageUrl ?? null,
    })),
    rendered: {
      subject: renderedFresh.subject,
      preheader: renderedFresh.preheader,
      html: renderedFresh.html,
      text: renderedFresh.text,
      unsubscribeApiUrl: renderedFresh.unsubscribeApiUrl,
    },
  };

  const claim = await emailStore.claim({
    kind,
    dedupeKey: orderId,
    orderId,
    snapshot,
    staleAfterMs: input.staleAfterMs,
  });

  if (!claim.claimed) {
    if (claim.status === "sent" || claim.status === "skipped" || claim.status === "sent_unconfirmed") {
      return "duplicate";
    }
    return "claim_busy";
  }

  // Persistence/response failure is not evidence that the provider rejected a send.
  // Keep prior uncertainty (and conflict classification) even if a pre-send check fails.
  let sendUncertain = claim.sendUncertain;
  let persistenceError = claim.previousError === IDEMPOTENT_CONFLICT
    ? IDEMPOTENT_CONFLICT
    : "review_persistence_failed";
  try {
    // Revalidate opt-out and review state AFTER acquiring the atomic claim, immediately before sending.
    if (await reviewStore.isSuppressed({ orderId, emailHash: input.emailHash })) {
      await emailStore.markSkipped(kind, orderId, claim.token, "unsubscribed");
      log({ event: "skipped", kind, orderId, reason: "unsubscribed" });
      return "unsubscribed";
    }
    if (kind === "review_reminder" && (await reviewStore.hasAnyReviewForOrder(orderId))) {
      await emailStore.markSkipped(kind, orderId, claim.token, "already_reviewed");
      log({ event: "skipped", kind, orderId, reason: "already_reviewed" });
      return "already_reviewed";
    }

    // After an uncertain attempt, replay the exact stored body so Resend's 24h idempotency key matches.
    const replay = claim.sendUncertain ? storedRenderedEmail(claim.snapshot) : null;
    const active = replay ?? snapshot.rendered!;
    const headers = {
      "List-Unsubscribe": `<${active.unsubscribeApiUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    };
    const idempotencyKey =
      kind === "review_request" ? `review-request/${orderId}` : `review-reminder/${orderId}`;

    let outcome: SendOutcome;
    sendUncertain = true;
    try {
      outcome = await sender.send(
        {
          to: input.email,
          subject: active.subject,
          html: active.html,
          text: active.text,
          idempotencyKey,
          replyTo: brand.supportEmail,
          tag: kind,
          headers,
        },
        input.sendTimeoutMs,
      );
    } catch {
      const msg = "send_exception";
      outcome = { ok: false, retryable: true, uncertain: true, error: msg };
    }

    if (!outcome.ok) outcome = { ...outcome, error: safeSenderError(outcome.error) };

    if (!outcome.ok && outcome.idempotentConflict) {
      // A conflict is not a positive provider acceptance response. Prior uncertainty
      // and lastError cannot prove acceptance: outcome writes may have been lost,
      // or a later rejection may have replaced the original conflict marker.
      // Retain the bounded replay/expiry path; only an actual ok response marks sent
      // (provider acceptance, not proof of delivery to the recipient).
      log({ event: "resend_idempotent_conflict", kind, orderId, treatedAs: "uncertain" });
    }

    // Accepted and ambiguous outcomes must stay protected if any ledger write fails.
    // Only a definite rejection can establish that this attempt was not accepted.
    sendUncertain = claim.sendUncertain || outcome.ok || outcome.uncertain;
    persistenceError = !outcome.ok && outcome.idempotentConflict
      ? IDEMPOTENT_CONFLICT
      : "review_persistence_failed";

    if (outcome.ok) {
      await emailStore.markSent(kind, orderId, claim.token, outcome.id);
      log({
        event: "sent",
        kind,
        attempt: claim.attempts,
        duplicateAtResend: outcome.duplicate === true,
      });
      return "sent";
    }

    if (!outcome.retryable) {
      await emailStore.markSkipped(kind, orderId, claim.token, outcome.error);
      log({
        event: "send_failed",
        kind,
        orderId,
        retryable: false,
        uncertain: false,
        error: outcome.error,
        attempt: claim.attempts,
      });
      return "permanent_rejection";
    }

    await emailStore.markFailed(kind, orderId, claim.token, outcome.error, outcome.uncertain);
    log({
      event: "send_failed",
      kind,
      orderId,
      retryable: true,
      uncertain: outcome.uncertain,
      error: outcome.error,
      attempt: claim.attempts,
    });
    return "failed";
  } catch (error) {
    // markFailed only updates our still-sending claim: a committed markSent remains
    // terminal even if its response was lost. If this fallback also fails, the
    // stale sending claim uses the store's same bounded replay/expiry protection.
    await emailStore.markFailed(kind, orderId, claim.token, persistenceError, sendUncertain).catch(() => {});
    throw error;
  }
}
