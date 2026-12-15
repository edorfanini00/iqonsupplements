/** Future-only commerce facts. These rows are not email claims or provider receipts. */
import type { Prisma, PrismaClient } from "@prisma/client";
import { shopifyAdmin, shopifyAdminConfigured } from "../../affiliates/shopify-admin";
import type { OrderSnapshot, EmailLineItem } from "../emails/types";
import { isSubscriptionRenewal, parseOrderPaid, parseLineItem } from "./shopify-payload";

export const OBSERVER_TOPICS = ["orders/paid", "fulfillments/create", "fulfillments/update", "fulfillment_events/create", "fulfillment_events/delete"] as const;
export const ORDER_OBSERVATION = "order_observation";
export const FULFILLMENT_OBSERVATION = "fulfillment_observation";
export function observationCutoff(env: Record<string, string | undefined>): Date | null {
  const raw = env.SUPPLEMENTS_ORDER_OBSERVE_NOT_BEFORE;
  if (!raw || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw)) return null;
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) && date.toISOString() === raw ? date : null;
}
export const OBSERVATION_QUERY = `query FutureOrderObservation($id:ID!){order(id:$id){
 id name email createdAt updatedAt test cancelledAt displayFinancialStatus sourceName tags currencyCode taxesIncluded
 customer{id firstName} currentSubtotalPriceSet{shopMoney{amount}} currentTotalDiscountsSet{shopMoney{amount}}
 totalShippingPriceSet{shopMoney{amount}} currentTotalTaxSet{shopMoney{amount}} currentTotalPriceSet{shopMoney{amount}}
 lineItems(first:100){pageInfo{hasNextPage} nodes{id title variantTitle currentQuantity requiresShipping
 originalUnitPriceSet{shopMoney{amount}} product{id handle} variant{id} sellingPlan{name}}}
 fulfillments(first:50){id status createdAt updatedAt deliveredAt displayStatus
 fulfillmentLineItems(first:100){pageInfo{hasNextPage} nodes{quantity lineItem{id}}}}
}}`;
type Money = { shopMoney?: { amount?: string } };
export interface RawObservationOrder {
  id?: string; name?: string; email?: string | null; createdAt?: string; updatedAt?: string;
  test?: boolean; cancelledAt?: string | null; displayFinancialStatus?: string; sourceName?: string; tags?: string[];
  currencyCode?: string; taxesIncluded?: boolean; customer?: { id?: string; firstName?: string } | null;
  currentSubtotalPriceSet?: Money; currentTotalDiscountsSet?: Money; totalShippingPriceSet?: Money; currentTotalTaxSet?: Money; currentTotalPriceSet?: Money;
  lineItems?: { pageInfo?: { hasNextPage?: boolean }; nodes?: { id?: string; title?: string; variantTitle?: string | null; currentQuantity?: number; requiresShipping?: boolean; originalUnitPriceSet?: Money; product?: { id?: string; handle?: string }; variant?: { id?: string }; sellingPlan?: { name?: string } }[] };
  fulfillments?: { id?: string; status?: string; createdAt?: string; updatedAt?: string; deliveredAt?: string | null; displayStatus?: string;
    fulfillmentLineItems?: { pageInfo?: { hasNextPage?: boolean }; nodes?: { quantity?: number; lineItem?: { id?: string } }[] } }[];
}
export interface ObservedShipment {
  fulfillmentId: string; shippedAt: string; updatedAt: string; status: string;
  deliveredAt: string | null; displayStatus: string; lineItems: EmailLineItem[];
}
export interface ObservedOrder {
  orderId: string; createdAt: string; updatedAt: string;
  snapshot: OrderSnapshot & { customerId: string | null; isRenewal: boolean; source: "shopify-observation-v1" };
  shipments: ObservedShipment[];
}
const numeric = (raw: unknown): string | null => typeof raw === "string" && /^\d{1,20}$/.test(raw.split("/").pop() ?? "") ? raw.split("/").pop()! : null;
const date = (raw: unknown): string | null => typeof raw === "string" && Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : null;
export function mapObservation(raw: RawObservationOrder | null, orderId: string, now: Date): ObservedOrder | null {
  if (!raw || numeric(raw.id) !== orderId || typeof raw.test !== "boolean" || raw.cancelledAt === undefined || !raw.displayFinancialStatus ||
      raw.lineItems?.pageInfo?.hasNextPage !== false || !Array.isArray(raw.lineItems.nodes) || !Array.isArray(raw.fulfillments) || raw.fulfillments.length >= 50) return null;
  const createdAt = date(raw.createdAt), updatedAt = date(raw.updatedAt);
  if (!createdAt || !updatedAt || createdAt > updatedAt || Date.parse(updatedAt) > now.getTime()) return null;
  const money = [raw.currentTotalDiscountsSet, raw.totalShippingPriceSet, raw.currentTotalTaxSet, raw.currentTotalPriceSet];
  if (!raw.currencyCode || !/^[A-Z]{3}$/.test(raw.currencyCode) || typeof raw.taxesIncluded !== "boolean" ||
      money.some(m => !m?.shopMoney?.amount || !Number.isFinite(Number(m.shopMoney.amount)))) return null;
  const rawLines = raw.lineItems.nodes;
  if (rawLines.some(l => !numeric(l.id) || !Number.isSafeInteger(l.currentQuantity) || l.currentQuantity! < 0 || typeof l.title !== "string" || !l.originalUnitPriceSet?.shopMoney?.amount || !Number.isFinite(Number(l.originalUnitPriceSet.shopMoney.amount)))) return null;
  const snapshot = parseOrderPaid({ id: orderId, name: raw.name, email: raw.email, test: raw.test, currency: raw.currencyCode,
    customer: { first_name: raw.customer?.firstName }, taxes_included: raw.taxesIncluded,
    current_total_discounts: raw.currentTotalDiscountsSet?.shopMoney?.amount,
    total_shipping_price: raw.totalShippingPriceSet?.shopMoney?.amount,
    total_shipping_price_set: { shop_money: raw.totalShippingPriceSet?.shopMoney },
    current_total_tax: raw.currentTotalTaxSet?.shopMoney?.amount, current_total_price: raw.currentTotalPriceSet?.shopMoney?.amount,
    line_items: rawLines.map(l => ({ id: l.id, title: l.title, variant_title: l.variantTitle, current_quantity: l.currentQuantity,
      product_id: l.product?.id, variant_id: l.variant?.id, requires_shipping: l.requiresShipping, selling_plan_name: l.sellingPlan?.name,
      price: l.originalUnitPriceSet?.shopMoney?.amount })) })!;
  // Preserve catalog identity without manufacturing a title or losing refunded lines.
  snapshot.lineItems = snapshot.lineItems.map(l => ({ ...l, productHandle: rawLines.find(r => numeric(r.id) === l.id)?.product?.handle ?? null }));
  const shipments: ObservedShipment[] = [];
  for (const f of raw.fulfillments) {
    const fulfillmentId = numeric(f.id), shippedAt = date(f.createdAt), version = date(f.updatedAt);
    if (!fulfillmentId || !shippedAt || !version || shippedAt > version || Date.parse(version) > now.getTime() ||
        f.fulfillmentLineItems?.pageInfo?.hasNextPage !== false || !Array.isArray(f.fulfillmentLineItems.nodes)) return null;
    const lines: EmailLineItem[] = [];
    for (const fl of f.fulfillmentLineItems.nodes) {
      const id = numeric(fl.lineItem?.id);
      if (!id || !Number.isSafeInteger(fl.quantity) || fl.quantity! <= 0) return null;
      const sourceLine = rawLines.find(l => numeric(l.id) === id);
      if (!sourceLine) return null;
      const line = parseLineItem({ id, title: sourceLine.title, variant_title: sourceLine.variantTitle, quantity: fl.quantity,
        product_id: sourceLine.product?.id, variant_id: sourceLine.variant?.id, requires_shipping: sourceLine.requiresShipping,
        selling_plan_name: sourceLine.sellingPlan?.name, price: sourceLine.originalUnitPriceSet?.shopMoney?.amount })!;
      // Shipment quantity is a historical fact, independent of current refunded quantity.
      lines.push({ ...line, productHandle: sourceLine.product?.handle ?? null } as EmailLineItem);
    }
    if (new Set(lines.map(l => l.id)).size !== lines.length) return null;
    shipments.push({ fulfillmentId, shippedAt, updatedAt: version, status: f.status ?? "UNKNOWN", displayStatus: f.displayStatus ?? "UNKNOWN",
      deliveredAt: date(f.deliveredAt), lineItems: lines });
  }
  return { orderId, createdAt, updatedAt, snapshot: { ...snapshot, customerId: numeric(raw.customer?.id),
    isRenewal: isSubscriptionRenewal({ source_name: raw.sourceName, tags: raw.tags?.join(",") }).renewal, source: "shopify-observation-v1" }, shipments };
}
export type ObservationLookup = (orderId: string, now: Date) => Promise<ObservedOrder | null>;
export function shopifyObservationLookup(): ObservationLookup | null {
  if (!shopifyAdminConfigured()) return null;
  return async (orderId, now) => {
    const result = await shopifyAdmin<{ order: RawObservationOrder | null }>(OBSERVATION_QUERY, { id: `gid://shopify/Order/${orderId}` });
    return mapObservation(result.order, orderId, now);
  };
}
export interface ObservationStore {
  hasEvent(topic: string, eventId: string): Promise<boolean>;
  record(topic: string, eventId: string, order: ObservedOrder, cutoff: Date, at: Date): Promise<boolean>;
}
export function prismaObservationStore(db: PrismaClient): ObservationStore {
  return {
    async hasEvent(topic, eventId) {
      return !!await db.transactionalEmail.findUnique({ where: { kind_dedupeKey: { kind: "shopify_observation_event", dedupeKey: `${topic}:${eventId}` } }, select: { id: true } });
    },
    async record(topic, eventId, order, cutoff, at) {
      if (!Number.isFinite(Date.parse(order.createdAt)) || Date.parse(order.createdAt) < cutoff.getTime() ||
          Date.parse(order.createdAt) > at.getTime()) throw new Error("observation_outside_activation");
      // Receipt and facts commit together. A retry after rollback is not lost.
      return db.$transaction(async tx => {
        const receipt = await tx.transactionalEmail.createMany({ data: [{ kind: "shopify_observation_event", dedupeKey: `${topic}:${eventId}`,
          orderId: order.orderId, status: "observed", attempts: 0, createdAt: at, snapshot: { topic, cutoff: cutoff.toISOString() } }], skipDuplicates: true });
        if (!receipt.count) return false;
        const rows = [{ kind: ORDER_OBSERVATION, dedupeKey: order.orderId, orderId: order.orderId, status: "observed", attempts: 0,
          createdAt: new Date(order.createdAt), updatedAt: new Date(order.updatedAt), snapshot: { ...order.snapshot, observationCutoff: cutoff.toISOString() } },
          ...order.shipments.filter(f => Date.parse(f.shippedAt) >= cutoff.getTime()).map(f => ({ kind: FULFILLMENT_OBSERVATION,
            dedupeKey: f.fulfillmentId, orderId: order.orderId, status: f.status === "SUCCESS" ? "observed" : "observed_inactive", attempts: 0,
            createdAt: new Date(f.shippedAt), updatedAt: new Date(f.updatedAt), snapshot: { ...f, source: "shopify-observation-v1", observationCutoff: cutoff.toISOString() } }))];
        for (const row of rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.dedupeKey.localeCompare(b.dedupeKey))) {
          const snapshot = JSON.parse(JSON.stringify(row.snapshot)) as Prisma.InputJsonObject;
          await tx.transactionalEmail.createMany({ data: [{ ...row, snapshot }], skipDuplicates: true });
          // Shopify version fencing: old deliveries cannot replace new facts. At an
          // equal version, inactive wins conservatively over a successful fulfillment.
          await tx.transactionalEmail.updateMany({ where: { kind: row.kind, dedupeKey: row.dedupeKey, orderId: row.orderId, updatedAt: row.status === "observed_inactive" ? { lte: row.updatedAt } : { lt: row.updatedAt } },
            data: { status: row.status, snapshot, updatedAt: row.updatedAt } });
        }
        return true;
      }, { timeout: 3000, maxWait: 1000 });
    },
  };
}
