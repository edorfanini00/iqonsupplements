import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { VerifiedDelivery } from "./delivery";
import type { DeliveredProduct } from "./products";
import { CONSENT_VERSION, reminderWindow } from "./config";
export interface Selection { product: DeliveredProduct; start: string; due: string }
export interface Preference {
  id: string; order_id: string; fulfillment_id: string; email_hash: string; delivery: VerifiedDelivery;
  status: "unselected" | "opted_in" | "opted_out"; version: number;
  selection: Selection | null; due_at: Date | null;
}
export interface LifecycleStore {
  scanOrders(since: Date, futureCutoff?: Date): Promise<string[]>;
  advanceScan(last: string): Promise<void>;
  ensure(delivery: VerifiedDelivery, emailHash: string): Promise<Preference>;
  get(id: string): Promise<Preference | null>;
  due(now: Date, activation: Date | null): Promise<Preference[]>;
  checked(id: string, now: Date): Promise<void>;
  suppressed(hash: string): Promise<boolean>;
  suppress(hash: string): Promise<void>;
  consent(id: string, version: number, selection: Selection, now: Date): Promise<boolean>;
}
export function prismaLifecycleStore(db: PrismaClient): LifecycleStore {
  return {
    async scanOrders(since, futureCutoff) {
      const cutoff = (futureCutoff ?? since).toISOString();
      const rows = await db.$queryRaw<{ order_id: string }[]>`SELECT DISTINCT o.order_id FROM supplements_transactional_emails o
        WHERE o.order_id IS NOT NULL AND (
          (o.kind = 'order_observation' AND o.status = 'observed'
            AND o.created_at >= (${cutoff}::timestamptz AT TIME ZONE 'UTC')
            AND (o.created_at >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC') OR EXISTS (
              SELECT 1 FROM supplements_transactional_emails f WHERE f.order_id = o.order_id
                AND f.kind = 'fulfillment_observation' AND f.status = 'observed'
                AND f.updated_at >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')
            )))
          OR (${!futureCutoff} AND o.kind = 'order_confirmation' AND o.created_at >= (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC'))
        )
        AND o.order_id > COALESCE((SELECT after_id FROM supplements_lifecycle_scan WHERE id = 'usage'), '')
        ORDER BY o.order_id LIMIT 25`;
      return rows.map(r => r.order_id);
    },
    async advanceScan(last) {
      await db.$executeRaw`INSERT INTO supplements_lifecycle_scan (id, after_id) VALUES ('usage', ${last})
        ON CONFLICT (id) DO UPDATE SET after_id = EXCLUDED.after_id`;
    },
    async ensure(delivery, hash) {
      const id = randomUUID();
      await db.$executeRaw`INSERT INTO supplements_lifecycle_preferences (id, order_id, fulfillment_id, email_hash, delivery)
        VALUES (${id}, ${delivery.orderId}, ${delivery.fulfillmentId}, ${hash}, ${JSON.stringify(delivery)}::jsonb)
        ON CONFLICT (fulfillment_id) DO NOTHING`;
      const rows = await db.$queryRaw<Preference[]>`SELECT * FROM supplements_lifecycle_preferences WHERE fulfillment_id = ${delivery.fulfillmentId}`;
      return rows[0];
    },
    async get(id) {
      const rows = await db.$queryRaw<Preference[]>`SELECT * FROM supplements_lifecycle_preferences WHERE id = ${id}`;
      return rows[0] ?? null;
    },
    async due(now, activation) {
      const window = reminderWindow(now, activation);
      if (!window) return [];
      return db.$queryRaw<Preference[]>`SELECT p.* FROM supplements_lifecycle_preferences p WHERE status = 'opted_in' AND due_at >= (${window.start}::timestamptz AT TIME ZONE 'UTC') AND due_at <= (${window.end}::timestamptz AT TIME ZONE 'UTC')
        AND NOT EXISTS (SELECT 1 FROM supplements_transactional_emails e WHERE e.kind = 'lifecycle_reminder' AND e.dedupe_key = p.id AND e.status IN ('sent','skipped','sent_unconfirmed'))
        AND NOT EXISTS (SELECT 1 FROM supplements_lifecycle_suppressions s WHERE s.email_hash = p.email_hash)
        ORDER BY checked_at NULLS FIRST, due_at, id LIMIT 25`;
    },
    async checked(id, now) {
      await db.$executeRaw`UPDATE supplements_lifecycle_preferences SET checked_at = ${now} WHERE id = ${id}`;
    },
    async suppressed(hash) {
      const rows = await db.$queryRaw<{ email_hash: string }[]>`SELECT email_hash FROM supplements_lifecycle_suppressions WHERE email_hash = ${hash}`;
      return rows.length > 0;
    },
    async suppress(hash) {
      await db.$transaction(async tx => {
        await tx.$executeRaw`INSERT INTO supplements_lifecycle_suppressions (email_hash) VALUES (${hash}) ON CONFLICT DO NOTHING`;
        await tx.$executeRaw`UPDATE supplements_lifecycle_preferences SET status = 'opted_out', version = version + 1, due_at = NULL WHERE email_hash = ${hash} AND status <> 'opted_out'`;
      });
    },
    async consent(id, version, selection, now) {
      // The schema stores UTC wall time in TIMESTAMP(3); do not let the database
      // session timezone shift the customer's requested calendar date.
      const due = new Date(`${selection.due}T00:00:00.000Z`);
      const count = await db.$executeRaw`UPDATE supplements_lifecycle_preferences p SET status = 'opted_in', version = version + 1,
        selection = ${JSON.stringify(selection)}::jsonb, due_at = (${due}::timestamptz AT TIME ZONE 'UTC'), consented_at = ${now}, consent_version = ${CONSENT_VERSION}
        WHERE p.id = ${id} AND p.version = ${version} AND p.status <> 'opted_out'
        AND NOT EXISTS (SELECT 1 FROM supplements_lifecycle_suppressions s WHERE s.email_hash = p.email_hash)
        AND NOT EXISTS (SELECT 1 FROM supplements_transactional_emails e WHERE e.kind = 'lifecycle_reminder' AND e.dedupe_key = p.id)`;
      return count === 1;
    },
  };
}
