// The existing synthetic catalog with canonical published pack URLs, for ordinary
// browser rendering. No image interception or replacement at screenshot time.
import fs from 'node:fs';
import './mobile-product-purpose-hook.mjs';
const source = fs.readFileSync(new URL('../../lib/catalog.ts', import.meta.url), 'utf8');
const packs = new Map([...source.matchAll(/supplement\("([^"]+)"[\s\S]*?\n\s+"([^"]+)", "[^"]+", \d+\)/g)].map(match => [match[1], `/images/supplements/${match[2]}.webp`]));
if (packs.size !== 11) throw new Error('Expected the eleven canonical supplement pack paths');
const fixtureFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const response = await fixtureFetch(input, init);
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!url.pathname.endsWith('/graphql.json') || !response.ok) return response;
  const payload = await response.json();
  for (const product of payload.data?.products?.nodes || []) {
    if (packs.has(product.handle)) product.images.nodes = [{url: `https://www.iqondaily.com${packs.get(product.handle)}`, altText: `${product.title} packaging`}];
  }
  return Response.json(payload);
};
