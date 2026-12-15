// Real-browser regression for the Meta checkout handoff form (REVIEW-B B1).
// The COMMITTED app/meta/checkout/continue-form.tsx and lib/shopify-consent.ts are bundled with production React and
// submitted by a TRUSTED physical click (CDP Input.dispatchMouseEvent via page.mouse). A trusted click runs a microtask
// checkpoint after the submit listener and before the browser serializes the form; React flushes the setSending
// re-render there. A scripted button.click() skips that checkpoint, which is why server-side and scripted checks
// missed the lost consent. Here the browser's own form serialization is recorded and must carry the visitor's real
// consent, never a fabricated grant. The page and the POST target are a local 127.0.0.1 server; every other host
// fails DNS resolution in the browser, so nothing reaches Shopify or Meta.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import {chromium} from "playwright-core";

const root = fileURLToPath(new URL("../..", import.meta.url));
const bundle = await build({
  stdin: {contents: `
    import {createRoot} from "react-dom/client";
    import {MetaContinueForm} from "@/app/meta/checkout/continue-form";
    const params = new URLSearchParams(location.search);
    createRoot(document.getElementById("root")).render(
      <MetaContinueForm products="52052015710503:2,52052015808807:1" coupon={params.get("coupon") || undefined} className="button">Continue to secure checkout</MetaContinueForm>);`,
    loader: "tsx", resolveDir: root, sourcefile: "meta-continue-form-entry.tsx"},
  bundle: true, write: false, format: "iife", jsx: "automatic", tsconfig: `${root}/tsconfig.json`, platform: "browser",
  define: {"process.env.NODE_ENV": '"production"'}, logLevel: "silent",
});
const script = bundle.outputFiles[0].text;

const posts = [];
const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/api/meta-checkout") {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => { posts.push({body, contentType: req.headers["content-type"], origin: req.headers.origin}); res.writeHead(204).end(); });
    return;
  }
  if (req.url === "/form.js") return res.writeHead(200, {"content-type": "text/javascript"}).end(script);
  res.writeHead(200, {"content-type": "text/html"}).end('<!doctype html><meta name=viewport content="width=device-width"><div id=root></div><script src="/form.js"></script>');
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const executablePath = process.env.CHROME_PATH || undefined;
const browser = await chromium.launch({executablePath, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
test.after(async () => { await browser.close(); server.close(); });

/** Open the form with Shopify's native consent API reporting `native` (or not loaded), optionally under GPC. */
async function submit({native, gpc = false, coupon, trusted = true}) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}});
  const external = [];
  context.on("request", request => { if (!request.url().startsWith(base)) external.push(request.url()); });
  await context.addInitScript(({native, gpc}) => {
    if (gpc) Object.defineProperty(Navigator.prototype, "globalPrivacyControl", {get: () => true, configurable: true});
    window.Shopify = {customerPrivacy: native ? {consentStatus: "loaded", analyticsProcessingAllowed: () => native.analytics,
      marketingAllowed: () => native.marketing, preferencesProcessingAllowed: () => native.preferences, saleOfDataAllowed: () => native.saleOfData}
      : {consentStatus: "loading"}};
    window.__submits = [];
    document.addEventListener("submit", event => { window.__submits.push(event.isTrusted); }, true);
    document.addEventListener("click", event => { window.__submits.push(`click:${event.isTrusted}`); }, true);
  }, {native, gpc});
  const page = await context.newPage();
  await page.goto(`${base}/${coupon ? `?coupon=${coupon}` : ""}`);
  const button = page.getByRole("button", {name: "Continue to secure checkout"});
  await button.waitFor();
  const before = posts.length;
  if (trusted) {
    const box = await button.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); // CDP Input.dispatchMouseEvent: a trusted click
  } else await page.evaluate(() => document.querySelector("button").click());
  await page.waitForFunction(() => document.querySelector("button")?.textContent === "Opening secure checkout…");
  for (let i = 0; posts.length === before && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50));
  const events = await page.evaluate(() => window.__submits).catch(() => null);
  await context.close();
  assert.equal(posts.length, before + 1, "exactly one browser form post");
  assert.deepEqual(external, [], "no request left the local fixture");
  return {post: posts[before], events};
}
const consentOf = post => {
  const form = new URLSearchParams(post.body);
  assert.equal(form.getAll("visitorConsent").length, 1);
  assert.notEqual(form.get("visitorConsent"), "", "the posted consent is empty: the re-render reset the hidden field");
  return JSON.parse(form.get("visitorConsent"));
};
const GRANTED = {analytics: true, marketing: true, preferences: true, saleOfData: true};

test("TRUSTED CLICK: an all-granted visitor's consent survives the re-render into the browser's form post", async () => {
  const {post, events} = await submit({native: GRANTED});
  assert.deepEqual(events, ["click:true", true], "a physical (trusted) click submitted the form");
  assert.equal(post.contentType, "application/x-www-form-urlencoded");
  assert.equal(post.origin, base);
  const form = new URLSearchParams(post.body);
  assert.equal(form.get("products"), "52052015710503:2,52052015808807:1");
  assert.equal(form.get("coupon"), null);
  assert.deepEqual(consentOf(post), GRANTED);
});

test("TRUSTED CLICK: Global Privacy Control limits marketing and sale of data, analytics/preferences stay as chosen", async () => {
  const {post, events} = await submit({native: GRANTED, gpc: true, coupon: "IQON10"});
  assert.deepEqual(events, ["click:true", true]);
  assert.equal(new URLSearchParams(post.body).get("coupon"), "IQON10");
  assert.deepEqual(consentOf(post), {analytics: true, marketing: false, preferences: true, saleOfData: false});
});

test("TRUSTED CLICK: a mixed choice is carried exactly; never widened into a grant", async () => {
  const mixed = {analytics: true, marketing: false, preferences: false, saleOfData: true};
  assert.deepEqual(consentOf((await submit({native: mixed})).post), mixed);
});

test("TRUSTED CLICK: consent not yet loaded is posted as all denied", async () => {
  assert.deepEqual(consentOf((await submit({native: null})).post), {analytics: false, marketing: false, preferences: false, saleOfData: false});
});

test("SCRIPTED CLICK: the untrusted path posts the same consent", async () => {
  const {post, events} = await submit({native: GRANTED, trusted: false});
  assert.deepEqual(events, ["click:false", true], "scripted click (the submit event itself is always browser-fired)");
  assert.deepEqual(consentOf(post), GRANTED);
});
