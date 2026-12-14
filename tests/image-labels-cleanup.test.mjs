// Owner-authorized image-caption cleanup guard (2026-12-13):
// Verifies that unsolicited 'illustrative' / 'illustration' / CGI / AI-generated imagery
// disclaimers are absent across all skincare and supplement product galleries, stories, and
// ingredient explorers, while preserving scientific molecular labels, quantitative qualifications,
// FDA/safety disclaimers, and non-publication guards on synthetic before/after samples.
//   node --test tests/image-labels-cleanup.test.mjs
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({
  appType: "custom",
  configFile: false,
  root,
  logLevel: "error",
  resolve: { alias: { "@": root } },
  server: { middlewareMode: true },
});
after(() => vite.close());

const DISALLOWED_IMAGE_LABELS = new RegExp(
  [
    "illustrative product imagery",
    "not verification of the supplied packaging",
    "illustrative texture study",
    "not the finished formula",
    "not a supplier photograph",
    "ai-generated packaging visualization",
    "cgi visualization",
    "not batch verification",
    "ingredient role / illustration",
    "formula illustration / not to scale",
    "fish-derived collagen / illustration",
    "illustrative capsules",
    "illustration of ",
  ].join("|"),
  "i",
);

test("all active and legacy skincare and supplement products render without unsolicited image disclaimers", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { legacySkincareIds } = await vite.ssrLoadModule("/lib/skincare-identity.ts");
  const { legacySkincareProduct } = await vite.ssrLoadModule("/lib/new-skincare.ts");
  const { ProductGallery } = await vite.ssrLoadModule("/app/product-gallery.tsx");
  const { ProductStory } = await vite.ssrLoadModule("/app/product-story.tsx");
  const { SkincareIngredientExplorer } = await vite.ssrLoadModule("/app/skincare-ingredient-explorer.tsx");
  const { SupplementIngredientExplorer } = await vite.ssrLoadModule("/app/supplement-ingredient-explorer.tsx");
  const { skincareVisualContent } = await vite.ssrLoadModule("/lib/skincare-visual-content.ts");
  const { newSkincareVisualContent } = await vite.ssrLoadModule("/lib/new-skincare-editorial.ts");
  const { supplementVisualContent } = await vite.ssrLoadModule("/lib/supplement-visual-content.ts");
  const { productContent } = await vite.ssrLoadModule("/lib/product-content.ts");

  const legacyProducts = legacySkincareIds.map((id) => legacySkincareProduct(id)).filter(Boolean);
  assert.equal(legacyProducts.length, 2);
  const allProducts = [...products, ...legacyProducts];
  assert.equal(allProducts.length, 21);

  for (const product of allProducts) {
    const galleryHtml = renderToStaticMarkup(React.createElement(ProductGallery, { product }));
    assert.doesNotMatch(galleryHtml, DISALLOWED_IMAGE_LABELS, `gallery:${product.id}`);
    assert.doesNotMatch(galleryHtml, /product-preview-note/, `gallery preview note:${product.id}`);
    assert.doesNotMatch(galleryHtml, /illustrative/i, `gallery illustrative:${product.id}`);

    const storyHtml = renderToStaticMarkup(React.createElement(ProductStory, { product, products }));
    assert.doesNotMatch(storyHtml, DISALLOWED_IMAGE_LABELS, `story:${product.id}`);
    assert.doesNotMatch(storyHtml, /illustrative/i, `story illustrative:${product.id}`);

    // Verify all ingredient slots (not only the initial selected slot 0) have clean labels/alt text.
    const skinVisual = skincareVisualContent[product.id] || newSkincareVisualContent[product.id];
    if (skinVisual) {
      for (const [idx, visual] of skinVisual.ingredients.entries()) {
        const ingredient = productContent[product.id].ingredients[idx];
        const html = renderToStaticMarkup(
          React.createElement(SkincareIngredientExplorer, {
            ingredients: [ingredient],
            visuals: [visual],
          }),
        );
        assert.doesNotMatch(html, DISALLOWED_IMAGE_LABELS, `skin-explorer:${product.id}:${idx}`);
        assert.doesNotMatch(html, /illustrative/i, `skin-explorer illustrative:${product.id}:${idx}`);
        if (visual.kind === "molecule") {
          assert.match(html, /MOLECULAR STRUCTURE/, `molecular label preserved:${product.id}:${idx}`);
          assert.match(html, new RegExp(`Molecular structure of ${visual.artLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
        } else {
          assert.match(html, /<span>INGREDIENT ROLE<\/span>/, `role label clean:${product.id}:${idx}`);
        }
      }
    }

    const suppVisual = supplementVisualContent[product.id];
    if (suppVisual) {
      for (const [idx, visual] of suppVisual.ingredients.entries()) {
        const ingredient = productContent[product.id].ingredients[idx];
        const html = renderToStaticMarkup(
          React.createElement(SupplementIngredientExplorer, {
            ingredients: [ingredient],
            visuals: [visual],
            facts: suppVisual.facts,
          }),
        );
        assert.doesNotMatch(html, DISALLOWED_IMAGE_LABELS, `supp-explorer:${product.id}:${idx}`);
        assert.doesNotMatch(html, /illustrative/i, `supp-explorer illustrative:${product.id}:${idx}`);
        if (visual.kind === "molecule") {
          assert.match(html, /MOLECULAR STRUCTURE/, `supp molecular label preserved:${product.id}:${idx}`);
        } else {
          assert.match(html, /<span>FORMULA OVERVIEW<\/span>/, `supp overview label clean:${product.id}:${idx}`);
        }
      }
    }
  }
});

test("retains scientific, quantitative, medical/FDA, and synthetic-before-after safeguards", async () => {
  const { products } = await vite.ssrLoadModule("/lib/catalog.ts");
  const { ProductStory } = await vite.ssrLoadModule("/app/product-story.tsx");
  const { supplementDisclaimer } = await vite.ssrLoadModule("/lib/supplement-details.ts");
  const { SkinResults } = await vite.ssrLoadModule("/app/skincare/skincare-sections.tsx");
  const { sampleSkinResults } = await vite.ssrLoadModule("/lib/skincare-design-preview.ts");

  const retinol = products.find((p) => p.id === "retinol-rx");
  const retinolHtml = renderToStaticMarkup(React.createElement(ProductStory, { product: retinol, products }));
  assert.match(retinolHtml, /MOLECULAR STRUCTURE/);
  assert.match(retinolHtml, /Molecular structure of Retinol/);
  assert.match(retinolHtml, /Avoid during pregnancy or breastfeeding/);
  const benefitsFigure = retinolHtml.match(/<figure class="skin-benefits-photo">[\s\S]*?<\/figure>/)?.[0] || "";
  assert.ok(benefitsFigure.includes("/images/pdp-materials-v6/retinol-rx.webp"), "retinol texture image preserved");
  assert.doesNotMatch(benefitsFigure, /<figcaption>/, "no texture figcaption on retinol");

  const colostrum = products.find((p) => p.id === "colostrum-powder");
  const colostrumHtml = renderToStaticMarkup(React.createElement(ProductStory, { product: colostrum, products }));
  assert.ok(colostrumHtml.includes(supplementDisclaimer));
  assert.match(colostrumHtml, /part of the total serving/);

  // Hidden synthetic before/after comparisons remain off by default and unapproved for publication.
  assert.equal(renderToStaticMarkup(React.createElement(SkinResults, { results: [], products: [] })), "");
  for (const sample of sampleSkinResults) {
    assert.equal(sample.approvedForPublication, false);
    assert.equal(sample.photographyConsentConfirmed, false);
  }
});
