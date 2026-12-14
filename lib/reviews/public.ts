import { unstable_cache } from "next/cache";
import { products, type Category } from "../catalog";
import { isDatabaseConfigured } from "../db/database";
import { prisma } from "../db/prisma";
import { customerReviews, type CustomerReview } from "../reviews";
import { prismaReviewDataStore, type ReviewDataStore, type StoredProductReview } from "./store";

/**
 * Maps an internal `StoredProductReview` DB row to the public `CustomerReview` shape.
 * Internal `orderId`, `moderationFlags`, and `rejectionReason` are strictly excluded.
 */
export function toPublicCustomerReview(row: StoredProductReview): CustomerReview {
  const clampedRating = Math.max(1, Math.min(5, Math.round(row.rating))) as 1 | 2 | 3 | 4 | 5;
  const dateSource = row.publishedAt ?? row.createdAt;
  return {
    id: row.id,
    productId: row.productId,
    author: row.displayName,
    rating: clampedRating,
    title: row.title,
    text: row.body,
    date: dateSource.toISOString().slice(0, 10),
    verifiedPurchase: row.verifiedPurchase,
  };
}

export async function queryPublishedReviewsFromStore(
  store: ReviewDataStore,
  opts: { productId?: string; category?: Category; limit?: number } = {},
): Promise<CustomerReview[]> {
  let productIds: string[] | undefined;
  if (!opts.productId && opts.category) {
    productIds = products.filter((p) => p.category === opts.category).map((p) => p.id);
    if (!productIds.length) return [];
  }
  const rows = await store.listPublishedReviews({
    productId: opts.productId,
    productIds,
    limit: opts.limit ?? 200,
  });
  return rows.map(toPublicCustomerReview);
}

const cachedReadPublishedReviews = unstable_cache(
  async (productId: string, category: string, limit: number): Promise<CustomerReview[]> => {
    const store = prismaReviewDataStore(prisma);
    return queryPublishedReviewsFromStore(store, {
      productId: productId || undefined,
      category: (category || undefined) as Category | undefined,
      limit,
    });
  },
  ["iqon-published-product-reviews-v1"],
  { revalidate: 60, tags: ["product-reviews"] },
);

/**
 * Server-side published review reader with 60s revalidation + tag invalidation.
 * Gracefully degrades to the static fallback (`customerReviews`, empty in prod)
 * when `SUPPLEMENTS_DATABASE_URL` is unset or temporarily unreachable so a review
 * DB outage can never break product pages or checkout.
 */
export async function getPublishedReviews(
  opts: { productId?: string; category?: Category; limit?: number } = {},
): Promise<CustomerReview[]> {
  if (!isDatabaseConfigured()) {
    return customerReviews.filter(
      (r) =>
        (!opts.productId || r.productId === opts.productId) &&
        (!opts.category || products.some((p) => p.id === r.productId && p.category === opts.category)),
    );
  }
  const limit = opts.limit ?? 200;
  try {
    return await cachedReadPublishedReviews(opts.productId ?? "", opts.category ?? "", limit);
  } catch {
    // Fallback outside Next incremental cache context (e.g. standalone node --test scripts)
    try {
      return await queryPublishedReviewsFromStore(prismaReviewDataStore(prisma), opts);
    } catch (error) {
      console.warn(
        "[reviews] failed to load published reviews; falling back to empty list",
        error instanceof Error ? error.name : "unknown",
      );
      return [];
    }
  }
}
