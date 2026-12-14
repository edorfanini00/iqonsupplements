import { notFound } from "next/navigation";
import { comingSoonSkincareProduct, legacySkincareProduct } from "@/lib/new-skincare";
import { getStoreCatalog } from "@/lib/shopify.server";
import { ProductPage } from "../../shop-pages";
import { isComingSoon } from "@/lib/commerce-policy";
import { breadcrumbJsonLd, isListedProduct, jsonLdScript, productJsonLd } from "@/lib/seo";
import { publicPageMetadata } from "@/lib/seo.server";
import { getPublishedReviews } from "@/lib/reviews/public";

type ProductRouteProps = {params: Promise<{slug: string}>};
export async function generateMetadata({params}: ProductRouteProps) {
  const {slug} = await params;
  const catalog = await getStoreCatalog();
  const informational = comingSoonSkincareProduct(catalog, slug);
  const legacy = legacySkincareProduct(slug);
  const product = informational || legacy || catalog.products.find(p => p.id === slug);
  if (!product) return {title: "IQON"};
  // Only the explicit owner-approved informational pages are independent of Shopify.
  // Other editorial placeholders and fallback states retain their existing noindex gate.
  return publicPageMetadata({path: `/products/${product.id}`, title: `${product.name} | IQON`,
    description: product.description || undefined, image: product.image, imageAlt: product.images?.[0]?.alt,
    requiresLiveCatalog: !informational, eligible: !legacy && (!!informational || isListedProduct(catalog, product))});
}

export default async function ProductRoute({params}: ProductRouteProps) {
  const {slug} = await params;
  const [catalog, publishedReviews] = await Promise.all([getStoreCatalog(), getPublishedReviews({productId: slug})]);
  const informational = comingSoonSkincareProduct(catalog, slug);
  if (catalog.mode === "unavailable" && !informational && !legacySkincareProduct(slug)) return <main id="main" className="section-pad"><h1>We’ll be back shortly.</h1><p>The collection is temporarily unavailable. Please try again in a moment.</p></main>;
  const legacy = legacySkincareProduct(slug);
  const product = informational || legacy || catalog.products.find(p => p.id === slug);
  if (!product) notFound();
  const designPreview = !informational && catalog.mode === "preview" && (process.env.VERCEL_ENV === "preview" || process.env.NODE_ENV === "development");
  // Informational pages emit only their visible breadcrumb, never a Product/Offer.
  const structured = informational || isListedProduct(catalog, product) ? [
    informational ? null : productJsonLd(product, isComingSoon(product) || !!product.pricePending, publishedReviews),
    breadcrumbJsonLd([{name: "IQON", path: "/"}, {name: product.category, path: `/collections/${product.category}`}, {name: product.name, path: `/products/${product.id}`}]),
  ].filter(item => item !== null) : null;
  return <>{structured && <script type="application/ld+json" dangerouslySetInnerHTML={{__html: jsonLdScript(structured)}}/>}<ProductPage key={slug} product={product} designPreview={designPreview} reviews={publishedReviews}/></>;
}
