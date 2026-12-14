/**
 * Daily scheduled job for IQON Daily post-purchase review-request and reminder emails.
 *
 * Lives under `/api/jobs/review-requests` (NOT `/api/cron/*`, which `proxy.ts` blocks
 * with 410 because Health owns affiliate scheduled jobs).
 *
 * Invoked daily by Vercel Cron with `Authorization: Bearer <CRON_SECRET>`.
 * Sending is gated by kill switch `REVIEW_REQUESTS_ENABLED=true` (off by default).
 */
import { jsonNoCache } from "@/lib/api-cache-headers";
import { isDatabaseConfigured } from "@/lib/db/database";
import { prisma } from "@/lib/db/prisma";
import { storefrontImageLookup } from "@/lib/orders/emails/images";
import { resendSender } from "@/lib/orders/webhooks/sender";
import { prismaTransactionalEmailStore } from "@/lib/orders/webhooks/store";
import { reviewBrandConfig } from "@/lib/reviews/config";
import { runReviewRequestsJob, verifyCronAuthorization } from "@/lib/reviews/job";
import { shopifyAdminOrderStatusLookup } from "@/lib/reviews/shopify-orders";
import { prismaReviewDataStore } from "@/lib/reviews/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

export async function GET(request: Request) {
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
}
