import { reviewTelemetry } from "./telemetry";
export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
};
export function privateMethodNotAllowed(): Response {
  return new Response(null, {status:405, headers:{...PRIVATE_HEADERS, Allow:"POST"}});
}
export async function privateRouteBoundary(event: "review_job_failed" | "review_submit_failed" | "review_unsubscribe_failed", action: () => Promise<Response>): Promise<Response> {
  try { return await action(); } catch {
    reviewTelemetry()({event});
    return Response.json({ok:false, error:"temporarily_unavailable", message:"This service is temporarily unavailable. Please try again later."}, {status:503, headers:PRIVATE_HEADERS});
  }
}
