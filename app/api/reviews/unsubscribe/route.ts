/**
 * One-click unsubscribe endpoint for IQON review emails.
 *
 * Supports RFC 8058 automated one-click POST (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`)
 * from Gmail, Apple Mail, Yahoo, and explicit JSON/form POST from `/review/unsubscribe/<token>`.
 */
import { handleUnsubscribePost } from "@/lib/reviews/unsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return handleUnsubscribePost(request);
}
