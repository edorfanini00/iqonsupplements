import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root,
  resolve: { alias: { "@": root } }, server: { middlewareMode: true } });
after(() => vite.close());
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const escaped = text => renderToStaticMarkup(React.createElement("span", null, text)).slice(6, -7);

test("every catalog product renders useful education with working section links", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { productContent } = await vite.ssrLoadModule("/lib/product-content.ts");
  const { ProductStory } = await vite.ssrLoadModule("/app/product-story.tsx");
  assert.equal(products.filter(p=>p.category==="supplements").length, 11);
  assert.equal(products.filter(p=>p.category==="skincare").length, 8);
  for (const product of products) {
    const copy = productContent[product.id];
    assert.ok(copy.benefits.length >= 3, product.id);
    assert.ok(copy.ingredients.length > 0, product.id);
    assert.ok(copy.routine.steps.length >= 2, product.id);
    const html = render(ProductStory, { product, products });
    for (const link of html.matchAll(/href="#([^"]+)"/g)) {
      if (!["reviews", "overview"].includes(link[1])) assert.ok(html.includes(`id="${link[1]}"`), `${product.id}: ${link[1]}`);
    }
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${product.id}: duplicate anchors`);
    assert.ok(html.includes(escaped(copy.title)), product.id);
    assert.doesNotMatch(html, /clinically proven IQON|guaranteed results|lorem ipsum/i);
    for (const benefit of copy.benefits) assert.ok(html.includes(escaped(benefit.body)), product.id);
  }
});

test("full supplement information preserves ingredients, allergens and label directions", async () => {
  const { supplementDetails } = await vite.ssrLoadModule("/lib/supplement-details.ts");
  const { SupplementFormula, SupplementDirections } = await vite.ssrLoadModule("/app/supplement-information.tsx");
  for (const [id, details] of Object.entries(supplementDetails)) {
    const formula = render(SupplementFormula, { details });
    assert.ok(formula.includes(escaped(details.ingredients)), `${id}: full ingredients`);
    for (const allergen of details.allergens || []) assert.ok(formula.includes(escaped(allergen)), id);
    const directions = render(SupplementDirections, { details });
    for (const text of [...details.directions, ...details.cautions, details.storage]) {
      assert.ok(directions.includes(escaped(text)), `${id}: directions and care`);
    }
  }
});

test("comparisons preserve supplement prices while skincare stays unpriced and current-only", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { comparisonFor, ProductStory } = await vite.ssrLoadModule("/app/product-story.tsx");
  const live = products.map(product => ({ ...product, price: 91.25, currency: "EUR" }));
  for (const product of live) {
    const comparison = comparisonFor(product, live);
    assert.equal(comparison[0].id, product.id);
    assert.equal(new Set(comparison.map(item => item.id)).size, comparison.length);
    const html=render(ProductStory, { product, products: live });
    if(product.id==='retinol-rx'){
      assert.deepEqual(comparison,[product], 'Retinol Rx has no confirmed companion');
      assert.doesNotMatch(html,/id="compare"|href="#compare"/);
    }else if(product.category==='skincare'){
      assert.ok(comparison.every(item=>item.pricePending&&item.price===0&&!item.available));
      assert.ok(!comparison.some(item=>['hydrating-tonic','anti-aging-cleanser-with-peptides'].includes(item.id)));
      assert.doesNotMatch(html,/91\.25/);assert.match(html,/Coming soon/);
    }else{
      assert.ok(comparison.every(item => item.price === 91.25 && item.currency === "EUR"));
      assert.ok(html.includes("91.25"));
    }
  }
});

test("all product pages keep illustrative ratings out of published reviews", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { ProductReviewLink, CustomerReviews } = await vite.ssrLoadModule("/app/customer-reviews.tsx");
  for (const product of products) {
    for (const component of [ProductReviewLink, CustomerReviews]) {
      const html = render(component, { productId: product.id, productName: product.name });
      if (component === ProductReviewLink) assert.equal(html, "");
      else assert.match(html, /Confidence in the details\./);
      assert.doesNotMatch(html, /Sample rating|\d+\+ reviews|Verified purchase/);
    }
  }
});

test("daily prices follow live currency and disappear for unconfirmed supply or multiple packs", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { dailyProductPrice, ProductEssentials } = await vite.ssrLoadModule("/app/product-essentials.tsx");
  const nmn = { ...products.find(p => p.id === "nmn"), price:60, currency:"EUR" };
  assert.match(dailyProductPrice(nmn), /€2(?:\.00)?/);
  assert.match(dailyProductPrice(nmn, 90, "USD"), /\$3(?:\.00)?/);
  assert.equal(dailyProductPrice({ ...nmn, pricePending:true }), null);
  assert.equal(dailyProductPrice({ ...nmn, variants:[{ id:"small" }, { id:"large" }] }), null);
  assert.equal(dailyProductPrice(products.find(p => p.id === "creatine-monohydrate")), null);
  assert.equal(dailyProductPrice({ ...nmn, price:NaN }), null);
  for (const product of products) {
    assert.match(render(ProductEssentials, { product }), /aria-label="The essentials"/);
  }
});
