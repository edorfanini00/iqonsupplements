import { randomUUID } from "node:crypto";

const EVENTS = new Set(["not_configured", "shopify_order_status_lookup_failed", "storefront_image_lookup_failed", "skipped", "resend_idempotent_conflict", "sent", "send_failed", "review_job_completed", "review_job_dry_run", "review_job_failed", "review_submit_failed", "review_unsubscribe_failed", "review_page_failed"]);
const REASONS = new Set(["missing_database", "missing_review_token_secret", "missing_resend", "missing_shopify_admin", "shopify_lookup_failed", "unsubscribed", "already_reviewed"]);
const COUNTS = new Set(["attempt", "count", "durationMs", "scannedOrders", "eligibleRequests", "eligibleReminders", "sentRequests", "sentReminders", "failedSends"]);
const BOOLEANS = new Set(["enabled", "ok", "retryable", "uncertain", "duplicateAtResend"]);
const PROVIDER_NAMES = ["validation_error", "invalid_parameter", "missing_required_field", "invalid_attachment", "invalid_idempotency_key", "missing_api_key", "invalid_api_key", "restricted_api_key", "invalid_from_address", "invalid_access", "invalid_region", "security_error", "monthly_quota_exceeded", "daily_quota_exceeded", "rate_limit_exceeded", "not_found", "method_not_allowed", "application_error", "internal_server_error", "concurrent_idempotent_requests", "invalid_idempotent_request"] as const;
export const SAFE_SEND_ERRORS = new Set<string>([...PROVIDER_NAMES.map(n=>`resend_${n}`), "resend_timeout", "resend_exception", "resend_unknown_error", "send_exception", "sender_unknown_error", "review_persistence_failed"]);
export function safeSenderError(value: unknown): string {
  return typeof value === "string" && SAFE_SEND_ERRORS.has(value) ? value : "sender_unknown_error";
}
/** One random run ID, never supplied by callers or derived from a recipient. Unknown fields/values are dropped. */
export function reviewTelemetry(sink: (event: Record<string, unknown>) => void = e => console.info("[review-requests]", JSON.stringify(e))) {
  const runId = randomUUID();
  return (input: Record<string, unknown>): void => {
    if (typeof input.event !== "string" || !EVENTS.has(input.event)) return;
    const out: Record<string, unknown> = {event: input.event, runId};
    for (const [key,value] of Object.entries(input)) {
      if (COUNTS.has(key) && typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000) out[key]=value;
      else if (BOOLEANS.has(key) && typeof value === "boolean") out[key]=value;
      else if (key === "reason" && typeof value === "string" && REASONS.has(value)) out.reason=value;
      else if (key === "kind" && (value === "review_request" || value === "review_reminder")) out.channel=value;
      else if (key === "treatedAs" && (value === "sent" || value === "uncertain")) out.treatedAs=value;
      else if (key === "error" && typeof value === "string" && SAFE_SEND_ERRORS.has(value)) out.error=value;
    }
    // A failing observer must not alter delivery/claim semantics or surface its own arbitrary exception.
    try { sink(out); } catch { /* telemetry is best effort */ }
  };
}
