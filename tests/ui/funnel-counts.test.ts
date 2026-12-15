// @vitest-environment jsdom
// Client emitter for first-party daily funnel counts: real shell, product page and checkout link; synthetic commerce only.
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import { StoreShell, useStore } from "../../app/store-shell";
import { ProductPage } from "../../app/shop-pages";
import { products, type CartItem, type Product } from "../../lib/catalog";
import { FUNNEL_LANDING_KEY } from "../../lib/funnel-counts";

vi.mock("next/navigation", () => ({ usePathname: () => "/products/gut-health", useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("../../app/meta-pixel", () => ({ StorefrontMetaPixel: () => null }));
vi.mock("../../app/google-attribution", () => ({ GoogleAttribution: () => null }));

const CHECKOUT = "https://nr9zd0-t5.myshopify.com/cart/c/synthetic-cart?key=synthetic";
const product = (id: string): Product => ({ ...products.find(p => p.id === id)!, available: true, pricePending: false,
  variants: [{ id: `gid://shopify/ProductVariant/${id.length}0${id.charCodeAt(0)}`, title: "Default Title", available: true, price: 30, currency: "USD" }] });
const gut = product("gut-health"), nmn = product("nmn");
const line = (p: Product, quantity = 1): CartItem => ({ id: p.id, lineId: `line-${p.id}`, variantId: p.variants![0].id, quantity, purchase: "once", frequency: "once", amount: 30 * quantity, currency: "USD", name: p.name });

type Consent = { status: "loaded" | "loading" | "absent"; analytics?: boolean; marketing?: boolean; gpc?: boolean };
function consent({ status, analytics = false, marketing = false, gpc = false }: Consent) {
  const w = window as unknown as { Shopify?: unknown };
  if (status === "absent") delete w.Shopify;
  else w.Shopify = { customerPrivacy: { consentStatus: status, analyticsProcessingAllowed: () => analytics, marketingAllowed: () => marketing,
    preferencesProcessingAllowed: () => false, saleOfDataAllowed: () => marketing } };
  if (gpc) Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true });
  else delete (navigator as unknown as { globalPrivacyControl?: boolean }).globalPrivacyControl;
}

let beacons: { body: Record<string, unknown>; init: RequestInit }[] = [];
let cart: CartItem[] = [];
let failAdd = false;
function stubFetch() {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/funnel") { beacons.push({ body: JSON.parse(String(init!.body)), init: init! }); return new Response(null, { status: 204 }); }
    if (url === "/api/checkout") return Response.json({ checkoutUrl: CHECKOUT });
    expect(url).toBe("/api/cart");
    if (init?.body) {
      const input = JSON.parse(String(init.body));
      if (input.action === "add") {
        if (failAdd) return Response.json({ error: "This product is sold out." }, { status: 422 });
        const p = [gut, nmn].find(item => item.id === input.id)!;
        cart = [...cart.filter(i => i.id !== p.id), line(p, (cart.find(i => i.id === p.id)?.quantity ?? 0) + input.quantity)];
      }
    }
    return Response.json({ items: cart, discountCodes: [], currency: "USD", subtotal: cart.reduce((n, i) => n + (i.amount ?? 0), 0) });
  }));
}
beforeEach(() => { beacons = []; cart = []; failAdd = false; sessionStorage.clear(); stubFetch(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); consent({ status: "absent" }); });

function OpenBag() { const store = useStore(); return React.createElement("button", { disabled: !store.ready, onClick: store.openBag }, "Open test bag"); }
async function view(p: Product, funnelCounts = true) {
  const result = render(React.createElement(StoreShell, { catalog: { products: [gut, nmn], mode: "live", currency: "USD" }, funnelCounts },
    React.createElement(ProductPage, { product: p }), React.createElement(OpenBag)));
  await waitFor(() => expect(screen.getByRole("button", { name: "Open test bag" }).hasAttribute("disabled")).toBe(false));
  return result;
}
const steps = () => beacons.map(b => `${b.body.step}:${b.body.handle}`);
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const cartPosts = () => (fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls.filter(([url, init]) => url === "/api/cart" && init?.body).length;
async function addToBag(container: HTMLElement) {
  const before = cartPosts();
  fireEvent.click(container.querySelector(".add-to-bag-row > button.button")!);
  await waitFor(() => expect(cartPosts()).toBe(before + 1));
  await waitFor(() => expect(document.querySelector(".bag-sheet")?.textContent).not.toContain("Updating your bag"));
  await settle();
}
async function checkoutLink() {
  if (!screen.queryByRole("dialog")) fireEvent.click(screen.getByRole("button", { name: "Open test bag" }));
  return await screen.findByRole("link", { name: /Secure checkout/ }, { timeout: 3000 });
}

it.each<[string, Consent, boolean]>([
  ["feature flag off, consent granted", { status: "loaded", analytics: true, marketing: true }, false],
  ["analytics denied (marketing granted)", { status: "loaded", analytics: false, marketing: true }, true],
  ["GPC on with analytics granted", { status: "loaded", analytics: true, gpc: true }, true],
  ["consent still loading", { status: "loading", analytics: true }, true],
  ["consent API absent", { status: "absent" }, true],
])("%s: zero funnel requests for view, add and handoff", async (_label, state, flag) => {
  consent(state);
  cart = [line(nmn)];
  const { container } = await view(gut, flag);
  await addToBag(container);
  const link = await checkoutLink();
  expect(link.getAttribute("href")).toBe(CHECKOUT);
  expect(fireEvent.click(link)).toBe(true);
  fireEvent.keyDown(link, { key: "Enter" }); fireEvent.click(link, { detail: 0 });
  await settle();
  expect(beacons).toEqual([]);
  expect(sessionStorage.length).toBe(0);
  const calls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(c => c[0]);
  expect(calls).not.toContain("/api/funnel");
});

it("granted: one landing per tab session, product_view on every view, only {handle, step} sent without cookies or URL", async () => {
  consent({ status: "loaded", analytics: true });
  await view(gut); await settle();
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health"]);
  cleanup();
  await view(nmn); await settle();
  cleanup();
  await view(gut); await settle();
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health", "product_view:nmn", "product_view:gut-health"]);
  // The only storage written is one boolean flag with no identifier.
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem(FUNNEL_LANDING_KEY)).toBe("1");
  expect(localStorage.length).toBe(0);
  for (const { body, init } of beacons) {
    expect(Object.keys(body).sort()).toEqual(["handle", "step"]);
    expect(init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit", referrerPolicy: "strict-origin", cache: "no-store" });
  }
});

it("consent that resolves after render counts the view once", async () => {
  consent({ status: "loading", analytics: true });
  await view(gut); await settle();
  expect(beacons).toEqual([]);
  consent({ status: "loaded", analytics: true });
  document.dispatchEvent(new Event("consentTrackingApiLoaded"));
  document.dispatchEvent(new Event("visitorConsentCollected"));
  await settle();
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health"]);
});

it("add_to_cart is sent only after a successful server add, never on failure", async () => {
  consent({ status: "loaded", analytics: true });
  failAdd = true;
  const { container } = await view(gut); await settle();
  await addToBag(container);
  expect(screen.getAllByRole("alert").map(a => a.textContent).join(" ")).toContain("sold out");
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health"]);
  failAdd = false;
  await addToBag(container);
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health", "add_to_cart:gut-health"]);
});

it("pointer handoff: one handoff_click per distinct bag handle, once per prepared link, navigation not prevented", async () => {
  consent({ status: "loaded", analytics: true });
  cart = [line(gut, 2), line(nmn), { ...line(nmn), lineId: "second-nmn-line" }, { id: "not-in-catalog", lineId: "x", quantity: 1, purchase: "once", frequency: "once" }];
  await view(gut); await settle(); beacons = [];
  const link = await checkoutLink();
  expect(link.getAttribute("href")).toBe(CHECKOUT);
  expect(fireEvent.click(link)).toBe(true); // default action (navigation) is not prevented
  expect(fireEvent.click(link)).toBe(true);
  await settle();
  expect(steps().sort()).toEqual(["handoff_click:gut-health", "handoff_click:nmn"]);
  // A secondary (right) button auxclick is not an activation.
  fireEvent(link, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }));
  expect(beacons).toHaveLength(2);
});

it("keyboard handoff (Enter, then the browser's synthesized click) sends once and does not prevent navigation", async () => {
  consent({ status: "loaded", analytics: true });
  cart = [line(gut)];
  await view(gut); await settle(); beacons = [];
  const link = await checkoutLink();
  link.focus();
  expect(fireEvent.keyDown(link, { key: "Enter", code: "Enter" })).toBe(true);
  expect(beacons).toEqual([]);
  expect(fireEvent.click(link, { detail: 0 })).toBe(true);
  expect(fireEvent.keyUp(link, { key: "Enter", code: "Enter" })).toBe(true);
  await settle();
  expect(steps()).toEqual(["handoff_click:gut-health"]);
});

it("middle-click handoff counts once", async () => {
  consent({ status: "loaded", analytics: true });
  cart = [line(nmn)];
  await view(gut); await settle(); beacons = [];
  const link = await checkoutLink();
  expect(fireEvent(link, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }))).toBe(true);
  await settle();
  expect(steps()).toEqual(["handoff_click:nmn"]);
});

it("a failing funnel request never breaks the page, the add or the checkout link", async () => {
  consent({ status: "loaded", analytics: true });
  cart = [line(nmn)];
  const original = fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => url === "/api/funnel" ? Promise.reject(new TypeError("synthetic network failure")) : original(url, init)));
  const { container } = await view(gut); await settle();
  await addToBag(container);
  expect(cart.map(i => i.id).sort()).toEqual(["gut-health", "nmn"]);
  const link = await checkoutLink();
  expect(fireEvent.click(link)).toBe(true);
  expect(link.getAttribute("href")).toBe(CHECKOUT);
});

// Keep LAST: the consent freshness boundary is module state that only a new document clears, so
// once invalidated here it stays invalidated for any later case in this file.
// pagehide is used because jsdom's window event target is never `=== window`, so the (identical)
// window-blur invalidation path cannot be dispatched under jsdom.
it("consent loaded, then invalidated (pagehide: stale until a new document), sends nothing more", async () => {
  consent({ status: "loaded", analytics: true });
  cart = [line(nmn)];
  const { container } = await view(gut); await settle();
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health"]);
  // The native API still reports "loaded" with analytics granted; only the freshness barrier is stale.
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  await settle();
  await addToBag(container);
  expect(cart.map(i => i.id).sort()).toEqual(["gut-health", "nmn"]);
  const link = await checkoutLink();
  expect(fireEvent.click(link)).toBe(true);
  fireEvent.keyDown(link, { key: "Enter" }); fireEvent.click(link, { detail: 0 });
  cleanup();
  await view(nmn); await settle();
  expect(steps()).toEqual(["landing:gut-health", "product_view:gut-health"]);
});
