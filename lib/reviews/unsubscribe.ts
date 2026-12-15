import { privateMethodNotAllowed } from "./private-response";
import { isDatabaseConfigured } from "../db/database";
import { readLimitedBody } from "../orders/webhooks/handler";
import { prisma } from "../db/prisma";
import { reviewTokenSecret, type Env } from "./config";
import { prismaReviewDataStore, type ReviewDataStore } from "./store";
import { verifyUnsubscribeToken } from "./token";

const HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

export interface UnsubscribeHandlerDeps {
  env?: Env;
  reviewStore?: ReviewDataStore | null;
  now?: () => number;
}

export const UNSUBSCRIBE_MAX_BODY_BYTES = 8192;
const UNSUBSCRIBE_READ_DEADLINE_MS = 1_500;

type TokenRead = { ok: true; token: string } | { ok: false; status: 408 | 413 };

async function readTokenFromRequest(request: Request): Promise<TokenRead> {
  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim();
  if (queryToken) return { ok: true, token: queryToken };

  const contentType = request.headers.get("content-type") ?? "";
  const isJson = /application\/json/i.test(contentType);
  const isForm = /application\/x-www-form-urlencoded/i.test(contentType);
  if (!isJson && !isForm) return { ok: true, token: "" };

  // Bounded read: never buffer more than 8 KB or wait longer than 1.5 s for a body.
  const read = await readLimitedBody(request, UNSUBSCRIBE_MAX_BODY_BYTES, UNSUBSCRIBE_READ_DEADLINE_MS);
  if (!read.ok) return { ok: false, status: read.status === 413 ? 413 : 408 };
  const raw = read.body.toString("utf8");

  if (isJson) {
    try {
      const parsed = JSON.parse(raw) as { token?: unknown };
      if (typeof parsed?.token === "string") return { ok: true, token: parsed.token.trim() };
    } catch {
      // ignore invalid body
    }
    return { ok: true, token: "" };
  }
  return { ok: true, token: new URLSearchParams(raw).get("token")?.trim() ?? "" };
}

export async function handleUnsubscribePost(
  request: Request,
  deps: UnsubscribeHandlerDeps = {},
): Promise<Response> {
  if (request.method !== "POST") return privateMethodNotAllowed();
  const env = deps.env ?? process.env;
  const store =
    deps.reviewStore !== undefined
      ? deps.reviewStore
      : isDatabaseConfigured()
        ? prismaReviewDataStore(prisma)
        : null;
  const secret = reviewTokenSecret(env);

  if (!secret || !store) {
    return Response.json(
      { ok: false, error: "Unsubscribe is temporarily unavailable." },
      { status: 503, headers: HEADERS },
    );
  }

  const read = await readTokenFromRequest(request);
  if (!read.ok) {
    return Response.json(
      { ok: false, error: read.status === 413 ? "Request too large." : "Request timed out." },
      { status: read.status, headers: HEADERS },
    );
  }
  const verified = verifyUnsubscribeToken(read.token, secret, (deps.now ?? Date.now)());
  if (!verified.ok) {
    return Response.json(
      { ok: false, error: "Invalid or expired unsubscribe link." },
      { status: 400, headers: HEADERS },
    );
  }

  const context = await store.getOrderRecipientContext(verified.orderId);
  await store.suppressReviewEmails({
    orderId: verified.orderId,
    emailHash: context?.emailHash ?? null,
    source: "one_click_post",
  });

  return Response.json({ ok: true, unsubscribed: true }, { status: 200, headers: HEADERS });
}
