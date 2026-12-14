// Dedicated browser check; not selected by hosted CI. Uses the unchanged synthetic
// Storefront fixture and the real Next production build. No cart/checkout writes.
// BUYER_PATH_SHOTS=<evidence directory> node --test tests/e2e/focused-buyer-paths.e2e.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root = fileURLToPath(new URL('../..', import.meta.url));
const scratch = process.env.BUYER_PATH_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), 'buyer-paths-'));
fs.mkdirSync(scratch, {recursive: true});
const port = Number(process.env.E2E_PORT || 3986);
const base = `http://localhost:${port}`;

test('focused collection journeys at phone402 and desktop1280', {timeout: 240000}, async t => {
  try {await fetch(base); throw new Error(`Port ${port} occupied`);} catch (e) {if (e.message.includes('occupied')) throw e;}
  const log = fs.openSync(path.join(scratch, 'server.log'), 'w');
  const identity = JSON.parse(fs.readFileSync(path.join(root, 'lib/skincare-launch-identity.json')));
  const server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', 'localhost'], {cwd: root, stdio: ['ignore', log, log], env: {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', VERCEL_ENV: 'production',
    SHOPIFY_STORE_DOMAIN: identity.store, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'fixture-only',
    NODE_OPTIONS: `--import ${new URL('./focused-buyer-paths-hook.mjs', import.meta.url).href}`, S8939_BLOCK_LOG: path.join(scratch, 'blocked.log'),
  }});
  t.after(async () => {if (server.exitCode === null) {server.kill('SIGTERM'); await once(server, 'exit');} fs.closeSync(log);});
  for (let i=0;;i++) {
    try {if ((await fetch(`${base}/approach`)).ok) break;} catch {}
    assert.ok(i < 150 && server.exitCode === null, 'server startup bounded');
    await new Promise(r => setTimeout(r, 200));
  }
  const browser = await chromium.launch({args: ['--disable-gpu']});
  t.after(() => browser.close());
  const results = [];
  for (const [width,height] of [[402,874],[1280,900]]) await t.test(`${width}px`, async () => {
    const context = await browser.newContext({viewport:{width,height}, reducedMotion:'reduce'});
    context.setDefaultTimeout(15000);
    const errors = [], mutations = [], assetFailures = [];
    await context.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (request.method() !== 'GET') {mutations.push({method:request.method(), path:url.pathname}); return route.abort();}
      if (url.origin === base || request.resourceType() === 'image' || request.resourceType() === 'font') return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => {if (r.request().resourceType() === 'image' && !r.ok()) assetFailures.push(r.url());});
    try {
      const checkFit = async () => {
        const geometry = await page.evaluate(() => ({viewport:innerWidth, width:document.documentElement.scrollWidth,
          clipped:[...document.querySelectorAll('.focused-guide a,.buyer-path-heading,.buyer-path-caution')].filter(e => {const r=e.getBoundingClientRect();return r.left < -1 || r.right > innerWidth+1 || e.scrollWidth > e.clientWidth+1;}).map(e=>e.textContent)}));
        assert.ok(geometry.width <= width+1, JSON.stringify(geometry));
        assert.deepEqual(geometry.clipped, []);
        return geometry;
      };
      for (const category of ['supplements','skincare','all']) {
        fs.appendFileSync(path.join(scratch,'journey.log'), `${width} ${category} start\n`);
        assert.equal((await page.goto(`${base}/collections/${category}`)).status(), 200);
        const guides = page.locator('.focused-guide');
        await guides.first().waitFor();
        assert.equal(await guides.count(), category === 'all' ? 2 : 1);
        // All original catalog cards remain before the new guides, including a synthetic
        // unknown SKU that must not get silently assigned a recommendation.
        assert.equal(await page.locator('.direct-catalog-grid .product-card').count(), category === 'all' ? 20 : category === 'supplements' ? 12 : 8);
        assert.equal(await page.evaluate(() => !!(document.querySelector('.direct-catalog-grid').compareDocumentPosition(document.querySelector('.focused-guide')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
        assert.equal(await guides.locator('button,input,[role="button"]').count(), 0);
        assert.doesNotMatch((await guides.allTextContents()).join(' '), /[-‒–—―]|before orders open/);
        const targets = await guides.locator('.buyer-path-product').evaluateAll(links => links.map(a => a.getAttribute('href')));
        assert.equal(new Set(targets).size, category === 'all' ? 19 : category === 'supplements' ? 11 : 8);
        const jump = page.locator('.catalog-buyer-paths a').first();
        await jump.click();
        await page.waitForFunction(() => location.hash.startsWith('#buyer-paths-'));
        const guideTop = await guides.first().boundingBox();
        assert.ok(guideTop.y >= 100 && guideTop.y < height, `heading visible below header ${guideTop.y}`);
        // Warm genuine served assets via scrolling; no screenshot substitutions.
        for (const img of await guides.locator('img').all()) {
          await img.scrollIntoViewIfNeeded();
          await page.waitForFunction(img => img.complete && img.naturalWidth > 0, await img.elementHandle(), {timeout:15000});
        }
        const supplementImages = await page.locator('#buyer-paths-supplements .buyer-path-product img').evaluateAll(images=>images.map(img=>img.getAttribute('src')));
        assert.ok(supplementImages.every(src=>src.startsWith('https://www.iqondaily.com/images/supplements/')), 'canonical published pack URLs');
        fs.appendFileSync(path.join(scratch,'journey.log'), `${width} ${category} images loaded\n`);
        const geometry = await checkFit();
        await page.evaluate(()=>scrollTo(0,0));
        await page.screenshot({path:path.join(scratch,`${width}-${category}-full.png`),fullPage:true,scale:'css'});
        for (const id of category === 'skincare' ? ['skincare-actives','skincare-optional'] : ['training','collagen','digestive','specialist']) {
          const section = page.locator(`#buyer-path-${id}`);
          await section.evaluate(e=>scrollTo(0,e.getBoundingClientRect().top+scrollY-160));
          await page.screenshot({path:path.join(scratch,`${width}-${category}-${id}.png`),scale:'css'});
        }
        fs.appendFileSync(path.join(scratch,'journey.log'), `${width} ${category} screenshots complete\n`);
        results.push({width,category,cards:await page.locator('.direct-catalog-grid .product-card').count(),destinations:targets,geometry});
      }
      fs.appendFileSync(path.join(scratch,'journey.log'), `${width} navigation start\n`);
      // Pointer journey: collection -> collagen choice -> exact PDP -> reciprocal path.
      await page.goto(`${base}/collections/supplements`);
      await page.locator('.catalog-buyer-paths a').focus();
      await page.keyboard.press('Enter');
      await page.waitForURL('**/collections/supplements#buyer-paths-supplements');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')), '#buyer-path-training');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')), '/products/creatine-monohydrate');
      await page.locator('.buyer-path-nav a[href="#buyer-path-collagen"]').click();
      assert.match(await page.locator('#buyer-path-collagen').innerText(), /Choose one/);
      assert.match(await page.locator('#buyer-path-digestive').innerText(), /does not mean you need both/);
      await page.locator('#buyer-path-collagen a[href="/products/hydrolyzed-collagen-peptides"]').click();
      await page.waitForURL('**/products/hydrolyzed-collagen-peptides');
      await page.locator('.product-guides a[href="/collections/supplements#buyer-path-collagen"]').click();
      await page.waitForURL('**/collections/supplements#buyer-path-collagen');
      // Real sequential Tab and Shift+Tab in DOM order, then Enter activation.
      const section = page.locator('#buyer-path-collagen');
      const first = section.locator('a').first();
      await first.focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')), '/products/collagen-peptides-chocolate');
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')), '/products/hydrolyzed-collagen-peptides');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('href')), '/products/gut-health');
      await page.keyboard.press('Enter');
      await page.waitForURL('**/products/gut-health');
      assert.equal(await page.locator('h1').innerText(), 'Gut Health');
      // Every exact destination resolves and has the expected product route, including unavailable NMN.
      await page.goto(`${base}/collections/all`);
      const links = await page.locator('.buyer-path-product').evaluateAll(a=>a.map(e=>e.getAttribute('href')));
      const nmn = page.locator('.buyer-path-product[href="/products/nmn"]');
      assert.match(await nmn.innerText(), /Unavailable to order/);
      for (const link of links) {
        const response = await page.goto(base+link);
        assert.equal(response.status(), 200, link);
        assert.equal(new URL(page.url()).pathname, link);
        assert.ok(await page.locator('h1').innerText(), link);
        if (link === '/products/nmn') {
          assert.equal(await page.locator('#overview').getByRole('button',{name:/Add to bag/}).count(), 0);
          assert.equal(await page.locator('.add-to-bag-row button').last().isDisabled(), true);
        }
      }
      for (const slug of ['finding-your-supplement-format','reading-a-supplement-label']) assert.equal((await page.goto(`${base}/journal/${slug}`)).status(),200);
      assert.deepEqual(mutations, []);
      assert.deepEqual(errors, []);
      assert.deepEqual(assetFailures, []);
      results.push({width,keyboard:'Tab, Shift+Tab, Enter passed',destinations:links.length,unavailable:'NMN informational only',mutations,errors,assetFailures});
    } finally {await context.close();}
  });
  fs.writeFileSync(path.join(scratch,'results.json'),JSON.stringify(results,null,2));
});
