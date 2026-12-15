import { observationCutoff } from "../orders/webhooks/observation";
import type { Env } from "../reviews/config";
import { hashEmailForSuppression, normalizeCustomerEmail, reviewBrandConfig } from "../reviews/config";
import type { ReviewDataStore } from "../reviews/store";
import type { OrderStatusLookup } from "../reviews/shopify-orders";
import type { EmailSender, SendOutcome } from "../orders/webhooks/sender";
import type { TransactionalEmailStore } from "../orders/webhooks/store";
import { sameDelivery, type DeliveryLookup } from "./delivery";
import type { LifecycleStore, Preference } from "./store";
import { DAY, lifecycleConfig, reminderEligible, reminderWindow } from "./config";
import { signLifecycleToken } from "./token";
import { renderLifecycleEmail } from "./emails";
export interface LifecycleJobDeps {
  env: Env; store: LifecycleStore; ledger: TransactionalEmailStore;
  reviews: Pick<ReviewDataStore, "isSuppressed">; deliveryLookup: DeliveryLookup | null;
  statusLookup: OrderStatusLookup | null; sender: EmailSender | null;
  now?: () => Date; clock?: () => number;
}
export async function runLifecycleJob(d: LifecycleJobDeps) {
  const cfg = lifecycleConfig(d.env);
  const result = { usageEnabled: cfg.usage, remindersEnabled: cfg.reminders, scanned: 0, sentUsage: 0, sentReminders: 0, held: 0 };
  if (!cfg.usage && !cfg.reminders) return { status: 200, body: result };
  if (!cfg.secret || !d.sender || !d.deliveryLookup || !d.statusLookup || (cfg.usage && !cfg.notBefore)) return { status: 503, body: { ...result, error: "Lifecycle configuration incomplete" } };
  const now = d.now?.() ?? new Date();
  if (cfg.reminders && !reminderWindow(now, cfg.remindersNotBefore)) return { status: 503, body: { ...result, error: "Lifecycle configuration incomplete" } };
  const futureOnly = d.env.SUPPLEMENTS_ORDER_WEBHOOK_MODE === "observe";
  const futureCutoff = futureOnly ? observationCutoff(d.env) : null;
  if (futureOnly && (!futureCutoff || futureCutoff > now)) return { status: 503, body: { ...result, error: "Lifecycle configuration incomplete" } };
  const usageCutoff = new Date(Math.max(cfg.notBefore?.getTime() ?? 0, futureCutoff?.getTime() ?? 0));
  const clock = d.clock ?? Date.now, started = clock();
  const budget = () => clock() - started < 35_000;
  const configStillAllows = (kind: "usage" | "reminder") => lifecycleConfig(d.env)[kind === "usage" ? "usage" : "reminders"];
  async function send(pref: Preference, kind: "usage" | "reminder") {
    if (!budget() || !configStillAllows(kind)) return;
    const snapshot = await d.ledger.getOrderSnapshot(pref.order_id);
    const email = normalizeCustomerEmail(snapshot?.email);
    if (!email || snapshot?.test !== false || hashEmailForSuppression(email) !== pref.email_hash) { result.held++; return; }
    const suppressed = async () => await d.store.suppressed(pref.email_hash) || await d.reviews.isSuppressed({ orderId: pref.order_id, emailHash: pref.email_hash });
    if (await suppressed()) { result.held++; return; }
    const fresh = await d.deliveryLookup!(pref.order_id, now);
    const delivery = fresh.find(f => f.fulfillmentId === pref.fulfillment_id);
    // Changed delivery or quantities require investigation; never silently change a consent basis.
    if (!delivery || !sameDelivery(delivery, pref.delivery)) { result.held++; return; }
    const secret = cfg.secret!;
    const rendered = renderLifecycleEmail(kind, pref, signLifecycleToken(pref.id, "lifecycle-preferences", secret, now.getTime()), signLifecycleToken(pref.id, "lifecycle-unsubscribe", secret, now.getTime()), reviewBrandConfig(d.env));
    const emailKind = kind === "usage" ? "lifecycle_usage" : "lifecycle_reminder";
    const claim = await d.ledger.claim({ kind: emailKind, dedupeKey: pref.id, orderId: pref.order_id, snapshot: { rendered }, staleAfterMs: 5 * 60_000 });
    if (!claim.claimed) return;
    if (claim.sendUncertain) {
      await d.ledger.markFailed(emailKind, pref.id, claim.token, "lifecycle_send_uncertain", true);
      result.held++; return;
    }
    // Revalidate after claim and remote awaits, immediately before external dispatch.
    const statuses = await d.statusLookup!([pref.order_id]);
    const status = statuses.get(pref.order_id);
    const latest = await d.store.get(pref.id);
    const liveAllowed = status && !status.test && !status.cancelled && status.financialStatus === "paid" && !status.isRenewal && pref.delivery.products.every(p => status.lineItems.some(l => l.lineId === p.lineId && l.productHandle === p.handle && l.currentQuantity >= p.quantity));
    const consentAllowed = kind === "usage" || (latest?.status === "opted_in" && latest.version === pref.version && latest.selection);
    if (!liveAllowed || !consentAllowed || await suppressed() || !configStillAllows(kind) || !budget() || (kind === "reminder" && !reminderEligible(latest?.due_at ?? null, d.now?.() ?? new Date(), lifecycleConfig(d.env).remindersNotBefore))) {
      await d.ledger.markSkipped(emailKind, pref.id, claim.token, "lifecycle_final_gate"); result.held++; return;
    }
    let outcome: SendOutcome;
    try { outcome = await d.sender!.send({ to: email, ...rendered, idempotencyKey: `iqon:${emailKind}:${pref.id}`, tag: emailKind }, 8000); }
    catch { outcome = { ok: false, retryable: false, uncertain: true, error: "provider_uncertain" }; }
    if (outcome.ok) {
      await d.ledger.markSent(emailKind, pref.id, claim.token, outcome.id);
      if (kind === "usage") result.sentUsage++; else result.sentReminders++;
    } else if (outcome.uncertain) {
      // Persist only a fixed code, never provider text containing recipients or request URLs.
      await d.ledger.markFailed(emailKind, pref.id, claim.token, "provider_uncertain", true);
    } else if (outcome.retryable) await d.ledger.markFailed(emailKind, pref.id, claim.token, "provider_rejected", false);
    else await d.ledger.markSkipped(emailKind, pref.id, claim.token, "provider_rejected");
  }
  try {
    // Reminders get capacity before discovery. Separate bounded scans avoid starvation by shipped orders.
    if (cfg.reminders) for (const pref of await d.store.due(now, cfg.remindersNotBefore)) {
      if (!budget()) break;
      await d.store.checked(pref.id, now);
      await send(pref, "reminder");
    }
    if (cfg.usage && budget()) {
      const ids = await d.store.scanOrders(new Date(Math.max(now.getTime() - 120 * DAY, usageCutoff.getTime())), futureOnly ? usageCutoff : undefined);
      let last = "";
      for (const id of ids) {
        if (!budget()) break;
        result.scanned++;
        const snapshot = await d.ledger.getOrderSnapshot(id), email = normalizeCustomerEmail(snapshot?.email);
        if (email && snapshot?.test === false) {
          for (const delivery of await d.deliveryLookup!(id, now)) {
            if (!budget()) break;
            const at = Date.parse(delivery.deliveredAt);
            if (at < usageCutoff.getTime() || at > now.getTime() || now.getTime() - at > 14 * DAY) { result.held++; continue; }
            const pref = await d.store.ensure(delivery, hashEmailForSuppression(email));
            await send(pref, "usage");
          }
        }
        last = id;
      }
      // Empty pass wraps the keyset cursor. No backfill and no unbounded scans.
      await d.store.advanceScan(last);
    }
    return { status: 200, body: result };
  } catch {
    // A vanished claim becomes terminal uncertainty. No raw errors, tokens or PII in public output/logs.
    return { status: 503, body: { ...result, error: "Lifecycle processing unavailable" } };
  }
}
