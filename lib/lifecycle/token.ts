import { createHmac, timingSafeEqual } from "node:crypto";
import { DAY } from "./config";
export type Purpose = "lifecycle-preferences" | "lifecycle-unsubscribe";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function signLifecycleToken(id: string, purpose: Purpose, secret: string, now = Date.now()) {
  if (!ID.test(id) || secret.length < 32 || !Number.isFinite(now)) throw new Error("Invalid token configuration");
  // Random preference reference only: no email, order ID or product details in the URL.
  const body = Buffer.from(JSON.stringify({ v: 1, p: purpose, id, iat: Math.floor(now / 1000), exp: Math.floor((now + (purpose === "lifecycle-preferences" ? 180 : 730) * DAY) / 1000) })).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
export function verifyLifecycleToken(token: string, purpose: Purpose, secret: string | null, now = Date.now()): string | null {
  if (!secret || secret.length < 32 || token.length > 1024) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p)) || parts[1].length !== 43) return null;
  const sig = Buffer.from(parts[1], "base64url"), expected = createHmac("sha256", secret).update(parts[0]).digest();
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[0], "base64url").toString());
    const sec = Math.floor(now / 1000);
    return p.v === 1 && p.p === purpose && typeof p.id === "string" && ID.test(p.id) && Number.isSafeInteger(p.iat) && Number.isSafeInteger(p.exp) && p.iat <= sec && p.exp > sec && p.exp > p.iat && p.exp - p.iat <= 730 * 86400 ? p.id : null;
  } catch { return null; }
}
