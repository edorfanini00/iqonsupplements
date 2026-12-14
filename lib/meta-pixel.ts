import type { CartItem } from "./catalog";
import {nativeConsent,nativeConsentReady} from "./shopify-consent";

export const META_PIXEL_ID = process.env.NEXT_PUBLIC_META_PIXEL_ID || "1006368245818889";
type Pixel = {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Pixel;
  loaded: boolean;
  version: string;
  disablePushState?: boolean;
};
declare global {
  interface Window { fbq?: Pixel; _fbq?: Pixel }
}

export function isStorefrontPath(pathname: string) {
  // /review pages carry a signed review/unsubscribe token in the URL: never send them to Meta.
  return !/^\/(account|affiliates|api|review)(\/|$)/.test(pathname);
}
export function pixelAllowed() {
  const consent=nativeConsent();
  return typeof window !== "undefined" &&
    consent.marketing && consent.saleOfData &&
    (window.navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl !== true &&
    isStorefrontPath(window.location.pathname);
}

let initialized = false;
let lastPage: string | undefined;
let lastProduct: string | undefined;

// Discard unsent events before unloading a previously initialized runtime.
// Native Shopify consent remains the only source of the permission decision.
export function syncPixelConsent() {
  const consent=nativeConsent();
  if(consent.marketing&&consent.saleOfData)return false;
  lastPage=undefined;lastProduct=undefined;
  if(typeof window==="undefined")return false;
  // Unready/stale permission pauses the runtime, but is not a refusal. Only a
  // fresh native decision or GPC authorizes erasing previously consented IDs.
  const refused=nativeConsentReady()||
    (window.navigator as Navigator & {globalPrivacyControl?:boolean}).globalPrivacyControl===true;
  if(initialized){
    if(Array.isArray(window.fbq?.queue))window.fbq.queue.length=0;
    window.fbq?.("consent","revoke");
  }
  if(refused&&typeof document!=="undefined")for(const name of ["_fbp","_fbc"]){
    for(const domain of ["","; Domain=www.iqondaily.com","; Domain=iqondaily.com"])
      document.cookie=`${name}=; Max-Age=0; Path=/; Secure; SameSite=Lax${domain}`;
  }
  return initialized;
}

// The standard Meta queue. next/script owns the single external script load.
export function initializePixel() {
  if (!pixelAllowed()) return false;
  if (initialized) return true;
  if (!window.fbq) {
    const queue = function (...args: unknown[]) {
      if (queue.callMethod) queue.callMethod(...args);
      else queue.queue.push(args);
    } as Pixel;
    queue.queue = [];
    queue.push = queue;
    queue.loaded = true;
    queue.version = "2.0";
    window.fbq = queue;
    window._fbq = queue;
  }
  // App Router owns PageView. Meta's history listener would otherwise send
  // automatic views before our route effect can exclude account/affiliate pages.
  window.fbq.disablePushState = true;
  // Only the explicit storefront events below; no automatic button/form events.
  window.fbq("set", "autoConfig", false, META_PIXEL_ID);
  window.fbq("consent", "grant");
  window.fbq("init", META_PIXEL_ID);
  initialized = true;
  return true;
}

export function trackPageView(route: string) {
  if (!pixelAllowed()) {
    lastPage = undefined;
    lastProduct = undefined;
    if (typeof window !== "undefined") window.fbq?.("consent", "revoke");
    return;
  }
  if (!initializePixel() || lastPage === route) return;
  window.fbq?.("consent", "grant");
  // trackSingle supports repeated explicit SPA views; Meta deduplicates the
  // broadcast track(PageView) for the document when its history listener is off.
  window.fbq?.("trackSingle", META_PIXEL_ID, "PageView");
  lastPage = route;
}

type ProductEvent = { variantId: string; name: string; price: number; currency: string; quantity?: number };
export function productPayload({variantId, name, price, currency, quantity = 1}: ProductEvent) {
  const id = /^(?:gid:\/\/shopify\/ProductVariant\/)?(\d+)$/.exec(variantId)?.[1];
  if (!id || !Number.isFinite(price) || price < 0 || !Number.isInteger(quantity) || quantity < 1 || currency !== "USD") return null;
  return {content_ids: [id], content_type: "product", content_name: name,
    value: Math.round(price * quantity * 100) / 100, currency,
    contents: [{id, quantity, item_price: price}]};
}
export function trackViewContent(product: ProductEvent) {
  if (!pixelAllowed()) return;
  const payload = productPayload(product);
  if (!payload) return;
  const key = `${window.location.pathname}${window.location.search}:${product.variantId}`;
  if (lastProduct === key || !initializePixel()) return;
  window.fbq?.("trackSingle", META_PIXEL_ID, "ViewContent", payload);
  lastProduct = key;
}
export function resetProductView() { lastProduct = undefined; }

// Called only after this add request succeeds. A browser's cached cart can be
// stale (another tab, or an expired cart), so never infer this operation's quantity
// by subtracting that cache. Bound the accepted request by the returned line.
export function trackCartAddition(items: CartItem[], variantId: string, requestedQuantity: number, sellingPlanId?: string) {
  if (!pixelAllowed() || !Number.isInteger(requestedQuantity) || requestedQuantity < 1) return;
  const line = items.find(item => item.variantId === variantId && item.sellingPlanId === sellingPlanId);
  if (!line || line.quantity <= 0 || line.amount === undefined) return;
  const quantity = Math.min(requestedQuantity, line.quantity);
  const payload = productPayload({variantId, name: line.name || line.id,
    price: line.amount / line.quantity, currency: line.currency || "USD", quantity});
  if (payload && initializePixel()) window.fbq?.("trackSingle", META_PIXEL_ID, "AddToCart", payload);
}
