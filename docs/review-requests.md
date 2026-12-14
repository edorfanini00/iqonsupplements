# IQON Daily automated review-request emails and on-site review collection

Post-purchase customer review requests, one-tap star rating collection, FTC-compliant moderation, and server-rendered product review display for **IQON Daily** (`www.iqondaily.com`).

Previews: [`docs/emails/`](emails/) (`review-request.html`/`.txt`, `review-request-single.html`/`.txt`, `review-reminder.html`/`.txt`, and PNG screenshots at 390px light, 390px dark, and 1280px desktop).

## Architecture

```
Shopify webhooks (existing)
  orders/paid, fulfillments/create, fulfillments/update
        │
        ▼
  supplements_transactional_emails (order_confirmation, shipping_confirmation, review_backfill)
        │
        ▼  daily Vercel Cron GET /api/jobs/review-requests (0 14 * * *)
        │   1. Verify Authorization: Bearer <CRON_SECRET / SUPPLEMENTS_CRON_SECRET> (timing safe)
        │   2. Check kill switch REVIEW_REQUESTS_ENABLED === "true" (off -> log counts only, 0 sends)
        │   3. Verify live Shopify order status when Admin API is configured (not cancelled, not refunded, not test)
        │   4. Evaluate N-day maturity from first shipment (14d supplements, 21d skincare/mixed)
        │   5. Enforce 120-day subscription renewal product cooldown + opt-out suppression
        │   6. Atomic ledger claim (kind = review_request | review_reminder, dedupe_key = orderId)
        │   7. Sign zero-PII HMAC tokens (REVIEW_TOKEN_SECRET) + send via Resend with idempotency key
        ▼
Customer email (5 tappable stars per product + List-Unsubscribe one-click header)
        │
        ▼  GET /review/<token>?product=<handle>&rating=<1..5>
           POST /api/reviews/submit  (same-origin CSRF check, size cap, rate limit, sanitization)
        │
        ▼
  supplements_product_reviews  ──► Auto-publish clean 1..5★ reviews; flag policy matches to `pending`
        │
        ▼
  PDPs (`/products/<slug>`), `/reviews`, `/`, `/skincare` + JSON-LD `AggregateRating` / `Review`
```

### Why `supplements_transactional_emails` is reused for email idempotency

Rather than introducing a second email ledger table, `review_request`, `review_reminder`, and `review_backfill` use `supplements_transactional_emails` (`UNIQUE (kind, dedupe_key)`):

1. **Proven concurrency & Resend 24h window semantics**: `prismaTransactionalEmailStore` (`lib/orders/webhooks/store.ts`) already implements atomic `INSERT` / conditional `UPDATE` claims, `claim_token` CAS writes, sticky `send_uncertain` replay of the exact stored email snapshot within 23 hours of first claim, and terminal `sent_unconfirmed` expiry afterwards.
2. **At-most-two-emails guarantee**: Keying `review_request` on `(kind = 'review_request', dedupe_key = orderId)` and `review_reminder` on `(kind = 'review_reminder', dedupe_key = orderId)` makes it impossible at the database constraint level for any order to ever receive more than one initial request and one reminder.
3. **Single operational monitoring surface**: The existing ledger monitoring queries in `docs/order-emails.md` automatically cover failed, stale `sending`, and `sent_unconfirmed` review emails.

### Route placement and Vercel Cron authentication

* `proxy.ts` returns `410` for all `/api/cron/*` routes because IQON Health owns affiliate scheduled jobs. Do **not** alter `proxy.ts`.
* The review scheduler runs at `/api/jobs/review-requests` and is scheduled daily at `0 14 * * *` (14:00 UTC) in `vercel.json`.
* Per official Vercel Cron documentation, Vercel invokes cron endpoints via `GET` and injects `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is defined on the Vercel project. `verifyCronAuthorization` (`lib/reviews/job.ts`) verifies `Authorization: Bearer <secret>` in constant time against `SUPPLEMENTS_CRON_SECRET` (falling back to `CRON_SECRET`), and never trusts `x-vercel-cron`. In Vercel Production, set `CRON_SECRET` and `SUPPLEMENTS_CRON_SECRET` to the same 32+ character random value.

## Trigger and schedule rules

* **Eligibility**: Paid (`PAID` or `PARTIALLY_REFUNDED` with remaining shipped items), non-test, non-cancelled Daily orders with a valid customer email and at least one tracked shipment (`shipping_confirmation` in `sent` / `sent_unconfirmed`, or a `review_backfill` seed).
* **Timing (`N` days after first shipment)**:
  * `REVIEW_DELAY_DAYS_SUPPLEMENTS = 14`
  * `REVIEW_DELAY_DAYS_SKINCARE = 21`
  * Mixed orders (supplements + skincare) use the longer delay (`21` days).
* **Reminder**: Sent `REVIEW_REMINDER_DELAY_DAYS = 7` days after `review_request.sent_at`, **only** if zero reviews exist for that order (`supplements_product_reviews.order_id`) and the customer has not unsubscribed.
* **Subscription renewal 120-day cooldown**: Renewal orders (`subscription_contract*` source or recurring tag) filter out any product for which the same customer (matched by SHA-256 normalized email hash or customer ID) already received a `review_request` within `REVIEW_RENEWAL_COOLDOWN_DAYS = 120` days. If no products remain, the renewal order is skipped (`renewal_cooldown_120d`).
* **Kill switch**: `REVIEW_REQUESTS_ENABLED` defaults to off. Unless `REVIEW_REQUESTS_ENABLED=true`, `/api/jobs/review-requests` computes and logs eligible/skipped counts without claiming ledger rows or calling Resend.

## Signed tokens and privacy

* Review links (`/review/<token>`) and unsubscribe links (`/review/unsubscribe/<token>`, `/api/reviews/unsubscribe?token=<token>`) use HMAC-SHA256 tokens signed with `REVIEW_TOKEN_SECRET`.
* **Zero PII in URLs**: Token payloads contain only `{ v: 1, p: "review" | "unsub", oid, prd?, iat, exp }`. Customer email, name, and email hashes never appear in URLs. Default display name (`"First L."`) is resolved server-side from the internal order ledger.
* Review tokens expire after `120` days; unsubscribe tokens expire after `730` days. Purpose separation (`p: "review"` vs `p: "unsub"`) prevents cross-endpoint token reuse.
* Missing or short (`< 16` chars) `REVIEW_TOKEN_SECRET` fails closed (`503` on APIs, inactive state on pages).
* Review submission allows editing an existing `(order_id, product_id)` review within the 120-day token lifetime (re-running automated content moderation on every edit), except when a human moderator has already rejected the review for an objective policy violation (`409`). Identical repeat submissions return `200` idempotently without churning timestamps.

## FTC Rule Compliance (16 CFR Part 465) and Moderation Policy

In compliance with the FTC Consumer Reviews and Testimonials Rule (**16 CFR Part 465**, 2024):

1. **No sentiment or rating suppression**: `classifyReviewContent` (`lib/reviews/moderation.ts`) does **not** accept star rating as an input and contains zero sentiment rules. A clean 1-star critical review auto-publishes immediately on the exact same path as a 5-star review.
2. **No review incentives**: Review emails and pages never offer discounts, coupons, gifts, or sweepstakes entries.
3. **No fake or preview ratings in structured data**: `productJsonLd` (`lib/seo.ts`) emits `aggregateRating` and `review` schema **only** when real published database reviews exist for that product. `designPreview` sample summaries are never emitted in JSON-LD or production HTML.
4. **Objective moderation criteria only**: Automated checks hold a review in `status = 'pending'` (never silently discarding it), and human moderators may reject a review (`status = 'rejected'`), **solely** for these objective content reasons:
   * `profanity_or_harassment`: explicit profanity, slurs, threats, or personal harassment.
   * `personal_data`: email addresses, phone numbers, physical addresses, or other private personal data.
   * `off_topic`: content unrelated to the product or customer purchase experience.
   * `spam`: external URLs, affiliate/promo codes, commercial solicitation, or repetitive character spam.
   * `disease_or_medical_claim`: statements claiming a supplement or cosmetic diagnoses, treats, cures, heals, or prevents a disease or replaces prescribed medication.

### Moderating pending reviews (CLI)

IQON Daily has no local web admin authentication (`proxy.ts` relays `/api/affiliates/*` to IQON Health, and Daily's `SUPPLEMENTS_DATABASE_URL` intentionally excludes portal account tables). Pending reviews are moderated via the operator CLI against `SUPPLEMENTS_DATABASE_URL`:

```bash
# List pending reviews flagged by the automated content check
node --import tsx scripts/moderate-reviews.ts list --status pending

# Approve a pending review (sets status = 'published' and published_at)
node --import tsx scripts/moderate-reviews.ts approve <reviewId>

# Reject a review with a mandatory objective FTC-compliant reason
node --import tsx scripts/moderate-reviews.ts reject <reviewId> --reason disease_or_medical_claim
```

### Backfilling past orders (dry-run by default)

```bash
# Dry run (default): inspects past orders and prints aggregate counts ONLY (zero PII, zero writes)
node --import tsx scripts/backfill-review-requests.ts --since-days 90

# Enqueue eligible historical orders into supplements_transactional_emails (sends nothing directly)
node --import tsx scripts/backfill-review-requests.ts --since-days 90 --apply
```

## Environment variables

| Name | Required | Purpose |
| --- | --- | --- |
| `REVIEW_REQUESTS_ENABLED` | Yes (ship `"false"` / unset) | Kill switch. Must be `"true"` for `/api/jobs/review-requests` to send emails. |
| `REVIEW_TOKEN_SECRET` | Yes | Server-only HMAC-SHA256 secret (32+ random bytes, e.g. `openssl rand -base64 32`). Fails closed if missing. |
| `CRON_SECRET` | Yes (Vercel Cron) | Sent by Vercel Cron as `Authorization: Bearer <CRON_SECRET>`. Set equal to `SUPPLEMENTS_CRON_SECRET`. |
| `SUPPLEMENTS_CRON_SECRET` | Yes | Existing cron bearer secret checked in constant time. |
| `SUPPLEMENTS_DATABASE_URL` | Yes (existing) | Supplements Postgres database (`supplements_transactional_emails`, `supplements_product_reviews`, etc.). |
| `SUPPLEMENTS_RESEND_API_KEY` | Yes (existing) | Resend API key for `iqonhealth.com` verified sender. |
| `SUPPLEMENTS_REVIEW_ORIGIN` | Optional | Public origin for review links/images; defaults to `https://www.iqondaily.com`. |

## Deployment and Rollback

### Go-live order
1. Set `REVIEW_TOKEN_SECRET` and `CRON_SECRET` (= `SUPPLEMENTS_CRON_SECRET`) in Vercel Production, keeping `REVIEW_REQUESTS_ENABLED=false`.
2. Apply the additive SQL migration `prisma/migrations/20261213000000_supplements_product_reviews/migration.sql` to `SUPPLEMENTS_DATABASE_URL` (see `docs/order-emails.md` for `prisma migrate resolve` guidance on the supplements DB).
3. Deploy the application. Verify `/api/jobs/review-requests` returns `200` with `"enabled": false` and expected dry-run counts.
4. Optional: run `scripts/backfill-review-requests.ts` (dry run first, then `--apply` if desired).
5. After owner approval, set `REVIEW_REQUESTS_ENABLED=true` in Vercel Production.

### Rollback
* **Immediate stop**: set `REVIEW_REQUESTS_ENABLED=false` (or unset it) in Vercel. Sending halts immediately while existing review links and published reviews stay intact.
* **Code rollback**: revert the merge commit. All three new tables are purely additive and safe to leave in place.
* **Schema rollback** (only if dropping data is explicitly desired):
  ```sql
  DROP TABLE "supplements_review_rate_limits";
  DROP TABLE "supplements_review_email_suppressions";
  DROP TABLE "supplements_product_reviews";
  ```

## Intentional v1 exclusions and follow-ups

* **Customer photo uploads**: Skipped in v1 because the repository has no customer-upload object storage/CDN/malware-scanning pipeline and adding a paid third-party storage vendor was out of scope. The `CustomerReview.media` type in `lib/reviews.ts` is already ready for a v2 blob-storage integration.
* **Homepage empty-state copy**: When zero published reviews exist, `CommunityReviews` retains the existing `"Customer reviews will appear here after launch."` empty state; once published reviews exist in `supplements_product_reviews`, `/` and `/skincare` automatically switch to rendering the real customer review carousel.
