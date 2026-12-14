import { readLimitedBody } from "../orders/webhooks/handler";
import {
  REVIEW_MAX_SUBMIT_BYTES,
  hashRateLimitSubject,
  reviewTokenSecret,
  type Env,
} from "./config";
import { classifyReviewContent, validateReviewSubmission } from "./moderation";
import type { ReviewDataStore } from "./store";
import { verifyReviewToken } from "./token";

export const ORDER_SUBMIT_RATE_LIMIT = { maxCount: 15, windowMs: 60 * 60_000 };
export const IP_SUBMIT_RATE_LIMIT = { maxCount: 20, windowMs: 60 * 60_000 };
export const SUBMIT_READ_DEADLINE_MS = 1500;

const RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
};

export interface SubmitReviewDeps {
  env?: Env;
  reviewStore: ReviewDataStore | null;
  now?: () => number;
  clientIp?: string | null;
  onPublishedChange?: (productId: string) => Promise<void> | void;
}

export function isSameOriginPost(request: Request): boolean {
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin") return false;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export function extractClientIp(request: Request, env: Env = process.env): string | null {
  if (env.VERCEL) {
    return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  }
  return (
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    null
  );
}

function jsonResponse(body: Record<string, unknown>, status: number, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { ...RESPONSE_HEADERS, ...extraHeaders },
  });
}

export async function handleReviewSubmit(request: Request, deps: SubmitReviewDeps): Promise<Response> {
  const env = deps.env ?? process.env;
  const nowMs = (deps.now ?? Date.now)();

  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed", message: "Method not allowed." }, 405);
  }

  if (!isSameOriginPost(request)) {
    return jsonResponse({ ok: false, error: "forbidden", message: "Please refresh the page and try again." }, 403);
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json\b/i.test(contentType)) {
    return jsonResponse({ ok: false, error: "unsupported_media_type", message: "Invalid request format." }, 415);
  }

  const read = await readLimitedBody(request, REVIEW_MAX_SUBMIT_BYTES, SUBMIT_READ_DEADLINE_MS);
  if (!read.ok) {
    const message = read.status === 413 ? "Your review is too long. Please shorten it and try again." : "Request timed out. Please try again.";
    return jsonResponse({ ok: false, error: read.reason, message }, read.status);
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(read.body.toString("utf8"));
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json", message: "Invalid request." }, 400);
  }

  const secret = reviewTokenSecret(env);
  if (!secret || !deps.reviewStore) {
    return jsonResponse(
      { ok: false, error: "not_configured", message: "Reviews are temporarily unavailable. Please try again later." },
      503,
    );
  }

  // Rate limit by hashed IP first (before DB writes) so abusive floods are bounded.
  const ip = deps.clientIp !== undefined ? deps.clientIp : extractClientIp(request, env);
  if (ip) {
    const ipKey = `ip:${hashRateLimitSubject(ip)}`;
    const ipLimit = await deps.reviewStore.checkRateLimit(
      ipKey,
      IP_SUBMIT_RATE_LIMIT.maxCount,
      IP_SUBMIT_RATE_LIMIT.windowMs,
    );
    if (!ipLimit.allowed) {
      return jsonResponse(
        { ok: false, error: "rate_limited", message: "Too many attempts right now. Please wait a little while and try again." },
        429,
        { "Retry-After": String(ipLimit.retryAfterSec) },
      );
    }
  }

  const validated = validateReviewSubmission(rawBody);
  if (!validated.ok) {
    // Still verify token first if token itself was present/invalid so expired links give a clear message.
    const rawToken =
      rawBody && typeof rawBody === "object" && typeof (rawBody as { token?: unknown }).token === "string"
        ? ((rawBody as { token: string }).token).trim()
        : "";
    if (rawToken) {
      const tokenCheck = verifyReviewToken(rawToken, secret, nowMs);
      if (!tokenCheck.ok) {
        return jsonResponse(
          {
            ok: false,
            error: tokenCheck.reason === "expired" ? "token_expired" : "invalid_token",
            message:
              tokenCheck.reason === "expired"
                ? "This review link has expired."
                : "This review link is not valid.",
          },
          401,
        );
      }
    }
    return jsonResponse(
      { ok: false, error: "validation_error", message: validated.message, fields: validated.fields },
      422,
    );
  }

  const { token, productId, rating, title, body, displayName } = validated.data;
  const verified = verifyReviewToken(token, secret, nowMs);
  if (!verified.ok) {
    return jsonResponse(
      {
        ok: false,
        error: verified.reason === "expired" ? "token_expired" : "invalid_token",
        message:
          verified.reason === "expired"
            ? "This review link has expired."
            : "This review link is not valid.",
      },
      401,
    );
  }

  if (!verified.productIds.includes(productId)) {
    return jsonResponse(
      { ok: false, error: "product_not_in_order", message: "That product is not part of this order." },
      403,
    );
  }

  const orderKey = `order:${hashRateLimitSubject(verified.orderId)}`;
  const orderLimit = await deps.reviewStore.checkRateLimit(
    orderKey,
    ORDER_SUBMIT_RATE_LIMIT.maxCount,
    ORDER_SUBMIT_RATE_LIMIT.windowMs,
  );
  if (!orderLimit.allowed) {
    return jsonResponse(
      { ok: false, error: "rate_limited", message: "Too many updates for this order right now. Please try again later." },
      429,
      { "Retry-After": String(orderLimit.retryAfterSec) },
    );
  }

  const classification = classifyReviewContent({ title, body, displayName });
  const upserted = await deps.reviewStore.upsertReview({
    orderId: verified.orderId,
    productId,
    rating,
    title,
    body,
    displayName,
    status: classification.status,
    moderationFlags: classification.flags,
  });

  if (upserted.outcome === "locked_rejected") {
    return jsonResponse(
      {
        ok: false,
        error: "review_locked",
        message: "This review can no longer be edited.",
      },
      409,
    );
  }

  if (upserted.outcome !== "unchanged" && deps.onPublishedChange) {
    try {
      await deps.onPublishedChange(productId);
    } catch {
      // Cache revalidation failure must never fail a committed review write.
    }
  }

  return jsonResponse(
    {
      ok: true,
      idempotent: upserted.outcome === "unchanged",
      updated: upserted.outcome === "updated",
      review: {
        id: upserted.review.id,
        productId: upserted.review.productId,
        rating: upserted.review.rating,
        title: upserted.review.title,
        body: upserted.review.body,
        displayName: upserted.review.displayName,
        status: upserted.review.status,
        verifiedPurchase: upserted.review.verifiedPurchase,
      },
    },
    upserted.outcome === "created" ? 201 : 200,
  );
}
