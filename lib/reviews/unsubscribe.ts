import { isDatabaseConfigured } from "../db/database";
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

async function readTokenFromRequest(request: Request): Promise<string> {
  const url = new URL(request.url);
  const queryToken = url.searchParams.get("token")?.trim();
  if (queryToken) return queryToken;

  const contentType = request.headers.get("content-type") ?? "";
  if (/application\/json/i.test(contentType)) {
    const raw = await request.text().catch(() => "");
    if (raw.length <= 8192) {
      try {
        const parsed = JSON.parse(raw) as { token?: unknown };
        if (typeof parsed?.token === "string") return parsed.token.trim();
      } catch {
        // ignore invalid body
      }
    }
  } else if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    const raw = await request.text().catch(() => "");
    if (raw.length <= 8192) {
      const params = new URLSearchParams(raw);
      const t = params.get("token")?.trim();
      if (t) return t;
    }
  }
  return "";
}

export async function handleUnsubscribePost(
  request: Request,
  deps: UnsubscribeHandlerDeps = {},
): Promise<Response> {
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

  const token = await readTokenFromRequest(request);
  const verified = verifyUnsubscribeToken(token, secret, (deps.now ?? Date.now)());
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
