// @vitest-environment jsdom
// Real route, qualification, informational record, shell and PDP; commerce is synthetic only.
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {StoreShell} from '../../app/store-shell';
import {comingSoonSkincareProduct,launchedSkincareProduct} from '../../lib/new-skincare';
import {COMMITTED_LAUNCH_IDENTITY,launchBindings,qualifySkincare} from '../../lib/skincare-launch';
import {isOrderable} from '../../lib/commerce-policy';
import type {StoreCatalog} from '../../lib/catalog';

const fixture=vi.hoisted(()=>({catalog:null as unknown as StoreCatalog}));
vi.mock('next/navigation',()=>({usePathname:()=>'/products/retinol-rx',useRouter:()=>({push:vi.fn()}),useSearchParams:()=>new URLSearchParams(),notFound:()=>{throw new Error('Unexpected missing fixture');}}));
vi.mock('../../lib/shopify.server',()=>({getStoreCatalog:async()=>fixture.catalog}));
vi.mock('../../lib/reviews/public',()=>({getPublishedReviews:async()=>[]}));
vi.mock('../../app/meta-pixel',()=>({StorefrontMetaPixel:()=>null}));
vi.mock('../../app/google-attribution',()=>({GoogleAttribution:()=>null}));
const {default:ProductRoute}=await import('../../app/products/[slug]/page');
afterEach(()=>{cleanup();vi.unstubAllGlobals();});

function catalog(state:'zero-stock'|'missing-variant'|'in-stock'):StoreCatalog {
 const bindings=launchBindings(COMMITTED_LAUNCH_IDENTITY.store);
 const nodes=bindings.map(b=>state==='missing-variant'&&b.handle==='retinol-rx'?null:{
  id:b.variantId,title:'Default Title',availableForSale:true,currentlyNotInStock:false,
  quantityAvailable:state==='zero-stock'&&b.handle==='retinol-rx'?0:28,
  price:{amount:(b.priceCents/100).toFixed(2),currencyCode:'USD'},
  product:{id:b.productId,handle:b.handle,tags:['iqon-skincare'],availableForSale:true,requiresSellingPlan:false},
 });
 const qualification=qualifySkincare(bindings,nodes);
 expect(qualification.status).toBe('ok');
 expect(qualification.qualified.size).toBe(state==='in-stock'?8:7);
 const products=[...qualification.qualified.values()].map(q=>launchedSkincareProduct(q)!);
 expect(products.every(p=>isOrderable(p,'live'))).toBe(true);
 return {mode:'live',currency:'USD',products};
}

async function setup(state:'zero-stock'|'missing-variant'|'in-stock') {
 fixture.catalog=catalog(state);
 const writes:Record<string,unknown>[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{
  expect(String(url)).toBe('/api/cart');
  if(init?.body)writes.push(JSON.parse(init.body));
  return Response.json({items:[],discountCodes:[],currency:'USD',subtotal:0});
 }));
 const page=await ProductRoute({params:Promise.resolve({slug:'retinol-rx'})});
 const {container}=render(React.createElement(StoreShell,{catalog:fixture.catalog},page));
 return {container,writes};
}

for(const state of ['zero-stock','missing-variant'] as const) {
 it(`${state}: real informational route keeps all unconfirmed companions out with seven other qualified products`,async()=>{
  const {container,writes}=await setup(state);
  const informational=comingSoonSkincareProduct(fixture.catalog,'retinol-rx')!;
  expect(informational.pricePending).toBe(true);
  expect(informational.variants).toEqual([]);
  expect(isOrderable(informational,'live')).toBe(false);
  expect(container.querySelectorAll('.related-products .product-card')).toHaveLength(0);
  expect(container.querySelector('main.retinol-path')).not.toBeNull();
  expect(container.querySelector('#compare,.sticky-purchase,.add-to-bag-row,.product-purchase-choices')).toBeNull();
  const button=screen.getByRole('button',{name:'Not available to order',exact:true});
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button);
  expect(writes.filter(w=>w.action==='add')).toEqual([]);
  expect(container.querySelector('.product-title-row')?.textContent).toContain('Unavailable right now');
  expect(container.querySelector('.product-title-row')?.textContent).not.toContain('$0');
 });

 it(`${state}: real informational route shows expanded introduction, start guidance and every caution`,async()=>{
  const {container}=await setup(state);
  const intro=container.querySelector('[data-retinol-intro]');
  expect(intro?.textContent).toContain('Not for use if pregnant or breastfeeding');
  const guide=container.querySelector('.retinol-guide');
  expect(guide?.textContent).toContain('Recommended for PM use only');
  expect(guide?.textContent).toContain('3 to 4 times per week');
  expect(guide?.textContent).toContain('SPF 30 or higher');
  for(const text of ['Do not use if pregnant or breastfeeding','Copper Peptide Restore Cream also contains retinol','Exfoliating Pads contain AHA and BHA acids','Enzyme Gel Cleanser contains salicylic acid','retinyl palmitate','persistent irritation','not a prescription product'])
   expect(container.querySelector('[data-retinol-cautions]')?.textContent).toContain(text);
  expect(guide?.closest('details,[hidden],[data-slot="accordion-content"]')).toBeNull();
  if(process.env.RETINOL_FIXTURE_DIR) {
   fs.mkdirSync(process.env.RETINOL_FIXTURE_DIR,{recursive:true});
   fs.writeFileSync(path.join(process.env.RETINOL_FIXTURE_DIR,`${state}.html`),container.innerHTML);
  }
 });
}

it('qualified Retinol keeps Buy 2 default, Buy 1 choice, exact add quantity and the same safety content',async()=>{
 const {container,writes}=await setup('in-stock');
 expect(comingSoonSkincareProduct(fixture.catalog,'retinol-rx')).toBeUndefined();
 const buyTwo=screen.getByRole('radio',{name:/^Buy 2/});
 expect(buyTwo.getAttribute('aria-checked')).toBe('true');
 const button=container.querySelector('.add-to-bag-row button.button') as HTMLButtonElement;
 await waitFor(()=>expect(button.disabled).toBe(false));
 expect(button.textContent).toContain('$178.20');
 expect(container.querySelector('.add-to-bag-row .quantity span')?.textContent).toBe('2');
 fireEvent.click(screen.getByRole('radio',{name:/^Buy 1/}));
 expect(button.textContent).toBe('Add to bag $99');
 expect(container.querySelector('.add-to-bag-row .quantity span')?.textContent).toBe('1');
 fireEvent.click(buyTwo);
 fireEvent.click(button);
 await waitFor(()=>expect(writes.filter(w=>w.action==='add')).toHaveLength(1));
 expect(writes.find(w=>w.action==='add')).toMatchObject({id:'retinol-rx',quantity:2,variantId:fixture.catalog.products.find(p=>p.id==='retinol-rx')!.variants![0].id});
 expect(container.querySelectorAll('.related-products .product-card')).toHaveLength(0);
 expect(container.querySelector('[data-retinol-intro]')).not.toBeNull();
 expect(container.querySelector('[data-retinol-cautions]')).not.toBeNull();
});
