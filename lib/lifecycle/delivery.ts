import { shopifyAdmin, shopifyAdminConfigured } from "../affiliates/shopify-admin";
import type { DeliveredProduct } from "./products";
import { usageProduct } from "./products";
// Neither fulfillment creation, SUCCESS, shipping email acceptance nor tracking numbers prove delivery.
export const DELIVERY_QUERY = `query LifecycleDelivery($id:ID!){order(id:$id){id test cancelledAt displayFinancialStatus
 fulfillments(first:50){id status displayStatus deliveredAt fulfillmentLineItems(first:100){pageInfo{hasNextPage} nodes{quantity lineItem{id currentQuantity product{handle}}}}}}}`;
interface RawFulfillment {
  id?: string; status?: string; displayStatus?: string; deliveredAt?: string;
  fulfillmentLineItems?: { pageInfo?: { hasNextPage?: boolean }; nodes?: { quantity?: number; lineItem?: { id?: string; currentQuantity?: number; product?: { handle?: string } } }[] };
}
export interface RawDeliveryOrder { id?: string; test?: boolean; cancelledAt?: string | null; displayFinancialStatus?: string; fulfillments?: RawFulfillment[] }
export interface VerifiedDelivery { orderId: string; fulfillmentId: string; deliveredAt: string; products: DeliveredProduct[]; source: "shopify-delivered-at-v1" }
const numeric = (id: string | undefined) => id?.match(/\/(\d{1,20})$/)?.[1] ?? null;
export function mapDeliveries(raw: RawDeliveryOrder | null, orderId: string, now: Date): VerifiedDelivery[] {
  if (!raw || numeric(raw.id) !== orderId || raw.test !== false || raw.cancelledAt !== null || raw.displayFinancialStatus !== "PAID") return [];
  return (raw.fulfillments ?? []).flatMap(f => {
    const id = numeric(f.id), ms = Date.parse(f.deliveredAt ?? "");
    if (!id || f.status !== "SUCCESS" || f.displayStatus !== "DELIVERED" || !Number.isFinite(ms) || ms > now.getTime() || f.fulfillmentLineItems?.pageInfo?.hasNextPage !== false) return [];
    const products: DeliveredProduct[] = [];
    for (const line of f.fulfillmentLineItems.nodes ?? []) {
      const handle = line.lineItem?.product?.handle, lineId = numeric(line.lineItem?.id);
      if (!lineId || !handle || !Number.isSafeInteger(line.quantity) || line.quantity! <= 0 || typeof line.lineItem?.currentQuantity !== "number" || line.lineItem.currentQuantity < line.quantity!) return [];
      if (usageProduct(handle)) products.push({ handle, lineId, quantity: line.quantity! });
    }
    if (!products.length || new Set(products.map(p => p.lineId)).size !== products.length) return [];
    return [{ orderId, fulfillmentId: id, deliveredAt: new Date(ms).toISOString(), products, source: "shopify-delivered-at-v1" as const }];
  });
}
export type DeliveryLookup = (orderId: string, now: Date) => Promise<VerifiedDelivery[]>;
export function shopifyDeliveryLookup(): DeliveryLookup | null {
  if (!shopifyAdminConfigured()) return null;
  return async (orderId, now) => {
    if (!/^\d{1,20}$/.test(orderId)) return [];
    const data = await shopifyAdmin<{ order: RawDeliveryOrder | null }>(DELIVERY_QUERY, { id: `gid://shopify/Order/${orderId}` });
    return mapDeliveries(data.order, orderId, now);
  };
}

/** JSONB normalizes object-key order; compare semantic identity, never serialized object insertion order. */
export function sameDelivery(a: VerifiedDelivery, b: VerifiedDelivery): boolean {
  const identity = (d: VerifiedDelivery) => JSON.stringify([d.source, d.orderId, d.fulfillmentId, d.deliveredAt,
    d.products.map(p => [p.lineId, p.handle, p.quantity]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))]);
  return identity(a) === identity(b);
}
