import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";
import { prismaTransactionalEmailStore } from "../../lib/orders/webhooks/store";
import { runReviewRequestsJob } from "../../lib/reviews/job";
import { FakeSender, MemoryStore, type Row } from "../orders/memory";
import { MemoryReviewDataStore, paidLookup, seedShippedOrder } from "./memory";

type StoredRow = Omit<Row, "claimedAt" | "createdAt" | "messageId"> & {
  claimedAt: Date;
  createdAt: Date;
  resendMessageId: string | null;
};
type Fields = Record<string, unknown>;

// Strict synthetic table adapter: run the production store's predicates and writes.
// This proves application transitions, not Postgres locking/transport semantics.
function matches(row: Fields, where: Fields): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return (value as Fields[]).some(part => matches(row, part));
    if (key === "kind_dedupeKey") return matches(row, value as Fields);
    if (value && typeof value === "object" && !(value instanceof Date)) {
      return Object.entries(value).every(([op, operand]) => {
        if (op === "lt") return Number(row[key]) < Number(operand);
        if (op === "gte") return Number(row[key]) >= Number(operand);
        if (op === "in") return (operand as unknown[]).includes(row[key]);
        if (op === "not") return row[key] !== operand;
        throw new Error(`Unsupported predicate: ${op}`);
      });
    }
    return row[key] === value;
  });
}

export async function confirmationFixture(kind: "review_request" | "review_reminder") {
  const orderId = "88000001", day = 86_400_000;
  let now = Date.UTC(2026, 11, 15);
  const rows = new Map<string, StoredRow>();
  const table = {
    async create({ data }: { data: StoredRow }) {
      const key = `${data.kind}:${data.dedupeKey}`;
      if (rows.has(key)) throw Object.assign(new Error("synthetic unique violation"), { code: "P2002" });
      rows.set(key, { ...structuredClone(data), sendUncertain: false, lastError: null, resendMessageId: null });
    },
    async updateMany({ where, data }: { where: Fields; data: Fields }) {
      let count = 0;
      for (const row of rows.values()) if (matches(row, where)) {
        for (const [key, value] of Object.entries(data)) if (value !== undefined) {
          (row as Fields)[key] = value && typeof value === "object" && "increment" in value
            ? Number((row as Fields)[key]) + Number(value.increment) : structuredClone(value);
        }
        count++;
      }
      return { count };
    },
    async findUnique({ where }: { where: Fields }) {
      return structuredClone([...rows.values()].find(row => matches(row, where)) ?? null);
    },
  };
  const emailStore = prismaTransactionalEmailStore({ transactionalEmail: table } as unknown as PrismaClient, () => new Date(now));
  const memory = new MemoryStore(() => now);
  seedShippedOrder(memory, { orderId, email: "synthetic@customer.test", shippedAtMs: now - 20 * day, titles: ["NMN"] });
  const reviewStore = new MemoryReviewDataStore(memory, () => now);
  reviewStore.sendingEnabledAt = new Date(now - 30 * day);
  const sender = new FakeSender();
  const deps = { emailStore, reviewStore, sender, now: () => new Date(now),
    env: { REVIEW_REQUESTS_ENABLED: "true", REVIEW_TOKEN_SECRET: "synthetic-confirmation-secret-long-enough" },
    imageLookup: null, orderStatusLookup: paidLookup(), log: () => {} };
  const sync = () => {
    for (const [key, row] of rows) memory.rows.set(key, {
      ...row, claimedAt: +row.claimedAt, createdAt: +row.createdAt, messageId: row.resendMessageId,
    });
  };
  const run = async () => {
    sync();
    try { return await runReviewRequestsJob(deps); }
    finally { sync(); }
  };
  if (kind === "review_reminder") {
    await run();
    now += 8 * day;
    sender.attempts.length = 0;
    sender.sent.length = 0;
  }
  return { run, emailStore, reviewStore, sender, orderId, advance: (ms: number) => { now += ms; },
    row: () => { const row = rows.get(`${kind}:${orderId}`); assert.ok(row); return row; } };
}
