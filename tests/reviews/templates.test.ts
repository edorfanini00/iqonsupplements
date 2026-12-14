import { test } from "node:test";
import assert from "node:assert/strict";
import { products } from "../../lib/catalog";
import { catalogImageForHandle } from "../../lib/orders/emails/images";
import { BUSINESS_MAILING_ADDRESS, reviewBrandConfig } from "../../lib/reviews/config";
import {
  HONEST_PUBLICATION_NOTE,
  renderReviewReminderEmail,
  renderReviewRequestEmail,
  type ReviewEmailProduct,
} from "../../lib/reviews/emails";
import { signReviewToken, signUnsubscribeToken } from "../../lib/reviews/token";
import { DASH, FORBIDDEN_HEALTH_WORDS, visibleText } from "../orders/fixtures";

const TEST_SECRET = "synthetic-review-token-secret-for-unit-tests-only-32b";
const BRAND = reviewBrandConfig({});
const ISSUED_AT = Date.UTC(2026, 11, 13, 14, 0, 0);

const FORBIDDEN_INCENTIVE_WORDS = [
  "discount",
  "coupon",
  "promo",
  "gift card",
  "reward",
  "cashback",
  "free gift",
  "off your next",
];

function textWithoutUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/g, " ");
}

function assertReviewCopyCompliant(subject: string, preheader: string, html: string, text: string) {
  const visible = visibleText(html);
  const plainNoUrls = textWithoutUrls(text);
  for (const [label, copy] of [
    ["subject", subject],
    ["preheader", preheader],
    ["html", visible],
    ["text", plainNoUrls],
  ] as const) {
    const dash = copy.match(DASH);
    assert.equal(
      dash,
      null,
      `${label} contains a dash character: ...${dash ? copy.slice(Math.max(0, dash.index! - 35), dash.index! + 35) : ""}...`,
    );
    assert.doesNotMatch(copy, /revivex/i, `${label} must never spell ReviveX`);
    const lower = copy.toLowerCase();
    for (const word of FORBIDDEN_HEALTH_WORDS) {
      assert.ok(!new RegExp(`\\b${word}\\b`).test(lower), `${label} contains forbidden health claim word "${word}"`);
    }
    for (const word of FORBIDDEN_INCENTIVE_WORDS) {
      assert.ok(!lower.includes(word), `${label} contains forbidden incentive phrase "${word}"`);
    }
  }
}

function sampleTokens(orderId: string, productIds: string[]) {
  return {
    reviewToken: signReviewToken({ orderId, productIds, issuedAtMs: ISSUED_AT }, TEST_SECRET),
    unsubscribeToken: signUnsubscribeToken({ orderId, issuedAtMs: ISSUED_AT }, TEST_SECRET),
  };
}

test("1-product review request email renders on-brand chrome, 5 tappable stars, honest note, address, unsubscribe, and zero dashes", () => {
  const item: ReviewEmailProduct = {
    productId: "creatine-monohydrate",
    title: "Creatine Monohydrate",
    variantTitle: "281 g",
    imageUrl: catalogImageForHandle("creatine-monohydrate", BRAND),
  };
  const tokens = sampleTokens("6123456789012", [item.productId]);
  const email = renderReviewRequestEmail(
    {
      orderName: "#1042",
      firstName: "Sam",
      products: [item],
      ...tokens,
    },
    BRAND,
  );

  assert.equal(email.subject, "How is your IQON Creatine Monohydrate going, Sam?");
  const visible = visibleText(email.html);
  for (const expected of [
    "Order #1042",
    "How is your Creatine Monohydrate going, Sam?",
    "Creatine Monohydrate",
    "281 g",
    "1 star",
    "5 stars",
    "Write a review",
    HONEST_PUBLICATION_NOTE,
    BUSINESS_MAILING_ADDRESS,
    "info@iqonhealth.com",
    "Unsubscribe from review emails",
  ]) {
    assert.ok(visible.includes(expected), `HTML missing "${expected}"`);
  }

  // Five tappable star links for the product, preselecting rating=1..5
  for (const rating of [1, 2, 3, 4, 5]) {
    const expectedQuery = `?product=creatine-monohydrate&amp;rating=${rating}`;
    assert.ok(email.html.includes(expectedQuery), `missing star link for rating ${rating}`);
    assert.ok(email.text.includes(`?product=creatine-monohydrate&rating=${rating}`), `text missing star link ${rating}`);
  }

  // RFC 8058 one-click unsubscribe headers
  assert.equal(email.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.match(email.headers["List-Unsubscribe"], /^<https:\/\/www\.iqondaily\.com\/api\/reviews\/unsubscribe\?token=[A-Za-z0-9_.-]+>$/);

  // 600px table layout, dark mode, Outlook VML button, images have non-empty alt text, https only
  assert.ok(email.html.includes('role="presentation"'));
  assert.ok(email.html.includes("max-width:600px"));
  assert.ok(email.html.includes("@media (prefers-color-scheme:dark)"));
  assert.ok(email.html.includes("v:roundrect"));
  for (const [fullTag, src] of email.html.matchAll(/<img[^>]+src="([^"]+)"[^>]*>/g)) {
    assert.match(src, /^https:\/\//);
    assert.match(fullTag, /\balt="[^"]+"/);
  }

  assertReviewCopyCompliant(email.subject, email.preheader, email.html, email.text);
});

test("2-product review request and reminder variants: graceful missing firstName and hyphenated SKU titles stripped of dashes", () => {
  const twoItems: ReviewEmailProduct[] = [
    {
      productId: "collagen-peptides-chocolate",
      title: "Grass-Fed Collagen Peptides",
      variantTitle: "Default Title",
      imageUrl: catalogImageForHandle("collagen-peptides-chocolate", BRAND),
    },
    {
      productId: "keto-5",
      title: "Keto-5",
      variantTitle: "60-capsules",
      imageUrl: catalogImageForHandle("keto-5", BRAND),
    },
  ];
  const tokens = sampleTokens("6123456789099", twoItems.map((i) => i.productId));

  const multiNoName = renderReviewRequestEmail(
    { orderName: "#1099", firstName: null, products: twoItems, ...tokens },
    BRAND,
  );
  assert.equal(multiNoName.subject, "How is your recent IQON order going?");
  const visibleMulti = visibleText(multiNoName.html);
  assert.ok(visibleMulti.includes("How is your IQON routine going?"));
  assert.ok(!visibleMulti.includes("Default Title"));
  // Ten star links total (5 per product)
  const starLinks = [...multiNoName.html.matchAll(/&amp;rating=[1-5]"/g)];
  assert.equal(starLinks.length, 10);
  assertReviewCopyCompliant(multiNoName.subject, multiNoName.preheader, multiNoName.html, multiNoName.text);

  const reminder = renderReviewReminderEmail(
    { orderName: "#1099", firstName: "Sam-Lee", products: twoItems, ...tokens },
    BRAND,
  );
  assert.equal(reminder.subject, "Quick one about your IQON order");
  assert.notEqual(reminder.subject, multiNoName.subject);
  assert.ok(reminder.text.length < multiNoName.text.length + 40);
  assert.ok(visibleText(reminder.html).includes("A quick follow up, Sam Lee."));
  assertReviewCopyCompliant(reminder.subject, reminder.preheader, reminder.html, reminder.text);
});

test("every catalog product renders dash-free, claim-free review emails and escapes XSS payloads", () => {
  for (const product of products) {
    const tokens = sampleTokens("6123456789111", [product.id]);
    const email = renderReviewRequestEmail(
      {
        orderName: "#1111",
        firstName: "Ava",
        products: [{ productId: product.id, title: product.name, variantTitle: product.size, imageUrl: null }],
        ...tokens,
      },
      BRAND,
    );
    assertReviewCopyCompliant(email.subject, email.preheader, email.html, email.text);
  }

  const evil = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
  const tokens = sampleTokens("6123456789222", ["creatine-monohydrate"]);
  const xssEmail = renderReviewRequestEmail(
    {
      orderName: `#2222${evil}`,
      firstName: `Sam${evil}`,
      products: [{ productId: "creatine-monohydrate", title: `Creatine ${evil}`, variantTitle: evil, imageUrl: null }],
      ...tokens,
    },
    BRAND,
  );
  assert.ok(!xssEmail.html.includes("<script"));
  assert.ok(!xssEmail.html.includes("<img src=x"));
  assert.ok(xssEmail.html.includes("&lt;script&gt;"));
});
