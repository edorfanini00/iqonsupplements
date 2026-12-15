-- Rollback for 20261215000000_supplements_funnel_daily_counts. Run only after FUNNEL_COUNTS_ENABLED is unset.
-- Not applied by `prisma migrate deploy`. After running it, also remove the migration record so a later deploy can re-apply:
--   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261215000000_supplements_funnel_daily_counts';
DROP TABLE IF EXISTS "supplements_funnel_daily_counts";
