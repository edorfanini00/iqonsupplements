/**
 * Authenticated local/operator CLI for moderating pending customer reviews
 * in compliance with FTC 16 CFR Part 465.
 *
 * IQON Daily has no local admin web auth (affiliate admin auth lives on IQON Health
 * and `proxy.ts` relays `/api/affiliates/*` there; `SUPPLEMENTS_DATABASE_URL` holds
 * only Daily's storefront tables). Per architecture policy, moderation runs through
 * this audited CLI directly against `SUPPLEMENTS_DATABASE_URL`.
 *
 * Rejection requires an explicit objective content reason from:
 *   profanity_or_harassment | personal_data | off_topic | spam | disease_or_medical_claim
 *
 * Usage:
 *   node --import tsx scripts/moderate-reviews.ts list [--status pending|published|rejected]
 *   node --import tsx scripts/moderate-reviews.ts approve <reviewId>
 *   node --import tsx scripts/moderate-reviews.ts reject <reviewId> --reason <objective_reason>
 */
import { isDatabaseConfigured } from "../lib/db/database";
import { prisma } from "../lib/db/prisma";
import {
  OBJECTIVE_REJECTION_REASONS,
  isObjectiveRejectionReason,
  prismaReviewDataStore,
  type ReviewStatus,
} from "../lib/reviews/store";

const args = process.argv.slice(2);
const command = args[0];
const flag = (name: string): string | undefined => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};

function printUsage(exitCode = 0): never {
  const out = exitCode === 0 ? console.log : console.error;
  out(
    [
      "Usage:",
      "  node --import tsx scripts/moderate-reviews.ts list [--status pending|published|rejected] [--limit 50]",
      "  node --import tsx scripts/moderate-reviews.ts approve <reviewId>",
      `  node --import tsx scripts/moderate-reviews.ts reject <reviewId> --reason <${OBJECTIVE_REJECTION_REASONS.join("|")}>`,
      "",
      "FTC 16 CFR 465 compliance: never reject a review based on star rating or negative sentiment.",
    ].join("\n"),
  );
  process.exit(exitCode);
}

if (!command || command === "--help" || command === "-h") {
  printUsage(0);
}

if (!isDatabaseConfigured()) {
  console.error("SUPPLEMENTS_DATABASE_URL is required.");
  process.exit(1);
}

const store = prismaReviewDataStore(prisma);

try {
  if (command === "list") {
    const rawStatus = flag("--status") ?? "pending";
    if (rawStatus !== "all" && !["pending", "published", "rejected"].includes(rawStatus)) {
      console.error(`Invalid --status "${rawStatus}". Use pending, published, rejected, or all.`);
      process.exit(1);
    }
    const limit = Number(flag("--limit") ?? 50);
    const items = await store.listModerationQueue({
      status: rawStatus === "all" ? undefined : (rawStatus as ReviewStatus),
      limit: Number.isInteger(limit) && limit > 0 ? limit : 50,
    });
    console.log(
      JSON.stringify(
        {
          count: items.length,
          reviews: items.map((r) => ({
            id: r.id,
            productId: r.productId,
            rating: r.rating,
            status: r.status,
            moderationFlags: r.moderationFlags,
            rejectionReason: r.rejectionReason,
            displayName: r.displayName,
            title: r.title,
            body: r.body,
            createdAt: r.createdAt.toISOString(),
            publishedAt: r.publishedAt?.toISOString() ?? null,
          })),
        },
        null,
        2,
      ),
    );
  } else if (command === "approve") {
    const reviewId = args[1];
    if (!reviewId || reviewId.startsWith("--")) printUsage(1);
    const updated = await store.approveReview(reviewId);
    if (!updated) {
      console.error(`Review "${reviewId}" not found.`);
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: "approved",
          id: updated.id,
          productId: updated.productId,
          rating: updated.rating,
          status: updated.status,
          publishedAt: updated.publishedAt?.toISOString() ?? null,
        },
        null,
        2,
      ),
    );
  } else if (command === "reject") {
    const reviewId = args[1];
    const reason = flag("--reason");
    if (!reviewId || reviewId.startsWith("--")) printUsage(1);
    if (!isObjectiveRejectionReason(reason)) {
      console.error(
        `Invalid or missing --reason. Allowed objective reasons: ${OBJECTIVE_REJECTION_REASONS.join(", ")}`,
      );
      process.exit(1);
    }
    const updated = await store.rejectReview(reviewId, reason);
    if (!updated) {
      console.error(`Review "${reviewId}" not found.`);
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          action: "rejected",
          id: updated.id,
          productId: updated.productId,
          rating: updated.rating,
          status: updated.status,
          rejectionReason: updated.rejectionReason,
        },
        null,
        2,
      ),
    );
  } else {
    printUsage(1);
  }
} finally {
  await prisma.$disconnect();
}
