import { privateRouteBoundary } from "@/lib/reviews/private-response";
/**
 * Daily scheduled job for IQON Daily post-purchase review-request and reminder emails.
 *
 * Lives under `/api/jobs/review-requests` (NOT `/api/cron/*`, which `proxy.ts` blocks
 * with 410 because Health owns affiliate scheduled jobs).
 *
 * Invoked daily by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`.
 * Sending is gated by kill switch `REVIEW_REQUESTS_ENABLED=true` (off by default).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

export async function GET(request: Request) {
  return privateRouteBoundary("review_job_failed", async () => {
    const { jsonNoCache } = await import("@/lib/api-cache-headers");
    const { isDatabaseConfigured } = await import("@/lib/db/database");
    const { prisma } = await import("@/lib/db/prisma");
    const { storefrontImageLookup } = await import("@/lib/orders/emails/images");
    const { resendSender } = await import("@/lib/orders/webhooks/sender");
    const { prismaTransactionalEmailStore } = await import("@/lib/orders/webhooks/store");
    const { reviewBrandConfig } = await import("@/lib/reviews/config");
    const { runReviewRequestsJob, verifyCronAuthorization } = await import("@/lib/reviews/job");
    const { shopifyAdminOrderStatusLookup } = await import("@/lib/reviews/shopify-orders");
    const { prismaReviewDataStore } = await import("@/lib/reviews/store");
    const env = process.env;
    if (!verifyCronAuthorization(request, env)) {
      return jsonNoCache({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const dbConfigured = isDatabaseConfigured();
    const result = await runReviewRequestsJob({
      env,
      emailStore: dbConfigured ? prismaTransactionalEmailStore(prisma) : null,
      reviewStore: dbConfigured ? prismaReviewDataStore(prisma) : null,
      sender: resendSender(env),
      imageLookup: storefrontImageLookup(env),
      orderStatusLookup: shopifyAdminOrderStatusLookup(),
      brand: reviewBrandConfig(env),
    });

    return jsonNoCache(result.body, { status: result.status });
  });
}
