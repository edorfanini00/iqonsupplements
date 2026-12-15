/** RFC8058 mailbox POSTs and explicit native confirmation forms; GET never suppresses. */
import { privateRouteBoundary, privateMethodNotAllowed } from "@/lib/reviews/private-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return privateRouteBoundary("review_unsubscribe_failed", async () => {
    const { handleUnsubscribePost } = await import("@/lib/reviews/unsubscribe");
    return handleUnsubscribePost(request);
  });
}

export const GET = privateMethodNotAllowed;
export const HEAD = privateMethodNotAllowed;
export const OPTIONS = privateMethodNotAllowed;
export const PUT = privateMethodNotAllowed;
export const PATCH = privateMethodNotAllowed;
export const DELETE = privateMethodNotAllowed;
