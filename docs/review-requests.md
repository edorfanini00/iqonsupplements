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
        │   3. Verify live Shopify order status via the Admin API (paid, not cancelled, not refunded, not test).
        │      Live sends fail CLOSED: lookup unconfigured or erroring -> no send, 503, reason logged
        │   4. Evaluate N-day maturity from first shipment (14d supplements, 21d skincare/mixed), oldest shipment first;
        │      once due, orders that shipped before the backlog cutoff are skipped (`shipped_before_enable`) unless backfill-seeded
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
* **Live order status is mandatory for sends (fail closed)**: the webhook ledger never records later cancellations or refunds, so every live send needs a fresh Shopify Admin answer. If the Admin credentials are missing (`missing_shopify_admin`) or the lookup errors (`shopify_lookup_failed`), the job sends nothing, counts each due order as `live_status_unverified` (not terminal, so it sends once the lookup works), logs the reason and returns `503`. Dry runs still report counts without Admin access.
* **No implicit backlog on enable**: the first run with `REVIEW_REQUESTS_ENABLED=true` records the first live run (ledger row `kind = 'review_requests_enabled'`, `dedupe_key = 'first_enabled'`; never moved afterwards). The **backlog cutoff** is never later than the owner's flip of the env var: it is `REVIEW_REQUESTS_ENABLED_AT` when set (ISO timestamp of the flip, clamped to between 7 days before and the first live run, so a typo cannot release the whole backlog), otherwise the first live run minus a 48h grace (`REVIEW_ENABLE_GRACE_MS`; the daily cron runs up to ~24h after the flip, and 48h also covers one missed run). So orders that ship between the flip and the first cron run are sent normally; orders that shipped in the 48h before the first live run may be sent too. Orders whose first shipment is before the cutoff are skipped as `shipped_before_enable`, evaluated only once they are due (so it never hits a fresh order), terminally; only `review_backfill` seeds (written deliberately by the backfill script) bypass this. A dry run before enable reports that backlog as `request:shipped_before_enable` (for orders already due).
* **Backfill vs. webhook ledger**: the backfill script seeds any eligible order unless the review lifecycle already handles it: a `review_request` row other than a `shipped_before_enable` placeholder skip, or (with no placeholder) an existing seed or an earliest delivered shipment at/after the backlog cutoff. Pre-cutoff `shipping_confirmation` rows (every webhook-recorded order before enable, including split orders whose later part ships after the cutoff) do not block seeding. Before the first live run there is no cutoff, so every eligible order is seeded. When it seeds an order that has a `shipped_before_enable` placeholder skip, it deletes that placeholder in the same transaction, so the order is sent on the next run; this also repairs an order whose placeholder was written by a cron run racing an earlier seed (re-run backfill; avoid running it during the 14:00 UTC cron). Requests skipped for any other reason (cancelled, refunded, unsubscribed, cooldown, ...) stay terminal. Line items resolve to catalog products by Shopify product handle first, then by title.
* **Evaluation order and scan cap**: the job scans at most 1000 distinct orders, oldest trigger first, excluding orders whose review lifecycle is finished (request `skipped`, or reminder `sent`/`skipped`/`sent_unconfirmed`), and evaluates them oldest first shipment first so an initial subscription order is recorded before later renewals of the same product.
* **Send time budget**: no new send starts after 40 s of wall-clock time (`maxDuration` is 60 s), so a killed function cannot strand a claim in `sending`; unsent orders are picked up by the next daily run. A send whose outcome stays uncertain for more than 23 h becomes terminal `sent_unconfirmed` (at-most-once; the daily cron does not retry it).
* **Kill switch**: `REVIEW_REQUESTS_ENABLED` defaults to off. Unless `REVIEW_REQUESTS_ENABLED=true`, `/api/jobs/review-requests` computes and logs eligible/skipped counts without claiming ledger rows or calling Resend.

## Signed tokens and privacy

* Review links (`/review/<token>`) and unsubscribe links (`/review/unsubscribe/<token>`, `/api/reviews/unsubscribe?token=<token>`) use HMAC-SHA256 tokens signed with `REVIEW_TOKEN_SECRET`.
* **Readable bearer payloads**: Token payloads contain only `{ v: 1, p: "review" | "unsub", oid, prd?, iat, exp }`. Order identifiers and product handles are linkable, and the complete token grants bearer authority. Signing does not encrypt this data. Customer email, name, and email hashes are omitted from these generated URLs. Default display name (`"First L."`) is resolved server-side from the internal order ledger.
* Review tokens expire after `120` days; unsubscribe tokens expire after `730` days. Purpose separation (`p: "review"` vs `p: "unsub"`) prevents cross-endpoint token reuse.
* **Separate privacy boundaries**: standalone HTML Route Handlers bypass the storefront layout and serve only first-party script/style/image resources with a restrictive CSP. Escaped hidden form tokens remain sensitive HTML; there is no RSC/bootstrap credential serialization. Responses use private/no-store and no-referrer headers. Synchronous startup clears the displayed URL to `/review`; reloading requires reopening the email. This does not erase the initial request or guarantee platform log redaction. Application telemetry uses allowlisted fields and fixed errors; platform path/query/body/header retention, legacy URL retention and shared Resend tracking remain activation blockers. All send flags remain OFF. Public/private navigation uses full documents; no bearer Next Link or prefetch is generated.

* **Unsubscribe never happens on GET**: `/review/unsubscribe/<token>` only shows a confirmation button, because enterprise mail link scanners fetch footer links. The opt-out is a `POST` (the button, or RFC 8058 `List-Unsubscribe-Post` one-click to `/api/reviews/unsubscribe`). The endpoint reads at most 8 KB of body with a 1.5 s deadline.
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

   A customer describing an adverse or negative experience ("gave me a rash", "made my eczema flare", "upset my stomach") is **not** a `disease_or_medical_claim` and must be approved. Rejecting it would suppress a negative review (16 CFR 465.7). The automated keyword check is deliberately broad (e.g. "my daily treat" can be held), so review the `pending` queue on a regular cadence (at least weekly) once sending is enabled.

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
| `REVIEW_REQUESTS_ENABLED_AT` | Optional | ISO timestamp of when `REVIEW_REQUESTS_ENABLED` was flipped to `"true"`. Sets the backlog cutoff (clamped to between 7 days before and the first live run); unset = first live run minus 48h. Invalid values are ignored. |
| `REVIEW_TOKEN_SECRET` | Yes | Server-only HMAC-SHA256 secret (32+ random bytes, e.g. `openssl rand -base64 32`). Fails closed if missing. |
| `CRON_SECRET` | Yes (Vercel Cron) | Sent by Vercel Cron as `Authorization: Bearer <CRON_SECRET>`. Set equal to `SUPPLEMENTS_CRON_SECRET`. |
| `SUPPLEMENTS_CRON_SECRET` | Yes | Existing cron bearer secret checked in constant time. |
| `SUPPLEMENTS_DATABASE_URL` | Yes (existing) | Supplements Postgres database (`supplements_transactional_emails`, `supplements_product_reviews`, etc.). |
| `SUPPLEMENTS_RESEND_API_KEY` | Yes (existing) | Resend API key for `iqonhealth.com` verified sender. |
| `SUPPLEMENTS_SHOPIFY_STORE_DOMAIN`, `SUPPLEMENTS_SHOPIFY_CLIENT_ID`, `SUPPLEMENTS_SHOPIFY_CLIENT_SECRET` / `SUPPLEMENTS_SHOPIFY_ADMIN_TOKEN` | **Yes, before `REVIEW_REQUESTS_ENABLED=true`** | Shopify Admin read access used to confirm each order is still paid, not cancelled and not refunded. Without it live runs send nothing and return `503 missing_shopify_admin`. |
| `SUPPLEMENTS_REVIEW_ORIGIN` | Optional | Public origin for review links/images; defaults to `https://www.iqondaily.com`. |

## Deployment and Rollback

### Go-live order
1. **Apply the migration BEFORE merging** (Vercel deploys `main` automatically): run the additive SQL `prisma/migrations/20261213000000_supplements_product_reviews/migration.sql` against `SUPPLEMENTS_DATABASE_URL` (see `docs/order-emails.md` for `prisma migrate resolve` guidance on the supplements DB). If the code deploys first, PDPs, `/` and `/reviews` hit missing-table errors on every cache miss (they fall back to no reviews, with extra latency) and the dry-run cron returns `500`.
2. Set `REVIEW_TOKEN_SECRET` and `CRON_SECRET` (= `SUPPLEMENTS_CRON_SECRET`) in Vercel Production, keeping `REVIEW_REQUESTS_ENABLED=false`. Confirm the Shopify Admin variables above are set.
3. Merge and deploy. Verify `/api/jobs/review-requests` returns `200` with `"enabled": false` and expected dry-run counts (`request:shipped_before_enable` shows the backlog that will **not** be emailed).
4. Optional: run `scripts/backfill-review-requests.ts` (dry run first, then `--apply` if the owner wants older orders asked). It can run before or after enabling; seeding an order already skipped as `shipped_before_enable` replaces that skip.
5. After owner approval, set `REVIEW_REQUESTS_ENABLED=true` in Vercel Production. The next cron run records the enable time.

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
* **Homepage reviews block**: `CommunityReviews` (on `/` and `/skincare`) renders real published reviews from `supplements_product_reviews` when any exist and renders nothing otherwise. There is no placeholder copy and no sample reviews in production.
