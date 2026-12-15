import { PRIVATE_HEADERS } from "./private-response";
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[c]!);
}
export const PRIVATE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
/** The hidden form token is sensitive bearer authority. Escaping is not encryption/redaction. */
export function privateDocument(content: string, status = 200): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Customer reviews | IQON</title><script src="/review/private-form.js"></script><link rel="stylesheet" href="/review/private.css"></head><body><main id="main" class="review-collect-page section-pad"><div class="review-collect-shell">${content}</div></main></body></html>`, {status, headers:{...PRIVATE_HEADERS, "Content-Type":"text/html; charset=utf-8", "Content-Security-Policy":PRIVATE_CSP}});
}
export function privateMessage(heading: string, copy: string, status = 200): Response {
  return privateDocument(`<section class="review-thankyou-card"><p class="eyebrow">Customer reviews</p><h1>${escapeHtml(heading)}</h1><p class="review-thankyou-copy">${escapeHtml(copy)}</p><div class="review-thankyou-actions"><a class="under-link" href="/help">Questions &amp; care ↗</a><a class="under-link" href="/collections/all">Explore the collection ↗</a></div></section>`, status);
}
export function reviewLanding(): Response {
  return privateMessage("Open the link from your IQON email.", "For your privacy, review and email preference pages only open from the personal link in your IQON email. Please tap that link again to continue.");
}
