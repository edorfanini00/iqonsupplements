import type { Product } from "@/lib/catalog";
import { supplementDetails } from "@/lib/supplement-details";
import { supplementBuyingFactsFor, supplementPricePerServing } from "@/lib/supplement-buying-facts";

export function SupplementBuyingFacts({ product, price, currency }: {
  product: Product; price?: number; currency?: string;
}) {
  const facts = supplementBuyingFactsFor(product);
  if (!facts) return null;
  const perServing = supplementPricePerServing(product, price, currency);
  return <div className="product-essentials supplement-buying-facts">
    <dl aria-label="The essentials">
      <div><dt>Contents per container</dt><dd>{supplementDetails[product.id].contents}</dd></div>
      {facts.servingSize && <div><dt>Serving size</dt><dd>{facts.servingSize}</dd></div>}
      {facts.directedUse && <div><dt>Directed use</dt><dd>{facts.directedUse}</dd></div>}
      {facts.servingsPerContainer && <div><dt>Servings per container</dt><dd>{facts.servingsPerContainer}</dd></div>}
    </dl>
    {perServing && <p><span>{perServing} per serving at 1 container</span>, before bundle savings.</p>}
    {facts.duration && <p>Supply per container: {facts.duration}</p>}
  </div>;
}
