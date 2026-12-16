import {sourceModuleUrl} from "./helpers/source-module.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

// Instagram/Facebook Shop checkout bridge and skincare feed, through the REAL modules, Shopify transport,
// S8939 qualification and storefront cart routes, against a deterministic synthetic Storefront.
// The launch identity is a clearly-labeled SYNTHETIC fixture (ids 99xxxxxxxxxxxx on s8939-fixture.myshopify.com);
// the committed identity is read only. Any other host fails the test: nothing reaches Shopify or Meta.
const dataUrl = source => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const compile = file => ts.transpile(fs.readFileSync(new URL(file, import.meta.url), "utf8"), {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022});
const STORE = "s8939-fixture.myshopify.com";
const ACTIVE = ["enzyme-gel-cleanser","exfoliating-pads","hyaluronic-serum","retinol-rx","hydra-c-ferulic-serum","peptide-anti-wrinkle-day-cream","copper-peptide-restore-cream","firming-peptide-eye-gel"];
const PRICES = {"enzyme-gel-cleanser":"55.00","exfoliating-pads":"80.00","hyaluronic-serum":"90.00","retinol-rx":"99.00","hydra-c-ferulic-serum":"90.00","peptide-anti-wrinkle-day-cream":"100.00","copper-peptide-restore-cream":"68.00","firming-peptide-eye-gel":"77.00"};
const pid = i => `gid://shopify/Product/99000000000${100+i}`, vid = i => `gid://shopify/ProductVariant/99000000000${200+i}`;
const cid = i => `99000000000${200+i}`;
const SUPPLEMENT_VARIANT = "gid://shopify/ProductVariant/1";
const fixtureIdentity = {store: STORE, currency: "USD", products: ACTIVE.map((handle, i) => ({handle, supplierSku: `SYNTH${i}`, approvedPriceUsd: PRICES[handle], productId: pid(i), variantId: vid(i)}))};
const committed = JSON.parse(fs.readFileSync(new URL("../lib/skincare-launch-identity.json", import.meta.url), "utf8"));

const bindingsUrl = dataUrl(`
  export const jar = new Map();
  export const cookies = async () => ({get: key => jar.has(key) ? {value: jar.get(key)} : undefined, set: (key, value) => {jar.set(key, value);}});
  export const headers = async () => new Headers();
`);
const {jar} = await import(bindingsUrl);
const policyUrl = sourceModuleUrl("lib/commerce-policy.ts");
const identityUrl = sourceModuleUrl("lib/skincare-identity.ts");
const redirectsUrl = dataUrl(compile("../lib/legacy-redirects.ts"));
const withPolicy = file => dataUrl(compile(file).replace('"./commerce-policy"', JSON.stringify(policyUrl)).replace('"./skincare-identity"', JSON.stringify(identityUrl)).replace('"./legacy-redirects"', JSON.stringify(redirectsUrl)));
const launchUrl = dataUrl(compile("../lib/skincare-launch.ts")
  .replace('"./skincare-launch-identity.json"', JSON.stringify(dataUrl(`export default ${JSON.stringify(fixtureIdentity)};`)))
  .replace('"./skincare-identity"', JSON.stringify(identityUrl)));
const newSkincareUrl = sourceModuleUrl("lib/new-skincare.ts");
const imports = {
  "./shopify-consent": dataUrl(compile("../lib/shopify-consent.ts")),
  "./commerce-policy": policyUrl, "./skincare-identity": identityUrl, "./new-skincare": newSkincareUrl,
  react: dataUrl("export const cache = fn => fn;"), "next/headers": bindingsUrl,
  "./catalog": dataUrl("export const products = [];"),
  "./merchandise": withPolicy("../lib/merchandise.ts"),
  "./shopify-operations": dataUrl(compile("../lib/shopify-operations.ts")),
  "./shopify": withPolicy("../lib/shopify.ts"), "./legacy-redirects": redirectsUrl, "./skincare-launch": launchUrl, "./affiliate-links": sourceModuleUrl("lib/affiliate-links.ts"),
};
const rewrite = (file, map) => dataUrl(compile(file).replace(/from "([^"]+)"/g, (m, name) => map[name] ? `from "${map[name]}"` : m));
imports["./meta-commerce"] = rewrite("../lib/meta-commerce.ts", imports);
const routes = await import(rewrite("../lib/shopify.server.ts", imports));
const meta = await import(imports["./meta-commerce"]);
const server = await import(rewrite("../lib/meta-commerce.server.ts", imports));
// The production module bound to the COMMITTED identity (read only).
const committedMeta = await import(sourceModuleUrl("lib/meta-commerce.ts"));
const {activeSkincareProducts} = await import(newSkincareUrl);

const origin = "https://iqon.example";
const money = amount => ({amount: Number(amount).toFixed(2), currencyCode: "USD"});
const supplement = {handle: "creatine-monohydrate", title: "Creatine", description: "Synthetic", productType: "Powder", tags: ["iqon-supplements"], availableForSale: true, requiresSellingPlan: false, images: {nodes: []}, variants: {pageInfo: {hasNextPage: false}, nodes: [{id: SUPPLEMENT_VARIANT, title: "Default Title", availableForSale: true, price: money("45.00")}]}};
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/** Synthetic multi-cart Storefront. Every cart is separate, like Shopify's. */
function storefront(t, {domain = STORE, qualification = "ok", tweak = () => {}, codes = ["SAVE10"], createStatus, createErrors = [], onCreate, onConsent} = {}) {
  jar.clear();
  const keys = ["SHOPIFY_STORE_DOMAIN", "SHOPIFY_STOREFRONT_PRIVATE_TOKEN", "SHOPIFY_API_VERSION", "VERCEL"], before = keys.map(k => process.env[k]);
  if (domain === null) { delete process.env.SHOPIFY_STORE_DOMAIN; delete process.env.SHOPIFY_STOREFRONT_PRIVATE_TOKEN; }
  else Object.assign(process.env, {SHOPIFY_STORE_DOMAIN: domain, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: "fixture-only", SHOPIFY_API_VERSION: "2026-07"});
  delete process.env.VERCEL;
  t.after(() => keys.forEach((k, i) => before[i] === undefined ? delete process.env[k] : process.env[k] = before[i]));
  const state = {ops: [], writes: [], consents: [], carts: new Map(), serial: 0, stock: Object.fromEntries(ACTIVE.map(h => [h, 28])), price: {...PRICES}};
  const node = handle => {
    const i = ACTIVE.indexOf(handle);
    const n = {id: vid(i), title: "Default Title", availableForSale: true, currentlyNotInStock: false, quantityAvailable: state.stock[handle], price: money(state.price[handle]),
      product: {id: pid(i), handle, tags: ["iqon-skincare"], availableForSale: true, requiresSellingPlan: false}};
    const changed = tweak(handle, n);
    return changed === undefined ? n : changed;
  };
  const lineFor = (serial, merchandiseId, quantity) => {
    const i = [...Array(8).keys()].find(i => vid(i) === merchandiseId);
    const handle = i === undefined ? supplement.handle : ACTIVE[i];
    const price = i === undefined ? 45 : Number(state.price[handle]);
    return {id: `gid://shopify/CartLine/${serial}-${handle}`, quantity, cost: {subtotalAmount: money(price * quantity), totalAmount: money(price * quantity)}, discountAllocations: [], sellingPlanAllocation: null,
      merchandise: {id: merchandiseId, title: "Default Title", product: {handle, title: handle, tags: i === undefined ? ["iqon-supplements"] : ["iqon-skincare"]}}};
  };
  const recalc = cart => {
    cart.totalQuantity = cart.lines.nodes.reduce((n, l) => n + l.quantity, 0);
    const total = cart.lines.nodes.reduce((n, l) => n + Number(l.cost.totalAmount.amount), 0);
    cart.cost = {subtotalAmount: money(total), totalAmount: money(total)};
  };
  const newCart = () => { const serial = ++state.serial; const cart = {id: `gid://shopify/Cart/fixture-${serial}?key=synthetic-secret-${serial}`, checkoutUrl: `https://${STORE}/cart/c/fixture-${serial}?key=synthetic-secret-${serial}`, discountCodes: [], discountAllocations: [], lines: {pageInfo: {hasNextPage: false}, nodes: []}, serial}; state.carts.set(cart.id, cart); return cart; };
  const addLines = (cart, lines) => { for (const v of lines) { const existing = cart.lines.nodes.find(l => l.merchandise.id === v.merchandiseId); if (existing) { existing.quantity += v.quantity; Object.assign(existing, {cost: lineFor(cart.serial, v.merchandiseId, existing.quantity).cost}); } else cart.lines.nodes.push(lineFor(cart.serial, v.merchandiseId, v.quantity)); } };
  const setCodes = (cart, list) => { cart.discountCodes = list.map(code => ({code, applicable: codes.includes(code)})); };
  const out = cart => { if (!cart) return null; const {serial, ...rest} = clone(cart); return rest; };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(String(url), `https://${domain}/api/2026-07/graphql.json`, "no external fetch is permitted");
    assert.equal(domain, STORE, "only the synthetic fixture store is reachable");
    const {query, variables} = JSON.parse(options.body), op = query.match(/(?:query|mutation) (\w+)/)[1];
    state.ops.push(op);
    if (op === "IQONSkincareQualification") {
      if (qualification === "down") return new Response("synthetic outage", {status: 503});
      if (qualification === "errors") return Response.json({errors: [{message: "Access denied for quantityAvailable"}]});
      return Response.json({data: {nodes: variables.ids.map(id => { const i = [...Array(8).keys()].find(i => vid(i) === id); return i === undefined ? null : node(ACTIVE[i]); })}});
    }
    if (op === "IQONCatalog") return Response.json({data: {products: {nodes: [supplement], pageInfo: {hasNextPage: false, endCursor: null}}}});
    if (op === "IQONCartRead") return Response.json({data: {cart: out(state.carts.get(variables.id))}});
    if (op === "IQONCheckoutConsent") {
      state.consents.push({id: variables.id, visitorConsent: variables.visitorConsent});
      const cart = out(state.carts.get(variables.id));
      return Response.json({data: {cart: onConsent ? onConsent(cart) : cart}});
    }
    state.writes.push({op, variables: clone(variables)});
    if (op === "IQONCartCreate") {
      if (createStatus) return new Response("synthetic failure", {status: createStatus});
      const cart = newCart(); addLines(cart, variables.input.lines); setCodes(cart, variables.input.discountCodes || []); recalc(cart);
      const returned = out(cart);
      return Response.json({data: {cartCreate: {cart: onCreate ? onCreate(returned) : returned, userErrors: createErrors, warnings: []}}});
    }
    const cart = state.carts.get(variables.cartId);
    const names = {IQONCartAdd: "cartLinesAdd", IQONCartUpdate: "cartLinesUpdate", IQONCartRemove: "cartLinesRemove", IQONCartDiscounts: "cartDiscountCodesUpdate"};
    if (op === "IQONCartAdd") addLines(cart, variables.lines);
    else if (op === "IQONCartRemove") cart.lines.nodes = cart.lines.nodes.filter(l => !variables.lineIds.includes(l.id));
    else if (op === "IQONCartUpdate") for (const v of variables.lines) cart.lines.nodes.find(l => l.id === v.id).quantity = v.quantity;
    else setCodes(cart, variables.discountCodes);
    recalc(cart);
    return Response.json({data: {[names[op]]: {cart: out(cart), userErrors: [], warnings: []}}});
  });
  return state;
}

const consentDenied = {analytics: false, marketing: false, preferences: false, saleOfData: false};
const consentGranted = {analytics: true, marketing: true, preferences: true, saleOfData: true};
const form = (fields, headers = {}) => new Request(`${origin}/api/meta-checkout`, {method: "POST",
  headers: {Origin: origin, "Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin", ...headers},
  body: typeof fields === "string" ? fields : new URLSearchParams(fields).toString()});
const post = (fields, headers) => server.metaCheckoutResponse(form(fields, headers));
const backTo = response => {
  assert.equal(response.status, 303);
  const location = response.headers.get("location");
  assert.match(location, /^\/meta\/checkout\?/, "failures only ever return to the same-origin landing page");
  return new URL(location, origin).searchParams;
};
const landing = query => server.metaLanding(new URLSearchParams(query));
const customerAdd = (handle, variantId, quantity = 1) => routes.mutateCartResponse(new Request(`${origin}/api/cart`, {method: "POST", headers: {Origin: origin, "Content-Type": "application/json"}, body: JSON.stringify({action: "add", id: handle, variantId, quantity})}));
function parseCsv(text) {
  const rows = []; let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c; }
    else if (c === '"') quoted = true; else if (c === ",") { row.push(field); field = ""; } else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; } else field += c;
  }
  assert.equal(field + row.join(""), "", "CSV ends with a newline");
  return rows;
}

// ---------- Deterministic catalog mapping ----------

test("MAP: committed identity maps exactly the eight skincare variants to numeric content ids (pixel content_ids)", () => {
  const catalog = committedMeta.metaCatalog("nr9zd0-t5.myshopify.com");
  assert.deepEqual(catalog.map(e => e.handle), committed.products.map(p => p.handle));
  assert.deepEqual(catalog.map(e => e.contentId), committed.products.map(p => p.variantId.split("/").pop()));
  assert.deepEqual(catalog.map(e => e.priceCents), committed.products.map(p => Math.round(Number(p.approvedPriceUsd) * 100)));
  assert.deepEqual([...catalog.map(e => e.handle)].sort(), [...ACTIVE].sort());
  for (const e of catalog) assert.match(e.contentId, /^[1-9][0-9]{0,19}$/);
  // Any other store (including the existing supplement catalog's) yields nothing at all.
  assert.deepEqual(committedMeta.metaCatalog("other-store.myshopify.com"), []);
  assert.deepEqual(committedMeta.metaCatalog(null), []);
  assert.equal(committedMeta.META_CATALOG_ORIGIN, "https://www.iqondaily.com");
  assert.match(fs.readFileSync("lib/seo.ts", "utf8"), /export const CANONICAL_HOST = "www\.iqondaily\.com";/);
});

// ---------- Parser ----------

test("PARSE: Meta products=id:qty list (URL-decoded), optional coupon, canonical re-serialization", () => {
  const q = new URLSearchParams(`products=${cid(0)}%3A2%2C${cid(3)}%3A1&coupon=%20save10%20&cart_origin=instagram&utm_source=IG`);
  const parsed = meta.parseMetaCart(q.getAll("products"), q.getAll("coupon"));
  assert.deepEqual(parsed, {ok: true, value: {lines: [{contentId: cid(0), quantity: 2}, {contentId: cid(3), quantity: 1}], coupon: "SAVE10"}});
  assert.equal(meta.serializeMetaLines(parsed.value.lines), `${cid(0)}:2,${cid(3)}:1`);
  assert.deepEqual(meta.parseMetaCart([`${cid(1)}:20`]), {ok: true, value: {lines: [{contentId: cid(1), quantity: 20}]}});
  assert.deepEqual(meta.parseMetaCart([`${cid(1)}:1`], [""]), {ok: true, value: {lines: [{contentId: cid(1), quantity: 1}]}}, "an empty coupon is no coupon");
  assert.deepEqual(meta.parseMetaCart([ACTIVE.map((_, i) => `${cid(i)}:1`).join(",")]).value.lines.length, 8);
});

test("PARSE: malformed, oversized, repeated, duplicate and out-of-range input rejects the WHOLE cart", () => {
  const bad = (products, coupon = [], error = "invalid") => assert.deepEqual(meta.parseMetaCart(products, coupon), {ok: false, error}, JSON.stringify(products));
  bad([]); bad([""]); bad([`${cid(0)}:1`, `${cid(1)}:1`]); bad([`${cid(0)}:1`], ["A", "B"]);
  for (const raw of [`${cid(0)}`, `${cid(0)}:`, `:1`, `${cid(0)}:1,`, `,${cid(0)}:1`, ` ${cid(0)}:1`, `${cid(0)}: 1`, `${cid(0)}:1;${cid(1)}:1`,
    `0${cid(0)}:1`, `-1:1`, `abc:1`, `${vid(0)}:1`, `${cid(0)}:1.0`, `${cid(0)}:1e1`, `${cid(0)}:+1`, `${cid(0)}:1000`, "1".repeat(21) + ":1",
    `${cid(0)}:1|${cid(1)}:1`, `${cid(0)}%3A1`, `${cid(0)}:1\n`, `${cid(0)}:１`])
    bad([raw]);
  bad([[...Array(9).keys()].map(i => `${cid(i)}:1`).join(",")], [], "invalid");
  bad([`${cid(0)}:1,`.repeat(40)]);
  bad(["9".repeat(300)]);
  for (const q of ["0", "00", "01", "21", "99"]) bad([`${cid(0)}:${q}`], [], "quantity");
  bad([`${cid(0)}:1,${cid(1)}:2,${cid(0)}:1`], [], "duplicate");
  bad([`${cid(0)}:1,${cid(0)}:3`], [], "duplicate");
});

test("PARSE: coupon injection and size bounds are refused, never forwarded", () => {
  for (const coupon of ["SAVE 10", "SAVE10'\"><script>", "SAVE10\nX", "SAVE10\u0000", "=HYPERLINK(\"x\")", "+SUM(1)", "-SAVE", "@SAVE", "_SAVE", "SAVÉ10", "save%2010",
    "A".repeat(65), " ".repeat(200), "SAVE10,EXTRA", "SAVE10&products=1:1", "{\"a\":1}"])
    assert.deepEqual(meta.parseMetaCart([`${cid(0)}:1`], [coupon]), {ok: false, error: "coupon"}, JSON.stringify(coupon));
  assert.equal(meta.parseCoupon("A".repeat(64)), "A".repeat(64));
  assert.equal(meta.parseCoupon("iqon-friend_10"), "IQON-FRIEND_10");
});

test("REDIRECT: only https on the configured Shopify store, without credentials, ports or look-alikes", () => {
  assert.equal(meta.checkoutRedirect(`https://${STORE}/cart/c/x?key=y`, STORE), `https://${STORE}/cart/c/x?key=y`);
  for (const url of [`http://${STORE}/c`, `https://${STORE}.evil.example/c`, `https://evil.example/${STORE}`, `https://user:pass@${STORE}/c`, `https://evil.example@${STORE}/c`,
    `https://${STORE}:8443/c`, "javascript:alert(1)", `//${STORE}/c`, "/meta/checkout", `https://x${STORE}/c`, "", null, 42, `https://${STORE}/${"a".repeat(2100)}`])
    assert.equal(meta.checkoutRedirect(url, STORE), null, String(url));
});

// ---------- Feed ----------

test("FEED: CSV of every qualified skincare product: exact ids, approved content, live prices, canonical links", async t => {
  const state = storefront(t);
  const response = await server.metaFeedResponse();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "public, max-age=300, s-maxage=300");
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
  assert.equal(response.headers.get("set-cookie"), null);
  const rows = parseCsv(await response.text());
  assert.deepEqual(rows[0], ["id", "title", "description", "availability", "condition", "price", "link", "image_link", "brand", "google_product_category"]);
  assert.equal(rows.length, 9);
  for (const [i, row] of rows.slice(1).entries()) {
    const handle = ACTIVE[i], approved = activeSkincareProducts.find(p => p.id === handle);
    const r = Object.fromEntries(rows[0].map((k, j) => [k, row[j]]));
    assert.deepEqual(r, {id: cid(i), title: approved.name, description: approved.description.replace(/\s+/g, " ").trim(), availability: "in stock", condition: "new",
      price: `${PRICES[handle]} USD`, link: `https://www.iqondaily.com/products/${handle}`, image_link: `https://www.iqondaily.com/images/meta-skincare/${handle}.jpg`,
      brand: "IQON", google_product_category: "Health & Beauty > Personal Care > Cosmetics > Skin Care"});
    assert.equal(meta.META_FEED_IMAGES[handle].source, approved.image, "derived from the packshot the storefront shows");
  }
  assert.deepEqual(state.ops, ["IQONSkincareQualification"], "one read; no catalog, cart or write operation");
  assert.deepEqual(state.writes, []);
});

// Meta catalog image_link: "JPEG or PNG images that are at least 500 x 500 pixels and less than 8 MB".
const jpegInfo = bytes => {
  assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], "JPEG signature");
  let exifOrientation = false;
  for (let at = 2; at + 4 <= bytes.length;) {
    assert.equal(bytes[at], 0xff, "JPEG marker");
    const marker = bytes[at + 1], length = bytes.readUInt16BE(at + 2);
    if (marker === 0xe1 && bytes.subarray(at + 4, at + 10).toString("latin1") === "Exif\0\0") exifOrientation = true;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return {height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7), components: bytes[at + 9], exifOrientation};
    at += 2 + length;
  }
  assert.fail("no JPEG frame header");
};
const webpSize = bytes => {
  assert.equal(bytes.subarray(0, 4).toString("latin1") + bytes.subarray(8, 12).toString("latin1"), "RIFFWEBP");
  const chunk = bytes.subarray(12, 16).toString("latin1");
  if (chunk === "VP8 ") return {width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff};
  if (chunk === "VP8X") return {width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3)};
  if (chunk === "VP8L") { const b = bytes.readUInt32LE(21); return {width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff)}; }
  assert.fail(`unknown WebP chunk ${chunk}`);
};

test("FEED IMAGES: all 8 image_links are Meta-compatible JPEG derivatives of the exact approved packshots, uncropped", () => {
  assert.deepEqual(Object.keys(meta.META_FEED_IMAGES).sort(), [...ACTIVE].sort());
  const feedPaths = new Set();
  for (const handle of ACTIVE) {
    const approved = activeSkincareProducts.find(p => p.id === handle), {source, feed} = meta.META_FEED_IMAGES[handle];
    assert.equal(source, approved.image, `${handle}: derivative of the storefront's own packshot`);
    assert.match(feed, /^\/images\/meta-skincare\/[a-z0-9-]+\.jpg$/);
    feedPaths.add(feed);
    const jpeg = fs.readFileSync(`public${feed}`), original = fs.readFileSync(`public${source}`);
    const info = jpegInfo(jpeg), size = webpSize(original);
    assert.ok(jpeg.length < 8 * 1024 * 1024 && jpeg.length > 20_000, `${handle}: ${jpeg.length} bytes`);
    assert.deepEqual({width: info.width, height: info.height}, size, `${handle}: same pixel size as the source (no crop or resize)`);
    assert.deepEqual(size, {width: 1600, height: 2000});
    assert.ok(info.width >= 500 && info.height >= 500);
    assert.equal(info.components, 3, "colour JPEG");
    assert.equal(info.exifOrientation, false, "no EXIF block that could rotate the packshot");
  }
  assert.equal(feedPaths.size, 8);
});

test("FEED IMAGES: a WebP, foreign or stale image never reaches the feed; it fails closed", async t => {
  const original = {...meta.META_FEED_IMAGES["retinol-rx"]};
  t.after(() => Object.assign(meta.META_FEED_IMAGES["retinol-rx"], original));
  for (const changed of [{feed: original.source}, {feed: "/images/meta-skincare/retinol-rx.gif"}, {feed: "/images/skincare/products/retinol-rx.jpg"},
    {source: "/images/skincare/products/retinol-rx-v2.webp"}]) {
    Object.assign(meta.META_FEED_IMAGES["retinol-rx"], original, changed);
    storefront(t);
    const response = await server.metaFeedResponse();
    assert.equal(response.status, 503, JSON.stringify(changed));
    assert.doesNotMatch(await response.text(), /webp|iqondaily/);
  }
});

test("FEED: never lists supplements, legacy formulas, drafts, sold-out or price-drifted products", async t => {
  storefront(t, {tweak: (handle, n) => {
    if (handle === "retinol-rx") n.quantityAvailable = 0;
    if (handle === "hyaluronic-serum") n.price = money("72.00");
    if (handle === "exfoliating-pads") n.product.availableForSale = false; // e.g. draft / unpublished
  }});
  const text = await (await server.metaFeedResponse()).text();
  const ids = parseCsv(text).slice(1).map(r => r[0]);
  assert.deepEqual(ids, [0, 4, 5, 6, 7].map(cid));
  for (const word of ["creatine", "Creatine", "anti-aging-cleanser", "hydrating-tonic", "72.00", "Retinol", "Hyaluronic", "Exfoliating"]) assert.ok(!text.includes(word), word);
});

test("FEED: fails closed (503, no rows) when the storefront is not live, empty, unconfirmed or misconfigured", async t => {
  const cases = [{qualification: "down"}, {qualification: "errors"}, {domain: null}, {domain: "other-store.myshopify.com"},
    {tweak: (_, n) => { n.quantityAvailable = 0; }}, {tweak: () => null}];
  for (const options of cases) {
    await t.test(JSON.stringify(options, (k, v) => typeof v === "function" ? String(v) : v), async t2 => {
      // A non-fixture configured store is never contacted: it has no bindings, so the feed refuses before any fetch.
      const state = storefront(t2, options);
      const response = await server.metaFeedResponse();
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.doesNotMatch(await response.text(), /,|USD|iqondaily/);
      assert.deepEqual(state.writes, []);
    });
  }
});

test("FEED: CSV fields are quoted and escaped; spreadsheet formulas and control characters fail closed", () => {
  const row = {id: "1", title: 'Cream, "rich"', description: "Line one\nline two\t end", availability: "in stock", condition: "new", price: "1.00 USD",
    link: "https://www.iqondaily.com/products/x", image_link: "https://www.iqondaily.com/images/x.webp", brand: "IQON", google_product_category: "Health & Beauty > Personal Care > Cosmetics > Skin Care"};
  const csv = meta.metaFeedCsv([row]);
  assert.equal(csv.split("\n")[1].split('","')[1], 'Cream, ""rich""');
  assert.deepEqual(parseCsv(csv)[1].slice(1, 3), ['Cream, "rich"', "Line one line two end"]);
  for (const bad of ["=HYPERLINK(\"http://x\")", "+1", "-1", "@SUM(A1)", "\u0007bell", "a\u0000b", "", "   "])
    assert.throws(() => meta.metaFeedCsv([{...row, title: bad}]), meta.MetaFeedUnavailable, JSON.stringify(bad));
});

// ---------- Landing (GET /meta/checkout) ----------

test("LANDING: read-only confirmation with live approved prices; no cart, cookie or write", async t => {
  const state = storefront(t);
  const result = await landing(`products=${cid(6)}%3A2%2C${cid(0)}%3A1&coupon=save10&fbclid=x`);
  assert.equal(result.kind, "ready");
  assert.deepEqual(result.lines.map(l => [l.handle, l.quantity, l.unitPrice, l.lineTotal]), [["copper-peptide-restore-cream", 2, 68, 136], ["enzyme-gel-cleanser", 1, 55, 55]]);
  assert.equal(result.subtotal, 191);
  assert.equal(result.products, `${cid(6)}:2,${cid(0)}:1`);
  assert.equal(result.coupon, "SAVE10");
  assert.deepEqual(state.ops, ["IQONSkincareQualification"]);
  assert.deepEqual(state.writes, []);
  assert.equal(jar.size, 0);
});

test("LANDING: unknown, supplement, unavailable, over-stock, outage and closed store are explained without writes", async t => {
  const expect = async (t2, query, error, options = {}) => {
    const state = storefront(t2, options);
    const result = await landing(query);
    assert.equal(result.kind, "error"); assert.equal(result.error, error);
    assert.deepEqual(state.writes, []);
    return result;
  };
  await t.test("unknown", t2 => expect(t2, `products=${cid(0)}:1,12345:1`, "unknown"));
  await t.test("supplement variant", t2 => expect(t2, `products=${SUPPLEMENT_VARIANT.split("/").pop()}:1`, "unknown"));
  await t.test("unavailable", t2 => expect(t2, `products=${cid(0)}:1,${cid(3)}:1`, "unavailable", {tweak: (h, n) => { if (h === "retinol-rx") n.availableForSale = false; }}));
  await t.test("stock", t2 => expect(t2, `products=${cid(3)}:5`, "stock", {tweak: (h, n) => { if (h === "retinol-rx") n.quantityAvailable = 4; }}));
  await t.test("outage", async t2 => assert.equal((await expect(t2, `products=${cid(3)}:1`, "provider", {qualification: "down"})).retry, `/meta/checkout?products=${cid(3)}%3A1`));
  await t.test("closed", t2 => expect(t2, `products=${cid(3)}:1`, "closed", {domain: null}));
  await t.test("malformed", t2 => expect(t2, `products=${cid(3)}:0`, "quantity"));
  await t.test("error code without products", t2 => expect(t2, `error=session`, "session"));
  await t.test("unknown error code is ignored", t2 => expect(t2, `error=<script>`, "invalid"));
});

// ---------- Handoff (POST /api/meta-checkout) ----------

test("HANDOFF: creates ONE new isolated cart with the exact lines and redirects only to its verified Shopify checkout", async t => {
  const state = storefront(t);
  const response = await post({products: `${cid(6)}:2,${cid(3)}:1`, visitorConsent: JSON.stringify(consentGranted)});
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `https://${STORE}/cart/c/fixture-1?key=synthetic-secret-1`);
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.deepEqual(state.writes, [{op: "IQONCartCreate", variables: {input: {lines: [{merchandiseId: vid(6), quantity: 2}, {merchandiseId: vid(3), quantity: 1}]}}}]);
  assert.deepEqual(state.ops, ["IQONSkincareQualification", "IQONCartCreate", "IQONCheckoutConsent"]);
  assert.deepEqual(state.consents, [{id: "gid://shopify/Cart/fixture-1?key=synthetic-secret-1", visitorConsent: consentGranted}]);
  assert.equal(jar.size, 0, "the customer's bag cookie is never written");
});

test("HANDOFF: consent defaults to denied, and Global Privacy Control withholds marketing and sale of data", async t => {
  const state = storefront(t);
  assert.equal((await post({products: `${cid(1)}:1`})).status, 303);
  assert.equal((await post({products: `${cid(1)}:1`, visitorConsent: JSON.stringify(consentGranted)}, {"Sec-GPC": "1"})).status, 303);
  assert.deepEqual(state.consents.map(c => c.visitorConsent), [consentDenied, {...consentGranted, marketing: false, saleOfData: false}]);
  for (const bad of ["{", JSON.stringify({...consentGranted, extra: true}), JSON.stringify({marketing: "yes"}), "x".repeat(300)]) {
    const s = storefront(t);
    assert.equal(backTo(await post({products: `${cid(1)}:1`, visitorConsent: bad})).get("error"), "invalid");
    assert.deepEqual(s.ops, []);
  }
});

test("ISOLATION: an existing customer bag is never read, changed or replaced, and still checks out unchanged", async t => {
  const state = storefront(t);
  assert.equal((await customerAdd("exfoliating-pads", vid(1), 2)).status, 200);
  assert.equal((await customerAdd("creatine-monohydrate", SUPPLEMENT_VARIANT, 1)).status, 200);
  const customerCartId = jar.get("iqon_shopify_cart");
  const bagBefore = clone(state.carts.get(customerCartId));
  const writesBefore = state.writes.length, opsBefore = state.ops.length;
  const response = await post({products: `${cid(6)}:1`, coupon: "SAVE10"});
  assert.deepEqual(state.ops.slice(opsBefore), ["IQONSkincareQualification", "IQONCartCreate", "IQONCheckoutConsent"], "the customer's cart is not even read");
  assert.equal(response.status, 303);
  assert.equal(jar.get("iqon_shopify_cart"), customerCartId, "bag cookie unchanged");
  assert.deepEqual(state.carts.get(customerCartId), bagBefore, "customer bag unchanged (lines, codes)");
  const metaWrites = state.writes.slice(writesBefore);
  assert.deepEqual(metaWrites.map(w => w.op), ["IQONCartCreate"]);
  assert.ok(!JSON.stringify(metaWrites).includes(customerCartId.split("?")[0]), "no operation targets the customer's cart");
  assert.notEqual(response.headers.get("location"), bagBefore.checkoutUrl);
  const meta2 = state.carts.get(state.consents.at(-1).id);
  assert.deepEqual(meta2.lines.nodes.map(l => [l.merchandise.id, l.quantity]), [[vid(6), 1]], "no customer line leaks into the Meta cart");
  // The ordinary storefront checkout still returns the customer's own cart.
  const checkout = await routes.checkoutResponse(new Request(`${origin}/api/checkout`, {method: "POST", headers: {Origin: origin, "Content-Type": "application/json"}, body: JSON.stringify({visitorConsent: consentDenied})}));
  assert.equal((await checkout.json()).checkoutUrl, bagBefore.checkoutUrl);
});

test("HANDOFF: whole-cart rejection for unknown, supplement, unavailable or over-stock lines, before any write", async t => {
  const cases = [
    [`${cid(0)}:1,${SUPPLEMENT_VARIANT.split("/").pop()}:1`, "unknown", {}],
    [`${cid(0)}:1,424242:1`, "unknown", {}],
    [`${cid(0)}:1,${cid(2)}:1`, "unavailable", {tweak: (h, n) => { if (h === "hyaluronic-serum") n.currentlyNotInStock = true; }}],
    [`${cid(0)}:1,${cid(2)}:1`, "unavailable", {tweak: (h, n) => { if (h === "hyaluronic-serum") n.product.tags = ["iqon-skincare", "iqon-supplements"]; }}],
    [`${cid(0)}:1,${cid(2)}:1`, "unavailable", {tweak: (h, n) => { if (h === "hyaluronic-serum") n.price = money("89.99"); }}],
    [`${cid(0)}:3`, "stock", {tweak: (h, n) => { if (h === "enzyme-gel-cleanser") n.quantityAvailable = 2; }}],
    [`${cid(0)}:1`, "provider", {qualification: "down"}],
    [`${cid(0)}:1`, "provider", {qualification: "errors"}],
    [`${cid(0)}:1`, "closed", {domain: null}],
  ];
  for (const [products, error, options] of cases) {
    await t.test(`${error} ${products}`, async t2 => {
      const state = storefront(t2, options);
      const params = backTo(await post({products}));
      assert.equal(params.get("error"), error);
      assert.equal(params.get("products"), products, "the landing page can show the same canonical selection");
      assert.deepEqual(state.writes, [], "no cart is created");
    });
  }
});

test("HANDOFF: cross-site, non-form and oversized posts are refused before reading input or calling Shopify", async t => {
  const valid = {products: `${cid(0)}:1`};
  const refusals = [
    form(valid, {Origin: "https://evil.example"}),
    form(valid, {Origin: "null"}),
    new Request(`${origin}/api/meta-checkout`, {method: "POST", headers: {"Content-Type": "application/x-www-form-urlencoded"}, body: new URLSearchParams(valid).toString()}),
    form(valid, {"Sec-Fetch-Site": "cross-site"}),
    form(valid, {"Sec-Fetch-Site": "same-site"}),
    form(valid, {"Content-Type": "application/json"}),
    form(valid, {"Content-Type": "text/plain"}),
  ];
  for (const request of refusals) {
    const state = storefront(t);
    const params = backTo(await server.metaCheckoutResponse(request));
    assert.equal(params.get("error"), "session");
    assert.equal(params.get("products"), null, "a refused request's input is not echoed");
    assert.deepEqual(state.ops, []);
  }
  const state = storefront(t);
  assert.equal(backTo(await post(`products=${cid(0)}%3A1&pad=${"x".repeat(3000)}`)).get("error"), "invalid");
  assert.equal(backTo(await post(valid, {"Content-Length": "999999"})).get("error"), "invalid");
  assert.equal(backTo(await post({products: `${cid(0)}:1`, coupon: "A".repeat(65)})).get("error"), "coupon");
  assert.equal(backTo(await post({products: `${cid(0)}:1,${cid(0)}:2`})).get("error"), "duplicate");
  assert.deepEqual(state.ops, []);
});

test("COUPON: an existing applicable code is applied through Shopify; an inapplicable one never reaches checkout", async t => {
  const state = storefront(t, {codes: ["SAVE10"]});
  const ok = await post({products: `${cid(4)}:1`, coupon: " save10 "});
  assert.equal(ok.status, 303); assert.match(ok.headers.get("location"), new RegExp(`^https://${STORE}/`));
  assert.deepEqual(state.writes[0].variables.input.discountCodes, ["SAVE10"]);
  const refused = backTo(await post({products: `${cid(4)}:1`, coupon: "NOTACODE"}));
  assert.equal(refused.get("error"), "code");
  assert.equal(refused.get("coupon"), "NOTACODE");
  assert.equal(refused.get("products"), `${cid(4)}:1`);
  assert.deepEqual(state.writes.map(w => w.op), ["IQONCartCreate", "IQONCartCreate"], "no code is created, granted or edited");
  // The landing page then offers to continue without the code.
  const result = await landing(`products=${cid(4)}:1&coupon=NOTACODE&error=code`);
  assert.equal(result.kind, "ready"); assert.equal(result.notice, "code");
});

test("PROVIDER: errors, tampered or mismatched carts and foreign checkout URLs never redirect off the landing page", async t => {
  const tamper = {
    "HTTP 500": {createStatus: 500},
    "HTTP 429": {createStatus: 429},
    "userErrors": {createErrors: [{field: ["input"], message: "synthetic"}]},
    "null cart": {onCreate: () => null},
    "price drift": {onCreate: c => { c.lines.nodes[0].cost.subtotalAmount = money(1); return c; }},
    "currency": {onCreate: c => { c.lines.nodes[0].cost.subtotalAmount.currencyCode = "CAD"; return c; }},
    "extra line": {onCreate: c => { c.lines.nodes.push({...clone(c.lines.nodes[0]), id: "x", merchandise: {...c.lines.nodes[0].merchandise, id: SUPPLEMENT_VARIANT, product: {handle: "creatine-monohydrate", title: "c", tags: ["iqon-supplements"]}}}); c.totalQuantity += 1; return c; }},
    "extra line, stale total": {onCreate: c => { c.lines.nodes.push({...clone(c.lines.nodes[0]), id: "y", merchandise: {...c.lines.nodes[0].merchandise, id: SUPPLEMENT_VARIANT, product: {handle: "creatine-monohydrate", title: "c", tags: ["iqon-supplements"]}}}); return c; }},
    "quantity": {onCreate: c => { c.lines.nodes[0].quantity = 3; c.totalQuantity = 3; return c; }},
    "selling plan": {onCreate: c => { c.lines.nodes[0].sellingPlanAllocation = {sellingPlan: {id: "sp", name: "Monthly", options: []}}; return c; }},
    "paged lines": {onCreate: c => { c.lines.pageInfo.hasNextPage = true; return c; }},
    "unexpected code": {onCreate: c => { c.discountCodes = [{code: "STAFF100", applicable: true}]; return c; }},
    "foreign host": {onCreate: c => { c.checkoutUrl = "https://evil.example/checkout"; return c; }},
    "http": {onCreate: c => { c.checkoutUrl = c.checkoutUrl.replace("https:", "http:"); return c; }},
    "consent read null": {onConsent: () => null},
    "consent read foreign host": {onConsent: c => ({...c, checkoutUrl: `https://${STORE}.evil.example/c`})},
    "consent read swapped lines": {onConsent: c => { c.lines.nodes[0].merchandise.id = vid(5); return c; }},
  };
  for (const [name, options] of Object.entries(tamper)) {
    await t.test(name, async t2 => {
      storefront(t2, options);
      const response = await post({products: `${cid(2)}:1`});
      const params = backTo(response);
      assert.equal(params.get("error"), "provider");
      assert.doesNotMatch(response.headers.get("location"), /evil|synthetic-secret|^http/);
    });
  }
});

// ---------- Wiring ----------

test("WIRING: routes, noindex landing with same-origin referrer, and a plain same-origin form post", () => {
  assert.match(fs.readFileSync("app/api/meta-checkout/route.ts", "utf8"), /export const POST=metaCheckoutResponse;/);
  assert.doesNotMatch(fs.readFileSync("app/api/meta-checkout/route.ts", "utf8"), /export const GET/);
  assert.match(fs.readFileSync("app/feeds/meta-skincare.csv/route.ts", "utf8"), /export const GET=metaFeedResponse;/);
  const page = fs.readFileSync("app/meta/checkout/page.tsx", "utf8");
  assert.match(page, /robots:\{index:false,follow:false\},referrer:"same-origin"/);
  assert.doesNotMatch(page, /dangerouslySetInnerHTML/);
  const formSource = fs.readFileSync("app/meta/checkout/continue-form.tsx", "utf8");
  assert.match(formSource, /<form method="post" action="\/api\/meta-checkout"/);
  assert.match(formSource, /JSON\.stringify\(nativeConsent\(\)\)/);
  const serverSource = fs.readFileSync("lib/meta-commerce.server.ts", "utf8");
  assert.doesNotMatch(serverSource, /console\.|cookies\(|iqon_shopify_cart|CART_ADD|CART_UPDATE|CART_REMOVE|CART_DISCOUNTS/, "no logging and no customer-bag access");
});
