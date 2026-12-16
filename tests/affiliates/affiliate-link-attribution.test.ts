// Affiliate share links: an order placed with the auto-applied code carries that code like a typed one, and the
// existing attribution path credits the affiliate exactly once. Synthetic orders only; the database part is optional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOrder, type AdminOrder } from '../../lib/portal-commerce';
import { prisma } from '../../lib/db/prisma';
import { createAffiliate } from '../../lib/affiliates/store';
import { ingestShopifyOrder } from '../../lib/affiliates/shopify-ingest';
const enabled=Boolean(process.env.AFFILIATE_TEST_DATABASE_URL);
if(enabled){
  const url=new URL(process.env.AFFILIATE_TEST_DATABASE_URL!);
  if(!['127.0.0.1','localhost'].includes(url.hostname))throw new Error('Attribution integration tests require a disposable local database.');
  process.env.SUPPLEMENTS_DATABASE_URL=process.env.AFFILIATE_TEST_DATABASE_URL;
}
const money=(amount:string)=>({shopMoney:{amount,currencyCode:'USD'}});
/** A paid Shopify order as the Admin API reports it after hosted checkout: $90 merchandise, 10% code, $10 shipping, $8 tax. */
function adminOrder({legacyResourceId,email,discountCodes}:{legacyResourceId:string;email:string;discountCodes:string[]}):AdminOrder{
  const discount=discountCodes.length?'9.00':'0.00';
  const merchandise=discountCodes.length?'81.00':'90.00';
  return {id:`gid://shopify/Order/${legacyResourceId}`,legacyResourceId,name:`#${legacyResourceId.slice(-4)}`,createdAt:'2026-12-16T10:00:00Z',processedAt:'2026-12-16T10:00:05Z',updatedAt:'2026-12-16T10:00:05Z',cancelledAt:null,test:false,
    displayFinancialStatus:'PAID',displayFulfillmentStatus:'UNFULFILLED',currencyCode:'USD',email,
    currentTotalPriceSet:money(String(Number(merchandise)+18)),currentSubtotalPriceSet:money(merchandise),currentShippingPriceSet:money('10.00'),currentTotalTaxSet:money('8.00'),currentTotalDiscountsSet:money(discount),
    customer:{id:'gid://shopify/Customer/7001',firstName:'Pat',lastName:'Customer',email},billingAddress:{firstName:'Pat',lastName:'Customer',countryCodeV2:'US'},shippingAddress:{firstName:'Pat',lastName:'Customer',countryCodeV2:'US'},
    discountCodes,
    lineItems:{nodes:[{id:'gid://shopify/LineItem/1',name:'Creatine Monohydrate',quantity:2,currentQuantity:2,product:{id:'gid://shopify/Product/8543210987654'},originalUnitPriceSet:money('45.00'),discountedTotalSet:money(merchandise),originalTotalSet:money('90.00')}],pageInfo:{hasNextPage:false}},
    fulfillments:[]};
}
test('the Shopify order carries the auto-applied code exactly once, in the same field a typed code uses',()=>{
  const linked=normalizeOrder(adminOrder({legacyResourceId:'7000000000001',email:'buyer@example.test',discountCodes:['GRACIE10']}));
  assert.deepEqual(linked.coupon_lines,[{code:'GRACIE10'}]);
  assert.equal(linked.status,'processing');assert.equal(linked.total,'99');assert.equal(linked.discount_total,'9.00');
  const plain=normalizeOrder(adminOrder({legacyResourceId:'7000000000002',email:'buyer@example.test',discountCodes:[]}));
  assert.deepEqual(plain.coupon_lines,[]);
});
test('real database: the linked code credits its affiliate once; webhook replays and code-free orders add nothing',{skip:!enabled},async()=>{
  const prefix=`LINK${Date.now()}`;
  // ledger.test.ts seeds the same row in a parallel process; a lost upsert race is fine as long as the row exists.
  await prisma.appPortalConfig.upsert({where:{id:'supplements-program'},create:{id:'supplements-program',json:JSON.stringify({startedAt:'2026-09-01T00:00:00Z'})},update:{}})
    .catch(async()=>{if(!await prisma.appPortalConfig.findUnique({where:{id:'supplements-program'}}))throw new Error('supplements-program config missing');});
  const affiliate=await createAffiliate({firstName:'Gracie',lastName:'Fixture',email:`${prefix.toLowerCase()}@example.test`,phone:'',promoCode:`${prefix}10`,role:'affiliate',status:'active',commissionRate:20,couponRate:10,notifyOnOrder:false});
  const id=String(7100000000000+(Date.now()%1000000));
  // Shopify reports the code as the merchant spelled it; the ledger matches case-insensitively either way.
  const order=normalizeOrder(adminOrder({legacyResourceId:id,email:`${prefix.toLowerCase()}-buyer@example.test`,discountCodes:[`${prefix}10`.toLowerCase()]}));
  const first=await ingestShopifyOrder(order,{webhookDeliveryId:`${prefix}-delivery-1`});
  assert.equal(first.ingested,true);assert.equal(first.matchType,'code');assert.equal(first.affiliateId,affiliate.id);
  const replay=await ingestShopifyOrder(order,{webhookDeliveryId:`${prefix}-delivery-2`});
  assert.equal(replay.ingested,false);assert.equal(replay.reason,'Existing earnings reconciled.');
  const rows=await prisma.affiliateOrder.findMany({where:{shopifyOrderId:order.id}});
  assert.equal(rows.length,1,'exactly one earning for the order');
  assert.equal(rows[0].affiliateId,affiliate.id);assert.equal(rows[0].matchType,'code');assert.equal(rows[0].couponCode,`${prefix}10`.toLowerCase());
  assert.equal(rows[0].commission,16.2,'20% of $81 (total 99 less shipping 10 and tax 8)');
  const plain=normalizeOrder(adminOrder({legacyResourceId:String(Number(id)+1),email:`${prefix.toLowerCase()}-other@example.test`,discountCodes:[]}));
  const nothing=await ingestShopifyOrder(plain);
  assert.equal(nothing.ingested,false);
  assert.equal(await prisma.affiliateOrder.count({where:{shopifyOrderId:plain.id}}),0);
});
