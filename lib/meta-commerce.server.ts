import { headers } from "next/headers";
import { parseVisitorConsent, type VisitorConsent } from "./shopify-consent";
import { CART_CREATE, CHECKOUT_CONSENT_QUERY } from "./shopify-operations";
import { shopifyConfig, shopifyRequest, type ShopifyCart } from "./shopify";
import { launchBindings, NO_QUALIFICATION, qualifySkincare, SKINCARE_QUALIFICATION_QUERY, UNAVAILABLE_QUALIFICATION, type SkincareQualification } from "./skincare-launch";
import { launchedSkincareProduct } from "./new-skincare";
import {
  META_CART_ERRORS, META_CHECKOUT_PATH, MetaFeedUnavailable, metaCatalog, metaFeedCsv, metaFeedRows, parseMetaCart, qualifyMetaCart,
  resolveMetaCart, serializeMetaLines, verifyMetaCart, type MetaCartError, type MetaCartRequest,
} from "./meta-commerce";

// No request data, cart ids, checkout URLs or codes are logged anywhere in this module.
const PRIVATE_HEADERS = { "Cache-Control": "private, no-store, max-age=0", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff" };
const MAX_FORM_BYTES = 2048;

/** Same buyer-IP rule as the storefront cart (lib/shopify.server.ts). */
async function buyerIP() {
  const requestHeaders = await headers();
  return process.env.VERCEL
    ? requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined
    : requestHeaders.get("cf-connecting-ip") || undefined;
}
/** The configured store, buyer-IP-scoped Storefront access and a FRESH, uncached S8939 qualification (the same
 * query and pure qualifier as every storefront cart mutation). It never reads or writes the customer's bag cookie.
 * null = store not configured (preview); a misconfigured store throws. */
async function isolatedStorefront() {
  const settings = shopifyConfig(process.env);
  if (!settings) return null;
  const ip = await buyerIP();
  const request = <T>(query: string, variables: Record<string, unknown>) => shopifyRequest<T>(settings, query, variables, ip);
  const qualify = async (): Promise<SkincareQualification> => {
    const bindings = launchBindings(settings.domain);
    if (!bindings.length) return NO_QUALIFICATION;
    try { return qualifySkincare(bindings, (await request<{ nodes: unknown[] }>(SKINCARE_QUALIFICATION_QUERY, { ids: bindings.map(b => b.variantId) })).nodes); }
    catch { return UNAVAILABLE_QUALIFICATION; }
  };
  return { domain: settings.domain, request, qualify };
}

export type MetaLandingLine = { handle: string; name: string; size: string; image: string; quantity: number; unitPrice: number; lineTotal: number };
export type MetaLanding =
  | { kind: "error"; error: MetaCartError; retry?: string }
  | { kind: "ready"; lines: MetaLandingLine[]; subtotal: number; currency: "USD"; products: string; coupon?: string; notice?: MetaCartError };

const noticeFrom = (values: string[]) => values.length === 1 && (META_CART_ERRORS as readonly string[]).includes(values[0]) ? values[0] as MetaCartError : undefined;
export const landingHref = (request: MetaCartRequest, extra: Record<string, string> = {}) => {
  const params = new URLSearchParams({ products: serializeMetaLines(request.lines), ...(request.coupon ? { coupon: request.coupon } : {}), ...extra });
  return `${META_CHECKOUT_PATH}?${params}`;
};

/** GET /meta/checkout: read-only. It validates the Meta link and shows the fresh price of each line; it never
 * creates a cart, touches the customer's bag or sets a cookie. */
export async function metaLanding(params: URLSearchParams): Promise<MetaLanding> {
  const notice = noticeFrom(params.getAll("error"));
  if (!params.getAll("products").length && notice) return { kind: "error", error: notice };
  const parsed = parseMetaCart(params.getAll("products"), params.getAll("coupon"));
  if (!parsed.ok) return { kind: "error", error: parsed.error };
  const request = parsed.value, retry = landingHref(request);
  try {
    const store = await isolatedStorefront();
    if (!store) return { kind: "error", error: "closed" };
    const resolved = resolveMetaCart(request, metaCatalog(store.domain));
    if (!resolved.ok) return { kind: "error", error: resolved.error };
    const qualified = qualifyMetaCart(resolved.value, await store.qualify());
    if (!qualified.ok) return { kind: "error", error: qualified.error, retry };
    const lines = qualified.value.map(line => {
      const product = launchedSkincareProduct(line.qualified);
      if (!product) throw new Error("Approved product record missing.");
      const unitPrice = line.entry.priceCents / 100;
      return { handle: product.id, name: product.name, size: product.size, image: product.image, quantity: line.quantity, unitPrice,
        lineTotal: line.entry.priceCents * line.quantity / 100 };
    });
    return { kind: "ready", lines, subtotal: lines.reduce((sum, line) => sum + Math.round(line.lineTotal * 100), 0) / 100, currency: "USD",
      products: serializeMetaLines(request.lines), ...(request.coupon ? { coupon: request.coupon } : {}), ...(notice ? { notice } : {}) };
  } catch {
    return { kind: "error", error: "provider", retry };
  }
}

/** A same-origin form post only: browsers always send Origin on a POST navigation. No JSON, no cross-site. */
function sameOriginForm(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return request.headers.get("origin") === new URL(request.url).origin && (site === null || site === "same-origin")
    && (request.headers.get("content-type") || "").toLowerCase().startsWith("application/x-www-form-urlencoded");
}
const back = (error: MetaCartError, request?: MetaCartRequest) => new Response(null, { status: 303, headers: {
  ...PRIVATE_HEADERS, Location: request ? landingHref(request, { error }) : `${META_CHECKOUT_PATH}?${new URLSearchParams({ error })}` } });

type CreatePayload = { cartCreate: { cart: ShopifyCart | null; userErrors: { message: string }[] } };

/** POST /api/meta-checkout: the user-confirmed handoff. Re-validates everything against a FRESH qualification,
 * creates a NEW isolated Shopify cart (the customer's bag cookie is never read or written) and redirects only to
 * that cart's verified checkout on the configured Shopify store. No order is placed here. */
export async function metaCheckoutResponse(request: Request): Promise<Response> {
  if (!sameOriginForm(request)) return back("session");
  if (Number(request.headers.get("content-length") || 0) > MAX_FORM_BYTES) return back("invalid");
  let text: string;
  try { text = await request.text(); } catch { return back("invalid"); }
  if (text.length > MAX_FORM_BYTES) return back("invalid");
  const form = new URLSearchParams(text);
  const parsed = parseMetaCart(form.getAll("products"), form.getAll("coupon"));
  if (!parsed.ok) return back(parsed.error);
  const cartRequest = parsed.value;
  let visitorConsent: VisitorConsent;
  try {
    const consent = form.getAll("visitorConsent");
    if (consent.length > 1 || (consent[0]?.length ?? 0) > 256) throw new Error("Invalid consent.");
    visitorConsent = parseVisitorConsent(consent[0] ? JSON.parse(consent[0]) : undefined);
  } catch { return back("invalid", cartRequest); }
  if (request.headers.get("Sec-GPC") === "1") visitorConsent = { ...visitorConsent, marketing: false, saleOfData: false };
  try {
    const store = await isolatedStorefront();
    if (!store) return back("closed", cartRequest);
    const resolved = resolveMetaCart(cartRequest, metaCatalog(store.domain));
    if (!resolved.ok) return back(resolved.error, cartRequest);
    const qualified = qualifyMetaCart(resolved.value, await store.qualify());
    if (!qualified.ok) return back(qualified.error, cartRequest);
    const lines = qualified.value;
    const created = await store.request<CreatePayload>(CART_CREATE, { input: {
      lines: lines.map(line => ({ merchandiseId: line.entry.variantId, quantity: line.quantity })),
      ...(cartRequest.coupon ? { discountCodes: [cartRequest.coupon] } : {}),
    } });
    if (created.cartCreate.userErrors.length) return back("provider", cartRequest);
    const first = verifyMetaCart(created.cartCreate.cart, lines, cartRequest.coupon, store.domain);
    if (!first.ok) return back(first.error, cartRequest);
    // Same consent-carrying read as the storefront checkout, re-verified before any redirect.
    const consented = await store.request<{ cart: ShopifyCart | null }>(CHECKOUT_CONSENT_QUERY, { id: created.cartCreate.cart!.id, visitorConsent });
    const verified = verifyMetaCart(consented.cart, lines, cartRequest.coupon, store.domain);
    if (!verified.ok) return back(verified.error, cartRequest);
    return new Response(null, { status: 303, headers: { ...PRIVATE_HEADERS, "Referrer-Policy": "no-referrer", Location: verified.value } });
  } catch {
    return back("provider", cartRequest);
  }
}

const FEED_HEADERS = { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=300", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };
/** GET /feeds/meta-skincare.csv: public and read-only. Fails closed (503, never an empty or synthetic catalog). */
export async function metaFeedResponse(): Promise<Response> {
  try {
    const store = await isolatedStorefront();
    if (!store) throw new MetaFeedUnavailable("Store is not configured.");
    return new Response(metaFeedCsv(metaFeedRows(metaCatalog(store.domain), await store.qualify())), { headers: FEED_HEADERS });
  } catch {
    return new Response("The skincare feed is temporarily unavailable.\n", { status: 503, headers: {
      "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "300", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" } });
  }
}
