/**
 * Input sanitization, validation, and FTC 16 CFR Part 465 compliant content
 * classification for customer reviews.
 *
 * CRITICAL COMPLIANCE INVARIANT:
 * `classifyReviewContent` deliberately does NOT accept `rating` as an argument.
 * Reviews of 1 to 5 stars are evaluated by the exact same objective content rules.
 * Negative sentiment or product dissatisfaction never delays or suppresses publication.
 */
import sanitizeHtml from "sanitize-html";
import {
  REVIEW_MAX_BODY_CHARS,
  REVIEW_MAX_DISPLAY_NAME_CHARS,
  REVIEW_MAX_TITLE_CHARS,
  REVIEW_MIN_BODY_CHARS,
} from "./config";

export type AutomatedModerationFlag =
  | "profanity_or_harassment"
  | "url_or_spam"
  | "personal_data"
  | "disease_or_medical_claim";

export interface ValidatedReviewSubmission {
  token: string;
  productId: string;
  rating: 1 | 2 | 3 | 4 | 5;
  title: string;
  body: string;
  displayName: string;
}

export type ValidationOutcome =
  | { ok: true; data: ValidatedReviewSubmission }
  | { ok: false; message: string; fields: Record<string, string> };

/**
 * Strips all HTML tags, script/style payloads, and control characters, returning
 * clean NFC plain text. Combined with React JSX text escaping and JSON-LD `<`
 * escaping on render, this provides defense-in-depth against stored XSS.
 */
export function sanitizePlainText(
  raw: unknown,
  opts: { allowNewlines?: boolean } = {},
): string {
  if (typeof raw !== "string") return "";
  const decoded = sanitizeHtml(raw, {
    allowedTags: [],
    allowedAttributes: {},
    textFilter: (text) => text,
  })
    // sanitize-html encodes `&`, `<`, `>` entities in text nodes; decode them back to literal
    // plain text (while keeping any resulting tag-like sequence stripped) so React renders
    // natural characters like "&" instead of "&amp;", without ever allowing HTML tags.
    .replace(/&lt;/g, "")
    .replace(/&gt;/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

  const withoutControls = decoded
    .normalize("NFC")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/g, "");

  if (opts.allowNewlines) {
    return withoutControls
      .replace(/\r\n?/g, "\n")
      .replace(/[^\S\n]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return withoutControls.replace(/\s+/g, " ").trim();
}

export function validateReviewSubmission(raw: unknown): ValidationOutcome {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "Please check your review and try again.", fields: { form: "Invalid request payload." } };
  }
  const input = raw as Record<string, unknown>;
  const fields: Record<string, string> = {};

  const token = typeof input.token === "string" ? input.token.trim() : "";
  if (!token || token.length > 4096) {
    fields.token = "This review link is invalid.";
  }

  const productId = typeof input.productId === "string" ? input.productId.trim() : "";
  if (!productId || productId.length > 120 || !/^[a-z0-9-]+$/.test(productId)) {
    fields.productId = "Choose a valid product from your order.";
  }

  // Only numbers or numeric strings: Number(true) would otherwise be accepted as 1.
  const ratingNum =
    typeof input.rating === "number"
      ? input.rating
      : typeof input.rating === "string" && input.rating.trim() !== ""
        ? Number(input.rating)
        : Number.NaN;
  if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    fields.rating = "Choose a star rating from 1 to 5.";
  }

  const title = sanitizePlainText(input.title ?? "", { allowNewlines: false });
  if (title.length > REVIEW_MAX_TITLE_CHARS) {
    fields.title = `Keep your title to ${REVIEW_MAX_TITLE_CHARS} characters or fewer.`;
  }

  const body = sanitizePlainText(input.body ?? "", { allowNewlines: true });
  if (body.length < REVIEW_MIN_BODY_CHARS) {
    fields.body = `Please write at least ${REVIEW_MIN_BODY_CHARS} characters about your experience.`;
  } else if (body.length > REVIEW_MAX_BODY_CHARS) {
    fields.body = `Keep your review to ${REVIEW_MAX_BODY_CHARS} characters or fewer.`;
  }

  const displayName = sanitizePlainText(input.displayName ?? "", { allowNewlines: false });
  if (!displayName) {
    fields.displayName = "Enter the name to show with your review.";
  } else if (displayName.length > REVIEW_MAX_DISPLAY_NAME_CHARS) {
    fields.displayName = `Keep your display name to ${REVIEW_MAX_DISPLAY_NAME_CHARS} characters or fewer.`;
  }

  if (Object.keys(fields).length > 0) {
    const firstMessage =
      fields.rating ??
      fields.body ??
      fields.displayName ??
      fields.title ??
      fields.productId ??
      fields.token ??
      "Please check the highlighted fields.";
    return { ok: false, message: firstMessage, fields };
  }

  return {
    ok: true,
    data: {
      token,
      productId,
      rating: ratingNum as 1 | 2 | 3 | 4 | 5,
      title,
      body,
      displayName,
    },
  };
}

// Word-bounded explicit profanity, slurs, and direct harassment terms.
const PROFANITY_RE =
  /\b(?:fuck(?:er|ing|ed|s)?|motherfuck(?:er|ing)?|shit(?:ty|head|s)?|bullshit|bitch(?:es|ing)?|asshole(?:s)?|bastard(?:s)?|cunt(?:s)?|dickhead(?:s)?|cocksucker(?:s)?|slut(?:s)?|whore(?:s)?|faggot(?:s)?|fag(?:s)?|nigger(?:s)?|nigga(?:s)?|retard(?:ed|s)?|kys|kill yourself)\b/i;

// URLs, domain links, and obvious promo/character spam.
const URL_RE =
  /(?:https?:\/\/|www\.[a-z0-9-]+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|co|shop|store|biz|info|xyz|me|link|ly|gg)\b)/i;
const REPEATED_CHAR_SPAM_RE = /(.)\1{14,}/;
const PROMO_SPAM_RE = /\b(?:use my promo code|use my discount code|click my link|buy followers|crypto giveaway|whatsapp me|telegram me)\b/i;

// Personal data: email addresses and 10+ digit phone numbers.
const EMAIL_PII_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const PHONE_PII_RE = /(?:(?:\+?1[\s.-]?)?\(\d{3}\)[\s.-]?\d{3}[\s.-]?\d{4}|\b(?:\+?1[\s.-])?\d{3}[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10,13}\b)/;

// FDA / FTC regulated disease treatment, cure, diagnosis, or prevention claims.
const DISEASE_CLAIM_RE =
  /\b(?:cure[sd]?|curing|treat(?:s|ed|ing|ment)?|prevent(?:s|ed|ing|ion)?|heal(?:s|ed|ing)?|diagnos(?:e|ed|is)|cancer|tumor|diabetes|diabetic|alzheimer'?s?|dementia|parkinson'?s?|arthritis|clinical depression|anxiety disorder|hypertension|high blood pressure|lower(?:ed|s)? my cholesterol|covid(?:-19)?|coronavirus|eczema|psoriasis|rosacea|infection|prescription|stopped taking my medication|off my meds|disease[sd]?)\b/i;

export interface ModerationClassification {
  status: "published" | "pending";
  flags: AutomatedModerationFlag[];
}

/**
 * Classifies review content on objective policy criteria ONLY.
 * Rating is excluded by signature so 1-star and 5-star reviews are treated identically.
 */
export function classifyReviewContent(content: {
  title: string;
  body: string;
  displayName: string;
}): ModerationClassification {
  const combined = [content.displayName, content.title, content.body].filter(Boolean).join("\n");
  const withoutEmails = combined.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, " ");
  const flags: AutomatedModerationFlag[] = [];

  if (PROFANITY_RE.test(combined)) {
    flags.push("profanity_or_harassment");
  }
  if (URL_RE.test(withoutEmails) || REPEATED_CHAR_SPAM_RE.test(combined) || PROMO_SPAM_RE.test(combined)) {
    flags.push("url_or_spam");
  }
  if (EMAIL_PII_RE.test(combined) || PHONE_PII_RE.test(combined)) {
    flags.push("personal_data");
  }
  if (DISEASE_CLAIM_RE.test(combined)) {
    flags.push("disease_or_medical_claim");
  }

  return {
    status: flags.length === 0 ? "published" : "pending",
    flags,
  };
}
