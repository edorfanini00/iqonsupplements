import Link from "next/link";
import type { Metadata } from "next";
import { ArrowUpRight } from "lucide-react";
import { findProduct } from "@/lib/catalog";
import { isDatabaseConfigured } from "@/lib/db/database";
import { prisma } from "@/lib/db/prisma";
import { legacySkincareProduct } from "@/lib/new-skincare";
import { reviewTokenSecret } from "@/lib/reviews/config";
import { prismaReviewDataStore } from "@/lib/reviews/store";
import { verifyReviewToken } from "@/lib/reviews/token";
import {
  ReviewCollectionFlow,
  type ExistingOrderReviewView,
  type ReviewableProductView,
} from "./review-form";
import "../review.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Write a review | IQON",
  description: "Share your honest perspective on your recent IQON order.",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

type ReviewRouteProps = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ product?: string; rating?: string }>;
};

export default async function ReviewTokenPage({ params, searchParams }: ReviewRouteProps) {
  const [{ token }, query] = await Promise.all([params, searchParams]);
  const secret = reviewTokenSecret(process.env);
  const verified = verifyReviewToken(token, secret);

  if (!verified.ok) {
    const expired = verified.reason === "expired";
    return (
      <main id="main" className="review-collect-page section-pad">
        <div className="review-collect-shell">
          <section className="review-thankyou-card" aria-labelledby="review-invalid-heading">
            <p className="eyebrow">Customer reviews</p>
            <h1 id="review-invalid-heading">
              {expired ? "This review link has expired." : "This review link is not active."}
            </h1>
            <p className="review-thankyou-copy">
              {expired
                ? "Review links remain active for 120 days after an order ships. If you need assistance with an order, our care team is happy to help."
                : "Please check that you opened the full link from your IQON email, or reach out to our care team if you need a hand."}
            </p>
            <div className="review-thankyou-actions">
              <Link className="under-link" href="/help">
                <span>Questions &amp; care</span>
                <ArrowUpRight size={15} />
              </Link>
              <Link className="under-link" href="/collections/all">
                <span>Explore the collection</span>
                <ArrowUpRight size={15} />
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  const catalogProducts: ReviewableProductView[] = verified.productIds.flatMap((handle) => {
    const p = findProduct(handle) ?? legacySkincareProduct(handle);
    if (!p) return [];
    return [
      {
        productId: p.id,
        name: p.name,
        category: p.category,
        size: p.size,
        image: p.image,
      },
    ];
  });

  if (!catalogProducts.length) {
    return (
      <main id="main" className="review-collect-page section-pad">
        <div className="review-collect-shell">
          <section className="review-thankyou-card">
            <p className="eyebrow">Customer reviews</p>
            <h1>We could not find products for this link.</h1>
            <div className="review-thankyou-actions">
              <Link className="under-link" href="/collections/all">
                <span>Explore the collection</span>
                <ArrowUpRight size={15} />
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  let defaultDisplayName = "";
  let existingReviews: ExistingOrderReviewView[] = [];
  if (isDatabaseConfigured()) {
    try {
      const store = prismaReviewDataStore(prisma);
      const [recipient, priorRows] = await Promise.all([
        store.getOrderRecipientContext(verified.orderId),
        store.listReviewsForOrder(verified.orderId),
      ]);
      defaultDisplayName = recipient?.defaultDisplayName ?? "";
      existingReviews = priorRows.map((row) => ({
        productId: row.productId,
        rating: row.rating,
        title: row.title,
        body: row.body,
        displayName: row.displayName,
        status: row.status,
      }));
    } catch {
      // Render the form cleanly even if optional prefill lookup fails; submission validates DB durability.
    }
  }

  const parsedRating = Number(query.rating);
  const initialRating =
    Number.isInteger(parsedRating) && parsedRating >= 1 && parsedRating <= 5
      ? parsedRating
      : undefined;

  const requestedProduct =
    typeof query.product === "string" && catalogProducts.some((p) => p.productId === query.product)
      ? query.product
      : undefined;

  // Put the product tapped in the email first so mobile users see it immediately above the fold.
  const orderedProducts = requestedProduct
    ? [
        ...catalogProducts.filter((p) => p.productId === requestedProduct),
        ...catalogProducts.filter((p) => p.productId !== requestedProduct),
      ]
    : catalogProducts;

  return (
    <main id="main" className="review-collect-page section-pad">
      <ReviewCollectionFlow
        token={token}
        products={orderedProducts}
        initialProductId={requestedProduct}
        initialRating={initialRating}
        defaultDisplayName={defaultDisplayName}
        existingReviews={existingReviews}
      />
    </main>
  );
}
