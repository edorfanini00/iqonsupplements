-- First-party daily funnel step totals for the IQON Daily storefront (measurement option (a)).
-- Aggregates only: no visitor, session, request, device, location or click data.
-- Reversible: see down.sql in this directory (drops this table only).
CREATE TABLE "supplements_funnel_daily_counts" (
  "date" DATE NOT NULL,
  "handle" TEXT NOT NULL CHECK (char_length("handle") <= 100 AND "handle" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  "step" TEXT NOT NULL CHECK ("step" IN ('landing', 'product_view', 'add_to_cart', 'handoff_click')),
  "count" INTEGER NOT NULL DEFAULT 0 CHECK ("count" >= 0),
  CONSTRAINT "supplements_funnel_daily_counts_pkey" PRIMARY KEY ("date", "handle", "step")
);
