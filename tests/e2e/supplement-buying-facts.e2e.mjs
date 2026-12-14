// Run against a local purchase-clarity fixture server (see the T4 build report).
// No purchases, cart mutations, tracking requests or screenshot image substitution.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const base = process.env.QA_BASE;
assert.ok(base, "QA_BASE must identify the owned preview server");
const shots = process.env.E2E_SCREENSHOTS || "/tmp/iqon-supplement-buying-facts";
fs.mkdirSync(shots, { recursive: true });
const cases = [
  { handle: "creatine-monohydrate", size: "1 scoop", count: "50", price: "$0.98", duration: "about 20 to 35 days" },
  { handle: "colostrum-powder", size: "1 scoop (2.3 g)", count: "30", price: "$1.41" },
  { handle: "gut-health", size: "2 capsules", count: "30", price: "$1.00", duration: "30 days at directed daily use" },
];
const results = [];
const browser = await chromium.launch();
try {
  for (const viewport of [{ width: 402, height: 874 }, { width: 1280, height: 800 }]) {
    for (const item of cases) {
      const context = await browser.newContext({ viewport, reducedMotion: "reduce" });
      try {
        await context.route("**/*", route => {
          const url = new URL(route.request().url());
          return url.origin === new URL(base).origin || (url.hostname === "www.iqondaily.com" && url.pathname.startsWith("/images/"))
            ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(`${base}/products/${item.handle}`, { waitUntil: "networkidle" });
        const facts = page.locator(".supplement-buying-facts");
        const text = await facts.innerText();
        assert.ok(text.includes(item.size), text);
        assert.ok(text.includes(item.count), text);
        assert.ok(text.includes(`${item.price} per serving at 1 container`), text);
        assert.doesNotMatch(text, /—|–| - /);
        if (item.duration) assert.ok(text.includes(item.duration), text);
        else assert.doesNotMatch(text, /days|daily|supply/i);
        if (item.handle === "creatine-monohydrate") assert.doesNotMatch(text, /5\.6|5,?000|5\s*g\b/);
        assert.equal(await page.getByRole("radio", { name: /^Buy 2/ }).getAttribute("aria-checked"), "true");
        for (const name of [/^Buy 1/, /^Buy 3\+/, /^Buy 2/]) {
          const option = page.getByRole("radio", { name });
          await option.click();
          await page.waitForFunction(() => !document.querySelector('.add-to-bag-row button')?.disabled);
          assert.equal(await option.getAttribute("aria-checked"), "true");
          assert.equal(await facts.innerText(), text, "Single-container basis stays explicit across bundle tiers");
        }
        await facts.scrollIntoViewIfNeeded();
        await page.evaluate(() => document.fonts.ready);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "No horizontal page overflow");
        const clipped = await facts.locator("dt,dd,p").evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent));
        assert.deepEqual(clipped, [], "Buying facts fit their columns");
        const image = page.locator(".visual-gallery-item-0 img");
        await image.evaluate(img => img.decode());
        assert.ok(await image.evaluate(img => img.naturalWidth > 0), "Ordinary preview image delivery");
        assert.deepEqual(errors, []);
        const file = `${item.handle}-${viewport.width}.png`;
        await page.screenshot({ path: path.join(shots, file) });
        results.push({ ...viewport, handle: item.handle, text, screenshot: file, errors });
      } finally { await context.close(); }
    }
  }
  fs.writeFileSync(path.join(shots, "results.json"), JSON.stringify(results, null, 2));
  console.log(`PASS: ${results.length} rendered product/viewport checks, bundle basis, fit and image delivery.`);
} finally { await browser.close(); }
