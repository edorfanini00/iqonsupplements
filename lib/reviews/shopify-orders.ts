/**
 * Read-only Shopify Admin GraphQL helpers for review-request eligibility and backfill.
 *
 * `shopifyAdminOrderStatusLookup` deliberately queries ONLY non-PCD (non-Protected
 * Customer Data) fields — `test`, `cancelledAt`, `displayFinancialStatus`, `sourceName`,
 * `tags`, and line item quantities/product handles — because recipient email and name
 * are already stored in `supplements_transactional_emails.snapshot`. That ensures live
 * cancellation/refund verification works with standard `read_orders` scope.
 */
import { shopifyAdmin, shopifyAdminConfigured } from "../affiliates/shopify-admin";
import type { EmailLineItem } from "../orders/emails/types";
import { isSubscriptionRenewal } from "../orders/webhooks/shopify-payload";
import { normalizeCustomerEmail } from "./config";

export type NormalizedFinancialStatus =
  | "paid"
  | "partially_refunded"
  | "refunded"
  | "voided"
  | "pending"
  | "authorized"
  | "partially_paid"
  | "expired"
  | "unknown";

export interface OrderLiveLineStatus {
  lineId: string;
  title: string;
  currentQuantity: number;
  productId: string | null;
  productHandle: string | null;
}

export interface OrderLiveStatus {
  orderId: string;
  orderName: string | null;
  test: boolean;
  cancelled: boolean;
  financialStatus: NormalizedFinancialStatus;
  isRenewal: boolean;
  lineItems: OrderLiveLineStatus[];
}

export type OrderStatusLookup = (orderIds: string[]) => Promise<Map<string, OrderLiveStatus | null>>;

export const REVIEW_ORDER_STATUS_QUERY = `query ReviewOrderStatuses($ids:[ID!]!){
  nodes(ids:$ids){
    ... on Order {
      id
      name
      test
      cancelledAt
      displayFinancialStatus
      sourceName
      tags
      lineItems(first:100){
        nodes{
          id
          title
          currentQuantity
          product{ id handle }
        }
      }
    }
  }
}`;

type RawOrderStatusNode = {
  id?: string | null;
  name?: string | null;
  test?: boolean | null;
  cancelledAt?: string | null;
  displayFinancialStatus?: string | null;
  sourceName?: string | null;
  tags?: string[] | string | null;
  lineItems?: {
    nodes?: {
      id?: string | null;
      title?: string | null;
      currentQuantity?: number | null;
      product?: { id?: string | null; handle?: string | null } | null;
    }[];
  } | null;
} | null;

function tailNumericId(gid: string | null | undefined): string | null {
  if (!gid) return null;
  const tail = gid.split("/").pop() ?? "";
  return /^\d{1,20}$/.test(tail) ? tail : null;
}

export function normalizeFinancialStatus(raw: string | null | undefined): NormalizedFinancialStatus {
  const key = (raw ?? "").trim().toLowerCase().replace(/\s+/g, "_");
  switch (key) {
    case "paid":
      return "paid";
    case "partially_refunded":
      return "partially_refunded";
    case "refunded":
      return "refunded";
    case "voided":
      return "voided";
    case "pending":
      return "pending";
    case "authorized":
      return "authorized";
    case "partially_paid":
      return "partially_paid";
    case "expired":
      return "expired";
    default:
      return "unknown";
  }
}

export function mapAdminOrderStatus(node: RawOrderStatusNode): OrderLiveStatus | null {
  if (!node) return null;
  const orderId = tailNumericId(node.id);
  if (!orderId) return null;
  const tagsCsv = Array.isArray(node.tags) ? node.tags.join(", ") : typeof node.tags === "string" ? node.tags : "";
  const renewal = isSubscriptionRenewal({ source_name: node.sourceName ?? undefined, tags: tagsCsv });
  const lineItems: OrderLiveLineStatus[] = (node.lineItems?.nodes ?? []).flatMap((line) => {
    const lineId = tailNumericId(line.id);
    if (!lineId) return [];
    return [
      {
        lineId,
        title: typeof line.title === "string" ? line.title : "",
        currentQuantity: typeof line.currentQuantity === "number" ? line.currentQuantity : 0,
        productId: tailNumericId(line.product?.id),
        productHandle: typeof line.product?.handle === "string" ? line.product.handle : null,
      },
    ];
  });
  return {
    orderId,
    orderName: typeof node.name === "string" ? node.name : null,
    test: node.test === true,
    cancelled: Boolean(node.cancelledAt),
    financialStatus: normalizeFinancialStatus(node.displayFinancialStatus),
    isRenewal: renewal.renewal,
    lineItems,
  };
}

export function shopifyAdminOrderStatusLookup(): OrderStatusLookup | null {
  if (!shopifyAdminConfigured()) return null;
  return async (orderIds) => {
    const unique = [...new Set(orderIds.filter((id) => /^\d{1,20}$/.test(id)))];
    const out = new Map<string, OrderLiveStatus | null>();
    const batchSize = 50;
    for (let i = 0; i < unique.length; i += batchSize) {
      const slice = unique.slice(i, i + batchSize);
      const gids = slice.map((id) => `gid://shopify/Order/${id}`);
      const data = await shopifyAdmin<{ nodes: RawOrderStatusNode[] }>(REVIEW_ORDER_STATUS_QUERY, { ids: gids });
      for (const id of slice) out.set(id, null);
      for (const node of data.nodes ?? []) {
        const mapped = mapAdminOrderStatus(node);
        if (mapped) out.set(mapped.orderId, mapped);
      }
    }
    return out;
  };
}

/** Shape returned when querying historical orders from Shopify Admin for one-off backfill. */
export interface AdminHistoricalOrder {
  orderId: string;
  orderName: string;
  email: string | null;
  customerId: string | null;
  firstName: string | null;
  fullName: string | null;
  test: boolean;
  cancelled: boolean;
  financialStatus: NormalizedFinancialStatus;
  isRenewal: boolean;
  firstShippedAt: Date | null;
  shippedLineItems: BackfillLineItem[];
}

/** Shipped line plus Shopify's product handle, which resolves the catalog product even when the title does not. */
export type BackfillLineItem = EmailLineItem & { productHandle?: string | null };

export const ADMIN_BACKFILL_ORDERS_QUERY = `query BackfillReviewOrders($first:Int!, $after:String, $query:String!){
  orders(first:$first, after:$after, query:$query, sortKey:CREATED_AT, reverse:true){
    pageInfo{ hasNextPage endCursor }
    nodes{
      id
      name
      email
      test
      cancelledAt
      displayFinancialStatus
      sourceName
      tags
      customer{ id firstName lastName email }
      shippingAddress{ firstName lastName name }
      fulfillments(first:20){
        status
        createdAt
        trackingInfo(first:5){ number url }
        fulfillmentLineItems(first:50){
          nodes{
            quantity
            lineItem{
              id
              title
              currentQuantity
              variantTitle
              product{ id handle }
              variant{ id image{ url } }
            }
          }
        }
      }
    }
  }
}`;

type RawBackfillOrderNode = {
  id?: string | null;
  name?: string | null;
  email?: string | null;
  test?: boolean | null;
  cancelledAt?: string | null;
  displayFinancialStatus?: string | null;
  sourceName?: string | null;
  tags?: string[] | string | null;
  customer?: { id?: string | null; firstName?: string | null; lastName?: string | null; email?: string | null } | null;
  shippingAddress?: { firstName?: string | null; lastName?: string | null; name?: string | null } | null;
  fulfillments?: {
    status?: string | null;
    createdAt?: string | null;
    trackingInfo?: { number?: string | null; url?: string | null }[] | null;
    fulfillmentLineItems?: {
      nodes?: {
        quantity?: number | null;
        lineItem?: {
          id?: string | null;
          title?: string | null;
          currentQuantity?: number | null;
          variantTitle?: string | null;
          product?: { id?: string | null; handle?: string | null } | null;
          variant?: { id?: string | null; image?: { url?: string | null } | null } | null;
        } | null;
      }[];
    } | null;
  }[] | null;
};

export function mapAdminBackfillOrder(node: RawBackfillOrderNode): AdminHistoricalOrder | null {
  const orderId = tailNumericId(node.id);
  if (!orderId) return null;
  const tagsCsv = Array.isArray(node.tags) ? node.tags.join(", ") : typeof node.tags === "string" ? node.tags : "";
  const renewal = isSubscriptionRenewal({ source_name: node.sourceName ?? undefined, tags: tagsCsv });

  const trackedFulfillments = (node.fulfillments ?? []).filter((f) => {
    const st = (f.status ?? "").toLowerCase();
    if (st !== "success" && st !== "open") return false;
    const hasTracking = (f.trackingInfo ?? []).some((t) => Boolean(t?.number?.trim() || t?.url?.trim()));
    return hasTracking;
  });

  let firstShippedAt: Date | null = null;
  const lineMap = new Map<string, BackfillLineItem>();
  for (const f of trackedFulfillments) {
    if (f.createdAt) {
      const ts = new Date(f.createdAt);
      if (!Number.isNaN(ts.getTime()) && (!firstShippedAt || ts.getTime() < firstShippedAt.getTime())) {
        firstShippedAt = ts;
      }
    }
    for (const fli of f.fulfillmentLineItems?.nodes ?? []) {
      const li = fli.lineItem;
      const lineId = tailNumericId(li?.id);
      const qty = typeof fli.quantity === "number" ? fli.quantity : 0;
      const currentQty = typeof li?.currentQuantity === "number" ? li.currentQuantity : qty;
      if (!lineId || qty <= 0 || currentQty <= 0) continue;
      if (!lineMap.has(lineId)) {
        lineMap.set(lineId, {
          id: lineId,
          productId: tailNumericId(li?.product?.id),
          variantId: tailNumericId(li?.variant?.id),
          title: li?.title ?? li?.product?.handle ?? "IQON item",
          variantTitle: li?.variantTitle ?? null,
          quantity: qty,
          unitPrice: "0.00",
          lineTotal: "0.00",
          sellingPlanName: null,
          requiresShipping: true,
          imageUrl: li?.variant?.image?.url ?? null,
          productHandle: li?.product?.handle ?? null,
        });
      }
    }
  }

  const firstName = node.customer?.firstName ?? node.shippingAddress?.firstName ?? null;
  const fullName =
    node.shippingAddress?.name ??
    ([node.customer?.firstName, node.customer?.lastName].filter(Boolean).join(" ") || null);

  return {
    orderId,
    orderName: node.name ?? `#${orderId}`,
    email: normalizeCustomerEmail(node.email ?? node.customer?.email),
    customerId: tailNumericId(node.customer?.id),
    firstName,
    fullName,
    test: node.test === true,
    cancelled: Boolean(node.cancelledAt),
    financialStatus: normalizeFinancialStatus(node.displayFinancialStatus),
    isRenewal: renewal.renewal,
    firstShippedAt,
    shippedLineItems: [...lineMap.values()],
  };
}

export async function fetchShopifyHistoricalOrders(opts: { sinceDate: Date; maxOrders?: number }): Promise<AdminHistoricalOrder[]> {
  if (!shopifyAdminConfigured()) return [];
  const sinceIso = opts.sinceDate.toISOString();
  const max = opts.maxOrders ?? 500;
  const query = `created_at:>=${sinceIso} fulfillment_status:shipped -test:true`;
  const results: AdminHistoricalOrder[] = [];
  let after: string | null = null;
  while (results.length < max) {
    const data: {
      orders: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: RawBackfillOrderNode[];
      };
    } = await shopifyAdmin(ADMIN_BACKFILL_ORDERS_QUERY, {
      first: Math.min(50, max - results.length),
      after,
      query,
    });
    for (const node of data.orders.nodes ?? []) {
      const mapped = mapAdminBackfillOrder(node);
      if (mapped) results.push(mapped);
    }
    if (!data.orders.pageInfo.hasNextPage || !data.orders.pageInfo.endCursor) break;
    after = data.orders.pageInfo.endCursor;
  }
  return results;
}
