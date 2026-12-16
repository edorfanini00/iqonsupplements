// Real-browser check of affiliate share links (docs/affiliate-links.md) at 390x844 and 1440x900 with trusted input:
// land through /r/<CODE>, add a product, see the code applied in the bag and in the checkout summary, remove it;
// invalid, paused and non-affiliate codes land normally with no cookie; open redirects are rejected; ?code= works
// on any storefront URL; and the affiliate dashboard link card copies the link. Runs the real production build
// (`npm run build:vercel`) under `next start` with the offline Shopify fixture (tests/e2e/affiliate-link-hook.mjs).
// Browser requests to any host other than localhost are aborted. Screenshots of this catalog are not production imagery.
//
//   npx playwright-core install chromium   # once per machine
//   npm run build:vercel && node --test tests/e2e/affiliate-link.e2e.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../..", import.meta.url));
const playwright = await import(process.env.PLAYWRIGHT_CORE ? pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE, "index.js")).href : "playwright-core");
const chromium = playwright.chromium || playwright.default.chromium;
const port = Number(process.env.E2E_PORT || 3937);
const base = `http://localhost:${port}`;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "iqon-affiliate-link-e2e-"));
const shots = process.env.E2E_SCREENSHOTS || path.join(work, "screenshots");
fs.mkdirSync(shots, {recursive: true});
const COOKIE = "iqon_affiliate_code";
const VIEWPORTS = [
  {name: "390", viewport: {width: 390, height: 844}, deviceScaleFactor: 2, isMobile: true, hasTouch: true},
  {name: "1440", viewport: {width: 1440, height: 900}},
];

try {await fetch(`${base}/`); throw new Error(`port ${port} is already in use; stop the other server first`);} catch (error) {if (error.message.includes("already in use")) throw error;}
const out = fs.openSync(path.join(work, "server.log"), "a");
const server = spawn(path.join(root, "node_modules/.bin/next"), ["start", "-p", String(port)], {cwd: root, stdio: ["ignore", out, out], env: {
  ...process.env, NODE_ENV: "production", VERCEL_ENV: "production", FAKE_SHOPIFY: "live", NEXT_PUBLIC_META_PIXEL_ID: "",
  // The Admin adapter pins the real shop domain; the Storefront fixture answers any *.myshopify.com host offline.
  SHOPIFY_STORE_DOMAIN: "nr9zd0-t5.myshopify.com", SHOPIFY_STOREFRONT_PRIVATE_TOKEN: "test-token",
  SUPPLEMENTS_SHOPIFY_STORE_DOMAIN: "nr9zd0-t5.myshopify.com", SUPPLEMENTS_SHOPIFY_CLIENT_ID: "synthetic-client", SUPPLEMENTS_SHOPIFY_CLIENT_SECRET: "synthetic-secret",
  NODE_OPTIONS: `--import ${pathToFileURL(path.join(root, "tests/e2e/affiliate-link-hook.mjs")).href}`,
}});
process.on("exit", () => server.kill("SIGTERM"));
for (let i = 0; ; i++) {
  try {if ((await fetch(`${base}/help`)).status) break;} catch {}
  if (i > 120) throw new Error(`next start did not become ready; see ${work}/server.log`);
  await new Promise(resolve => setTimeout(resolve, 500));
}
const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || undefined});
test.after(async () => {await browser.close(); server.kill("SIGTERM"); card.close();});

async function open(device) {
  const context = await browser.newContext({...device, reducedMotion: "reduce"});
  await context.route(/^https?:\/\/(?!localhost)/, route => route.abort());
  return context;
}
const hydrated = page => page.waitForFunction(() => Object.keys(document.querySelector("main") || {}).some(k => k.startsWith("__reactFiber")));
const cookieOf = async context => (await context.cookies(base)).find(c => c.name === COOKIE);
const shot = (page, name) => page.screenshot({path: path.join(shots, `${name}.png`)});

for (const device of VIEWPORTS) {
  test(`${device.name}px: land through the link, add a product, see the code applied in bag and checkout, remove it`, async () => {
    const context = await open(device);
    try {
      const page = await context.newPage();
      await page.goto(`${base}/r/gracie10?to=/products/creatine-monohydrate`, {waitUntil: "load"});
      assert.equal(new URL(page.url()).pathname, "/products/creatine-monohydrate", "the link lands on the requested same-origin page");
      const cookie = await cookieOf(context);
      assert.equal(cookie?.value, "GRACIE10");
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.sameSite, "Lax");
      assert.ok(cookie.expires > Date.now() / 1000 + 29 * 86400 && cookie.expires < Date.now() / 1000 + 31 * 86400, "30 day cookie");
      await hydrated(page);
      // One unit, chosen with the page's own option (the page may preselect a bundle tier).
      await page.getByRole("radio", {name: /^Buy 1\b/}).click();
      await page.locator("#overview").getByRole("button", {name: /^Add to bag/}).first().click(); // the product page CTA, not a related-product card
      const bag = page.getByRole("dialog");
      await bag.locator(".discount-results").getByText("GRACIE10").waitFor();
      await bag.locator(".discount-results").getByText("Applied", {exact: true}).waitFor();
      await bag.getByText("Total before shipping and tax").waitFor();
      const bagText = await bag.innerText();
      assert.match(bagText, /GRACIE10/);
      assert.match(bagText, /Subtotal\s+\$39\b/, "Shopify's merchandise amount");
      assert.match(bagText, /3\.90/, "Shopify's 10% order allocation for the code");
      assert.match(bagText, /\$35\.10/, "Shopify's cart total");
      await shot(page, `${device.name}_bag-code-applied`);
      await page.goto(`${base}/checkout`, {waitUntil: "load"});
      await hydrated(page);
      const summary = page.locator(".checkout-summary");
      await summary.locator(".discount-results").getByText("GRACIE10").waitFor();
      const summaryText = await summary.innerText();
      assert.match(summaryText, /GRACIE10/);
      assert.match(summaryText, /3\.90/);
      assert.match(summaryText, /Total before shipping and tax\s+\$35\.10/);
      await shot(page, `${device.name}_checkout-code-applied`);
      // The customer removes it with the bag's own control: the code is gone and the link does not re-apply it.
      await summary.getByRole("button", {name: "Remove discount code GRACIE10"}).click();
      await summary.locator(".discount-results").waitFor({state: "detached"});
      await page.waitForFunction(() => /Subtotal\s*\$39\b/.test(document.querySelector(".checkout-summary")?.innerText || ""));
      assert.equal(await cookieOf(context), undefined, "removing the code forgets the link");
      await page.reload({waitUntil: "load"});
      await hydrated(page);
      await page.waitForFunction(() => /Subtotal\s*\$39\b/.test(document.querySelector(".checkout-summary")?.innerText || ""));
      assert.equal(await summary.locator(".discount-results").count(), 0, "still gone after a reload");
      await shot(page, `${device.name}_checkout-code-removed`);
    } finally {await context.close();}
  });
}

test("1440px: bundle tiers keep working with a linked code: Shopify's bundle allocation first, then the code on the discounted subtotal", async () => {
  const context = await open(VIEWPORTS[1]);
  try {
    const page = await context.newPage();
    await page.goto(`${base}/r/gracie10?to=/products/creatine-monohydrate`, {waitUntil: "load"});
    await hydrated(page);
    await page.getByRole("radio", {name: /^Buy 2\b/}).click();
    await page.locator("#overview").getByRole("button", {name: /^Add to bag/}).first().click(); // the product page CTA, not a related-product card
    const bag = page.getByRole("dialog");
    await bag.locator(".discount-results").getByText("Applied", {exact: true}).waitFor();
    await bag.getByText("Total before shipping and tax").waitFor();
    const text = await bag.innerText();
    assert.match(text, /Products\s+\$78\b/);
    assert.match(text, /Bundle: Buy 2, save 10%\s+−\$7\.80/, "the automatic bundle discount is untouched");
    assert.match(text, /Subtotal\s+\$70\.20/);
    assert.match(text, /GRACIE10\s+−\$7\.02/, "the code applies to the subtotal after the bundle, as Shopify reports it");
    assert.match(text, /Total before shipping and tax\s+\$63\.18/);
    await shot(page, "1440_bag-bundle-plus-code");
  } finally {await context.close();}
});

test("paused, unknown and non-affiliate codes land normally without a cookie; open redirects are rejected; ?code= captures on any storefront URL", async () => {
  const context = await open(VIEWPORTS[1]);
  try {
    const page = await context.newPage();
    for (const code of ["paused10", "notacode", "spring10"]) {
      await page.goto(`${base}/r/${code}?to=/collections/all`, {waitUntil: "load"});
      assert.equal(new URL(page.url()).pathname, "/collections/all", `${code}: lands normally`);
      assert.equal(await cookieOf(context), undefined, `${code}: no cookie`);
    }
    for (const to of ["https://evil.example", "//evil.example", "/\\evil.example", "/api/cart"]) {
      await page.goto(`${base}/r/gracie10?to=${encodeURIComponent(to)}`, {waitUntil: "load"});
      assert.equal(page.url(), `${base}/`, `${to}: home page instead of an open redirect`);
    }
    assert.equal((await cookieOf(context))?.value, "GRACIE10");
    await context.clearCookies();
    await page.goto(`${base}/collections/all?code=gracie10&sort=price`, {waitUntil: "load"});
    assert.equal(page.url(), `${base}/collections/all?sort=price`, "same URL without the code parameter");
    assert.equal((await cookieOf(context))?.value, "GRACIE10");
    // A later valid link replaces the stored code; an invalid one does not clear it.
    await page.goto(`${base}/r/paused10`, {waitUntil: "load"});
    assert.equal((await cookieOf(context))?.value, "GRACIE10");
  } finally {await context.close();}
});

// Affiliate dashboard link card: the real SupplementsCode component with the production CSS, served by a tiny fixture
// server (the portal itself needs a Health session). The supplements-code read returns a synthetic active code.
const stubs = {
  "next/navigation": `export const usePathname=()=>location.pathname;export const useRouter=()=>({push(){},replace(){},refresh(){},prefetch(){}});export const useSearchParams=()=>new URLSearchParams(location.search);`,
  "next/link": `import {createElement,forwardRef} from "react";export default forwardRef(function Link({href,prefetch,replace,scroll,...props},ref){return createElement("a",{...props,ref,href:String(href)});});`,
};
const bundle = await build({
  stdin: {contents: `
    import {createRoot} from "react-dom/client";
    import {SupplementsCode} from "@/components/affiliates/SupplementsCode";
    createRoot(document.getElementById("root")).render(<div className="affiliate-platform" style={{padding:24,background:"#f2f4f5",minHeight:"100vh"}}><div style={{maxWidth:720}}><SupplementsCode/></div></div>);`,
    loader: "tsx", resolveDir: root, sourcefile: "affiliate-link-card-entry.tsx"},
  bundle: true, write: false, format: "iife", jsx: "automatic", tsconfig: `${root}/tsconfig.json`, platform: "browser", logLevel: "silent",
  define: {"process.env.NODE_ENV": '"production"', "process.env": "{}"},
  plugins: [{name: "next-stubs", setup(b) {
    b.onResolve({filter: /^next\/(navigation|link)$/}, args => ({path: args.path, namespace: "next-stub"}));
    b.onLoad({filter: /.*/, namespace: "next-stub"}, args => ({contents: stubs[args.path], loader: "js", resolveDir: root}));
  }}],
});
const cardScript = bundle.outputFiles[0].text;
const cssDir = path.join(root, ".next/static/css");
const css = fs.readdirSync(cssDir).filter(f => f.endsWith(".css")).map(f => fs.readFileSync(path.join(cssDir, f), "utf8")).join("\n");
const card = http.createServer((req, res) => {
  if (req.url === "/api/affiliates/supplements-code") return res.writeHead(200, {"content-type": "application/json", "cache-control": "no-store"}).end(JSON.stringify({state: "active", code: "GRACIE10"}));
  if (req.url === "/app.js") return res.writeHead(200, {"content-type": "text/javascript"}).end(cardScript);
  if (req.url === "/app.css") return res.writeHead(200, {"content-type": "text/css"}).end(css);
  if (req.url?.startsWith("/_next/")) return res.writeHead(404).end();
  res.writeHead(200, {"content-type": "text/html"}).end('<!doctype html><meta name=viewport content="width=device-width"><link rel=stylesheet href="/app.css"><div id=root></div><script src="/app.js"></script>');
});
await new Promise(resolve => card.listen(0, "127.0.0.1", resolve));
const cardBase = `http://127.0.0.1:${card.address().port}`;

for (const device of VIEWPORTS) {
  test(`${device.name}px: the affiliate dashboard shows the Supplements & Skincare link and a real click copies it`, async () => {
    const context = await browser.newContext({...device, reducedMotion: "reduce"});
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: cardBase});
    try {
      const page = await context.newPage();
      await page.goto(`${cardBase}/`, {waitUntil: "load"});
      const link = page.getByLabel("Your Supplements & Skincare link", {exact: true});
      await link.waitFor();
      assert.equal(await link.inputValue(), "https://www.iqondaily.com/r/GRACIE10");
      await page.getByText("Anyone who shops through this link gets your code applied at checkout.").waitFor();
      const box = await link.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= device.viewport.width, "the link field fits the viewport");
      const copy = page.getByRole("button", {name: "Copy link"});
      const copyBox = await copy.boundingBox();
      await page.mouse.click(copyBox.x + copyBox.width / 2, copyBox.y + copyBox.height / 2); // CDP Input.dispatchMouseEvent: trusted
      await page.getByRole("button", {name: "Copied"}).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "https://www.iqondaily.com/r/GRACIE10");
      const text = await page.locator("main, body").first().innerText();
      assert.doesNotMatch(text, /[–—]/, "no en or em dashes in UI copy");
      await page.locator('[data-testid="affiliate-link-card"]').evaluate(el => el.scrollIntoView({block: "center"}));
      await shot(page, `${device.name}_dashboard-link-card`);
    } finally {await context.close();}
  });
}
