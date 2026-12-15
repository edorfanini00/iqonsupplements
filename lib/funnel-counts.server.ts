// Server side of the first-party daily funnel counts. Stores only (date, handle, step, count).
// No IP, user agent, URL, query, referrer, click ID, cookie or body is stored or logged.
import type { PrismaClient } from "@prisma/client";
import { isFunnelHandle, isFunnelStep, type FunnelStep } from "./funnel-counts";

type Env = Record<string, string | undefined>;
export type FunnelRow = { date: string; handle: string; step: FunnelStep; count: number };
export interface FunnelStore {
  increment(date: string, handle: string, step: FunnelStep): Promise<void>;
  daily(from: string, to: string): Promise<FunnelRow[]>;
}

/** Off unless explicitly enabled. Absent, empty or any other value means off. */
export const funnelCountsEnabled = (env: Env = process.env) => env.FUNNEL_COUNTS_ENABLED === "1";

export const MAX_FUNNEL_BODY_BYTES = 256;
export const MAX_FUNNEL_RANGE_DAYS = 366;
// Checked in memory only; the user agent is never stored. A missing UA is treated as a bot.
const BOT_UA = /bot|crawl|spider|slurp|scrap|headless|lighthouse|pagespeed|phantom|selenium|puppeteer|playwright|webdriver|preview|facebookexternalhit|embedly|curl|wget|python|httpclient|okhttp|axios|node-fetch|undici|go-http|java\/|libwww|ruby|perl|php|postman|insomnia/i;
export const isBotUserAgent = (ua: string | null) => !ua || ua.length > 512 || BOT_UA.test(ua);

const NO_CONTENT_HEADERS = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" };
const noContent = () => new Response(null, { status: 204, headers: NO_CONTENT_HEADERS });

// Repo convention for same-origin browser POSTs (cart, reviews, Meta Shop bridge).
function sameOriginJson(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  try {
    if (request.headers.get("origin") !== new URL(request.url).origin) return false;
  } catch {
    return false;
  }
  return /^application\/json(\s*;|$)/i.test(request.headers.get("content-type") ?? "");
}

async function boundedText(request: Request, maxBytes: number): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= maxBytes)) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return null; }
}

/** Reads only `handle` and `step`; every other field is ignored and never stored. */
export function parseFunnelEvent(text: string): { handle: string; step: FunnelStep } | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { handle, step } = value as Record<string, unknown>;
  return isFunnelHandle(handle) && isFunnelStep(step) ? { handle, step } : null;
}

export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

/** POST /api/funnel. Always 204, so the response is not an oracle for validation or storage. */
export async function handleFunnelIngest(request: Request, deps: { env: Env; store: FunnelStore | null; now?: () => Date }): Promise<Response> {
  if (!funnelCountsEnabled(deps.env) || !deps.store) return noContent();
  if (request.method !== "POST" || !sameOriginJson(request) || isBotUserAgent(request.headers.get("user-agent"))) return noContent();
  let event: ReturnType<typeof parseFunnelEvent> = null;
  try {
    const text = await boundedText(request, MAX_FUNNEL_BODY_BYTES);
    event = text === null ? null : parseFunnelEvent(text);
  } catch {
    event = null;
  }
  if (!event) return noContent();
  try {
    await deps.store.increment(utcDay(deps.now?.() ?? new Date()), event.handle, event.step);
  } catch (error) {
    // A fixed message and error code only: never the request, body or query parameters.
    const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code).slice(0, 16) : "unknown";
    console.error(`[api/funnel] count not stored (${code})`);
  }
  return noContent();
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
function validDay(value: string | null): string | null {
  if (!value || !DAY_PATTERN.test(value)) return null;
  const at = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(at.getTime()) && utcDay(at) === value ? value : null;
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_CONTENT_HEADERS });

/** GET /api/funnel/daily?from=YYYY-MM-DD&to=YYYY-MM-DD (UTC days, inclusive), admin session only. */
export async function handleFunnelRead(request: Request, deps: { store: FunnelStore | null; authorize: () => Promise<unknown> }): Promise<Response> {
  const session = await deps.authorize();
  if (session instanceof Response) return session;
  if (!session) return json({ ok: false, error: "Unauthorized" }, 401);
  const params = new URL(request.url).searchParams;
  const from = validDay(params.get("from")), to = validDay(params.get("to"));
  if (!from || !to || from > to) return json({ ok: false, error: "Use from and to as YYYY-MM-DD, from on or before to." }, 400);
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (span > MAX_FUNNEL_RANGE_DAYS) return json({ ok: false, error: `Request at most ${MAX_FUNNEL_RANGE_DAYS} days.` }, 400);
  if (!deps.store) return json({ ok: false, error: "Database unavailable." }, 503);
  try {
    return json({ ok: true, from, to, rows: await deps.store.daily(from, to) });
  } catch {
    return json({ ok: false, error: "Funnel counts are unavailable." }, 503);
  }
}

export function prismaFunnelStore(db: PrismaClient): FunnelStore {
  return {
    async increment(date, handle, step) {
      // One atomic statement: concurrent requests for the same key never lose an increment.
      await db.$executeRaw`INSERT INTO "supplements_funnel_daily_counts" ("date", "handle", "step", "count")
        VALUES (${date}::date, ${handle}, ${step}, 1)
        ON CONFLICT ("date", "handle", "step") DO UPDATE SET "count" = "supplements_funnel_daily_counts"."count" + 1`;
    },
    async daily(from, to) {
      return db.$queryRaw<FunnelRow[]>`SELECT to_char("date", 'YYYY-MM-DD') AS "date", "handle", "step", "count"
        FROM "supplements_funnel_daily_counts" WHERE "date" BETWEEN ${from}::date AND ${to}::date
        ORDER BY "date", "handle", "step"`;
    },
  };
}
