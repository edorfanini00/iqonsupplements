// Retinol Rx buying path guards (paid-traffic landing page, /products/retinol-rx).
// Fails if the label cautions or how-to-start disappear, if drug/medical claim wording or customer-facing
// dashes appear in the Retinol Rx copy, or if an overlapping active (Copper Peptide Restore Cream,
// Exfoliating Pads, Enzyme Gel Cleanser, Peptide Anti-Wrinkle Day Cream) is offered or compared next to it.
//   node --test tests/retinol-rx-path.test.mjs
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({appType: "custom", configFile: false, root, logLevel: "error", resolve: {alias: {"@": root}}, server: {middlewareMode: true}});
after(() => vite.close());

const {retinolRxPath, retinolRxCompanions, RETINOL_RX_OVERLAPS, RETINOL_RX_COMPANIONS} = await vite.ssrLoadModule("/lib/retinol-rx-path.ts");
const {RetinolRxIntro, RetinolRxGuide} = await vite.ssrLoadModule("/app/retinol-rx-path.tsx");
const {ProductStory, comparisonFor} = await vite.ssrLoadModule("/app/product-story.tsx");
const {products} = await vite.ssrLoadModule("/lib/catalog.ts");
const {productContent} = await vite.ssrLoadModule("/lib/product-content.ts");
const {skincareStories} = await vite.ssrLoadModule("/lib/skincare-stories.ts");
const {bundleEstimate, bundleFamily} = await vite.ssrLoadModule("/lib/bundle-offer.ts");

const text = html => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
const intro = renderToStaticMarkup(React.createElement(RetinolRxIntro));
const guide = renderToStaticMarkup(React.createElement(RetinolRxGuide));
const retinol = products.find(p => p.id === "retinol-rx");
const story = renderToStaticMarkup(React.createElement(ProductStory, {product: retinol, products}));

/** Drug, medical or result claims the Retinol Rx page must never make. "treatment" (cosmetic step) and
 * "not a prescription product" are allowed; "treat", "prescription-strength" and similar are not. */
export const DISALLOWED_CLAIMS = /\btreat(s|ed|ing)?\b|\bcur(e|es|ed|ing)\b|\bheal(s|ed|ing)?\b|prescription[- ]strength|rx[- ]strength|\bmedical(ly)?\b|medical[- ]grade|clinical(ly)?[- ](proven|results?|strength|tested)|dermatologist|anti[- ]?aging|reverses?|erases?|removes? wrinkles|collagen|acne|scar|hyperpigmentation|melasma|rosacea|sun damage|high[- ]potency|all skin types|non[- ]irritating|sensitive skin|without irritation|pregnancy[- ]safe|% fewer|results in \d/i;
const DASHES = /[‒–—―]/;

test("above the fold copy says what it is, who it suits and who it is not for", () => {
  const t = text(intro);
  assert.match(t, /cosmetic evening retinol treatment for the appearance of fine lines and uneven texture/);
  assert.match(t, /Suits you if you want a leave-on retinol for your evening routine/);
  assert.match(t, /3 to 4 evenings a week/);
  assert.match(t, /Not for use if pregnant or breastfeeding\./);
});

test("how to start follows the approved label: gradual, PM only, moisturize, SPF 30+ next morning", () => {
  const t = text(guide);
  assert.match(t, /HOW TO START/);
  assert.match(t, /Recommended for PM use only\./);
  assert.match(t, /Use sparingly around the eye area\./);
  assert.match(t, /Begin 3 to 4 times per week, then gradually increase to daily use as tolerated\./);
  assert.match(t, /moisturizer/);
  assert.match(t, /SPF 30 or higher the next morning/);
  assert.equal((guide.match(/<li>/g) || []).length, retinolRxPath.start.steps.length + retinolRxPath.cautions.items.length);
});

test("label cautions render expanded, never behind an accordion or details element", () => {
  const cautions = guide.match(/<section class="retinol-cautions"[\s\S]*?<\/section>/)?.[0] || "";
  assert.ok(cautions, "cautions section rendered");
  assert.doesNotMatch(guide, /<details|data-slot="accordion|hidden=""|aria-hidden="true"[^>]*><strong/);
  const t = text(cautions);
  assert.match(t, /Do not use if pregnant or breastfeeding\./);
  assert.match(t, /Wear sunscreen of SPF 30 or higher every day/);
  assert.match(t, /Copper Peptide Restore Cream also contains retinol\./);
  assert.match(t, /Exfoliating Pads contain AHA and BHA acids/);
  assert.match(t, /Enzyme Gel Cleanser contains salicylic acid/);
  assert.match(t, /retinyl palmitate/);
  assert.match(t, /do not continue through persistent irritation/);
  assert.match(t, /Rx is part of the product name\. Retinol Rx is a cosmetic serum, not a prescription product\./);
});

test("no drug or medical claim wording and no customer-facing dashes in Retinol Rx copy", () => {
  const surfaces = {intro: text(intro), guide: text(guide), story: text(story),
    content: JSON.stringify(productContent["retinol-rx"]), storyData: JSON.stringify(skincareStories["retinol-rx"])};
  for (const [name, value] of Object.entries(surfaces)) {
    assert.doesNotMatch(value, DISALLOWED_CLAIMS, `${name}: ${value.match(DISALLOWED_CLAIMS)?.[0]}`);
  }
  for (const name of ["intro", "guide", "story", "storyData"]) assert.doesNotMatch(surfaces[name], DASHES, name);
  assert.doesNotMatch(JSON.stringify(retinolRxPath), DASHES);
  // The guard itself catches the phrasing it is meant to stop.
  for (const bad of ["treats wrinkles", "prescription-strength retinol", "medical grade", "clinically proven", "anti-aging results", "heals skin"]) assert.match(bad, DISALLOWED_CLAIMS, bad);
  for (const ok of ["An evening treatment step", "not a prescription product", "Retinol Rx"]) assert.doesNotMatch(ok, DISALLOWED_CLAIMS, ok);
});

test("no cross-sell or comparison with overlapping actives", () => {
  assert.deepEqual([...RETINOL_RX_OVERLAPS].sort(), ["copper-peptide-restore-cream", "enzyme-gel-cleanser", "exfoliating-pads", "peptide-anti-wrinkle-day-cream"]);
  for (const id of RETINOL_RX_OVERLAPS) {
    assert.ok(products.some(p => p.id === id), `${id} is a real catalog handle`);
    assert.ok(!RETINOL_RX_COMPANIONS.includes(id), `${id} is never a companion`);
    assert.doesNotMatch(story, new RegExp(`href="/products/${id}"`), `${id} is not linked from the Retinol Rx story`);
  }
  assert.deepEqual(retinolRxCompanions(products), [], "T4 confirms no compatible addition, so nothing is offered");
  assert.deepEqual(comparisonFor(retinol, products).map(p => p.id), ["retinol-rx"]);
  assert.doesNotMatch(story, /id="compare"|href="#compare"|Find your fit/);
  // Other skincare pages keep their comparison.
  const copper = products.find(p => p.id === "copper-peptide-restore-cream");
  assert.ok(comparisonFor(copper, products).length > 1);
  assert.match(renderToStaticMarkup(React.createElement(ProductStory, {product: copper, products})), /id="compare"/);
});

test("existing offer is unchanged: Buy 2 save 10%, Buy 3+ save 15% on the skincare family", () => {
  assert.equal(bundleFamily("retinol-rx"), "skincare");
  assert.deepEqual(bundleEstimate(99, 1, "skincare"), {gross: 99, saved: 0, total: 99, percent: 0});
  assert.deepEqual(bundleEstimate(99, 2, "skincare"), {gross: 198, saved: 19.8, total: 178.2, percent: 10});
  assert.deepEqual(bundleEstimate(99, 3, "skincare"), {gross: 297, saved: 44.55, total: 252.45, percent: 15});
});

test("bag suggestions never stack Retinol Rx with an overlapping active", async () => {
  const {stacksWithRetinolRx} = await vite.ssrLoadModule("/lib/retinol-rx-path.ts");
  for (const id of RETINOL_RX_OVERLAPS) {
    assert.equal(stacksWithRetinolRx(id, ["retinol-rx"]), true, id);
    assert.equal(stacksWithRetinolRx("retinol-rx", [id]), true, id);
    assert.equal(stacksWithRetinolRx(id, ["creatine-monohydrate"]), false, id);
  }
  for (const id of ["firming-peptide-eye-gel", "hyaluronic-serum", "creatine-monohydrate"]) assert.equal(stacksWithRetinolRx(id, ["retinol-rx"]), false, id);
  assert.equal(stacksWithRetinolRx("retinol-rx", []), false);
});
