import { createHmac, timingSafeEqual } from "node:crypto";
import { findProduct } from "../catalog";
import { isLegacySkincareHandle } from "../skincare-identity";
import {
  DAY_MS,
  MIN_TOKEN_SECRET_LENGTH,
  REVIEW_TOKEN_TTL_DAYS,
  REVIEW_UNSUBSCRIBE_TOKEN_TTL_DAYS,
} from "./config";

/**
 * Signed URL tokens for `/review/<token>` and `/review/unsubscribe/<token>`.
 *
 * Security & privacy properties:
 * - Signed payloads are readable, not encrypted. They omit email/name but contain
 *   linkable numeric `oid` (Shopify order id), catalog product handles `prd`,
 *   purpose discriminator `p` ("review" vs "unsub"), and Unix epoch `iat`/`exp`.
 * - The entire token is sensitive bearer authority; URLs may be retained by the platform.
 * - Signed with HMAC-SHA256 using server-only `REVIEW_TOKEN_SECRET`.
 * - Fails closed when the secret is missing or shorter than MIN_TOKEN_SECRET_LENGTH.
 * - Constant-time signature verification on fixed 32-byte digests.
 */

interface ReviewTokenPayloadV1 {
  v: 1;
  p: "review";
  oid: string;
  prd: string[];
  iat: number;
  exp: number;
}

interface UnsubscribeTokenPayloadV1 {
  v: 1;
  p: "unsub";
  oid: string;
  iat: number;
  exp: number;
}

export type TokenVerifyFailureReason =
  | "not_configured"
  | "malformed"
  | "invalid_signature"
  | "wrong_purpose"
  | "expired"
  | "invalid_payload";

export type ReviewTokenVerifyResult =
  | {
      ok: true;
      orderId: string;
      productIds: string[];
      issuedAtMs: number;
      expiresAtMs: number;
    }
  | { ok: false; reason: TokenVerifyFailureReason };

export type UnsubscribeTokenVerifyResult =
  | {
      ok: true;
      orderId: string;
      issuedAtMs: number;
      expiresAtMs: number;
    }
  | { ok: false; reason: TokenVerifyFailureReason };

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const ORDER_ID_RE = /^\d{1,20}$/;

export function isKnownReviewableProductHandle(handle: string): boolean {
  if (!handle || typeof handle !== "string") return false;
  return !!findProduct(handle) || isLegacySkincareHandle(handle);
}

function validSecret(secret: string | null | undefined): string | null {
  const s = secret?.trim();
  if (!s || s.length < MIN_TOKEN_SECRET_LENGTH) return null;
  return s;
}

function computeSignature(payloadB64: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payloadB64, "utf8").digest();
}

function encodeSignedToken(payload: ReviewTokenPayloadV1 | UnsubscribeTokenPayloadV1, secret: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = computeSignature(payloadB64, secret).toString("base64url");
  return `${payloadB64}.${sigB64}`;
}

function verifyRawEnvelope(
  token: string,
  secret: string | null | undefined,
): { ok: true; payload: Record<string, unknown> } | { ok: false; reason: TokenVerifyFailureReason } {
  const key = validSecret(secret);
  if (!key) return { ok: false, reason: "not_configured" };
  if (typeof token !== "string" || token.length < 20 || token.length > 4096) {
    return { ok: false, reason: "malformed" };
  }
  const parts = token.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64 || !BASE64URL_RE.test(payloadB64) || !BASE64URL_RE.test(sigB64)) {
    return { ok: false, reason: "malformed" };
  }
  // Base64url of 32 bytes without padding is always 43 characters.
  if (sigB64.length !== 43) return { ok: false, reason: "invalid_signature" };
  const actualSig = Buffer.from(sigB64, "base64url");
  const expectedSig = computeSignature(payloadB64, key);
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return { ok: false, reason: "invalid_signature" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid_payload" };
  }
  return { ok: true, payload: parsed as Record<string, unknown> };
}

export function signReviewToken(
  input: {
    orderId: string;
    productIds: string[];
    issuedAtMs?: number;
    ttlDays?: number;
  },
  secret: string | null | undefined,
): string {
  const key = validSecret(secret);
  if (!key) throw new Error("REVIEW_TOKEN_SECRET is not configured");
  if (!ORDER_ID_RE.test(input.orderId)) throw new Error("Invalid orderId for review token");
  const uniqueProducts = [...new Set(input.productIds.filter(isKnownReviewableProductHandle))];
  if (!uniqueProducts.length || uniqueProducts.length > 30) {
    throw new Error("Review token requires at least one valid catalog product");
  }
  const ttlDays = input.ttlDays ?? REVIEW_TOKEN_TTL_DAYS;
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) throw new Error("Invalid token TTL");
  const issuedAtMs = input.issuedAtMs ?? Date.now();
  const iat = Math.floor(issuedAtMs / 1000);
  const exp = Math.floor((issuedAtMs + ttlDays * DAY_MS) / 1000);
  return encodeSignedToken(
    {
      v: 1,
      p: "review",
      oid: input.orderId,
      prd: uniqueProducts,
      iat,
      exp,
    },
    key,
  );
}

export function verifyReviewToken(
  token: string,
  secret: string | null | undefined,
  nowMs: number = Date.now(),
): ReviewTokenVerifyResult {
  const envelope = verifyRawEnvelope(token, secret);
  if (!envelope.ok) return envelope;
  const { payload } = envelope;
  if (payload.v !== 1) return { ok: false, reason: "invalid_payload" };
  if (payload.p !== "review") return { ok: false, reason: "wrong_purpose" };
  if (typeof payload.oid !== "string" || !ORDER_ID_RE.test(payload.oid)) {
    return { ok: false, reason: "invalid_payload" };
  }
  if (
    !Array.isArray(payload.prd) ||
    payload.prd.length === 0 ||
    payload.prd.length > 30 ||
    !payload.prd.every((item): item is string => typeof item === "string" && isKnownReviewableProductHandle(item))
  ) {
    return { ok: false, reason: "invalid_payload" };
  }
  if (
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= payload.iat
  ) {
    return { ok: false, reason: "invalid_payload" };
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec >= payload.exp) return { ok: false, reason: "expired" };
  return {
    ok: true,
    orderId: payload.oid,
    productIds: [...new Set(payload.prd)],
    issuedAtMs: payload.iat * 1000,
    expiresAtMs: payload.exp * 1000,
  };
}

export function signUnsubscribeToken(
  input: {
    orderId: string;
    issuedAtMs?: number;
    ttlDays?: number;
  },
  secret: string | null | undefined,
): string {
  const key = validSecret(secret);
  if (!key) throw new Error("REVIEW_TOKEN_SECRET is not configured");
  if (!ORDER_ID_RE.test(input.orderId)) throw new Error("Invalid orderId for unsubscribe token");
  const ttlDays = input.ttlDays ?? REVIEW_UNSUBSCRIBE_TOKEN_TTL_DAYS;
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) throw new Error("Invalid token TTL");
  const issuedAtMs = input.issuedAtMs ?? Date.now();
  const iat = Math.floor(issuedAtMs / 1000);
  const exp = Math.floor((issuedAtMs + ttlDays * DAY_MS) / 1000);
  return encodeSignedToken(
    {
      v: 1,
      p: "unsub",
      oid: input.orderId,
      iat,
      exp,
    },
    key,
  );
}

export function verifyUnsubscribeToken(
  token: string,
  secret: string | null | undefined,
  nowMs: number = Date.now(),
): UnsubscribeTokenVerifyResult {
  const envelope = verifyRawEnvelope(token, secret);
  if (!envelope.ok) return envelope;
  const { payload } = envelope;
  if (payload.v !== 1) return { ok: false, reason: "invalid_payload" };
  if (payload.p !== "unsub") return { ok: false, reason: "wrong_purpose" };
  if (typeof payload.oid !== "string" || !ORDER_ID_RE.test(payload.oid)) {
    return { ok: false, reason: "invalid_payload" };
  }
  if (
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp) ||
    payload.exp <= payload.iat
  ) {
    return { ok: false, reason: "invalid_payload" };
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec >= payload.exp) return { ok: false, reason: "expired" };
  return {
    ok: true,
    orderId: payload.oid,
    issuedAtMs: payload.iat * 1000,
    expiresAtMs: payload.exp * 1000,
  };
}
