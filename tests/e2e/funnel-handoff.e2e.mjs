// Real-browser check of the funnel handoff_click on the prepared checkout link.
// The COMMITTED app/store-shell.tsx (StoreShell + CheckoutLink), lib/funnel-counts.ts and lib/shopify-consent.ts are
// bundled with production React and activated by TRUSTED input (CDP mouse click, and keyboard Enter). The funnel POST
// is handled by the real lib/funnel-counts.server.ts handler with an in-memory store. Navigation to the Shopify checkout
// host must still start; every host except 127.0.0.1 fails DNS, so nothing reaches Shopify, Google or Meta.
// Only next/navigation, next/link and next/script are stubbed (no Next router in a bare bundle).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {chromium} from "playwright-core";
import {handleFunnelIngest} from "../../lib/funnel-counts.server.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const CHECKOUT = "https://nr9zd0-t5.myshopify.com/cart/c/e2e-synthetic?key=synthetic";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const stubs = {
  "next/navigation": `export const usePathname=()=>location.pathname;export const useRouter=()=>({push(){},replace(){},refresh(){},prefetch(){}});
    export const useSearchParams=()=>new URLSearchParams(location.search);export const notFound=()=>{throw new Error("notFound");};`,
  "next/link": `import {createElement,forwardRef} from "react";
    export default forwardRef(function Link({href,prefetch,replace,scroll,...props},ref){return createElement("a",{...props,ref,href:String(href)});});`,
  "next/script": "export default function Script(){return null;}",
};
const bundle = await build({
  stdin: {contents: `
    import {createRoot} from "react-dom/client";
    import {StoreShell, CheckoutLink} from "@/app/store-shell";
    import {products} from "@/lib/catalog";
    const gut={...products.find(p=>p.id==="gut-health"),available:true,pricePending:false,
      variants:[{id:"gid://shopify/ProductVariant/4242",title:"Default Title",available:true,price:30,currency:"USD"}]};
    const flag=new URLSearchParams(location.search).get("flag")==="1";
    createRoot(document.getElementById("root")).render(
      <StoreShell catalog={{products:[gut],mode:"live",currency:"USD"}} funnelCounts={flag}><main id="main"><CheckoutLink active>Continue to checkout</CheckoutLink></main></StoreShell>);`,
    loader: "tsx", resolveDir: root, sourcefile: "funnel-handoff-entry.tsx"},
  bundle: true, write: false, format: "iife", jsx: "automatic", tsconfig: `${root}/tsconfig.json`, platform: "browser", logLevel: "silent",
  define: {"process.env.NODE_ENV": '"production"', "process.env": "{}"},
  plugins: [{name: "next-stubs", setup(b) {
    b.onResolve({filter: /^next\/(navigation|link|script)$/}, args => ({path: args.path, namespace: "next-stub"}));
    b.onLoad({filter: /.*/, namespace: "next-stub"}, args => ({contents: stubs[args.path], loader: "js", resolveDir: root}));
  }}],
});
const script = bundle.outputFiles[0].text;

const counted = [];
const funnelPosts = [];
const store = {async increment(...args) { counted.push(args); }, async daily() { return []; }};
const json = (res, body) => res.writeHead(200, {"content-type": "application/json"}).end(JSON.stringify(body));
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", chunk => { body += chunk; });
  req.on("end", async () => {
    if (req.method === "POST" && req.url === "/api/funnel") {
      funnelPosts.push({body, origin: req.headers.origin, site: req.headers["sec-fetch-site"], cookie: req.headers.cookie, referer: req.headers.referer});
      const headers = Object.entries(req.headers).filter(([, v]) => typeof v === "string");
      const response = await handleFunnelIngest(new Request(`${base}${req.url}`, {method: "POST", headers, body}),
        {env: {FUNNEL_COUNTS_ENABLED: "1"}, store, now: () => new Date("2026-12-15T12:00:00Z")});
      return res.writeHead(response.status).end();
    }
    if (req.url === "/api/cart") return json(res, {items: [{id: "gut-health", lineId: "line-1", variantId: "gid://shopify/ProductVariant/4242", quantity: 2,
      purchase: "once", frequency: "once", amount: 60, currency: "USD", name: "Gut Health"}], discountCodes: [], currency: "USD", subtotal: 60});
    if (req.method === "POST" && req.url === "/api/checkout") return json(res, {checkoutUrl: CHECKOUT});
    if (req.url === "/app.js") return res.writeHead(200, {"content-type": "text/javascript"}).end(script);
    res.writeHead(200, {"content-type": "text/html"}).end('<!doctype html><meta name=viewport content="width=device-width"><div id=root></div><script src="/app.js"></script>');
  });
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || undefined, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
test.after(async () => { await browser.close(); server.close(); });

async function handoff({input, analytics = true, flag = true}) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}, userAgent: UA});
  await context.addCookies([{name: "iqon_shopify_cart", value: "synthetic", url: base}]);
  await context.addInitScript(analytics => {
    window.Shopify = {customerPrivacy: {consentStatus: "loaded", analyticsProcessingAllowed: () => analytics,
      marketingAllowed: () => false, preferencesProcessingAllowed: () => false, saleOfDataAllowed: () => false}};
  }, analytics);
  const external = [];
  context.on("request", request => { if (!request.url().startsWith(base)) external.push({url: request.url(), navigation: request.isNavigationRequest()}); });
  const page = await context.newPage();
  const beforePosts = funnelPosts.length, beforeCounted = counted.length;
  await page.goto(`${base}/products/gut-health?gclid=e2e-synthetic-click&flag=${flag ? 1 : 0}`);
  const link = page.getByRole("link", {name: "Continue to checkout"});
  await link.waitFor();
  assert.equal(await link.getAttribute("href"), CHECKOUT);
  if (input === "pointer") {
    const box = await link.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // CDP Input.dispatchMouseEvent: trusted
  } else {
    await link.focus();
    await page.keyboard.press("Enter"); // trusted keydown; the browser itself activates the link
  }
  for (let i = 0; i < 60 && !external.some(r => r.navigation); i++) await new Promise(resolve => setTimeout(resolve, 50));
  // Give a keepalive request time to arrive, then make sure no second one follows.
  await new Promise(resolve => setTimeout(resolve, flag && analytics ? 800 : 400));
  await context.close();
  return {external, posts: funnelPosts.slice(beforePosts), counted: counted.slice(beforeCounted)};
}

for (const input of ["pointer", "keyboard"]) {
  test(`${input} activation: checkout navigation starts and exactly one handoff_click is counted`, async () => {
    const {external, posts, counted} = await handoff({input});
    assert.deepEqual(external, [{url: CHECKOUT, navigation: true}], "the browser navigated to the prepared Shopify checkout, nothing else left the fixture");
    assert.equal(posts.length, 1);
    assert.deepEqual(JSON.parse(posts[0].body), {handle: "gut-health", step: "handoff_click"});
    assert.equal(posts[0].origin, base);
    assert.equal(posts[0].site, "same-origin");
    assert.equal(posts[0].cookie, undefined, "no cookies are sent with the count");
    assert.equal(posts[0].referer, `${base}/`, "Referer is the origin only: no path, query or click ID");
    assert.deepEqual(counted, [["2026-12-15", "gut-health", "handoff_click"]]);
  });
}

test("analytics denied: checkout still navigates and nothing is sent", async () => {
  const {external, posts} = await handoff({input: "pointer", analytics: false});
  assert.deepEqual(external, [{url: CHECKOUT, navigation: true}]);
  assert.deepEqual(posts, []);
});

test("feature flag off: checkout still navigates and nothing is sent", async () => {
  const {external, posts} = await handoff({input: "keyboard", flag: false});
  assert.deepEqual(external, [{url: CHECKOUT, navigation: true}]);
  assert.deepEqual(posts, []);
});
