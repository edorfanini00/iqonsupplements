// Synthetic catalog only, using the existing S8939 in-memory fixture. Translate its IDs
// at the fetch boundary so the ordinary production build keeps its real identity file.
// No real Storefront request (including cart writes) can leave this process.
import fs from 'node:fs';
import {S8939_FIXTURE_IDENTITY} from './s8939-launch-hook.mjs';
const identity = JSON.parse(fs.readFileSync(new URL('../../lib/skincare-launch-identity.json', import.meta.url)));
const fixtureFetch = globalThis.fetch;
const pairs = identity.products.flatMap(p => {
  const fixture = S8939_FIXTURE_IDENTITY.products.find(f => f.handle === p.handle);
  return [[p.variantId, fixture.variantId], [p.productId, fixture.productId]];
});
const translate = (text, reverse = false) => pairs.reduce((s, [actual, fixture]) => s.replaceAll(reverse ? fixture : actual, reverse ? actual : fixture), text);
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname !== identity.store) return fixtureFetch(input, init);
  if (url.pathname !== '/api/2026-07/graphql.json') throw new Error('Only synthetic Storefront GraphQL is supported');
  const response = await fixtureFetch(`https://${S8939_FIXTURE_IDENTITY.store}${url.pathname}`, {...init, body: translate(init.body)});
  const text = translate(await response.text(), true);
  if (!response.ok) return new Response(text, {status: response.status});
  const data = JSON.parse(text);
  if (data.data?.products) {
    const nodes = data.data.products.nodes;
    nodes.find(p => p.handle === 'nmn').availableForSale = false;
    nodes.find(p => p.handle === 'nmn').variants.nodes[0].availableForSale = false;
    nodes.push({handle: 'daily-travel-kit', title: 'Daily Travel Kit With A Deliberately Long Generic Product Title', description: 'Synthetic generic product description.', productType: 'Kit', tags: ['iqon-supplements'], availableForSale: true, requiresSellingPlan: false,
      images: {nodes: [{url: '/images/supplements/00_pack_creatine.webp', altText: 'Synthetic generic fixture'}]},
      variants: {pageInfo: {hasNextPage: false}, nodes: [{id: 'gid://shopify/ProductVariant/999', title: 'Default Title', availableForSale: true, price: {amount: '25.00', currencyCode: 'USD'}}]}});
  }
  return Response.json(data);
};
