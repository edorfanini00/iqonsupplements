/**
 * Customer review-request and review-reminder emails.
 *
 * Uses the premium lifecycle presentation shell. Review tokens, headers and
 * rating paths retain their existing contracts. Order receipts are unchanged.
 *
 * Copy rules enforced here and by unit tests:
 * - Never spell the brand "ReviveX".
 * - Zero dash/hyphen punctuation characters anywhere in customer-facing copy.
 * - Zero health, disease, efficacy, or medical claims.
 * - Zero discounts, coupons, or incentives for leaving a review.
 */
import { escapeHtml } from "../orders/emails/format";
import { CARD, INK, LINE, MUTED, PAPER, SANS, button, eyebrow, heading, paragraph, shell, section, hero, photo, picture } from "../lifecycle/presentation";
import { supportText } from "../orders/emails/layout";
import type { EmailBrandConfig, RenderedEmail } from "../orders/emails/types";
import { BUSINESS_MAILING_ADDRESS, reviewBrandConfig } from "./config";

export const HONEST_PUBLICATION_NOTE = "Every review is published, good or bad.";

export interface ReviewEmailProduct {
  /** Canonical IQON catalog product handle (e.g. "creatine-monohydrate"). */
  productId: string;
  title: string;
  variantTitle?: string | null;
  /** Resolved absolute https image URL (via images.ts). */
  imageUrl?: string | null;
}

export interface ReviewEmailInput {
  orderName: string;
  firstName: string | null;
  products: ReviewEmailProduct[];
  /** Signed HMAC token for `/review/<token>`. Contains zero PII. */
  reviewToken: string;
  /** Signed HMAC token for `/review/unsubscribe/<token>` and RFC 8058 one-click POST. Contains zero PII. */
  unsubscribeToken: string;
}

export interface RenderedReviewEmail extends RenderedEmail {
  headers: Record<string, string>;
  reviewPageUrl: string;
  unsubscribePageUrl: string;
  unsubscribeApiUrl: string;
}

/**
 * Normalizes any hyphens/dashes in dynamic strings (such as SKU titles like
 * "Grass-Fed Collagen Peptides" or customer-entered names) to clean spaces so
 * customer-facing email copy never contains dash characters.
 */
export function stripDashes(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/revivex/gi, "IQON")
    .replace(/[-‐-―−﹘﹣－]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanFirstName(raw: string | null | undefined): string | null {
  const cleaned = stripDashes(raw);
  return cleaned || null;
}

function cleanVariantTitle(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = stripDashes(raw);
  if (!cleaned || cleaned.toLowerCase() === "default title") return null;
  return cleaned;
}

function starUrl(origin: string, token: string, productId: string, rating: 1 | 2 | 3 | 4 | 5): string {
  return `${origin}/review/${encodeURIComponent(token)}?product=${encodeURIComponent(productId)}&rating=${rating}`;
}

function renderStarBar(origin: string, token: string, productId: string, productTitle: string): string {
  const ratings = [1, 2, 3, 4, 5] as const;
  const cells = ratings
    .map((n, idx) => {
      const href = escapeHtml(starUrl(origin, token, productId, n));
      const label = escapeHtml(`Rate ${productTitle} ${n} out of 5 stars`);
      const gapCell =
        idx === 0
          ? ""
          : `<td width="6" style="width:6px;font-size:0;line-height:0;">&nbsp;</td>`;
      return `${gapCell}<td width="48" height="48" align="center" valign="middle">
<a href="${href}" target="_blank" aria-label="${label}" title="${label}" class="rating" style="display:block;width:48px;line-height:48px;text-align:center;font-family:Arial,sans-serif;font-size:17px;color:${INK};background:${PAPER};border:1px solid ${LINE};border-radius:24px;text-decoration:none;">${n} &#9734;</a>
</td>`;
    })
    .join("");

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="272" style="width:272px;">
<tr>${cells}</tr>
<tr><td colspan="9" style="padding-top:6px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="272" style="width:272px;">
<tr>
<td align="left" class="t-muted" style="font-family:${SANS};font-size:11px;line-height:16px;color:${MUTED};">1 star</td>
<td align="right" class="t-muted" style="font-family:${SANS};font-size:11px;line-height:16px;color:${MUTED};">5 stars</td>
</tr>
</table>
</td></tr>
</table>`;
}

function renderProductRows(
  products: ReviewEmailProduct[],
  origin: string,
  token: string,
  brand: EmailBrandConfig,
): string {
  return products.map((product, index) => {
    const title = stripDashes(product.title) || "IQON product";
    const variant = cleanVariantTitle(product.variantTitle);
    const productHref = escapeHtml(`${origin}/review/${encodeURIComponent(token)}?product=${encodeURIComponent(product.productId)}`);
    const image = photo(brand, product.productId);
    return `${index > 1 && image ? `<tr><td>${picture(image)}</td></tr>` : ""}${section([
      `<h2 class="h2 t-ink" style="margin:0 0 8px;font-family:${SANS};font-size:24px;line-height:30px;font-weight:500;letter-spacing:-0.5px;color:${INK};"><a href="${productHref}" target="_blank" class="t-ink" style="color:${INK};text-decoration:none;">${escapeHtml(title)}</a></h2>`,
      variant ? paragraph(variant, true) : "",
      renderStarBar(origin, token, product.productId, title),
    ].join("\n"), index % 2 === 0 ? "white" : "soft")}`;
  }).join("\n");
}

function footerExtra(brand: EmailBrandConfig, unsubscribePageUrl: string): string {
  const support = escapeHtml(brand.supportEmail);
  return `<p class="t-muted" style="margin:12px 0 0 0;font-family:${SANS};font-size:12px;line-height:18px;color:${MUTED};">${escapeHtml(BUSINESS_MAILING_ADDRESS)}<br>Support: <a href="mailto:${support}" class="t-muted" style="color:${MUTED};text-decoration:underline;">${support}</a> &nbsp;&middot;&nbsp; <a href="${escapeHtml(unsubscribePageUrl)}" target="_blank" class="t-muted" style="color:${MUTED};text-decoration:underline;">Unsubscribe from review emails</a></p>`;
}

function textProductsBlock(products: ReviewEmailProduct[], origin: string, token: string): string {
  return products
    .map((product) => {
      const title = stripDashes(product.title) || "IQON product";
      const variant = cleanVariantTitle(product.variantTitle);
      const lines = [
        `${title}${variant ? ` (${variant})` : ""}`,
        `  Rate 5 stars: ${starUrl(origin, token, product.productId, 5)}`,
        `  Rate 4 stars: ${starUrl(origin, token, product.productId, 4)}`,
        `  Rate 3 stars: ${starUrl(origin, token, product.productId, 3)}`,
        `  Rate 2 stars: ${starUrl(origin, token, product.productId, 2)}`,
        `  Rate 1 star:  ${starUrl(origin, token, product.productId, 1)}`,
      ];
      return lines.join("\n");
    })
    .join("\n\n");
}

function buildReviewEmail(
  input: ReviewEmailInput,
  variant: "request" | "reminder",
  brand: EmailBrandConfig,
): RenderedReviewEmail {
  const origin = brand.assetOrigin.replace(/\/$/, "");
  const name = cleanFirstName(input.firstName);
  const orderLabel = stripDashes(input.orderName) || "your IQON order";
  const singleProduct = input.products.length === 1 ? stripDashes(input.products[0]?.title) : null;

  const reviewPageUrl = `${origin}/review/${encodeURIComponent(input.reviewToken)}`;
  const unsubscribePageUrl = `${origin}/review/unsubscribe/${encodeURIComponent(input.unsubscribeToken)}`;
  const unsubscribeApiUrl = `${origin}/api/reviews/unsubscribe?token=${encodeURIComponent(input.unsubscribeToken)}`;

  let subject: string;
  let preheader: string;
  let title: string;
  let intro: string;

  if (variant === "request") {
    if (singleProduct) {
      subject = name
        ? `How is your IQON ${singleProduct} going, ${name}?`
        : `How is your IQON ${singleProduct} going?`;
      title = name ? `How is it going, ${name}?` : "How is it going?";
      intro =
        "Tap a star to rate your product, or add a few words on the next page.";
    } else {
      subject = name
        ? `How is your recent IQON order going, ${name}?`
        : "How is your recent IQON order going?";
      title = name ? `Your honest take, ${name}.` : "Your honest take.";
      intro =
        "Tap a star on each product to rate it, or share a few words on the next page.";
    }
    preheader = `Tap a star to share your honest take. ${HONEST_PUBLICATION_NOTE}`;
  } else {
    subject = "Quick one about your IQON order";
    preheader = `Tap a star to leave a quick rating. ${HONEST_PUBLICATION_NOTE}`;
    title = name ? `A quick follow up, ${name}.` : "A quick follow up on your order.";
    intro =
      "Tap a star to share your experience. This is our final note about this order.";
  }

  const body = [
    section(eyebrow(`Order ${orderLabel}`) + heading(title)),
    hero(brand, input.products.map(p => p.productId)),
    section(paragraph(intro) + button(reviewPageUrl, "Write a review")),
    renderProductRows(input.products, origin, input.reviewToken, brand),
    section(paragraph(HONEST_PUBLICATION_NOTE, true)),
  ].join("\n");

  const html = shell({
    title: subject, preheader, body, brand,
    purpose: variant === "request" ? "Your review" : "One last note",
    footerExtraHtml: footerExtra(brand, unsubscribePageUrl),
  });

  const text = [
    `Order ${orderLabel}`,
    "",
    title,
    "",
    intro,
    "",
    input.products.length === 1 ? "TAP A STAR TO RATE" : "YOUR PRODUCTS",
    "",
    textProductsBlock(input.products, origin, input.reviewToken),
    "",
    `Write a review: ${reviewPageUrl}`,
    "",
    HONEST_PUBLICATION_NOTE,
    "",
    supportText(brand),
    "",
    "IQON Supplements & Skincare",
    BUSINESS_MAILING_ADDRESS,
    brand.siteUrl,
    `Unsubscribe from review emails: ${unsubscribePageUrl}`,
  ].join("\n");

  const headers: Record<string, string> = {
    "List-Unsubscribe": `<${unsubscribeApiUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };

  return {
    subject,
    preheader,
    html,
    text,
    headers,
    reviewPageUrl,
    unsubscribePageUrl,
    unsubscribeApiUrl,
  };
}

export function renderReviewRequestEmail(
  input: ReviewEmailInput,
  brand: EmailBrandConfig = reviewBrandConfig({}),
): RenderedReviewEmail {
  return buildReviewEmail(input, "request", brand);
}

export function renderReviewReminderEmail(
  input: ReviewEmailInput,
  brand: EmailBrandConfig = reviewBrandConfig({}),
): RenderedReviewEmail {
  return buildReviewEmail(input, "reminder", brand);
}

// Re-export CARD so callers/tests have the shared card constant if needed.
export { CARD };
