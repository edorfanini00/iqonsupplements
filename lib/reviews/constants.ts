/** Client-safe constants shared between the review page UI and server validation. */
export const DAY_MS = 24 * 60 * 60 * 1000;

export const REVIEW_DELAY_DAYS_SUPPLEMENTS = 14;
export const REVIEW_DELAY_DAYS_SKINCARE = 21;
export const REVIEW_REMINDER_DELAY_DAYS = 7;
export const REVIEW_RENEWAL_COOLDOWN_DAYS = 120;
export const REVIEW_TOKEN_TTL_DAYS = 120;
export const REVIEW_UNSUBSCRIBE_TOKEN_TTL_DAYS = 730;
export const REVIEW_MAX_SHIPMENT_AGE_DAYS = 90;

export const REVIEW_MIN_BODY_CHARS = 10;
export const REVIEW_MAX_BODY_CHARS = 2000;
export const REVIEW_MAX_TITLE_CHARS = 120;
export const REVIEW_MAX_DISPLAY_NAME_CHARS = 60;
export const REVIEW_MAX_SUBMIT_BYTES = 16_384;

export const BUSINESS_MAILING_ADDRESS = "IQON, 1011 E Cumberland Ave, Tampa FL 33602";
export const MIN_TOKEN_SECRET_LENGTH = 16;
