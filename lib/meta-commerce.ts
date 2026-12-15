import { launchBindings, type LaunchBinding, type QualifiedSkincare, type SkincareQualification } from "./skincare-launch";
import { launchedSkincareProduct } from "./new-skincare";
import { activeSkincareIds } from "./skincare-identity";
import type { ShopifyCart } from "./shopify";

/** Meta (Instagram/Facebook Shop) catalog for IQON Daily skincare.
 *
 * One deterministic mapping serves BOTH the product feed and the website checkout bridge:
 * the committed S8939 launch identity (exact store, handle and variant GID, approved USD price).
 * A Meta content id is the numeric Shopify ProductVariant id, the same id the storefront pixel
 * already sends as `content_ids`. Supplements, legacy formulas and unbound handles never appear.
 * Commerce facts (availability, price) come only from a FRESH Storefront qualification;
 * names, copy and imagery come only from the approved storefront records. */

export const META_CATALOG_ORIGIN = "https://www.iqondaily.com";
export const META_CHECKOUT_PATH = "/meta/checkout";
/** Same per-line ceiling as the storefront bag. */
export const META_MAX_LINE_QUANTITY = 20;
export const META_MAX_LINES = activeSkincareIds.length;
const MAX_PRODUCTS_PARAM = 256;
const MAX_COUPON_LENGTH = 64;

export type MetaCatalogEntry = LaunchBinding & { contentId: string };
export type MetaLine = { contentId: string; quantity: number };
export type MetaCartRequest = { lines: MetaLine[]; coupon?: string };
export type MetaParseError = "invalid" | "duplicate" | "quantity" | "coupon";
export type MetaCartError = MetaParseError | "unknown" | "unavailable" | "stock" | "code" | "provider" | "closed" | "session";
export const META_CART_ERRORS: readonly MetaCartError[] = ["invalid", "duplicate", "quantity", "coupon", "unknown", "unavailable", "stock", "code", "provider", "closed", "session"];
type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };

const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/([1-9][0-9]{0,19})$/;
const LINE = /^([1-9][0-9]{0,19}):([0-9]{1,3})$/;
const COUPON = /^[A-Z0-9][A-Z0-9_-]*$/;

/** Complete, collision-free bindings for the configured store (empty for any other store). */
export function metaCatalog(domain: string | null | undefined): MetaCatalogEntry[] {
  return launchBindings(domain).flatMap(b => {
    const id = VARIANT_GID.exec(b.variantId)?.[1];
    return id ? [{ ...b, contentId: id }] : [];
  });
}

/** Meta's checkout URL contract: `products=<id>:<qty>,<id>:<qty>` and optional `coupon=<code>`.
 * Callers pass every occurrence (URLSearchParams.getAll) so a repeated parameter is refused, not guessed.
 * The whole cart is refused on any malformed, duplicate or out-of-range line: nothing is silently dropped. */
export function parseMetaCart(products: readonly string[], coupon: readonly string[] = []): Result<MetaCartRequest, MetaParseError> {
  if (products.length !== 1 || coupon.length > 1) return { ok: false, error: "invalid" };
  const raw = products[0];
  if (!raw || raw.length > MAX_PRODUCTS_PARAM) return { ok: false, error: "invalid" };
  const entries = raw.split(",");
  if (entries.length > META_MAX_LINES) return { ok: false, error: "invalid" };
  const lines: MetaLine[] = [];
  for (const entry of entries) {
    const match = LINE.exec(entry);
    if (!match) return { ok: false, error: "invalid" };
    const quantity = Number(match[2]);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > META_MAX_LINE_QUANTITY || match[2].startsWith("0")) return { ok: false, error: "quantity" };
    if (lines.some(line => line.contentId === match[1])) return { ok: false, error: "duplicate" };
    lines.push({ contentId: match[1], quantity });
  }
  const code = parseCoupon(coupon[0]);
  if (code === null) return { ok: false, error: "coupon" };
  return { ok: true, value: code ? { lines, coupon: code } : { lines } };
}

/** Empty or absent = no code. Otherwise one bounded, plain code in the storefront's normalized (upper) case;
 * anything else is refused (null). Shopify alone decides whether an existing code applies. */
export function parseCoupon(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  if (value.length > MAX_COUPON_LENGTH * 2) return null;
  const code = value.trim().toUpperCase();
  if (!code) return undefined;
  return code.length <= MAX_COUPON_LENGTH && COUPON.test(code) ? code : null;
}

/** Canonical serialization of an accepted request (never the raw input). */
export function serializeMetaLines(lines: readonly MetaLine[]) {
  return lines.map(line => `${line.contentId}:${line.quantity}`).join(",");
}

export type ResolvedLine = { entry: MetaCatalogEntry; quantity: number };
export function resolveMetaCart(request: MetaCartRequest, catalog: readonly MetaCatalogEntry[]): Result<ResolvedLine[], "unknown"> {
  const lines: ResolvedLine[] = [];
  for (const line of request.lines) {
    const entry = catalog.find(item => item.contentId === line.contentId);
    if (!entry) return { ok: false, error: "unknown" };
    lines.push({ entry, quantity: line.quantity });
  }
  return { ok: true, value: lines };
}

export type QualifiedLine = ResolvedLine & { qualified: QualifiedSkincare };
/** Every line must be the exact qualified variant at its approved price, within fresh stock. */
export function qualifyMetaCart(lines: readonly ResolvedLine[], q: SkincareQualification): Result<QualifiedLine[], "provider" | "unavailable" | "stock"> {
  if (q.status !== "ok") return { ok: false, error: "provider" };
  const out: QualifiedLine[] = [];
  for (const line of lines) {
    const qualified = q.qualified.get(line.entry.handle);
    if (!qualified || qualified.variantId !== line.entry.variantId || qualified.currency !== "USD" || Math.round(qualified.price * 100) !== line.entry.priceCents)
      return { ok: false, error: "unavailable" };
    if (line.quantity > qualified.quantityAvailable) return { ok: false, error: "stock" };
    out.push({ ...line, qualified });
  }
  return { ok: true, value: out };
}

/** Only an https URL on the configured Shopify store, without credentials or a custom port. */
export function checkoutRedirect(url: unknown, shopDomain: string): string | null {
  if (typeof url !== "string" || url.length > 2048) return null;
  let to: URL;
  try { to = new URL(url); } catch { return null; }
  if (to.protocol !== "https:" || to.hostname !== shopDomain || to.username || to.password || to.port) return null;
  return to.href;
}

const cents = (amount: string | undefined) => {
  if (typeof amount !== "string" || !/^\d+(\.\d{1,2})?$/.test(amount)) return NaN;
  return Math.round(Number(amount) * 100);
};
/** The new cart must hold EXACTLY the requested lines (same variants, quantities and approved unit prices,
 * one-time only), the requested code applied (or no code at all), and a checkout URL on the store. */
export function verifyMetaCart(cart: ShopifyCart | null | undefined, lines: readonly QualifiedLine[], coupon: string | undefined, shopDomain: string):
  Result<string, "provider" | "code"> {
  if (!cart || cart.lines.pageInfo.hasNextPage || cart.lines.nodes.length !== lines.length) return { ok: false, error: "provider" };
  if (cart.totalQuantity !== lines.reduce((sum, line) => sum + line.quantity, 0)) return { ok: false, error: "provider" };
  for (const line of lines) {
    const found = cart.lines.nodes.filter(node => node.merchandise.id === line.entry.variantId);
    const node = found[0];
    if (found.length !== 1 || node.quantity !== line.quantity || node.sellingPlanAllocation || node.merchandise.product.handle !== line.entry.handle) return { ok: false, error: "provider" };
    const subtotal = node.cost.subtotalAmount ?? node.cost.totalAmount;
    if (subtotal.currencyCode !== "USD" || cents(subtotal.amount) !== line.entry.priceCents * line.quantity) return { ok: false, error: "provider" };
  }
  if (cart.cost.subtotalAmount.currencyCode !== "USD" || cart.cost.totalAmount.currencyCode !== "USD") return { ok: false, error: "provider" };
  const codes = cart.discountCodes ?? [];
  if (coupon) {
    if (codes.length !== 1 || codes[0].code.toUpperCase() !== coupon || codes[0].applicable !== true) return { ok: false, error: "code" };
  } else if (codes.length) return { ok: false, error: "provider" };
  const url = checkoutRedirect(cart.checkoutUrl, shopDomain);
  return url ? { ok: true, value: url } : { ok: false, error: "provider" };
}

export const META_FEED_COLUMNS = ["id", "title", "description", "availability", "condition", "price", "link", "image_link", "brand", "google_product_category"] as const;
export type MetaFeedRow = Record<(typeof META_FEED_COLUMNS)[number], string>;
export const SKIN_CARE_CATEGORY = "Health & Beauty > Personal Care > Cosmetics > Skin Care";

export class MetaFeedUnavailable extends Error {}

/** Meta's catalog accepts only JPEG or PNG `image_link`s (at least 500x500, under 8 MB). The storefront keeps its
 * approved WebP packshots; Meta gets same-imagery JPEG derivatives of exactly those files (same 1600x2000 pixels, no
 * crop or edit). A derivative is used only while the storefront still shows its source, so a changed packshot fails
 * the feed closed instead of publishing stale imagery. */
export const META_FEED_IMAGES: Readonly<Record<string, { source: string; feed: string }>> = {
  "enzyme-gel-cleanser": { source: "/images/skincare/new-products-only/enzyme-gel-cleanser/packshot.webp", feed: "/images/meta-skincare/enzyme-gel-cleanser.jpg" },
  "exfoliating-pads": { source: "/images/skincare/products/exfoliating-pads.webp", feed: "/images/meta-skincare/exfoliating-pads.jpg" },
  "hyaluronic-serum": { source: "/images/skincare/new-products-only/hyaluronic-serum/packshot.webp", feed: "/images/meta-skincare/hyaluronic-serum.jpg" },
  "retinol-rx": { source: "/images/skincare/products/retinol-rx.webp", feed: "/images/meta-skincare/retinol-rx.jpg" },
  "hydra-c-ferulic-serum": { source: "/images/skincare/products/hydra-c-ferulic-serum.webp", feed: "/images/meta-skincare/hydra-c-ferulic-serum.jpg" },
  "peptide-anti-wrinkle-day-cream": { source: "/images/skincare/new-products-only/peptide-anti-wrinkle-day-cream/packshot.webp", feed: "/images/meta-skincare/peptide-anti-wrinkle-day-cream.jpg" },
  "copper-peptide-restore-cream": { source: "/images/skincare/products/copper-peptide-restore-cream.webp", feed: "/images/meta-skincare/copper-peptide-restore-cream.jpg" },
  "firming-peptide-eye-gel": { source: "/images/skincare/products/firming-peptide-eye-gel.webp", feed: "/images/meta-skincare/firming-peptide-eye-gel.jpg" },
};
const META_IMAGE = /^\/images\/meta-skincare\/[a-z0-9-]+\.(jpe?g|png)$/;

/** Rows for every currently qualified product, in the committed identity order. Fails closed (throws) on an
 * unconfirmed qualification, an empty result, or any missing approved field: never a synthetic or empty catalog. */
export function metaFeedRows(catalog: readonly MetaCatalogEntry[], q: SkincareQualification): MetaFeedRow[] {
  if (!catalog.length || q.status !== "ok") throw new MetaFeedUnavailable("Skincare availability is not confirmed.");
  const rows = catalog.flatMap(entry => {
    const qualified = q.qualified.get(entry.handle);
    if (!qualified || qualified.variantId !== entry.variantId || qualified.currency !== "USD" || Math.round(qualified.price * 100) !== entry.priceCents) return [];
    const product = launchedSkincareProduct(qualified);
    const image = Object.hasOwn(META_FEED_IMAGES, entry.handle) ? META_FEED_IMAGES[entry.handle] : undefined;
    if (!product || product.id !== entry.handle || !product.name?.trim() || !product.description?.trim() || !image || product.image !== image.source || !META_IMAGE.test(image.feed))
      throw new MetaFeedUnavailable("Approved product content is incomplete.");
    return [{
      id: entry.contentId, title: product.name, description: product.description, availability: "in stock", condition: "new",
      price: `${(entry.priceCents / 100).toFixed(2)} USD`, link: `${META_CATALOG_ORIGIN}/products/${entry.handle}`,
      image_link: `${META_CATALOG_ORIGIN}${image.feed}`, brand: "IQON", google_product_category: SKIN_CARE_CATEGORY,
    }];
  });
  if (!rows.length) throw new MetaFeedUnavailable("No skincare product is available to order.");
  return rows;
}

const FORMULA = /^[=+\-@\t\r]/;
function csvField(value: string) {
  const text = value.replace(/\s+/g, " ").trim();
  // Fail closed rather than alter approved copy: no control characters and nothing a spreadsheet would evaluate.
  if (!text || /[\u0000-\u001f\u007f]/.test(text) || FORMULA.test(text) || text.length > 5000) throw new MetaFeedUnavailable("Feed field rejected.");
  return `"${text.replace(/"/g, '""')}"`;
}
export function metaFeedCsv(rows: readonly MetaFeedRow[]) {
  return [META_FEED_COLUMNS.join(","), ...rows.map(row => META_FEED_COLUMNS.map(column => csvField(row[column])).join(","))].join("\n") + "\n";
}
