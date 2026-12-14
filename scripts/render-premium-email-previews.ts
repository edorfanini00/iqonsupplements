/** Synthetic, local-only renders. No provider imports or network interceptions.
 * node --import tsx scripts/render-premium-email-previews.ts <evidence-directory>
 */
import { mkdir, writeFile, cp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { buildReviewEmailPreviews } from './review-email-preview-data';
import { renderReviewRequestEmail } from '../lib/reviews/emails';
import { renderLifecycleEmail } from '../lib/lifecycle/emails';
import { reviewBrandConfig } from '../lib/reviews/config';
import { preferenceFixture, DELIVERY } from '../tests/lifecycle/fixtures';
import { ASSET_PATH } from '../lib/lifecycle/presentation';
const out = resolve(process.argv[2] ?? 'docs/emails/premium');
for (const dir of ['html', 'screenshots', 'qa']) await mkdir(join(out, dir), { recursive: true });
await cp('public'+ASSET_PATH, join(out, 'assets'), { recursive: true });
const brand = reviewBrandConfig({});
const { pref } = await preferenceFixture();
pref.selection = { product: DELIVERY.products[0], start: '2026-12-10', due: '2027-02-08' };
const token = 'SYNTHETIC-PREVIEW-NOT-A-LIVE-TOKEN';
const emails = [
  ...buildReviewEmailPreviews(brand),
  ...(['usage', 'reminder'] as const).map(kind => ({ slug: kind, email: renderLifecycleEmail(kind, pref, token, token, brand) })),
  ...(['retinol-rx', 'colostrum-powder'] as const).map(handle => {
    const p = structuredClone(pref); p.delivery.products = [{handle, quantity: 1, lineId:'synthetic'}];
    return { slug: handle === 'retinol-rx' ? 'usage-skincare' : 'usage-colostrum', email: renderLifecycleEmail('usage', p, token, token, brand) };
  }),
  { slug: 'review-skincare', email: renderReviewRequestEmail({orderName:'#1044', firstName:'Sam', products:[{productId:'hydra-c-ferulic-serum',title:'Hydra C + Ferulic Serum',variantTitle:'30 mL'}],reviewToken:token,unsubscribeToken:token},brand) },
];
const variants = [
  {name:'mobile-390-light',width:390,dark:false},
  {name:'phone402-light',width:402,dark:false},
  {name:'desktop1280-light',width:1280,dark:false},
  {name:'mobile-390-simulated-dark',width:390,dark:true},
  {name:'phone402-simulated-dark',width:402,dark:true},
  {name:'desktop1280-simulated-dark',width:1280,dark:true},
];
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const checks: unknown[] = [];
try {
  for (const {slug,email} of emails) {
    assert.ok(Buffer.byteLength(email.html) < 102400, `${slug} exceeds Gmail clipping threshold`);
    const draft = '<!-- LOCAL DRAFT: new JPEG assets have not been hosted. Not send ready. Synthetic fixture. -->\n'+email.html;
    const local = draft.replaceAll(`${brand.assetOrigin}${ASSET_PATH}`, '../assets/').replace('<title>', '<title>LOCAL PREVIEW ONLY | ');
    await writeFile(join(out,'html',`${slug}.draft.html`),draft);
    await writeFile(join(out,'html',`${slug}.preview.html`),local);
    await writeFile(join(out,'html',`${slug}.txt`),`Subject: ${email.subject}\nPreheader: ${email.preheader}\n${Object.entries(email.headers).map(([k,v])=>`${k}: ${v}`).join('\n')}\n\n${email.text}`);
    for (const v of variants) {
      const context = await browser.newContext({viewport:{width:v.width,height:844},colorScheme:v.dark?'dark':'light',deviceScaleFactor:1});
      const page = await context.newPage();
      await page.goto(pathToFileURL(join(out,'html',`${slug}.preview.html`)).href,{waitUntil:'load'});
      const metrics = await page.evaluate(async () => {
        await Promise.all([...document.images].map(i=>i.decode()));
        const stars = [...document.querySelectorAll<HTMLAnchorElement>('a[aria-label^="Rate "]')];
        return { width:innerWidth, scrollWidth:document.documentElement.scrollWidth, images:[...document.images].map(i=>({src:i.getAttribute('src'),decoded:i.complete&&i.naturalWidth>0,naturalWidth:i.naturalWidth,renderedWidth:i.width})), stars:stars.map(a=>({href:a.href,width:a.getBoundingClientRect().width,height:a.getBoundingClientRect().height})), actions:[...document.querySelectorAll<HTMLAnchorElement>('a.btn')].map(a=>({text:a.textContent,y:a.getBoundingClientRect().top,bottom:a.getBoundingClientRect().bottom})), text:document.body.innerText };
      });
      assert.equal(metrics.scrollWidth, v.width, `${slug}/${v.name}: overflow`);
      assert.ok(metrics.images.every(i=>i.decoded));
      assert.ok(metrics.stars.every(a=>a.width>=44&&a.height>=44));
      if(v.width!==1280) assert.ok(metrics.actions.some(a=>a.bottom<=844), `${slug}: first fold CTA missing`);
      await page.screenshot({path:join(out,'screenshots',`${slug}-${v.name}.png`),fullPage:true});
      if(v.width!==1280) await page.screenshot({path:join(out,'screenshots',`${slug}-${v.name}-first-fold-844.png`)});
      checks.push({slug,variant:v.name,htmlBytes:Buffer.byteLength(email.html),...metrics});
      await context.close();
    }
    // Actual browser requests are blocked only for this separately labeled fallback check.
    const context = await browser.newContext({viewport:{width:390,height:844}}), page = await context.newPage();
    await page.route('**/*',route=>route.request().resourceType()==='image'?route.abort():route.continue());
    await page.goto(pathToFileURL(join(out,'html',`${slug}.preview.html`)).href);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
    assert.ok(await page.locator('h1').isVisible());
    await page.screenshot({path:join(out,'screenshots',`${slug}-images-blocked-390.png`),fullPage:true});
    await context.close();
  }
  await writeFile(join(out,'qa','render-checks.json'),JSON.stringify({status:'PASS',renderer:'Chrome via Playwright; ordinary file requests load copied JPEG/PNG assets. Dark = CSS preference simulation, not Gmail or Outlook.',variants:checks},null,2));
  const links = emails.map(({slug})=>`<article><h2>${slug}</h2><a href="html/${slug}.preview.html"><img src="screenshots/${slug}-mobile-390-light-first-fold-844.png" alt="${slug} light first fold"></a><p><a href="html/${slug}.preview.html">Local HTML</a> · <a href="html/${slug}.draft.html">HTTPS draft</a> · <a href="html/${slug}.txt">Plain text</a></p><p><a href="screenshots/${slug}-mobile-390-light.png">Full mobile</a> · <a href="screenshots/${slug}-desktop1280-light.png">Desktop</a> · <a href="screenshots/${slug}-mobile-390-simulated-dark.png">Simulated dark</a></p></article>`).join('');
  await writeFile(join(out,'index.html'),`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>IQON email design previews</title><style>body{font:16px/1.5 Arial;background:#edf0ef;color:#242928;padding:32px;margin:0}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:28px}article{max-width:390px}img{width:100%;box-shadow:0 6px 20px #0001}a{color:inherit}h1{font-weight:500;font-size:36px}</style><h1>IQON lifecycle emails</h1><p>Local design preview. No sends, uploads, provider writes or deployments. Assets in HTTPS drafts are not yet hosted. All customer data and tokens are synthetic.</p><p>Dark previews simulate the CSS color preference in Chrome. They are not Gmail or Outlook tests.</p><main>${links}</main></html>`);
  console.log(JSON.stringify({emails:emails.length,normalScreenshots:emails.length*6,firstFolds:emails.length*4,imageBlocked:emails.length,out}));
} finally {await browser.close();}
