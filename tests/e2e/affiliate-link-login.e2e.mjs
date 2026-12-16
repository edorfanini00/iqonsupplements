// Real-browser check that an affiliate share-link code survives signing in (docs/affiliate-links.md), at 390x844 and
// 1440x900: land through /r/<CODE>, sign in with the customer account (the browser LEAVES the domain for Shopify's hosted
// sign-in and comes back through the real /account/callback), add a product from the HOME page, and see the code applied
// in the bag and in the checkout summary. A paused affiliate's code is never applied, before or after sign-in.
// Runs the real production build under `next start`. Shopify is a MOCK on both sides: the Storefront cart and Admin
// discount lookup (tests/e2e/affiliate-link-hook.mjs) and the customer-account provider (tests/customer-account/fake-provider.mjs),
// combined in tests/e2e/affiliate-link-login-hook.mjs. Hosted sign-in is simulated by Playwright routes. Browser requests
// to any host other than localhost are aborted. This proves IQON Daily's cookie and cart behaviour, not live Shopify.
//
//   npm run build:vercel
//   scripts/account-test-db.sh node --test --test-concurrency=1 tests/e2e/affiliate-link-login.e2e.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CLIENT_ID, SHOP_ID, createFakeProvider } from "../customer-account/fake-provider.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const playwright = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE, "index.js")).href : "playwright-core");
const chromium = playwright.chromium || playwright.default.chromium;
const port = Number(process.env.E2E_PORT || 3938);
const base = `http://localhost:${port}`;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "iqon-affiliate-link-login-e2e-"));
const stateFile = path.join(work, "provider.json");
const shots = process.env.E2E_SCREENSHOTS || path.join(work, "screenshots");
fs.mkdirSync(shots, {recursive: true});
const provider = createFakeProvider({origin: base, file: stateFile});
const COOKIE = "iqon_affiliate_code";
const AUTHORIZE = `/authentication/${SHOP_ID}/oauth/authorize`;
const VIEWPORTS = [
  {name: "390", viewport: {width: 390, height: 844}, deviceScaleFactor: 2, isMobile: true, hasTouch: true},
  {name: "1440", viewport: {width: 1440, height: 900}},
];
if (!process.env.ACCOUNT_TEST_DATABASE_URL) throw new Error("run through scripts/account-test-db.sh (ACCOUNT_TEST_DATABASE_URL missing)");

try {await fetch(`${base}/`); throw new Error(`port ${port} is already in use; stop the other server first`);} catch (error) {if (error.message.includes("already in use")) throw error;}
const out = fs.openSync(path.join(work, "server.log"), "a");
const server = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], {cwd: root, stdio: ["ignore", out, out], env: {
  ...process.env, NODE_ENV: "production", VERCEL_ENV: "production", FAKE_SHOPIFY: "live", NEXT_PUBLIC_META_PIXEL_ID: "",
  SHOPIFY_STORE_DOMAIN: "nr9zd0-t5.myshopify.com", SHOPIFY_STOREFRONT_PRIVATE_TOKEN: "test-token",
  SUPPLEMENTS_SHOPIFY_STORE_DOMAIN: "nr9zd0-t5.myshopify.com", SUPPLEMENTS_SHOPIFY_CLIENT_ID: "synthetic-client", SUPPLEMENTS_SHOPIFY_CLIENT_SECRET: "synthetic-secret",
  SHOPIFY_CUSTOMER_ACCOUNT_CLIENT_ID: CLIENT_ID, SHOPIFY_CUSTOMER_ACCOUNT_SHOP_ID: SHOP_ID, CUSTOMER_ACCOUNT_PUBLIC_ORIGIN: base,
  CUSTOMER_ACCOUNT_SESSION_SECRET: Buffer.from("e2e-only-secret-e2e-only-secret-e2e-only-secret").toString("base64"),
  FAKE_CUSTOMER_ACCOUNT_STATE: stateFile, SUPPLEMENTS_DATABASE_URL: process.env.ACCOUNT_TEST_DATABASE_URL,
  // No shared relay on this server: the click report is skipped (it is covered by tests/ui/affiliate-link-clicks.test.ts).
  SHARED_AFFILIATE_HEALTH_ORIGIN: "", SHARED_AFFILIATE_PORTAL_ORIGIN: "", SHARED_AFFILIATE_RELAY_SECRET: "",
  NODE_OPTIONS: `--import ${pathToFileURL(path.join(root, "tests/e2e/affiliate-link-login-hook.mjs")).href}`,
}});
process.on("exit", () => server.kill("SIGTERM"));
for (let i = 0; ; i++) {
  try {if ((await fetch(`${base}/api/account/session`)).ok) break;} catch {}
  if (i > 120) throw new Error(`next start did not become ready; see ${work}/server.log`);
  await new Promise(resolve => setTimeout(resolve, 500));
}
const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || undefined, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"]});
test.after(async () => {await browser.close(); server.kill("SIGTERM"); console.log(`screenshots: ${shots}`);});

// Playwright routes only the first request of a redirect chain, so the app's real 303 to Shopify is fetched here and
// replaced by a same-origin interstitial (keeping the real Set-Cookie) that navigates to the exact provider URL; the MOCK
// provider then redirects back to the REAL /account/callback (a cross-site top-level navigation, as in production).
async function open(device) {
  const context = await browser.newContext({...device, reducedMotion: "reduce"});
  const hosted = [], external = [];
  const hop = location => `<!doctype html><title>MOCK hop</title><script>location.replace(${JSON.stringify(location)})</script>`;
  await context.route(() => true, async route => {
    const url = new URL(route.request().url());
    if (url.origin === "https://shopify.com" && url.pathname === AUTHORIZE) {
      hosted.push(url.origin);
      return route.fulfill({status: 302, headers: {location: provider.authorize(url.href, "gid://shopify/Customer/7001")}});
    }
    if (url.origin !== base) {external.push(url.href); return route.abort();}
    if (url.pathname !== "/account/login") return route.continue();
    const response = await route.fetch({maxRedirects: 0});
    const headers = response.headers();
    const location = headers["location"] || "";
    if (!location.startsWith("https://shopify.com/")) return route.fulfill({response});
    return route.fulfill({status: 200, headers: {"content-type": "text/html", "cache-control": "no-store", ...(headers["set-cookie"] ? {"set-cookie": headers["set-cookie"]} : {})}, body: hop(location)});
  });
  return {context, hosted, external};
}
const hydrated = page => page.waitForFunction(() => Object.keys(document.querySelector("main") || {}).some(k => k.startsWith("__reactFiber")));
const cookieOf = async context => (await context.cookies(base)).find(c => c.name === COOKIE);
async function waitFor(check, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) if (check()) return;
  throw new Error("timed out");
}
const shot = (page, name) => page.screenshot({path: path.join(shots, `${name}.png`)});

async function signIn(page, device) {
  await page.goto(`${base}/`, {waitUntil: "load"});
  await hydrated(page);
  if (device.isMobile) await page.getByRole("button", {name: "Open navigation"}).click();
  await page.getByRole("link", {name: "My Account"}).click();
  await page.waitForURL(`${base}/account`);
  await page.getByRole("link", {name: "Continue with email"}).click();
  await page.waitForURL(url => url.origin === base && url.pathname === "/account" && !url.search, {timeout: 15_000});
  await page.getByText("Hello, Avery.").waitFor();
}
async function addFromHome(page) {
  await page.goto(`${base}/`, {waitUntil: "load"});
  await hydrated(page);
  const add = page.getByRole("button", {name: /^Add to bag: /}).first();
  await add.scrollIntoViewIfNeeded();
  await add.click();
  const bag = page.getByRole("dialog");
  await bag.getByText(/Subtotal/).first().waitFor();
  return bag;
}

for (const device of VIEWPORTS) {
  test(`${device.name}px: land through the link, sign in on Shopify's hosted page, add from the home page: the code is applied in bag and checkout`, async () => {
    const {context, hosted, external} = await open(device);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      await page.goto(`${base}/r/gracie10`, {waitUntil: "load"});
      assert.equal(page.url(), `${base}/`);
      assert.equal((await cookieOf(context))?.value, "GRACIE10");
      await shot(page, `${device.name}_login-01-landed`);
      await signIn(page, device);
      assert.deepEqual(hosted, ["https://shopify.com"], "sign-in left the domain for the hosted provider page once");
      assert.equal((await cookieOf(context))?.value, "GRACIE10", "the link code survives the round trip through Shopify");
      await shot(page, `${device.name}_login-02-signed-in`);
      const bag = await addFromHome(page);
      await bag.locator(".discount-results").getByText("GRACIE10").waitFor();
      await bag.locator(".discount-results").getByText("Applied", {exact: true}).waitFor();
      await bag.getByText("Total before shipping and tax").waitFor();
      assert.match(await bag.innerText(), /GRACIE10/);
      await shot(page, `${device.name}_login-03-bag-code-applied`);
      await page.goto(`${base}/checkout`, {waitUntil: "load"});
      await hydrated(page);
      const summary = page.locator(".checkout-summary");
      await summary.locator(".discount-results").getByText("GRACIE10").waitFor();
      assert.ok(await summary.getByRole("button", {name: "Remove discount code GRACIE10"}).isVisible(), "the shopper can still remove it");
      await summary.locator(".discount-results").scrollIntoViewIfNeeded();
      await shot(page, `${device.name}_login-04-checkout-code-applied`);
      // Payment happens on Shopify's hosted checkout for this browser's cart, which carries the code as applicable; the hand-off is aborted.
      const cart = JSON.stringify(await (await context.request.get(`${base}/api/cart`)).json());
      assert.match(cart, /"code":"GRACIE10","applicable":true/, "the Shopify cart behind the checkout carries the code");
      await page.getByRole("link", {name: /Continue to checkout/}).first().click();
      await assert.doesNotReject(waitFor(() => external.find(url => /^https:\/\/nr9zd0-t5\.myshopify\.com\/cart\/c\//.test(url))));
      // Storefront images and Shopify's consent scripts are requested by the page and aborted by the route above.
      assert.deepEqual(external.filter(url => new URL(url).host !== "cdn.shopify.com" && !url.includes("/cart/c/")), [], "nothing but aborted CDN assets and the checkout handoff was requested off localhost");
    } finally {await context.close();}
  });
}

test("1440px: a paused affiliate's link sets nothing, and nothing is applied after sign-in", async () => {
  const {context} = await open(VIEWPORTS[1]);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(`${base}/r/paused10`, {waitUntil: "load"});
    assert.equal(await cookieOf(context), undefined);
    await signIn(page, VIEWPORTS[1]);
    const bag = await addFromHome(page);
    await page.waitForTimeout(1500); // give a (wrong) code time to appear
    assert.equal(await bag.locator(".discount-results").count(), 0, "no code in the bag");
    assert.doesNotMatch(await bag.innerText(), /PAUSED10/);
    await shot(page, "1440_login-paused-bag");
  } finally {await context.close();}
});
