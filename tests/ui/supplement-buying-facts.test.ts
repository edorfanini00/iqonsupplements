import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { products, type Product } from "../../lib/catalog";
import { supplementBuyingFactsFor, supplementPricePerServing } from "../../lib/supplement-buying-facts";
import { supplementDetails } from "../../lib/supplement-details";
import { ProductEssentials, dailyProductPrice } from "../../app/product-essentials";
import { SupplementDirections } from "../../app/supplement-information";

const productFor = (id: string): Product => ({ ...products.find(p => p.id === id)!, price: 60, currency: "USD" });
const render = (product: Product, price?: number, currency?: string) => renderToStaticMarkup(React.createElement(ProductEssentials, { product, price, currency }));
const expected = [
  ["colostrum-powder", "1 scoop (2.3 g)", 30, "$2.00", undefined, undefined],
  ["creatine-monohydrate", "1 scoop", 50, "$1.20", "25 to 50 days at directed use after loading, or about 20 to 35 days including the 5 day loading phase.", undefined],
  ["collagen-peptides-chocolate", "2 scoops (27 g)", 14, "$4.29", undefined, undefined],
  ["hydrolyzed-collagen-peptides", "1 level scoop (20 g)", 14, "$4.29", "14 days at 1 shake daily, following the published directions.", 14],
  ["nmn", "1 capsule", 30, "$2.00", "30 days at directed daily use.", 30],
  ["resveratrol", "1 capsule", 60, "$1.00", "30 days at directed daily use of 1 capsule twice daily.", 30],
  ["glp-1-support", "2 capsules", 30, "$2.00", "30 days at directed daily use.", 30],
  ["gut-health", "2 capsules", 30, "$2.00", "30 days at directed daily use.", 30],
  ["hair-skin-nails-gummies", undefined, undefined, null, "30 days at directed daily use.", 30],
  ["keto-5", undefined, undefined, null, "30 days at directed daily use.", 30],
  ["liver-support", "2 capsules", 30, "$2.00", "30 days at directed daily use.", 30],
] as const;

describe("canonical supplement buying facts", () => {
  it("covers every current supplement, without inferring additional products", () => {
    expect(expected.map(row => row[0]).sort()).toEqual(products.filter(p => p.category === "supplements").map(p => p.id).sort());
    const unknown = { ...productFor("nmn"), id: "unverified-new-formula" };
    expect(supplementBuyingFactsFor(unknown)).toBeUndefined();
    expect(supplementPricePerServing(unknown)).toBeNull();
    expect(dailyProductPrice(unknown)).toBeNull();
    expect(render(unknown)).toBe("");
  });

  for (const [id, size, count, price, duration, days] of expected) {
    it(`${id}: independently verified serving, price and duration`, () => {
      const product = productFor(id);
      const facts = supplementBuyingFactsFor(product)!;
      expect(facts.servingSize).toBe(size);
      expect(facts.servingsPerContainer).toBe(count);
      expect(facts.duration).toBe(duration);
      expect(facts.supplyDays).toBe(days);
      expect(supplementPricePerServing(product)).toBe(price);
      const html = render(product);
      expect(html).toContain('aria-label="The essentials"');
      if (size) expect(html).toContain(`<dt>Serving size</dt><dd>${size}</dd>`);
      else expect(html).not.toContain("Serving size");
      if (count) expect(html).toContain(`<dt>Servings per container</dt><dd>${count}</dd>`);
      else expect(html).not.toContain("Servings per container");
      if (price) expect(html).toContain(`${price} per serving at 1 container`);
      else expect(html).not.toContain("per serving");
      if (duration) expect(html).toContain(duration);
      else expect(html).not.toMatch(/days|daily|supply|\/ day/i);
      expect(html).not.toMatch(/—|–| - /);
      expect(html).not.toMatch(/weight loss|heart health|trans.resveratrol|immune|inflammatory|detox|running out/i);
      if (!days) expect(dailyProductPrice(product)).toBeNull();
    });
  }

  it("keeps serving count separate from daily use and omits conflicting scoop weights", () => {
    const resveratrol = productFor("resveratrol");
    expect(supplementPricePerServing(resveratrol)).toBe("$1.00");
    expect(dailyProductPrice(resveratrol)).toBe("$2");
    expect(render(productFor("creatine-monohydrate"))).not.toMatch(/5\.6|5,?000|5\s*g\b/);
    expect(render(productFor("hair-skin-nails-gummies"))).toContain("2 gummies daily");
    expect(render(productFor("keto-5"))).toContain("1 capsule twice daily");
  });

  it("labels contents and duration per container even without a price or verified panel count", () => {
    for (const [id, , count, , duration] of expected) {
      for (const state of [{}, { price: 0, pricePending: true }, { available: false }, { price: 0, available: false }]) {
        const product = { ...productFor(id), ...state };
        const html = render(product);
        expect(html).toContain(`<dt>Contents per container</dt><dd>${supplementDetails[id].contents}</dd>`);
        if (duration) expect(html).toContain(`<p>Supply per container: ${duration}</p>`);
        else expect(html).not.toContain("Supply per container");
        if (!count) {
          expect(html).not.toContain("Serving size");
          expect(html).not.toContain("Servings per container");
        }
        if (!count || product.price === 0) expect(html).not.toContain("per serving");
      }
    }
  });

  it("uses current single-container price, including selected price and currency overrides", () => {
    const nmn = productFor("nmn");
    expect(render(nmn, 90, "EUR")).toContain("€3.00 per serving at 1 container");
    expect(render({ ...nmn, price: 120, currency: "GBP" })).toContain("£4.00 per serving at 1 container");
    expect(supplementPricePerServing(nmn, 29.85)).toBe("$1.00");
    expect(supplementPricePerServing(nmn, 29.84)).toBe("$0.99");
    expect(supplementPricePerServing(productFor("resveratrol"), 39.9)).toBe("$0.67");
    expect(supplementPricePerServing(productFor("creatine-monohydrate"), 48.97)).toBe("$0.98");
    expect(supplementPricePerServing(nmn, 60, "bad-currency")).toBeNull();
  });

  it("withholds prices for missing or invalid prices, holds, and subscription-only products", () => {
    for (const price of [NaN, Infinity, -Infinity, 0, -1]) {
      expect(supplementPricePerServing(productFor("nmn"), price)).toBeNull();
      expect(render(productFor("nmn"), price)).not.toContain("per serving");
    }
    for (const override of [{ pricePending: true }, { requiresSellingPlan: true }]) {
      expect(render({ ...productFor("nmn"), ...override })).not.toContain("per serving");
    }
    expect(supplementPricePerServing({ ...productFor("nmn"), category: "skincare" })).toBeNull();
  });

  it("does not apply one-format evidence to an unverified selection of packs", () => {
    const product = productFor("nmn");
    const variant = { id: "single", title: "Default Title", price: 60, currency: "USD", available: true };
    expect(supplementPricePerServing({ ...product, variants: [variant] })).toBe("$2.00");
    const multiple = { ...product, variants: [variant, { ...variant, id: "large", title: "Large pack" }] };
    expect(render(multiple)).toBe("");
    expect(supplementPricePerServing(multiple)).toBeNull();
    expect(dailyProductPrice(multiple)).toBeNull();
  });

  it("restores the three verified caution blocks without adding claims", () => {
    const caution = "Do not exceed recommended dose. Consult a physician if pregnant, nursing, under 18, or have a medical condition.";
    for (const id of ["creatine-monohydrate", "collagen-peptides-chocolate", "hydrolyzed-collagen-peptides"]) {
      const details = supplementDetails[id];
      const expectedCaution = caution + (id === "creatine-monohydrate" ? "" : " This product is sold by weight, not volume. Settling may occur.");
      expect(details.cautions).toEqual([expectedCaution]);
      expect(expectedCaution).not.toMatch(/—|–| - /);
      const html = renderToStaticMarkup(React.createElement(SupplementDirections, { details }));
      expect(html).toContain(expectedCaution);
    }
  });
});
