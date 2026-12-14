// Retinol Rx buying path (paid-traffic landing page) in a real browser at 402px (iPhone 17 Pro) and 1440px.
// Run against a normal `npm run build:vercel` build:
//   node --test --test-concurrency=1 tests/e2e/retinol-rx-path.e2e.mjs
// Catalog, stock and cart responses are synthetic (tests/e2e/mobile-product-purpose-hook.mjs over the S8939
// fixture); no credentials, no real Storefront request, no tracking requests, no checkout navigation.
// RETINOL_SHOTS=<dir> saves fold, full page, ingredients open and cart screenshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const shots = process.env.RETINOL_SHOTS;
const scratch = shots || fs.mkdtempSync(path.join(os.tmpdir(), 'retinol-rx-path-'));
fs.mkdirSync(scratch, {recursive: true});
const port = Number(process.env.E2E_PORT || 3989), base = `http://localhost:${port}`;
const OVERLAPS = ['copper-peptide-restore-cream', 'exfoliating-pads', 'enzyme-gel-cleanser', 'peptide-anti-wrinkle-day-cream'];
const DISALLOWED_CLAIMS = /\btreat(s|ed|ing)?\b|\bcur(e|es|ed|ing)\b|\bheal(s|ed|ing)?\b|prescription[- ]strength|rx[- ]strength|\bmedical(ly)?\b|clinical(ly)?[- ](proven|results?|strength|tested)|dermatologist|anti[- ]?aging|high[- ]potency|all skin types|non[- ]irritating|sensitive skin|pregnancy[- ]safe/i;
const DASHES = /[‒–—―]/;

test('Retinol Rx buying path at 402 and 1440', {timeout: 240000}, async t => {
  try {await fetch(base); throw new Error(`Port ${port} already occupied`);} catch (e) {if (e.message.includes('occupied')) throw e;}
  const log = fs.openSync(path.join(scratch, 'server.log'), 'w');
  const identity = JSON.parse(fs.readFileSync(path.join(root, 'lib/skincare-launch-identity.json')));
  const server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', 'localhost'], {cwd: root, stdio: ['ignore', log, log], env: {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', VERCEL_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    SHOPIFY_STORE_DOMAIN: identity.store, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'fixture-only',
    S8939_BLOCK_LOG: path.join(scratch, 'blocked.log'), NODE_OPTIONS: `--import ${new URL('./mobile-product-purpose-hook.mjs', import.meta.url).href}`,
  }});
  t.after(async () => {if (server.exitCode === null) {server.kill('SIGTERM'); await once(server, 'exit');} fs.closeSync(log);});
  for (let i = 0; ; i++) {
    try {if ((await fetch(`${base}/approach`)).ok) break;} catch {}
    assert.ok(i < 150 && server.exitCode === null, 'bounded server startup');
    await new Promise(r => setTimeout(r, 200));
  }
  const browser = await chromium.launch({args: ['--disable-gpu', '--disable-gpu-rasterization']});
  t.after(() => browser.close());

  for (const [width, height, dpr] of [[402, 874, 3], [1440, 900, 1]]) await t.test(`${width}px`, async () => {
    const context = await browser.newContext({viewport: {width, height}, deviceScaleFactor: shots ? dpr : 1, reducedMotion: 'reduce'});
    context.setDefaultTimeout(15000);
    const writes = [];
    await context.route('**/*', async r => {
      const req = r.request(), u = new URL(req.url());
      // The shared server fixture returns its synthetic checkout host. Translate only that
      // response to the build's allowlisted host; external navigation remains blocked below.
      if (u.origin === base && u.pathname === '/api/checkout' && req.method() === 'POST') {
        const response = await r.fetch();
        const payload = await response.json();
        assert.equal(response.status(), 200, 'synthetic checkout preparation succeeds');
        const checkout = new URL(payload.checkoutUrl);
        assert.equal(checkout.hostname, 'iqon-test.myshopify.com');
        checkout.hostname = identity.store;
        return r.fulfill({response, json: {...payload, checkoutUrl: checkout.href}});
      }
      if (u.origin === base && (req.method() === 'GET' || ['/api/cart', '/api/checkout'].includes(u.pathname))) {
        if (req.method() !== 'GET') writes.push(req.postDataJSON());
        return r.continue();
      }
      return r.abort();
    });
    const page = await context.newPage();
    try {
      assert.equal((await page.goto(`${base}/products/retinol-rx`)).status(), 200);
      await page.locator('.add-to-bag-row .button:enabled').waitFor();
      await page.evaluate(async () => {for (const img of [...document.images].filter(i => i.loading !== 'lazy')) try {await img.decode();} catch {}});
      const shot = (name, opts = {}) => shots ? page.screenshot({path: path.join(shots, `${width}-${name}.png`), ...opts}) : null;

      // 1. First screen: gallery first, then name, price, what it is, who it suits, one visible Add to bag.
      const fold = await page.evaluate(() => {
        const box = s => {const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left};};
        const visibleButtons = [...document.querySelectorAll('.add-to-bag-row .button,.sticky-purchase .button')].filter(b => {
          const r = b.getBoundingClientRect(), cs = getComputedStyle(b), bar = b.closest('.sticky-purchase');
          return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && cs.visibility !== 'hidden' && (!bar || getComputedStyle(bar).visibility !== 'hidden');
        });
        const intro = document.querySelector('.retinol-intro');
        const layers = []; for (let e = intro; e && e !== document.body; e = e.parentElement) {const cs = getComputedStyle(e); layers.push([cs.backgroundImage, cs.opacity]);}
        return {gallery: box('.product-visual-gallery'), price: box('.product-title-row>span'), intro: box('.retinol-intro'), sticky: box('.sticky-purchase'),
          buttons: visibleButtons.map(b => b.textContent), introBg: getComputedStyle(intro).backgroundColor, layers, height: innerHeight};
      });
      const visibleBottom = Math.min(fold.height, fold.buttons.length && fold.sticky.top > 0 && fold.sticky.top < fold.height ? fold.sticky.top : fold.height);
      if (width < 761) assert.ok(fold.gallery.top < fold.price.top, 'phone gallery stays first');
      else assert.ok(fold.gallery.left < fold.intro.left, 'desktop gallery stays on the left');
      assert.ok(fold.price.bottom <= visibleBottom, 'price on the first screen');
      assert.ok(fold.intro.bottom <= visibleBottom, `what it is and who it suits clear of the purchase bar (${fold.intro.bottom} > ${visibleBottom})`);
      assert.equal(fold.buttons.length, 1, `exactly one Add to bag on the first screen: ${fold.buttons}`);
      assert.match(fold.buttons[0], /^Add to bag\s+\$198(?:\.00)?\s*\$178\.20$/);
      assert.equal(fold.introBg, 'rgba(0, 0, 0, 0)', 'no tinted panel behind the opening copy');
      assert.ok(fold.layers.every(([image, opacity]) => image === 'none' && opacity === '1'), 'no overlay or fade on the opening copy');
      const introText = await page.locator('.retinol-intro').innerText();
      assert.match(introText, /cosmetic evening retinol treatment for the appearance of fine lines and uneven texture/);
      assert.match(introText, /Suits you if/);
      assert.match(introText, /Not for use if pregnant or breastfeeding/);
      await shot('above-the-fold');

      // 2 and 3. How to start and cautions are visible on the page, not collapsed.
      const guide = page.locator('.retinol-guide');
      assert.ok(await guide.isVisible());
      const guideText = await guide.innerText();
      for (const expected of [/HOW TO START/, /Recommended for PM use only/, /3 to 4 times per week, then gradually increase to daily use/, /moisturizer/i, /SPF 30 or higher the next morning/,
        /Do not use if pregnant or breastfeeding/, /Copper Peptide Restore Cream also contains retinol/, /Exfoliating Pads contain AHA and BHA acids/, /Enzyme Gel Cleanser contains salicylic acid/, /not a prescription product/])
        assert.match(guideText, expected);
      assert.ok(await page.locator('[data-retinol-cautions] li').evaluateAll(items => items.every(li => {const r = li.getBoundingClientRect(); return r.height > 0 && getComputedStyle(li).visibility === 'visible';})), 'every caution is rendered');
      const guideFollowsBuy = await page.evaluate(() => document.querySelector('.add-to-bag-row').compareDocumentPosition(document.querySelector('.retinol-guide')) & Node.DOCUMENT_POSITION_FOLLOWING);
      assert.ok(guideFollowsBuy, 'guide sits right after the purchase controls');

      // 8. T9 defaults to Buy 2; Buy 1 remains selectable with its own quantity and total.
      const offer = await page.locator('.product-purchase-choices').innerText();
      for (const expected of [/Buy 2, save 10% · Buy 3\+, save 15%/, /\$99/, /\$89\.10/, /\$84\.15/]) assert.match(offer, expected);
      const buyOne = page.getByRole('radio', {name: /^Buy 1/});
      const buyTwo = page.getByRole('radio', {name: /^Buy 2/});
      assert.equal(await buyTwo.getAttribute('aria-checked'), 'true', 'Buy 2 is selected by default');
      assert.match(await page.locator('.bundle-option.selected').innerText(), /Save 10%[\s\S]*\$178\.20 total/);
      assert.equal(await page.locator('.add-to-bag-row .quantity span').innerText(), '2');
      await buyOne.click();
      assert.equal(await buyOne.getAttribute('aria-checked'), 'true', 'Buy 1 remains selectable');
      assert.equal(await page.locator('.add-to-bag-row .quantity span').innerText(), '1');
      assert.match(await page.locator('.add-to-bag-row .button').innerText(), /^Add to bag\s+\$99(\.00)?$/);
      await buyTwo.click();
      assert.equal(await buyTwo.getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('.add-to-bag-row .quantity span').innerText(), '2');
      assert.match(await page.locator('.add-to-bag-row .button').innerText(), /^Add to bag\s+\$198(?:\.00)?\s*\$178\.20$/);
      const assurance = await page.locator('.purchase-assurance').innerText();
      assert.match(assurance, /Shipping usually takes 3 to 5 days\. Cost shown at checkout\./);
      assert.match(assurance, /returned within 30 days of delivery/);

      // 6. T3's factual proof remains visible without empty reviews or a rating badge.
      assert.equal(await page.locator('.product-review-link').count(), 0);
      assert.equal(await page.locator('.customer-reviews .reviews-empty').count(), 0);
      assert.equal(await page.locator('.customer-reviews .review-stars').count(), 0);
      assert.equal(await page.locator('.customer-reviews .review-proof').isVisible(), true, 'sourced factual proof is visible');
      assert.match(await page.locator('.customer-reviews').innerText(), /Confidence in the details\./);
      assert.equal(await page.locator('.pdp-section-nav a[href="#reviews"]').isVisible(), true);

      // 5. No cross-sell or comparison block offering overlapping actives.
      assert.equal(await page.locator('#compare').count(), 0);
      assert.equal(await page.locator('.related-products').isVisible(), false);
      assert.equal(await page.locator('.related-products .product-card').count(), 0);
      const overlapLinks = await page.locator('main a[href^="/products/"]').evaluateAll((links, ids) => links
        .filter(a => !a.closest('.product-switcher') && ids.some(id => a.getAttribute('href') === `/products/${id}`))
        .filter(a => {const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0;}).map(a => a.getAttribute('href')), OVERLAPS);
      assert.deepEqual(overlapLinks, [], 'no visible link to an overlapping product outside site navigation');

      // 10. Claim language and dashes on the whole rendered page body.
      const mainText = await page.locator('main').innerText();
      assert.doesNotMatch(mainText, DISALLOWED_CLAIMS, mainText.match(DISALLOWED_CLAIMS)?.[0]);
      assert.doesNotMatch(mainText, DASHES, 'no em or en dashes in customer copy');
      assert.doesNotMatch(mainText, /illustrative|for illustration/i);
      assert.doesNotMatch(mainText, /no customer reviews/i);
      if (shots) {
        // Warm lazy assets through ordinary scrolling, then capture at CSS resolution so
        // a long phone page does not exceed Chromium's high-DPR image limits.
        const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
        for (let y = 0; y < pageHeight; y += height) {
          await page.evaluate(y => scrollTo(0, y), y);
          await page.waitForTimeout(80);
        }
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all([...document.images].filter(img => img.complete).map(img => img.decode().catch(() => {})));
          scrollTo(0, 0);
        });
      }
      await shot('full-page', {fullPage: true, scale: 'css'});

      // 4. Ingredients and full INCI in one tap.
      const trigger = page.locator('.product-accordion [data-slot="accordion-trigger"]', {hasText: 'Ingredients & formulation'});
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const inci = page.locator('.product-accordion [data-slot="accordion-content"]', {hasText: 'Full ingredient list (approved label)'});
      await inci.waitFor({state: 'visible'});
      assert.match(await inci.innerText(), /Purified Water, Propanediol[\s\S]*Niacinamide, Retinol,[\s\S]*Ethylhexylglycerin/);
      await page.evaluate(() => {const el = document.querySelector('.product-accordion'); scrollBy(0, el.getBoundingClientRect().top - 140);});
      await shot('ingredients-open');

      // Add to bag opens the cart drawer with two Retinol Rx units; the drawer suggests no overlapping active.
      await page.locator('.add-to-bag-row .button:enabled').click();
      await page.locator('.bag-sheet .cart-line').waitFor();
      await page.locator('.bag-sheet .quantity button:enabled').first().waitFor();
      const add = writes.filter(w => w.action === 'add');
      assert.equal(add.length, 1, 'one add request');
      assert.equal(add[0].quantity, 2);
      assert.equal(await page.locator('.bag-sheet .cart-line .quantity span').innerText(), '2');
      assert.match(await page.locator('.bag-sheet .cart-line .bag-price > span').innerText(), /^\$178\.20$/);
      assert.match(await page.locator('.bag-sheet .bag-summary').innerText(), /Subtotal\s*\$178\.20/);
      assert.match(await page.locator('.bag-sheet .cart-line').first().innerText(), /Retinol Rx/);
      assert.equal(await page.locator('.bag-sheet .bag-recommend').count(), 0, 'no unconfirmed pairing in the bag');
      await page.getByRole('link', {name: 'Secure checkout', exact: true}).waitFor();
      assert.doesNotMatch(await page.locator('.bag-sheet').innerText(), /Failed to fetch|Retry checkout/);
      assert.equal(await page.locator('.product-visual-gallery img').first().evaluate(img => img.complete && img.naturalWidth > 0), true, 'packaging image loaded');
      await shot('cart-after-add');
    } finally {
      await context.close();
    }
  });
});
