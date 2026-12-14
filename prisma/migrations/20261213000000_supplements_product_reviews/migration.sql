-- Additive: customer product reviews, review-email opt-out suppressions, and public endpoint rate limits.
-- Internal order_id enforces one review per (order_id, product_id) and suppresses reminders, never exposed publicly.
-- Rollback: revert the application code and leave these additive tables in place. Only if the tables
-- themselves must be removed afterwards:
--   DROP TABLE "supplements_review_rate_limits";
--   DROP TABLE "supplements_review_email_suppressions";
--   DROP TABLE "supplements_product_reviews";

-- CreateTable
CREATE TABLE "supplements_product_reviews" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "verified_purchase" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL,
    "moderation_flags" JSONB,
    "rejection_reason" TEXT,
    "published_at" TIMESTAMP(3),
    "moderated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplements_product_reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "supplements_product_reviews_rating_check" CHECK ("rating" >= 1 AND "rating" <= 5),
    CONSTRAINT "supplements_product_reviews_status_check" CHECK ("status" IN ('pending', 'published', 'rejected'))
);

-- CreateTable
CREATE TABLE "supplements_review_email_suppressions" (
    "id" TEXT NOT NULL,
    "scope_key" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'unsubscribe',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplements_review_email_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplements_review_rate_limits" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "supplements_review_rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "supplements_product_reviews_order_id_product_id_key" ON "supplements_product_reviews"("order_id", "product_id");

-- CreateIndex
CREATE INDEX "supplements_product_reviews_product_id_status_created_at_idx" ON "supplements_product_reviews"("product_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "supplements_product_reviews_status_created_at_idx" ON "supplements_product_reviews"("status", "created_at");

-- CreateIndex
CREATE INDEX "supplements_product_reviews_order_id_idx" ON "supplements_product_reviews"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplements_review_email_suppressions_scope_key_key" ON "supplements_review_email_suppressions"("scope_key");

-- CreateIndex
CREATE INDEX "supplements_review_rate_limits_expires_at_idx" ON "supplements_review_rate_limits"("expires_at");
