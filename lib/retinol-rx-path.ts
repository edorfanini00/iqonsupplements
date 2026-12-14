/**
 * Retinol Rx buying path: the paid-traffic landing content for /products/retinol-rx.
 *
 * Every statement is taken from, or restates, the approved SO8939 label (DIRECTIONS and WARNING,
 * transcribed in tests/fixtures/approved-skincare-labels.json), the label INCI, or copy already
 * published on the live Retinol Rx page (T4 facts sheet, 2026-12-14). Nothing here adds a strength,
 * ingredient, result or pairing. Cosmetic wording only; no dashes in customer copy.
 *
 * Label: "Apply 3-4 times per week and gradually increase to daily use. Use sparingly around the
 * eye area. Recommended for PM use only. Wear sunscreen of SPF 30 or higher."
 * Label WARNING: "Do not use if pregnant or breastfeeding."
 */
export const RETINOL_RX_HANDLE = "retinol-rx";

export const retinolRxPath = {
  /** What it is, above the fold. Live: "An evening treatment for the appearance of fine lines and uneven texture." */
  what: "A cosmetic evening retinol treatment for the appearance of fine lines and uneven texture.",
  /** Who it suits. Live guide: a leave-on retinol introduced gradually into an evening routine. */
  suits: "Suits you if you want a leave-on retinol for your evening routine and are happy to start gradually, 3 to 4 evenings a week.",
  notFor: "Not for use if pregnant or breastfeeding.",
  start: {
    eyebrow: "HOW TO START",
    title: "Start slowly. Evenings only.",
    steps: [
      {title: "Evenings only", body: "Recommended for PM use only. Use sparingly around the eye area."},
      {title: "3 to 4 evenings a week", body: "Begin 3 to 4 times per week, then gradually increase to daily use as tolerated."},
      {title: "Then moisturize", body: "Retinol Rx is a treatment step before moisturizer. Follow with your usual moisturizer."},
      {title: "SPF 30+ next morning", body: "Wear sunscreen of SPF 30 or higher the next morning and every day you use it."},
    ],
  },
  cautions: {
    eyebrow: "BEFORE YOU USE",
    items: [
      {title: "Pregnancy and breastfeeding", body: "Do not use if pregnant or breastfeeding."},
      {title: "Daily sun protection", body: "Wear sunscreen of SPF 30 or higher every day while using Retinol Rx."},
      {title: "Avoid stacking actives", body: "Copper Peptide Restore Cream also contains retinol. Peptide Anti-Wrinkle Day Cream lists retinyl palmitate, a vitamin A ester. Exfoliating Pads contain AHA and BHA acids, and Enzyme Gel Cleanser contains salicylic acid. Consider these before layering and introduce new steps one at a time."},
      {title: "Listen to your skin", body: "Do not increase frequency through irritation, and do not continue through persistent irritation."},
      {title: "About the name", body: "Rx is part of the product name. Retinol Rx is a cosmetic serum, not a prescription product."},
    ],
  },
} as const;

/** In-catalog products that overlap with Retinol Rx actives (label INCI). Never offered next to it. */
export const RETINOL_RX_OVERLAPS = ["copper-peptide-restore-cream", "peptide-anti-wrinkle-day-cream", "exfoliating-pads", "enzyme-gel-cleanser"] as const;

/** Compatible additions confirmed by the T4 facts sheet. None is published (no label or supplier
 * pairing guidance), so the page shows no cross-sell. Add a handle only with a sourced pairing. */
export const RETINOL_RX_COMPANIONS: readonly string[] = [];

/** Products that may be offered alongside Retinol Rx: only confirmed companions, never an overlap. */
export function retinolRxCompanions<T extends {id: string}>(products: readonly T[]): T[] {
  return products.filter(p => RETINOL_RX_COMPANIONS.includes(p.id) && !(RETINOL_RX_OVERLAPS as readonly string[]).includes(p.id));
}

/** True when suggesting `candidateId` would stack actives with Retinol Rx: an overlapping product while
 * Retinol Rx is in the bag, or Retinol Rx while an overlapping product is. Used by bag suggestions. */
export function stacksWithRetinolRx(candidateId: string, bagIds: readonly string[]): boolean {
  const overlaps = RETINOL_RX_OVERLAPS as readonly string[];
  if (bagIds.includes(RETINOL_RX_HANDLE)) return overlaps.includes(candidateId);
  return candidateId === RETINOL_RX_HANDLE && bagIds.some(id => overlaps.includes(id));
}
