import type { Product } from "./catalog";
import { isComingSoon } from "./commerce-policy";

type SupplementBuyingFacts = {
  servingSize?: string;
  servingsPerContainer?: number;
  directedUse?: string;
  duration?: string;
  /** Explicit directed-use arithmetic, never inferred from the serving count. */
  supplyDays?: number;
};

/** Canonical T4-product-facts/FACTS.md sections 9 to 19 and facts.json, 2026-12-14.
 * Panel counts are separate from daily directions. See the cited evidence and
 * deliberately omitted fields in docs/supplement-buying-facts.md. */
const supplementBuyingFacts: Record<string, SupplementBuyingFacts> = {
  "colostrum-powder": { servingSize: "1 scoop (2.3 g)", servingsPerContainer: 30 },
  "creatine-monohydrate": {
    // Panel weight, ingredient amount and front badge conflict. Do not add grams.
    servingSize: "1 scoop", servingsPerContainer: 50,
    duration: "25 to 50 days at directed use after loading, or about 20 to 35 days including the 5 day loading phase.",
  },
  "collagen-peptides-chocolate": { servingSize: "2 scoops (27 g)", servingsPerContainer: 14 },
  "hydrolyzed-collagen-peptides": {
    servingSize: "1 level scoop (20 g)", servingsPerContainer: 14,
    duration: "14 days at 1 shake daily, following the published directions.",
    supplyDays: 14,
  },
  "nmn": { servingSize: "1 capsule", servingsPerContainer: 30, duration: "30 days at directed daily use.", supplyDays: 30 },
  "resveratrol": { servingSize: "1 capsule", servingsPerContainer: 60, duration: "30 days at directed daily use of 1 capsule twice daily.", supplyDays: 30 },
  "glp-1-support": { servingSize: "2 capsules", servingsPerContainer: 30, duration: "30 days at directed daily use.", supplyDays: 30 },
  "gut-health": { servingSize: "2 capsules", servingsPerContainer: 30, duration: "30 days at directed daily use.", supplyDays: 30 },
  // The live directions and container counts establish days, but neither panel
  // serving definition was verified. In particular, Keto-5's two daily doses
  // must not be relabeled as one two-capsule serving.
  "hair-skin-nails-gummies": { directedUse: "2 gummies daily", duration: "30 days at directed daily use.", supplyDays: 30 },
  "keto-5": { directedUse: "1 capsule twice daily", duration: "30 days at directed daily use.", supplyDays: 30 },
  "liver-support": { servingSize: "2 capsules", servingsPerContainer: 30, duration: "30 days at directed daily use.", supplyDays: 30 },
};

export function supplementBuyingFactsFor(product: Product): SupplementBuyingFacts | undefined {
  // Evidence covers the current single format only, not future pack variants.
  if (product.category !== "supplements" || (product.variants?.length ?? 0) > 1) return undefined;
  return supplementBuyingFacts[product.id];
}

/** Display only: price is the current single-container price before bundle savings. */
export function supplementPricePerServing(product: Product, price = product.price, currency = product.currency ?? "USD") {
  const servings = supplementBuyingFactsFor(product)?.servingsPerContainer;
  if (!servings || isComingSoon(product) || product.pricePending || product.requiresSellingPlan || !Number.isFinite(price) || price <= 0) return null;
  // Catalog prices are in cents, as in the bundle display. Divide integer cents
  // before rounding: 39.90 / 60 must be 0.67, not a binary-float 0.66.
  const cents = Math.round(price * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return null;
  const perServing = Math.round(cents / servings) / 100;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(perServing);
  } catch {
    // An invalid live currency must not break the product page or imply USD.
    return null;
  }
}
