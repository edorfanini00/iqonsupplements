// Real Next + Chromium, synthetic stores only. Test owns its temporary public Link fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {chromium} from 'playwright-core';
const root=fileURLToPath(new URL('../..',import.meta.url));
const output=process.env.E2E_SCREENSHOTS||'/tmp/iqon-review-private-boundary';fs.mkdirSync(output,{recursive:true});
const port=Number(process.env.E2E_PORT||3998),origin=`http://localhost:${port}`;
const secret='synthetic-browser-only-review-signing-key';
const token=(purpose='review',age=0,oid='99988001')=>{const iat=Math.floor(Date.now()/1000)-age*86400;const payload=Buffer.from(JSON.stringify({v:1,p:purpose,oid,...(purpose==='review'?{prd:['nmn','creatine-monohydrate']} : {}),iat,exp:iat+(purpose==='review'?120:730)*86400})).toString('base64url');return payload+'.'+createHmac('sha256',secret).update(payload).digest('base64url');};
const good=token(),unsub=token('unsub');
const fixtureDir=path.join(root,'app/review-boundary-fixture');
const eventFile=path.join(output,'fixture-events.jsonl');
const fixtureSource=`import Link from 'next/link'; export default function Fixture(){return <main><h1>Synthetic public navigation fixture</h1><script src="https://www.googletagmanager.com/gtag/js?id=AW-18501766604"/><script dangerouslySetInnerHTML={{__html:'window.__publicRuntimeSentinel=true'}}/><Link id="private-next-link" prefetch={false} href="/review/${good}">Open private review</Link><a id="private-native-link" href="/review/${good}">Open private review document</a></main>}`;
let server,browser;let fixtureOwned=false;const network=[],errors=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function clean(){if(browser)await browser.close();if(server){server.kill('SIGTERM');await Promise.race([new Promise(r=>server.once('exit',r)),sleep(5000)]);if(server.exitCode===null)server.kill('SIGKILL');}if(fixtureOwned&&fs.readFileSync(path.join(fixtureDir,'page.tsx'),'utf8')===fixtureSource)fs.rmSync(fixtureDir,{recursive:true});fs.writeFileSync(path.join(output,'network.json'),JSON.stringify(network,null,2));}
test('standalone private document boundary in real Next and Chromium', {timeout:240000}, async()=>{
 try {
  assert.equal(fs.existsSync(fixtureDir),false,'fixture path must be exclusively owned');
  try {await fetch(origin);throw new Error('port occupied');}catch(e){if(e.message==='port occupied')throw e;}
  fs.mkdirSync(fixtureDir);fs.writeFileSync(path.join(fixtureDir,'page.tsx'),fixtureSource);fixtureOwned=true;fs.writeFileSync(eventFile,'');
  const log=fs.openSync(path.join(output,'next-server.log'),'w');
  const env={PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',REVIEW_TOKEN_SECRET:secret,SUPPLEMENTS_DATABASE_URL:'postgresql://synthetic:synthetic@127.0.0.1:1/synthetic',REVIEW_REQUESTS_ENABLED:'false',SUPPLEMENTS_LIFECYCLE_ENABLED:'false',LIFECYCLE_USAGE_ENABLED:'false',LIFECYCLE_REMINDERS_ENABLED:'false',FAKE_SHOPIFY:'live',FAKE_CATALOG:'purchase-clarity',SHOPIFY_STORE_DOMAIN:'nr9zd0-t5.myshopify.com',SHOPIFY_STOREFRONT_PRIVATE_TOKEN:'synthetic-only',REVIEW_FIXTURE_EVENTS:eventFile,NODE_OPTIONS:`--import ${pathToFileURL(path.join(root,'tests/e2e/review-private-fixture-hook.mjs'))}`};
  server=spawn(process.execPath,[path.join(root,'node_modules/next/dist/bin/next'),'dev','--webpack','-H','127.0.0.1','-p',String(port)],{cwd:root,env,stdio:['ignore',log,log]});
  for(let i=0;;i++){try{if((await fetch(origin+'/review')).status===200)break;}catch{}if(server.exitCode!==null||i===100)throw new Error('Local Next startup failed; inspect preserved server log');await sleep(500);}
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const scripts=new Map([['https://cdn.shopify.com/storefront/standard-actions.js','standard-actions'],['https://cdn.shopify.com/storefront/standard-events.js','standard-events'],['https://cdn.shopify.com/shopifycloud/privacy-banner/storefront-banner.js','native-banner'],['https://cdn.shopify.com/shopifycloud/consent-tracking-api/v0.2/consent-tracking-api.js','native-consent'],['https://www.googletagmanager.com/gtag/js','google-tag']].map(([url,name])=>[url,gunzipSync(fs.readFileSync(path.join(root,'tests/fixtures/google-attribution',name+'.js.gz'))).toString()]));
  const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
  await context.route('**/*',async route=>{const r=route.request(),url=new URL(r.url());network.push({url:r.url(),method:r.method(),type:r.resourceType()});if(url.origin===origin)return route.continue();const script=scripts.get(url.origin+url.pathname);if(script)return route.fulfill({contentType:'text/javascript',body:(url.hostname==='www.googletagmanager.com'?'window.__marketingFixtureRan=true;\n':'window.__consentFixtureRan=true;\n')+script,headers:{'Access-Control-Allow-Origin':'*'}});return route.abort();});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  for(const endpoint of ['submit','unsubscribe'])for(const method of ['GET','HEAD','OPTIONS','PUT','PATCH','DELETE']){
    const r=await fetch(`${origin}/api/reviews/${endpoint}?token=SYNTHETIC_METHOD`,{method});assert.equal(r.status,405);assert.equal(r.headers.get('cache-control'),'private, no-store, max-age=0');assert.equal(r.headers.get('referrer-policy'),'no-referrer');
  }
  async function privateLoad(url,expected){const start=network.length;await page.goto(url);await page.waitForURL(origin+'/review');await page.getByRole('heading',{name:expected,exact:true}).first().waitFor();assert.equal(await page.evaluate(()=>!!window.__publicRuntimeSentinel||!!window.__marketingFixtureRan),false);assert.equal(await page.locator('script').count(),1);assert.equal(await page.locator('script').getAttribute('src'),'/review/private-form.js');const resources=network.slice(start);assert.equal(resources.some(r=>new URL(r.url).origin!==origin),false);assert.equal(resources.some(r=>r.method==='POST'),false);return resources;}
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:900});
    await privateLoad(`${origin}/review/${good}?product=nmn&rating=4`,'Share your experience.');
    assert.equal(await page.locator('input[name=displayName]').first().inputValue(),'Synthetic S.');
    assert.equal(await page.locator('input[name=rating][value="4"]').first().isChecked(),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.equal(await page.locator('img').evaluateAll(imgs=>imgs.every(i=>i.complete&&i.naturalWidth>0)),true);
    await page.screenshot({path:path.join(output,`review-${width}.png`),fullPage:true});
    await privateLoad(`${origin}/review/${token('review',121)}`,'This review link has expired.');
    await privateLoad(`${origin}/review/SYNTHETIC_INVALID`,'This review link is not active.');
    await page.screenshot({path:path.join(output,`invalid-${width}.png`),fullPage:true});
    await privateLoad(`${origin}/review/unsubscribe/${unsub}`,'Stop review emails?');
    await page.screenshot({path:path.join(output,`unsubscribe-${width}.png`),fullPage:true});
    await privateLoad(`${origin}/review/unsubscribe/${token('unsub',731)}`,'This unsubscribe link is not valid.');
    await privateLoad(`${origin}/review/unsubscribe/SYNTHETIC_INVALID`,'This unsubscribe link is not valid.');
  }
  assert.equal(fs.readFileSync(eventFile,'utf8'),'','all GETs must be nonmutating');
  await privateLoad(`${origin}/review/${token('review',0,'99988999')}`,'Reviews are temporarily unavailable.');
  // Real public layout executes the captured Shopify SDKs, then both Link fallback and native anchor must reset the document.
  for(const id of ['private-next-link','private-native-link']){
    await page.goto(origin+'/review-boundary-fixture');await page.waitForFunction(()=>window.__publicRuntimeSentinel&&window.__marketingFixtureRan&&window.__consentFixtureRan);
    await page.screenshot({path:path.join(output,`public-${id}.png`),fullPage:true});
    const before=network.length;await page.locator('#'+id).click();await page.waitForURL(origin+'/review');await page.getByRole('heading',{name:'Share your experience.',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>!!window.__publicRuntimeSentinel||!!window.__marketingFixtureRan),false);
    assert.ok(network.slice(before).some(r=>r.type==='document'&&r.url.includes('/review/')),'must perform full document navigation');
    const navigated=network.slice(before);const documentIndex=navigated.findIndex(r=>r.type==='document'&&r.url.includes('/review/'));assert.equal(navigated.slice(documentIndex).some(r=>new URL(r.url).origin!==origin),false,'no external requests in the new private document');
    await page.reload();await page.getByRole('heading',{name:'Open the link from your IQON email.',exact:true}).waitFor();
    await page.goBack();await page.waitForFunction(()=>window.__publicRuntimeSentinel===true);await page.goForward();await page.getByRole('heading',{name:'Open the link from your IQON email.',exact:true}).waitFor();
  }
  await privateLoad(`${origin}/review/${good}`,'Share your experience.');
  const form=page.locator('.review-form').first();await form.getByRole('radio',{name:'1 star',exact:true}).focus();await page.keyboard.press('ArrowRight');assert.equal(await form.getByRole('radio',{name:'2 stars',exact:true}).isChecked(),true);
  await page.keyboard.press('Tab');assert.equal(await form.locator('input[name=title]').evaluate(el=>el===document.activeElement),true);
  await form.locator('textarea').fill('Synthetic honest critical review.');
  // A failed response must retain edits and focus the safe error; then recover through the real origin validator/store.
  await page.route('**/api/reviews/submit',r=>r.fulfill({status:503,contentType:'application/json',body:'{"ok":false}'}),{times:1});
  await form.getByRole('button',{name:'Submit review'}).click();await form.getByRole('alert').waitFor();assert.equal(await form.getByRole('alert').evaluate(el=>el===document.activeElement),true);
  await page.screenshot({path:path.join(output,'keyboard-error.png'),fullPage:true});
  await form.getByRole('button',{name:'Submit review'}).click();await page.locator('.saved-review').first().getByRole('heading',{level:2}).waitFor();assert.match(await page.locator('.saved-status').first().textContent(),/published/);
  await page.locator('.edit-review').first().click();assert.equal(await form.locator('textarea').inputValue(),'Synthetic honest critical review.');
  for(const [oid,editable] of [['99988002',true],['99988003',true],['99988004',false]]){await page.goto(`${origin}/review/${token('review',0,oid)}`);await page.waitForURL(origin+'/review');assert.equal(await page.locator('.saved-review').first().isVisible(),true);assert.equal(await page.locator('.saved-review').first().locator('.edit-review').count(),editable?1:0);}
  // Native no-JS unsubscribe confirmation POST and mailbox POSTs stay functional.
  const nojs=await browser.newContext({javaScriptEnabled:false});const nojsPage=await nojs.newPage();await nojsPage.goto(`${origin}/review/unsubscribe/${unsub}`);await nojsPage.getByRole('button',{name:'Confirm unsubscribe'}).click();assert.match(await nojsPage.textContent('body'),/"unsubscribed":true/);await nojs.close();
  for(const body of [new URLSearchParams({'List-Unsubscribe':'One-Click'}),(()=>{const f=new FormData();f.set('List-Unsubscribe','One-Click');return f;})()]){const response=await fetch(`${origin}/api/reviews/unsubscribe?token=${unsub}`,{method:'POST',body});assert.equal(response.status,200);}
  fs.writeFileSync(path.join(output,'browser-result.json'),JSON.stringify({passed:true,viewports:[390,1280],publicScriptsExecuted:true,nextLinkFullNavigation:true,nativeFullNavigation:true,keyboardErrorRecovery:true,nativeNoJsPost:true,mailboxPosts:true,pageErrors:errors},null,2));
  await context.close();
 } finally {await clean();}
});
