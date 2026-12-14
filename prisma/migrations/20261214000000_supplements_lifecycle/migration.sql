CREATE TABLE "supplements_lifecycle_preferences" (
  "id" TEXT PRIMARY KEY,
  "order_id" TEXT NOT NULL,
  "fulfillment_id" TEXT NOT NULL UNIQUE,
  "email_hash" TEXT NOT NULL,
  "delivery" JSONB NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'unselected' CHECK ("status" IN ('unselected', 'opted_in', 'opted_out')),
  "version" INTEGER NOT NULL DEFAULT 0,
  "selection" JSONB,
  "consented_at" TIMESTAMP(3),
  "consent_version" TEXT,
  "due_at" TIMESTAMP(3),
  "checked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "supplements_lifecycle_preferences_due_idx" ON "supplements_lifecycle_preferences" ("status", "due_at");
CREATE INDEX "supplements_lifecycle_preferences_email_idx" ON "supplements_lifecycle_preferences" ("email_hash");
CREATE TABLE "supplements_lifecycle_suppressions" (
  "email_hash" TEXT PRIMARY KEY,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "supplements_lifecycle_scan" (
  "id" TEXT PRIMARY KEY,
  "after_id" TEXT NOT NULL DEFAULT ''
);
