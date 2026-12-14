// @vitest-environment jsdom
import React from 'react';
import {beforeEach, afterEach, it, expect, vi} from 'vitest';
import {render, cleanup} from '@testing-library/react';
import {products, type Product, type StoreCatalog} from '../../lib/catalog';
import {buyerPaths, collectionBuyerPaths, buyerPathHref} from '../../lib/buyer-paths';
import {CollectionGuide, CollectionGuideNavigation} from '../../app/collection-guide';
import {ProductGuides} from '../../app/buyer-paths';

const state = vi.hoisted(() => ({products: [] as Product[], mode: 'live' as StoreCatalog['mode']}));
vi.mock('../../app/store-shell', () => ({useStore: () => state}));
const live = products.map(p => ({...p, launchQualified: true, pricePending: false, available: true,
  variants: [{id: `gid://shopify/ProductVariant/${p.id}`, title: 'Default Title', price: 55, currency: 'USD', available: true}]}));
beforeEach(() => {state.products = live; state.mode = 'live';});
afterEach(cleanup);

it('covers the complete current catalog once with exact existing destinations', () => {
  const ids = buyerPaths.flatMap(p => p.products.map(item => item.id));
  expect(new Set(ids).size).toBe(19);
  expect(ids.toSorted()).toEqual(products.map(p => p.id).toSorted());
  for (const p of products) expect(buyerPathHref(p)).toMatch(new RegExp(`^/collections/${p.category}#buyer-path-`));
  expect(buyerPathHref({...live[0], id: 'unknown'})).toBeUndefined();
});

it('groups collagen and digestive products as alternatives without unrelated additions', () => {
  const paths = collectionBuyerPaths('supplements', live, 'live');
  expect(paths.find(p => p.id === 'collagen')!.products.map(p => p.id)).toEqual(['hydrolyzed-collagen-peptides', 'collagen-peptides-chocolate']);
  expect(paths.find(p => p.id === 'digestive')!.products.map(p => p.id)).toEqual(['gut-health', 'colostrum-powder']);
  const {container} = render(React.createElement(CollectionGuide, {department: 'supplements'}));
  expect(container.querySelectorAll('.buyer-path-choice')).toHaveLength(2);
  expect(container.textContent).toContain('Contains milk');
  expect(container.querySelector('#buyer-path-training')!.textContent).toContain('No default supplement stack');
  expect(container.querySelector('#buyer-path-specialist .buyer-path-products')!.children).toHaveLength(6);
  expect(container.querySelectorAll('button,input,[role="button"]')).toHaveLength(0);
});

it('states skincare roles and active conflicts without a generic routine or companion recommendation', () => {
  const {container} = render(React.createElement(CollectionGuide, {department: 'skincare'}));
  expect(container.querySelectorAll('.buyer-path-product')).toHaveLength(8);
  const text = container.textContent!;
  for (const phrase of ['not a generic routine', 'also contains retinol', 'AHA and BHA', 'salicylic acid', 'retinyl palmitate', 'No companion product is recommended', 'color additives and methylisothiazolinone', 'Optional dedicated eye care']) expect(text).toContain(phrase);
  expect(container.querySelectorAll('button,input,[role="button"]')).toHaveLength(0);
  expect(text).not.toMatch(/[-‒–—―]|before orders open|clinically proven|anti aging|weight loss|complete your routine/i);
});

for (const mode of ['live','preview','unavailable'] as const) it(`keeps information reachable in ${mode} without purchase controls`, () => {
  state.mode = mode;
  const {container} = render(React.createElement(CollectionGuide, {department: 'supplements'}));
  expect(container.querySelectorAll('.buyer-path-product')).toHaveLength(11);
  expect(container.textContent).toContain(mode === 'live' ? 'Available to order' : mode === 'preview' ? 'Preview only' : 'Unavailable to order');
  if (mode !== 'live') expect(container.textContent).not.toContain('Available to order');
  expect(container.querySelectorAll('button,input,[role="button"]')).toHaveLength(0);
  expect(container.textContent).not.toMatch(/[-‒–—―]|before orders open/);
});

it('uses actual per product eligibility for held, sold out, unpriced and missing variant products', () => {
  state.products = live.map((p,i) => i === 0 ? {...p, available: false} : i === 1 ? {...p, variants: []} : i === 2 ? {...p, pricePending: true} : p.category === 'skincare' ? {...p, launchQualified: false} : p);
  for (const department of ['supplements','skincare'] as const) {
    const paths = collectionBuyerPaths(department, state.products, 'live');
    for (const item of paths.flatMap(p => p.products)) {
      const unavailable = item.product.category === 'skincare' || state.products.indexOf(item.product) < 3;
      expect(item.status).toBe(unavailable ? 'Unavailable to order' : 'Available to order');
    }
  }
});

it('never falls back to a different product or links to an empty guide', () => {
  state.products = live.filter(p => p.id === 'gut-health');
  expect(collectionBuyerPaths('supplements', state.products, 'live').map(p => p.id)).toEqual(['digestive']);
  const {container} = render(React.createElement(CollectionGuideNavigation, {category: 'all'}));
  expect(container.querySelectorAll('a')).toHaveLength(1);
  expect(container.querySelector('a')!.getAttribute('href')).toBe('#buyer-paths-supplements');
  cleanup(); state.products = [];
  const empty = render(React.createElement(React.Fragment, null, React.createElement(CollectionGuide, {department: 'supplements'}), React.createElement(CollectionGuideNavigation, {category: 'all'})));
  expect(empty.container.innerHTML).toBe('');
});

it('offers existing education links and reciprocal product path navigation', () => {
  const {container} = render(React.createElement(CollectionGuide, {department: 'supplements'}));
  expect([...container.querySelectorAll('a[href^="/journal/"]')].map(a => a.getAttribute('href'))).toEqual(['/journal/finding-your-supplement-format','/journal/reading-a-supplement-label']);
  cleanup();
  const p = live.find(p => p.id === 'hydrolyzed-collagen-peptides')!;
  const rendered = render(React.createElement(ProductGuides, {product: p}));
  expect(rendered.container.querySelector('a[href="/collections/supplements#buyer-path-collagen"]')).toBeTruthy();
});
