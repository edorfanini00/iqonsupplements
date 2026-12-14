import type { Category, Product, StoreCatalog } from "./catalog";
import { isOrderable } from "./commerce-policy";
import { formatOrder } from "./departments";
import { journalArticles, type JournalArticle } from "./journal";
import { productContent } from "./product-content";
import { supplementDetails } from "./supplement-details";

/** Links between guides, collections and product pages. Every fact shown is already published on the product page;
 * nothing here adds a claim, count or price. */
export const FORMAT_GUIDE = "finding-your-supplement-format";
export const LABEL_GUIDE = "reading-a-supplement-label";
type Section = JournalArticle["sections"][number];
type Mode = StoreCatalog["mode"];

/** Products a guide section discusses that can be ordered now, in catalog order. */
export function sectionProducts(section: Section, products: Product[], mode: Mode) {
  const named = section.format
    ? products.filter(p => p.category === "supplements" && p.type === section.format)
    : (section.products || []).flatMap(id => products.filter(p => p.id === id));
  return named.filter(p => isOrderable(p, mode));
}

/** The product-page fact that matches the section: package contents for a format, the formula difference for a label. */
export function sectionFact(section: Section, product: Product) {
  return section.format ? supplementDetails[product.id]?.contents : productContent[product.id]?.comparison?.difference;
}

/** Guides with a section about this product, or its format. Reciprocal to sectionProducts(). */
export function productGuides(product: Product) {
  return journalArticles.filter(article => article.sections.some(section =>
    product.category === "supplements" && (section.format ? section.format === product.type : section.products?.includes(product.id))));
}

/** Supplement formats a shopper can order now, in the collection's format order. */
export function orderableFormats(products: Product[], mode: Mode) {
  const types = new Set(products.filter(p => p.category === "supplements" && isOrderable(p, mode)).map(p => p.type));
  return formatOrder.filter(format => types.has(format));
}


/** Focused discovery paths, not purchase bundles. Facts are drawn from the approved labels
 * and existing PDPs (T4 facts, T2 Retinol path); serving and price data stay on those PDPs. */
export type BuyerPath = {
  id: string;
  department: Category;
  title: string;
  description: string;
  choice?: string;
  products: {id: string; note: string}[];
};

export const buyerPaths: readonly BuyerPath[] = [
  {
    id: "training", department: "supplements", title: "Training and creatine",
    description: "Looking for creatine? Start with the formula, then read the preparation and serving details on the product page.",
    products: [{id: "creatine-monohydrate", note: "Creatine monohydrate powder. No default supplement stack."}],
  },
  {
    id: "collagen", department: "supplements", title: "Choose your collagen",
    description: "Two bovine collagen powders with different ingredient lists. Choose the flavor and preparation you prefer.",
    choice: "Choose one. These are alternatives, not a pair you need together.",
    products: [
      {id: "hydrolyzed-collagen-peptides", note: "Unflavored. A single ingredient powder."},
      {id: "collagen-peptides-chocolate", note: "Chocolate. With cocoa, natural flavor and stevia extract."},
    ],
  },
  {
    id: "digestive", department: "supplements", title: "Compare digestive options",
    description: "Compare the ingredients and format of Gut Health and Colostrum Powder before choosing.",
    choice: "Choose one if it fits your needs. Shared positioning does not mean you need both.",
    products: [
      {id: "gut-health", note: "Capsules. Read the complete formula and directions."},
      {id: "colostrum-powder", note: "Powder derived from milk. Contains milk; consider milk allergy before choosing."},
    ],
  },
  {
    id: "specialist", department: "supplements", title: "The specialist shelf",
    description: "Already looking for a specific formula or format? Explore these individually and review the full label. None is a required addition to another product.",
    products: [
      {id: "nmn", note: "Capsules. An individual choice, not a default pairing with resveratrol."},
      {id: "resveratrol", note: "Capsules. Review the ingredient list and directions."},
      {id: "keto-5", note: "Capsules. Explore the formula before choosing."},
      {id: "liver-support", note: "Capsules. Read the complete label and cautions."},
      {id: "glp-1-support", note: "Capsules. Review the full formula, including vitamins and minerals."},
      {id: "hair-skin-nails-gummies", note: "A chewable format. Check overlap with other vitamin and mineral supplements."},
    ],
  },
  {
    id: "skincare-actives", department: "skincare", title: "Understand your active steps",
    description: "These have different roles and are not a routine to use together. Review the full formulas and your existing products before choosing a step.",
    products: [
      {id: "retinol-rx", note: "Evening retinol treatment. Read the gradual introduction, pregnancy and breastfeeding cautions, and SPF 30 guidance on its page."},
      {id: "copper-peptide-restore-cream", note: "Moisturizing cream that also contains retinol. Not a default addition to Retinol Rx."},
      {id: "exfoliating-pads", note: "Exfoliating step with AHA and BHA acids. Not a default addition to retinol products."},
      {id: "enzyme-gel-cleanser", note: "Rinse off cleanser containing salicylic acid. Consider the other active steps you already use."},
      {id: "hydra-c-ferulic-serum", note: "Vitamin C serum containing fragrance. Review the full formula; it does not replace sunscreen."},
    ],
  },
  {
    id: "skincare-optional", department: "skincare", title: "Consider optional care",
    description: "Hydration, moisturizer and dedicated eye care are individual choices. No companion product is recommended here when compatibility is uncertain.",
    products: [
      {id: "hyaluronic-serum", note: "Optional hydration step. The label includes color additives and methylisothiazolinone; review the complete ingredients."},
      {id: "peptide-anti-wrinkle-day-cream", note: "Moisturizer containing retinyl palmitate, a vitamin A ester. Consider other vitamin A products; this is not sunscreen."},
      {id: "firming-peptide-eye-gel", note: "Optional dedicated eye care. Not a required step."},
    ],
  },
];

/** Only exact catalog matches: never substitute an unrelated product when a destination is missing.
 * Informational links stay reachable while held; they are never buy controls. */
export function collectionBuyerPaths(department: Category, products: Product[], mode: Mode) {
  return buyerPaths.filter(path => path.department === department).map(path => ({
    ...path,
    products: path.products.flatMap(item => {
      const product = products.find(p => p.id === item.id && p.category === department);
      if (!product) return [];
      return [{...item, product, status: isOrderable(product, mode) ? "Available to order" : mode === "preview" ? "Preview only" : "Unavailable to order"}];
    }),
  })).filter(path => path.products.length > 0);
}

export function buyerPathHref(product: Product) {
  const path = buyerPaths.find(path => path.department === product.category && path.products.some(item => item.id === product.id));
  return path ? `/collections/${path.department}#buyer-path-${path.id}` : undefined;
}
