import { jsonNoCache } from "@/lib/api-cache-headers";
import { prisma } from "@/lib/db/prisma";
import { isDatabaseConfigured } from "@/lib/db/database";
import { lifecycleConfig } from "@/lib/lifecycle/config";
import { runLifecycleJob } from "@/lib/lifecycle/job";
import { shopifyDeliveryLookup } from "@/lib/lifecycle/delivery";
import { prismaLifecycleStore } from "@/lib/lifecycle/store";
import { resendSender } from "@/lib/orders/webhooks/sender";
import { prismaTransactionalEmailStore } from "@/lib/orders/webhooks/store";
import { verifyCronAuthorization } from "@/lib/reviews/job";
import { prismaReviewDataStore } from "@/lib/reviews/store";
import { shopifyAdminOrderStatusLookup } from "@/lib/reviews/shopify-orders";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  if (!verifyCronAuthorization(request)) return jsonNoCache({ ok: false }, { status: 401 });
  const cfg = lifecycleConfig(process.env);
  if (!cfg.usage && !cfg.reminders) return jsonNoCache({ usageEnabled: false, remindersEnabled: false, sentUsage: 0, sentReminders: 0 });
  if (!isDatabaseConfigured()) return jsonNoCache({ ok: false }, { status: 503 });
  const result = await runLifecycleJob({ env: process.env, store: prismaLifecycleStore(prisma), ledger: prismaTransactionalEmailStore(prisma),
    reviews: prismaReviewDataStore(prisma), sender: resendSender(process.env), deliveryLookup: shopifyDeliveryLookup(), statusLookup: shopifyAdminOrderStatusLookup() });
  return jsonNoCache(result.body, { status: result.status });
}
