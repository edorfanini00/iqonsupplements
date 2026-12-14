/** Bounded, offline template checks. No email sender or provider calls. */
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string) => { window: { document: Document } } };
import { renderReviewRequestEmail, renderReviewReminderEmail } from '../lib/reviews/emails';
import { renderLifecycleEmail } from '../lib/lifecycle/emails';
import { usageProduct } from '../lib/lifecycle/products';
import { products } from '../lib/catalog';
import { preferenceFixture, DELIVERY } from '../tests/lifecycle/fixtures';
import { reviewBrandConfig } from '../lib/reviews/config';
const baselineDir = process.argv[2];
assert.ok(baselineDir, 'Supply an owned scratch directory for frozen baseline modules');
await mkdir(baselineDir, { recursive: true });
const baseline = 'c2605be6e85827f824ae5c65d55552d0982e9313';
for(const [source, target] of [['lib/reviews/emails.ts','baseline-reviews.ts'],['lib/lifecycle/emails.ts','baseline-lifecycle.ts']]) {
  const original = execFileSync('git',['show',`${baseline}:${source}`],{encoding:'utf8'});
  const relocated = original.replace(/from "(\.[^"]+)"/g,(_whole,relative:string)=>`from "${resolve(dirname(source),relative)}"`);
  await writeFile(resolve(baselineDir,target),relocated);
}
const baselineReview = await import(pathToFileURL(resolve(baselineDir,'baseline-reviews.ts')).href);
const baselineLifecycle = await import(pathToFileURL(resolve(baselineDir,'baseline-lifecycle.ts')).href);
const brand = reviewBrandConfig({});
const doc = (html:string) => new JSDOM(html).window.document;
const links = (html:string) => [...new Set([...doc(html).querySelectorAll<HTMLAnchorElement>('a[href]')].map(a=>a.href))].sort();
const visible = (html:string) => doc(html).body.textContent!.replace(/\s+/g,' ');
const {pref} = await preferenceFixture();
pref.selection = {product:DELIVERY.products[0],start:'2026-12-10',due:'2027-02-08'};
const checks:string[]=[];
for (const product of products) {
  const input={orderName:'#synthetic',firstName:'Sam',products:[{productId:product.id,title:product.name,variantTitle:product.size}],reviewToken:'bearer/+?&test',unsubscribeToken:'unsub/+?&test'};
  for(const fn of [renderReviewRequestEmail,renderReviewReminderEmail]) {
    const old=baselineReview[fn.name](input,brand), now=fn(input,brand);
    assert.deepEqual(now.headers,old.headers); assert.equal(now.subject,old.subject);
    assert.equal(now.reviewPageUrl,old.reviewPageUrl);assert.equal(now.unsubscribePageUrl,old.unsubscribePageUrl);assert.equal(now.unsubscribeApiUrl,old.unsubscribeApiUrl);
    assert.deepEqual(links(now.html),links(old.html));
    const ratingLinks = links(now.html).filter(a=>a.includes('&rating='));
    assert.equal(ratingLinks.length,5);
    for(const a of ratingLinks) assert.ok(now.text.includes(a));
    assert.ok(Buffer.byteLength(now.html)<102400);
  }
  const p=structuredClone(pref);p.delivery.products=[{handle:product.id,quantity:1,lineId:'fixture'}];
  const fact=usageProduct(product.id);
  if(fact) {
    const now=renderLifecycleEmail('usage',p,'bearer/+?&test','unsub/+?&test',brand),old=baselineLifecycle.renderLifecycleEmail('usage',p,'bearer/+?&test','unsub/+?&test',brand);
    assert.deepEqual(links(now.html),links(old.html));assert.deepEqual(now.headers,old.headers);
    for(const content of [fact.directions,...new Set(fact.warnings)]){assert.ok(visible(now.html).includes(content),`${product.id}: missing HTML caution`);assert.ok(now.text.includes(content),`${product.id}: missing plain text caution`);}
    checks.push(`${product.id}: all directions and cautions exact in HTML and text`);
  }
}
for (const kind of ['usage','reminder'] as const) {
 const old=baselineLifecycle.renderLifecycleEmail(kind,pref,'bearer/+?&test','unsub/+?&test',brand),now=renderLifecycleEmail(kind,pref,'bearer/+?&test','unsub/+?&test',brand);
 assert.deepEqual(links(now.html),links(old.html));assert.deepEqual(now.headers,old.headers);assert.equal(now.subject,old.subject);
 // Every previous substantive paragraph survives, apart from the redesigned headline.
 for(const block of old.text.split('\n\n').slice(1)) assert.ok(now.text.includes(block),`${kind}: old plain text paragraph lost`);
}
checks.push(`${products.length} catalog products: request/reminder href sets, subjects, rating paths, unsubscribe bearer URLs and RFC8058 headers match baseline`);
checks.push('Usage/reminder href sets, original factual plain text paragraphs, subjects and headers match baseline');
const result={status:'PASS',baseline:'c2605be6e85827f824ae5c65d55552d0982e9313',checks};
await writeFile(resolve(process.argv[3]??baselineDir,'contract-checks.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
