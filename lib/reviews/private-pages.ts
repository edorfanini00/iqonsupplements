import { findProduct } from "../catalog";
import { legacySkincareProduct } from "../new-skincare";
import { reviewTokenSecret, type Env } from "./config";
import { REVIEW_MAX_BODY_CHARS, REVIEW_MAX_DISPLAY_NAME_CHARS, REVIEW_MAX_TITLE_CHARS, REVIEW_MIN_BODY_CHARS } from "./constants";
import { escapeHtml as e, privateDocument, privateMessage } from "./private-document";
import type { ReviewDataStore } from "./store";
import { reviewTelemetry } from "./telemetry";
import { verifyReviewToken, verifyUnsubscribeToken } from "./token";
export interface PrivatePageDeps { env: Env; store: () => ReviewDataStore | null; now?: number; productLookup?: (id: string) => ReturnType<typeof findProduct> }
export async function reviewPage(token: string, query: URLSearchParams, deps: PrivatePageDeps): Promise<Response> {
  const verified=verifyReviewToken(token, reviewTokenSecret(deps.env), deps.now);
  if(!verified.ok) return privateMessage(verified.reason === "expired" ? "This review link has expired." : "This review link is not active.", verified.reason === "expired" ? "Review links remain active for 120 days after an order ships. If you need assistance with an order, our care team is happy to help." : "Please check that you opened the full link from your IQON email, or reach out to our care team if you need a hand.");
  const products=verified.productIds.flatMap(id=>{const p=deps.productLookup ? deps.productLookup(id) : findProduct(id)??legacySkincareProduct(id);return p?[p]:[];});
  if(!products.length) return privateMessage("We could not find products for this link.", "Please contact our care team for help.");
  const requested=query.get("product");
  products.sort((a,b)=>Number(b.id===requested)-Number(a.id===requested));
  try {
    const store=deps.store();
    if(!store) return privateMessage("Reviews are temporarily unavailable.", "Please reopen your email link and try again later.",503);
    const [recipient,rows]=await Promise.all([store.getOrderRecipientContext(verified.orderId),store.listReviewsForOrder(verified.orderId)]);
    const prior=rows.filter(r=>products.some(p=>p.id===r.productId));
    const parsed=Number(query.get("rating"));
    const tappedRating=Number.isInteger(parsed)&&parsed>=1&&parsed<=5?parsed:0;
    const displayName=prior.find(r=>r.displayName)?.displayName||recipient?.defaultDisplayName||"";
    const sections=products.map((p,index)=>{
      const saved=prior.find(r=>r.productId===p.id);
      const rating=saved?.rating ?? (index===0?tappedRating:0);
      const showSaved=!!saved && !(index===0&&tappedRating&&saved.status!=="rejected");
      const image=/^\/images\/[a-zA-Z0-9_./-]+$/.test(p.image)?p.image:"";
      return `<section id="product-${index}" class="review-product-section">
      <div class="review-thankyou-card saved-review"${showSaved?"":" hidden"}><h2 tabindex="-1">${saved?.status==="rejected"?"This review can no longer be edited.":"Thank you for sharing your perspective."}</h2><p class="review-thankyou-copy saved-status">${saved?.status==="published"?"Your review is now published on the product page.":saved?.status==="rejected"?"Please contact our care team if you need help.":"Your review has been received and will appear after a routine content check."}</p><div class="review-submitted-preview"><h3 class="saved-title">${e(saved?.title)}</h3><p class="saved-body">${e(saved?.body)}</p><span class="saved-name">${e(saved?.displayName)}</span></div>${saved?.status==="rejected"?"":'<button type="button" class="quiet-button edit-review">Edit review</button>'}</div>
      <form class="review-card review-form" method="post" action="/api/reviews/submit"${showSaved?" hidden":""}>
      <input type="hidden" name="token" value="${e(token)}"><input type="hidden" name="productId" value="${e(p.id)}">
      <div class="review-product-banner">${image?`<div class="review-product-thumb"><img src="${e(image)}" alt="${e(p.name)}" width="76" height="92"></div>`:""}<div class="review-product-meta"><p class="eyebrow">${e(p.category)}</p><h2>${e(p.name)}</h2><p>${e(p.size)}</p></div></div>
      <p class="review-form-alert" role="alert" tabindex="-1" hidden></p>
      <fieldset class="review-field"><legend>Your rating</legend><div class="review-star-picker">${[1,2,3,4,5].map(n=>`<label class="rating-choice"><input type="radio" name="rating" value="${n}" aria-label="${n} ${n===1?"star":"stars"}" required${rating===n?" checked":""}><span aria-hidden="true">${n} ★</span></label>`).join("")}</div></fieldset>
      <div class="review-field"><label for="title-${index}">Headline <span class="review-field-optional">Optional</span></label><input class="review-input" id="title-${index}" name="title" maxlength="${REVIEW_MAX_TITLE_CHARS}" value="${e(saved?.title)}"></div>
      <div class="review-field"><label for="body-${index}">Your review</label><textarea class="review-textarea" id="body-${index}" name="body" required minlength="${REVIEW_MIN_BODY_CHARS}" maxlength="${REVIEW_MAX_BODY_CHARS}">${e(saved?.body)}</textarea><p class="review-field-hint">At least ${REVIEW_MIN_BODY_CHARS} characters. Please keep personal information out of your review.</p></div>
      <div class="review-field"><label for="name-${index}">Display name</label><input class="review-input" id="name-${index}" name="displayName" required maxlength="${REVIEW_MAX_DISPLAY_NAME_CHARS}" value="${e(displayName)}"></div>
      <button type="submit" class="button button-dark review-submit-btn" disabled>Submit review</button><p class="review-honest-note">Every review is published, good or bad, subject to our content guidelines.</p></form></section>`;
    }).join("");
    return privateDocument(`<header class="review-collect-header"><p class="eyebrow">Verified purchase</p><h1>Share your experience.</h1><p class="review-collect-intro">Your honest perspective helps others choose with clarity. Every review is published, good or bad.</p></header><noscript><p>Enable JavaScript to submit a review. You can still read your existing review here.</p></noscript>${products.length>1?`<nav class="review-product-tabs" aria-label="Order products">${products.map((p,i)=>`<a class="review-product-tab" href="#product-${i}">${e(p.name)}</a>`).join("")}</nav>`:""}${sections}<div class="review-thankyou-actions"><a href="/collections/all">Shop again ↗</a><a href="/help">Questions &amp; care ↗</a></div>`);
  } catch {
    reviewTelemetry()({event:"review_page_failed"});
    return privateMessage("Reviews are temporarily unavailable.", "Please reopen your email link and try again later.",503);
  }
}
export function unsubscribePage(token: string, deps: Pick<PrivatePageDeps,"env"|"now">): Response {
  const verified=verifyUnsubscribeToken(token,reviewTokenSecret(deps.env),deps.now);
  if(!verified.ok) return privateMessage("This unsubscribe link is not valid.", "If you would like us to stop sending review emails, reply to any IQON email and our care team will take care of it right away.");
  return privateDocument(`<section class="review-thankyou-card"><p class="eyebrow">Email preferences</p><h1 tabindex="-1">Stop review emails?</h1><p class="review-thankyou-copy">Confirm below and we will stop sending you emails that ask for a product review. Order and shipping confirmations are not affected.</p><p role="alert" class="review-form-alert" tabindex="-1" hidden></p><form class="unsubscribe-form" method="post" action="/api/reviews/unsubscribe"><input type="hidden" name="token" value="${e(token)}"><div class="review-thankyou-actions"><button type="submit" class="button button-dark">Confirm unsubscribe</button></div></form><div class="review-thankyou-actions"><a href="/">Return to IQON ↗</a></div></section>`);
}
