/**
 * One-off CLI to inspect or enqueue past eligible IQON Daily orders for review requests.
 *
 * Defaults strictly to DRY RUN and prints aggregate counts only (zero customer PII).
 *
 * Usage:
 *   node --import tsx scripts/backfill-review-requests.ts [--since-days 90] [--max 500]
 *   node --import tsx scripts/backfill-review-requests.ts --apply [--since-days 90]
 */
import { isDatabaseConfigured } from "../lib/db/database";
import { prisma } from "../lib/db/prisma";
import { runReviewBackfill } from "../lib/reviews/backfill";
import { REVIEW_MAX_SHIPMENT_AGE_DAYS } from "../lib/reviews/config";
import { fetchShopifyHistoricalOrders } from "../lib/reviews/shopify-orders";
import { prismaReviewDataStore } from "../lib/reviews/store";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};

if (args.includes("--help") || args.includes("-h")) {
  console.log(
    [
      "Usage: node --import tsx scripts/backfill-review-requests.ts [--since-days 90] [--max 500] [--apply]",
      "",
      "Defaults to dry-run mode (read-only, prints counts only).",
      "Pass --apply to write eligible backfill seed rows into supplements_transactional_emails.",
      "No emails are sent by this script.",
    ].join("\n"),
  );
  process.exit(0);
}

const apply = args.includes("--apply");
const sinceDays = Number(flag("--since-days") ?? REVIEW_MAX_SHIPMENT_AGE_DAYS);
const maxOrders = Number(flag("--max") ?? 500);

if (!Number.isInteger(sinceDays) || sinceDays <= 0 || sinceDays > 365) {
  console.error("Invalid --since-days (must be an integer between 1 and 365).");
  process.exit(1);
}
if (!Number.isInteger(maxOrders) || maxOrders <= 0 || maxOrders > 5000) {
  console.error("Invalid --max (must be an integer between 1 and 5000).");
  process.exit(1);
}
if (!isDatabaseConfigured()) {
  console.error("SUPPLEMENTS_DATABASE_URL is required to run backfill.");
  process.exit(1);
}

try {
  const report = await runReviewBackfill({
    dryRun: !apply,
    sinceDays,
    maxOrders,
    reviewStore: prismaReviewDataStore(prisma),
    fetchHistoricalOrders: fetchShopifyHistoricalOrders,
  });
  console.log(JSON.stringify(report, null, 2));
} finally {
  await prisma.$disconnect();
}
