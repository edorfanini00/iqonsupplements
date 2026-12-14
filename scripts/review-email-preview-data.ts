/**
 * Realistic synthetic data for previewing the review-request and review-reminder
 * emails: real IQON catalog products, real email product JPGs, and synthetic
 * signed HMAC tokens (signed with a clearly labeled preview-only secret, never
 * a production key).
 */
import { catalogImageForHandle } from "../lib/orders/emails/images";
import type { EmailBrandConfig } from "../lib/orders/emails/types";
import {
  renderReviewReminderEmail,
  renderReviewRequestEmail,
  type RenderedReviewEmail,
  type ReviewEmailProduct,
} from "../lib/reviews/emails";
import { signReviewToken, signUnsubscribeToken } from "../lib/reviews/token";

const PREVIEW_ONLY_SECRET = "preview-only-synthetic-secret-not-used-in-production";
const FIXED_ISSUED_AT_MS = Date.UTC(2026, 11, 13, 14, 0, 0);

export interface ReviewEmailPreview {
  slug: string;
  email: RenderedReviewEmail;
}

export function buildReviewEmailPreviews(brand: EmailBrandConfig): ReviewEmailPreview[] {
  const twoProducts: ReviewEmailProduct[] = [
    {
      productId: "creatine-monohydrate",
      title: "Creatine Monohydrate",
      variantTitle: "281 g",
      imageUrl: catalogImageForHandle("creatine-monohydrate", brand),
    },
    {
      productId: "hydra-c-ferulic-serum",
      title: "Hydra C + Ferulic Serum",
      variantTitle: "30 mL",
      imageUrl: catalogImageForHandle("hydra-c-ferulic-serum", brand),
    },
  ];

  const singleProduct: ReviewEmailProduct[] = [twoProducts[0]];

  const twoProductToken = signReviewToken(
    {
      orderId: "6123456789012",
      productIds: twoProducts.map((p) => p.productId),
      issuedAtMs: FIXED_ISSUED_AT_MS,
    },
    PREVIEW_ONLY_SECRET,
  );
  const twoProductUnsubToken = signUnsubscribeToken(
    { orderId: "6123456789012", issuedAtMs: FIXED_ISSUED_AT_MS },
    PREVIEW_ONLY_SECRET,
  );

  const singleProductToken = signReviewToken(
    {
      orderId: "6123456789013",
      productIds: ["creatine-monohydrate"],
      issuedAtMs: FIXED_ISSUED_AT_MS,
    },
    PREVIEW_ONLY_SECRET,
  );
  const singleProductUnsubToken = signUnsubscribeToken(
    { orderId: "6123456789013", issuedAtMs: FIXED_ISSUED_AT_MS },
    PREVIEW_ONLY_SECRET,
  );

  return [
    {
      slug: "review-request",
      email: renderReviewRequestEmail(
        {
          orderName: "#1042",
          firstName: "Sam",
          products: twoProducts,
          reviewToken: twoProductToken,
          unsubscribeToken: twoProductUnsubToken,
        },
        brand,
      ),
    },
    {
      slug: "review-request-single",
      email: renderReviewRequestEmail(
        {
          orderName: "#1043",
          firstName: "Sam",
          products: singleProduct,
          reviewToken: singleProductToken,
          unsubscribeToken: singleProductUnsubToken,
        },
        brand,
      ),
    },
    {
      slug: "review-reminder",
      email: renderReviewReminderEmail(
        {
          orderName: "#1043",
          firstName: "Sam",
          products: singleProduct,
          reviewToken: singleProductToken,
          unsubscribeToken: singleProductUnsubToken,
        },
        brand,
      ),
    },
  ];
}
