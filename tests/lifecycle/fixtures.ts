import { reminderEligible } from "../../lib/lifecycle/config";
import { randomUUID } from "node:crypto";
import type { LifecycleStore, Preference, Selection } from "../../lib/lifecycle/store";
import type { VerifiedDelivery, RawDeliveryOrder } from "../../lib/lifecycle/delivery";
import type { OrderLiveStatus } from "../../lib/reviews/shopify-orders";
import { hashEmailForSuppression } from "../../lib/reviews/config";
export const NOW = new Date("2026-12-14T12:00:00.000Z");
export const SECRET = "synthetic-lifecycle-secret-at-least-32-characters";
export const ENV = { LIFECYCLE_REMINDERS_NOT_BEFORE: "2026-12-01T00:00:00.000Z", LIFECYCLE_TOKEN_SECRET: SECRET, SUPPLEMENTS_LIFECYCLE_ENABLED: "true", LIFECYCLE_USAGE_ENABLED: "true", LIFECYCLE_REMINDERS_ENABLED: "true", LIFECYCLE_USAGE_NOT_BEFORE: "2026-12-01T00:00:00.000Z" };
export const EMAIL = "synthetic@example.test";
export const DELIVERY: VerifiedDelivery = { orderId: "91001", fulfillmentId: "92001", deliveredAt: "2026-12-10T12:00:00.000Z", products: [{ handle: "nmn", quantity: 2, lineId: "93001" }, { handle: "retinol-rx", quantity: 1, lineId: "93002" }], source: "shopify-delivered-at-v1" };
export const LIVE: OrderLiveStatus = { orderId: DELIVERY.orderId, orderName: null, test: false, cancelled: false, financialStatus: "paid", isRenewal: false, lineItems: DELIVERY.products.map(p => ({ lineId: p.lineId, title: "", currentQuantity: p.quantity, productId: null, productHandle: p.handle })) };
export function rawDelivery(): RawDeliveryOrder {
  return { id: `gid://shopify/Order/${DELIVERY.orderId}`, test: false, cancelledAt: null, displayFinancialStatus: "PAID", fulfillments: [{ id: `gid://shopify/Fulfillment/${DELIVERY.fulfillmentId}`, status: "SUCCESS", displayStatus: "DELIVERED", deliveredAt: DELIVERY.deliveredAt, fulfillmentLineItems: { pageInfo: { hasNextPage: false }, nodes: DELIVERY.products.map(p => ({ quantity: p.quantity, lineItem: { id: `gid://shopify/LineItem/${p.lineId}`, currentQuantity: p.quantity, product: { handle: p.handle } } })) } }] };
}
export class MemoryLifecycle implements LifecycleStore {
  rows = new Map<string, Preference>(); suppressedEmails = new Set<string>(); changes = 0;
  async scanOrders() { return [DELIVERY.orderId]; }
  async advanceScan() {}
  async ensure(delivery: VerifiedDelivery, emailHash: string) {
    const existing = [...this.rows.values()].find(r => r.fulfillment_id === delivery.fulfillmentId);
    if (existing) return structuredClone(existing);
    const p: Preference = { id: randomUUID(), order_id: delivery.orderId, fulfillment_id: delivery.fulfillmentId, email_hash: emailHash, delivery, status: "unselected", version: 0, selection: null, due_at: null };
    this.rows.set(p.id, p); return structuredClone(p);
  }
  async get(id: string) { return structuredClone(this.rows.get(id) ?? null); }
  async due(now: Date, activation: Date | null) { return [...this.rows.values()].filter(p => p.status === "opted_in" && reminderEligible(p.due_at, now, activation)).map(p => structuredClone(p)); }
  async checked() {}
  async suppressed(hash: string) { return this.suppressedEmails.has(hash); }
  async suppress(hash: string) {
    this.changes++; this.suppressedEmails.add(hash);
    for (const p of this.rows.values()) if (p.email_hash === hash) { p.status = "opted_out"; p.version++; p.due_at = null; }
  }
  async consent(id: string, version: number, selection: Selection) {
    const p = this.rows.get(id);
    if (!p || p.version !== version || p.status === "opted_out" || this.suppressedEmails.has(p.email_hash)) return false;
    this.changes++; Object.assign(p, { status: "opted_in", version: version + 1, selection, due_at: new Date(selection.due) }); return true;
  }
}
export async function preferenceFixture() {
  const store = new MemoryLifecycle(); const pref = await store.ensure(DELIVERY, hashEmailForSuppression(EMAIL));
  return { store, pref };
}
