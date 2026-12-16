// Offline upstream for the affiliate share-link browser test. Wraps the synthetic Storefront server
// (tests/seo/fake-shopify-hook.mjs) with cartDiscountCodesUpdate support and a read-only synthetic Admin API for
// codeDiscountNodeByCode. Nothing leaves the machine; Admin mutations are refused so a regression cannot write.
// GRACIE10 is an ACTIVE affiliate-owned 10% ORDER code (Health's title convention); PAUSED10 is deactivated;
// SPRING10 is an active marketing code that belongs to no affiliate. Synthetic, not real codes.
import "../seo/fake-shopify-hook.mjs";
const previous = globalThis.fetch;
const TOKEN = "3f1c2b9e-7d4a-4c1e-9b2f-0a1b2c3d4e5f";
const basic = (title, status, code) => ({__typename: "DiscountCodeBasic", title, status, codes: {nodes: [{code}]}});
const DISCOUNTS = {
  GRACIE10: {id: "gid://shopify/DiscountCodeNode/1", metafield: null, codeDiscount: basic(`IQON clx1aff ${TOKEN} v1`, "ACTIVE", "GRACIE10")},
  PAUSED10: {id: "gid://shopify/DiscountCodeNode/2", metafield: null, codeDiscount: basic(`IQON clx2aff ${TOKEN} v3`, "EXPIRED", "PAUSED10")},
  SPRING10: {id: "gid://shopify/DiscountCodeNode/3", metafield: null, codeDiscount: basic("Spring sale", "ACTIVE", "SPRING10")},
};
// Codes the synthetic checkout accepts on a cart. Like Shopify, only one ORDER code applies: the first applicable one.
const ORDER_RATE = new Map([["GRACIE10", 0.10], ["SPRING10", 0.10]]);
const cartCodes = new Map();
const money = cents => ({amount: (cents / 100).toFixed(2), currencyCode: "USD"});
function decorate(cart) {
  if (!cart) return cart;
  const codes = cartCodes.get(cart.id) || [];
  let applied = null;
  cart.discountCodes = codes.map(code => {const ok = ORDER_RATE.has(code) && !applied && cart.totalQuantity > 0; if (ok) applied = code; return {code, applicable: ok};});
  const subtotal = Math.round(Number(cart.cost.subtotalAmount.amount) * 100);
  const off = applied ? Math.round(subtotal * ORDER_RATE.get(applied)) : 0;
  cart.discountAllocations = off ? [{discountedAmount: money(off), code: applied}] : [];
  cart.cost.totalAmount = money(subtotal - off);
  return cart;
}
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url === "https://nr9zd0-t5.myshopify.com/admin/oauth/access_token") return Response.json({access_token: "synthetic-token", expires_in: 86399, scope: "read_discounts"});
  if (url === "https://nr9zd0-t5.myshopify.com/admin/api/2026-07/graphql.json") {
    const {query = "", variables = {}} = JSON.parse(String(init?.body || "{}"));
    if (/\bmutation\b/.test(query)) return Response.json({errors: [{message: "MOCK: Admin mutations are refused in this fixture"}]});
    return Response.json({data: {codeDiscountNodeByCode: DISCOUNTS[String(variables.code).toUpperCase()] ?? null}});
  }
  if (/^https:\/\/[a-z0-9-]+\.myshopify\.com\/api\//.test(url)) {
    const bodyText = init?.body ? await new Response(init.body).text() : "{}";
    const {query = "", variables = {}} = JSON.parse(bodyText);
    if (query.includes("IQONCartDiscounts")) {
      cartCodes.set(variables.cartId, [...variables.discountCodes]);
      const read = await previous(input, {...init, body: JSON.stringify({query: query.replace("IQONCartDiscounts", "IQONCartRead"), variables: {id: variables.cartId}})});
      const data = await read.json();
      return Response.json({data: {cartDiscountCodesUpdate: {cart: decorate(data.data?.cart ?? null), userErrors: []}}});
    }
    const response = await previous(input, {...init, body: bodyText});
    const data = await response.json();
    if (data?.data) {
      if ("cart" in data.data) data.data.cart = decorate(data.data.cart);
      for (const value of Object.values(data.data)) if (value && typeof value === "object" && "cart" in value) value.cart = decorate(value.cart);
    }
    return Response.json(data);
  }
  return previous(input, init);
};
