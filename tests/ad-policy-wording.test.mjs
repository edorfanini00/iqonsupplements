// Google Ads "Unapproved substances" guard (2 Dec 2026): skincare and supplement customer surfaces never name GHK-Cu.
// Copper peptide copy uses the owner-approved "Copper tripeptide-1" / "copper peptide" wording; the INCI list keeps "Copper Tripeptide-1".
//   node --test tests/ad-policy-wording.test.mjs
// The served-page counterpart (real `next start` build) is tests/e2e/ad-policy-served.e2e.mjs.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({ appType: "custom", configFile: false, root, logLevel: "error",
  resolve: { alias: { "@": root } }, server: { middlewareMode: true } });
after(() => vite.close());
const FLAGGED = /ghk/i;
const COPPER = "copper-peptide-restore-cream";

test("product data for every skincare and supplement product is free of GHK wording", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const sources = {
    productContent: (await vite.ssrLoadModule("/lib/product-content.ts")).productContent,
    productPresentation: (await vite.ssrLoadModule("/lib/product-presentation.ts")).productPresentation,
    productArt: (await vite.ssrLoadModule("/lib/product-art.ts")).productArt,
    productVisuals: (await vite.ssrLoadModule("/lib/product-visuals.ts")).productVisuals,
    formulaSpotlights: (await vite.ssrLoadModule("/lib/product-story-detail.ts")).formulaSpotlights,
    skincareNotes: (await vite.ssrLoadModule("/lib/product-story-detail.ts")).skincareNotes,
    skincareStories: (await vite.ssrLoadModule("/lib/skincare-stories.ts")).skincareStories,
    skincareVisualContent: (await vite.ssrLoadModule("/lib/skincare-visual-content.ts")).skincareVisualContent,
    supplementVisualContent: (await vite.ssrLoadModule("/lib/supplement-visual-content.ts")).supplementVisualContent,
    supplementDetails: (await vite.ssrLoadModule("/lib/supplement-details.ts")).supplementDetails,
    galleryGuides: (await vite.ssrLoadModule("/lib/product-gallery-content.ts")).galleryGuides,
  };
  const ids = products.filter(p => p.category === "skincare" || p.category === "supplements").map(p => p.id);
  assert.ok(ids.includes(COPPER), "the copper cream is in the catalog");
  assert.ok(ids.length >= 19, `skincare + supplement catalog: ${ids.length}`);
  for (const product of products) assert.doesNotMatch(JSON.stringify(product), FLAGGED, `catalog:${product.id}`);
  for (const [name, record] of Object.entries(sources))
    for (const id of ids) if (record[id]) assert.doesNotMatch(JSON.stringify(record[id]), FLAGGED, `${name}:${id}`);
  // The copper cream still names its copper peptide, with the approved wording, and keeps its INCI list.
  assert.equal(sources.productPresentation[COPPER].fact, "Copper tripeptide-1");
  assert.equal(sources.productPresentation[COPPER].factLabel, "copper peptide");
  const range = JSON.parse(fs.readFileSync(path.join(root, "lib/skincare-range.json"), "utf8"));
  assert.match(range.find(p => p.id === COPPER).inci, /Copper Tripeptide-1/);
  for (const product of range) assert.doesNotMatch(JSON.stringify(product), FLAGGED, `skincare-range:${product.id}`);
});

test("rendered product stories never show GHK wording", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { ProductStory } = await vite.ssrLoadModule("/app/product-story.tsx");
  let copper = "";
  for (const product of products) {
    const html = renderToStaticMarkup(React.createElement(ProductStory, { product, products }));
    assert.doesNotMatch(html, FLAGGED, product.id);
    if (product.id === COPPER) copper = html;
  }
  for (const text of [
    "Copper peptide with three supporting peptides.",
    "Molecular structure of Copper tripeptide-1",
    "Copper tripeptide-1 joins three other peptides in this cream. The blend brings peptide care into a moisturizing step for a firmer-looking finish.",
    "Copper tripeptide-1 joins three other peptides in a richer moisturizing step.",
  ]) assert.ok(copper.includes(text), `copper story renders: ${text}`);
});

test("storefront source and public text files carry no GHK wording", () => {
  // The affiliate education portal (app/affiliates, components/affiliates) documents the separate IQON Health
  // peptide catalog and is out of scope for this storefront guard.
  const skip = new Set(["app/affiliates", "components/affiliates"]);
  const text = /\.(tsx?|mjs|js|json|css|md|txt|xml|svg|html)$/;
  const hits = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (skip.has(rel)) continue;
      if (entry.isDirectory()) walk(rel);
      else if (text.test(entry.name) && FLAGGED.test(fs.readFileSync(path.join(root, rel), "utf8"))) hits.push(rel);
    }
  };
  for (const dir of ["app", "lib", "components", "public"]) walk(dir);
  assert.deepEqual(hits, []);
});
