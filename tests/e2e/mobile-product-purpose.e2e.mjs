// Run against a normal `npm run build:vercel` build. No credentials or source/asset
// substitutions: only catalog/stock/cart responses are synthetic, via the server hook.
// PURPOSE_MODE=baseline records preservation evidence; candidate compares it; red
// requires the new order against the old build. PURPOSE_EVIDENCE is mandatory.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const root = process.env.PURPOSE_ROOT || fileURLToPath(new URL('../..', import.meta.url));
const out = process.env.PURPOSE_EVIDENCE;
assert.ok(out, 'PURPOSE_EVIDENCE is required');
const mode = process.env.PURPOSE_MODE || 'candidate';
const port = Number(process.env.E2E_PORT || 3987), base = `http://localhost:${port}`;
const dir = path.join(out, mode);
fs.mkdirSync(dir, {recursive: true});
const handles = ['retinol-rx', 'hydra-c-ferulic-serum', 'firming-peptide-eye-gel', 'copper-peptide-restore-cream', 'colostrum-powder', 'peptide-anti-wrinkle-day-cream', 'hydrolyzed-collagen-peptides', 'creatine-monohydrate'];
const cases = [...handles.flatMap(h => [[390, h], [1440, h]]), ...[760, 761].map(w => [w, 'retinol-rx']), [320, 'peptide-anti-wrinkle-day-cream'], ...[320, 760, 761, 1440].flatMap(w => [[w, 'daily-travel-kit'], [w, 'nmn'], [w, 'hydrating-tonic']])];
const selectors = ['.product-visual-gallery', '.product-summary', '.product-summary-description', '.product-highlights', '.product-essentials', '.product-purchase-choices', '.add-to-bag-row', '.purchase-assurance', '.product-jump-links', '.product-accordion'];

test('mobile purpose before offer, natural assets, preserved desktop and shared states', {timeout: 300000}, async t => {
  try {await fetch(base); throw new Error(`Port ${port} already occupied`);} catch (e) {if (e.message.includes('occupied')) throw e;}
  const log = fs.openSync(path.join(dir, 'server.log'), 'w');
  const identity = JSON.parse(fs.readFileSync(path.join(root, 'lib/skincare-launch-identity.json')));
  const server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', 'localhost'], {cwd: root, stdio: ['ignore', log, log], env: {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'production', VERCEL_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    SHOPIFY_STORE_DOMAIN: identity.store, SHOPIFY_STOREFRONT_PRIVATE_TOKEN: 'fixture-only',
    S8939_BLOCK_LOG: path.join(dir, 'blocked.log'), NODE_OPTIONS: `--import ${new URL('./mobile-product-purpose-hook.mjs', import.meta.url).href}`,
  }});
  t.after(async () => {if (server.exitCode === null) {server.kill('SIGTERM'); await once(server, 'exit');} fs.closeSync(log);});
  for (let i = 0; ; i++) {
    try {if ((await fetch(`${base}/approach`)).ok) break;} catch {}
    assert.ok(i < 100 && server.exitCode === null, 'bounded server startup');
    await new Promise(r => setTimeout(r, 200));
  }
  const browser = await chromium.launch({args: ['--disable-gpu', '--disable-gpu-rasterization']});
  t.after(() => browser.close());
  for (const [width, handle] of (mode === 'red' ? [[390, 'retinol-rx']] : cases)) await t.test(`${width} ${handle}`, async () => {
    const context = await browser.newContext({viewport: {width, height: width === 1440 ? 1000 : 844}, reducedMotion: 'reduce', deviceScaleFactor: 1});
    context.setDefaultTimeout(15000);
    const writes = [];
    await context.route('**/*', r => {
      const req = r.request(), u = new URL(req.url());
      if (u.origin === base && (req.method() === 'GET' || u.pathname === '/api/cart')) {
        if (req.method() !== 'GET') writes.push(req.postDataJSON());
        return r.continue();
      }
      return r.abort();
    });
    const page = await context.newPage();
    const key = `${width}-${handle}`;
    try {
      assert.equal((await page.goto(`${base}/products/${handle}`)).status(), 200);
      await page.waitForFunction(() => Object.keys(document.querySelector('main') || {}).some(k => k.startsWith('__reactFiber')));
      const orderable = !['nmn', 'hydrating-tonic'].includes(handle);
      if (orderable) await page.locator('.add-to-bag-row .button:enabled').waitFor();
      await page.evaluate(() => document.fonts.ready);
      // Only eager/visible gallery images: never hang on offscreen lazy photographs.
      await page.waitForFunction(() => [...document.querySelectorAll('.product-visual-gallery img')].filter(i => {
        const r = i.getBoundingClientRect(); return i.loading === 'eager' || (r.left < innerWidth && r.right > 0 && r.top < innerHeight && r.bottom > 0);
      }).every(i => i.complete && i.naturalWidth > 0), null, {timeout: 15000});
      const snapshot = await page.evaluate(selectors => {
        const rect = e => {const r = e.getBoundingClientRect(); return {x: r.x, y: r.y + scrollY, width: r.width, height: r.height};};
        const main = document.querySelector('main'), overview = document.querySelector('#overview');
        const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT), text = [];
        while (walker.nextNode()) {const s = walker.currentNode.textContent.trim(); if (s) text.push(s);}
        return {
          structure: [...overview.children].map(e => e.className),
          sections: Object.fromEntries(selectors.map(s => [s, [...main.querySelectorAll(s)].map(e => ({text: e.textContent, bounds: rect(e)}))])),
          // All text nodes preserve exact spelling/count; sections above preserve reading order.
          text: text.sort(), images: [...main.querySelectorAll('img')].map(i => [i.getAttribute('src'), i.getAttribute('alt')]),
          links: [...main.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href')]).sort(),
          loaded: [...overview.querySelectorAll('img')].filter(i => i.loading === 'eager').map(i => ({src: i.getAttribute('src'), width: i.naturalWidth})),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      }, selectors);
      fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(snapshot, null, 2));
      assert.equal(snapshot.overflow, false);
      assert.ok(snapshot.loaded.length && snapshot.loaded.every(i => i.width > 0));
      const box = s => snapshot.sections[s][0]?.bounds;
      const gallery = box('.product-visual-gallery'), summary = box('.product-summary'), purpose = box('.product-summary-description'), choices = box('.product-purchase-choices');
      assert.match(snapshot.structure[0], /product-visual-gallery/);
      if (width <= 760) assert.ok(gallery.y + gallery.height <= summary.y, 'gallery before title');
      else assert.ok(gallery.x < summary.x, 'desktop gallery left / purchase right');
      if (mode !== 'baseline' && choices && purpose) {
        assert.ok(await page.locator('.product-summary-description').evaluate(e => Boolean(e.compareDocumentPosition(document.querySelector('.product-purchase-choices')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'purpose precedes bundles in DOM');
        assert.ok(summary.y + summary.height <= purpose.y && purpose.y + purpose.height <= choices.y, 'actual bounds: title, purpose, bundles');
      }
      if (mode === 'candidate') {
        const before = JSON.parse(fs.readFileSync(path.join(out, 'baseline', `${key}.json`)));
        for (const field of ['text', 'images', 'links']) assert.deepEqual(snapshot[field], before[field], `all ${field} preserved`);
        for (const s of selectors) assert.deepEqual(snapshot.sections[s].map(x => x.text), before.sections[s].map(x => x.text), `${s}: full text/order preserved`);
        if (width >= 761) assert.deepEqual(snapshot.sections, before.sections, 'exact desktop composition/geometry');
      }
      await page.screenshot({path: path.join(dir, `${key}-opening.png`), animations: 'disabled'});
      if (width >= 761 && mode === 'candidate') assert.ok(fs.readFileSync(path.join(dir, `${key}-opening.png`)).equals(fs.readFileSync(path.join(out, 'baseline', `${key}-opening.png`))), 'desktop opening pixels unchanged');
      await page.locator('.product-summary').evaluate(e => window.scrollTo(0, e.getBoundingClientRect().top + scrollY - 145));
      await page.screenshot({path: path.join(dir, `${key}-purpose.png`), animations: 'disabled'});
      if (width === 390 && ['retinol-rx', 'hydra-c-ferulic-serum', 'colostrum-powder'].includes(handle)) {
        // Actual sequential Tab events through imported gallery controls. No gallery mock,
        // positive tabindex or programmatic jumps between gallery/purchase controls.
        await page.locator('.product-switcher button').first().focus();
        const trace = [];
        for (let i = 0; i < 65; i++) {
          await page.keyboard.press('Tab');
          const item = await page.evaluate(() => {const e = document.activeElement; return {zone: e.closest('.product-visual-gallery') ? 'gallery' : e.closest('.purchase-panel-buy') ? 'buy' : e.closest('.purchase-panel-details') ? 'details' : 'other', name: e.getAttribute('aria-label') || e.textContent};});
          trace.push(item);
          if (item.zone === 'details') break;
        }
        fs.writeFileSync(path.join(dir, `${key}-focus.json`), JSON.stringify(trace, null, 2));
        assert.ok(trace.some(x => x.zone === 'gallery' && /Enlarge/.test(x.name)), 'real enlarge controls traversed');
        assert.deepEqual(trace.map(x => x.zone).filter(z => z !== 'other').filter((z, i, a) => !i || z !== a[i-1]), ['gallery', 'buy', 'details']);
        const totals = handle === 'retinol-rx' ? ['$99', '$178.20', '$252.45'] : handle === 'colostrum-powder' ? ['$42.17', '$75.92', '$94.89'] : ['$90', '$162', '$229.50'];
        for (const qty of [1, 2, 3]) {
          await page.getByRole('radio', {name: new RegExp(`^Buy ${qty}`)}).click();
          const labels = await page.locator('.add-to-bag-row .button,.sticky-purchase .button').allTextContents();
          assert.equal(labels[0], labels[1]); assert.ok(labels[0].endsWith(totals[qty-1]));
          assert.equal(await page.locator('.add-to-bag-row .quantity span').textContent(), String(qty));
        }
        await page.locator('.add-to-bag-row .button').click();
        await page.locator('.bag-sheet .cart-line').waitFor();
        const cart = await (await context.request.get(`${base}/api/cart`)).json();
        assert.equal(cart.items[0].quantity, 3); assert.equal(cart.items[0].purchase, 'once');
        assert.ok(!cart.items[0].sellingPlanId); assert.ok(writes.some(w => w.action === 'add' && w.quantity === 3));
      }
    } finally {await context.close();}
  });
});
