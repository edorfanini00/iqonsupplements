/**
 * Customer review-request and review-reminder emails.
 *
 * Reuses `shell()` and brand tokens from `lib/orders/emails/layout.ts` so review
 * mail shares the exact palette, typography, dark-mode classes, and 600px table
 * geometry of IQON order and shipping confirmation emails.
 *
 * Copy rules enforced here and by unit tests:
 * - Never spell the brand "ReviveX".
 * - Zero dash/hyphen punctuation characters anywhere in customer-facing copy.
 * - Zero health, disease, efficacy, or medical claims.
 * - Zero discounts, coupons, or incentives for leaving a review.
 */
import { escapeHtml } from "../orders/emails/format";
import {
  CARD,
  INK,
  LINE,
  MUTED,
  PAPER,
  TILE,
  button,
  eyebrow,
  heading,
  lineItemPlaceholder,
  paragraph,
  sectionTitle,
  shell,
  spacer,
  supportBlock,
  supportText,
} from "../orders/emails/layout";
import type { EmailBrandConfig, RenderedEmail } from "../orders/emails/types";
import { BUSINESS_MAILING_ADDRESS, reviewBrandConfig } from "./config";

const SANS = "Inter,'Helvetica Neue',Helvetica,Arial,sans-serif";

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
      return `${gapCell}<td width="40" height="38" align="center" valign="middle" class="bg-tile b-line" bgcolor="${PAPER}" style="width:40px;height:38px;background:${PAPER};border:1px solid ${LINE};border-radius:3px;">
<a href="${href}" target="_blank" aria-label="${label}" title="${label}" class="t-ink" style="display:block;width:40px;line-height:38px;text-align:center;font-family:Arial,sans-serif;font-size:18px;color:${INK};text-decoration:none;">&#9733;</a>
</td>`;
    })
    .join("");

  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="224" style="width:224px;">
<tr>${cells}</tr>
<tr><td colspan="9" style="padding-top:6px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="224" style="width:224px;">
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
  const rows = products
    .map((product, index) => {
      const title = stripDashes(product.title) || "IQON product";
      const variant = cleanVariantTitle(product.variantTitle);
      const img = product.imageUrl || lineItemPlaceholder(brand);
      const border = index === 0 ? "" : `border-top:1px solid ${LINE};`;
      const productHref = escapeHtml(`${origin}/review/${encodeURIComponent(token)}?product=${encodeURIComponent(product.productId)}`);
      return `<tr>
<td class="thumb b-line" valign="top" width="72" style="width:72px;padding:20px 0;${border}">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td class="bg-tile" bgcolor="${TILE}" style="background:${TILE};border-radius:3px;">
<a href="${productHref}" target="_blank" style="display:block;"><img src="${escapeHtml(img)}" width="72" height="90" alt="${escapeHtml(title)}" style="width:72px;height:90px;border-radius:3px;object-fit:cover;font-family:${SANS};font-size:11px;color:${MUTED};"></a>
</td></tr></table>
</td>
<td class="b-line" valign="top" style="padding:20px 0 20px 16px;${border}">
<p class="t-ink" style="margin:0 0 4px 0;font-family:${SANS};font-size:15px;line-height:22px;font-weight:500;color:${INK};">${escapeHtml(title)}</p>
${variant ? `<p class="t-muted" style="margin:0 0 10px 0;font-family:${SANS};font-size:13px;line-height:19px;color:${MUTED};">${escapeHtml(variant)}</p>` : `<div style="height:8px;line-height:8px;font-size:0;">&nbsp;</div>`}
${renderStarBar(origin, token, product.productId, title)}
</td>
</tr>`;
    })
    .join("\n");

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="b-line" style="border-top:1px solid ${LINE};border-bottom:1px solid ${LINE};">${rows}</table>`;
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
      title = name
        ? `How is your ${singleProduct} going, ${name}?`
        : `How is your ${singleProduct} going?`;
      intro =
        "You have had a little time with your order. Tap a star below to rate it in one tap, or add a few words on the next page.";
    } else {
      subject = name
        ? `How is your recent IQON order going, ${name}?`
        : "How is your recent IQON order going?";
      title = name
        ? `How is your IQON routine going, ${name}?`
        : "How is your IQON routine going?";
      intro =
        "You have had a little time with your recent order. Tap a star on any product below to rate it in one tap, or share a few words on the next page.";
    }
    preheader = `Tap a star to share your honest take. ${HONEST_PUBLICATION_NOTE}`;
  } else {
    subject = "Quick one about your IQON order";
    preheader = `Tap a star to leave a quick rating. ${HONEST_PUBLICATION_NOTE}`;
    title = name ? `A quick follow up, ${name}.` : "A quick follow up on your order.";
    intro =
      "If you have a moment to share how your recent order went, tap a star below. This is our final note about this order.";
  }

  const body = [
    eyebrow(`Order ${orderLabel}`),
    heading(title),
    paragraph(intro, { last: true }),
    spacer(28),
    sectionTitle(input.products.length === 1 ? "Tap a star to rate" : "Your products"),
    spacer(8),
    renderProductRows(input.products, origin, input.reviewToken, brand),
    spacer(28),
    button(reviewPageUrl, "Write a review"),
    spacer(14),
    `<p class="t-muted" style="margin:0;font-family:${SANS};font-size:13px;line-height:20px;color:${MUTED};">${escapeHtml(HONEST_PUBLICATION_NOTE)}</p>`,
    spacer(36),
    supportBlock(brand),
  ].join("\n");

  const html = shell({
    title: subject,
    preheader,
    body,
    brand,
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
