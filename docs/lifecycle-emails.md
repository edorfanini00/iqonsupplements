# Delivery guidance and optional reorder reminders

Risk: HIGH (customer communications, bearer authorization, durable consent). T7 and T11 share one implementation and PR. Parent owns two independent exact-head reviews, migration/configuration, deployment and sending approval.

All sending defaults OFF. `REVIEW_REQUESTS_ENABLED` does not enable this feature. These exact values are necessary: `SUPPLEMENTS_LIFECYCLE_ENABLED=true` plus `LIFECYCLE_USAGE_ENABLED=true` and/or `LIFECYCLE_REMINDERS_ENABLED=true`. No scheduler is installed by this change. The authenticated `/api/jobs/lifecycle` endpoint reuses the existing cron bearer secret, sender and transactional email ledger.

Delivery is read from Shopify Admin `Order.fulfillments`: `status=SUCCESS`, `displayStatus=DELIVERED`, a nonfuture `deliveredAt`, and complete fulfillment line items. Existing shipping snapshots and provider email acceptance are not delivery evidence. Missing scopes, missing delivery timestamps, incomplete pages, refunds, cancellation, test orders and failed readback fail closed. No historical delivery is fabricated. Real supplier/carrier delivery-field coverage remains an external qualification gate before enabling sends. No production lookup or database write is part of builder tests.

Usage discovery is bounded to 25 ledger orders per pass with a durable rotating keyset cursor. Only orders created since the explicit `LIFECYCLE_USAGE_NOT_BEFORE` UTC timestamp are eligible; deliveries must also be after that timestamp and within 14 days. This deliberately excludes prior orders and is not a backfill. One usage email and at most one explicitly requested reminder per fulfillment. Repeat subscription renewals are excluded. Each run has a 35 second admission budget and sender timeout of 8 seconds. Remote/infrastructure termination after a claim leaves uncertainty rather than permission to send again.

Preference links contain a random record reference, purpose and expiry, never order/email details. `LIFECYCLE_TOKEN_SECRET` must be a separate random server secret with at least 32 characters. Preference links expire after 180 days; unsubscribe links after 730 days. GET and the timing-preview POST do not mutate preferences. Confirmation is a same-origin form POST with unchecked required consent and a version comparison. Tokens for review/unsubscribe/consent cannot cross purposes. A separate unsubscribe POST supports RFC8058. The standalone HTML route has no scripts or analytics, no-store, no-referrer, noindex and a restrictive CSP. Public responses never include order IDs or recipient email. Application errors are fixed codes. Deployment access logs must redact query strings for `/api/lifecycle/*`; links are bearer credentials.

Timing reads accepted T4 `supplementBuyingFactsFor(...).supplyDays`. One chosen product's delivered container quantity is multiplied by its fixed directed-use duration, starting from delivery or a customer-confirmed later actual start date. The calculated future date and assumptions appear before explicit consent. Variable/unknown duration products have no guessed dates. Reminder opt-out is address-wide across lifecycle deliveries and cannot be undone with an old link. Existing T1 review suppressions also block lifecycle sends; lifecycle opt-out does not change review preferences. An already dispatched provider request cannot be recalled.

The existing atomic ledger claim contains concurrent duplicate runs. Lifecycle-only uncertain or stale claims become terminal `sent_unconfirmed`; there is no automatic ambiguous retry, even inside Resend's 24-hour window. Certain provider rejections can retry. Changing a reminder is rejected once its ledger claim exists. Fresh Shopify paid/refund/cancel status, suppression, consent version, flags and budget are checked after claiming and before dispatch.

## Facts

Directions/warnings are a scoped transcription from `T4-product-facts/facts.json` dated December 14, 2026; punctuation is normalized to the approved no-dash customer copy. All 19 supported products are covered. Retinol cautions additionally import the accepted T2 module unchanged. No strength, clinical claims, pairings or supply durations are invented. T4 fixed supply durations cover eight products; creatine, colostrum, chocolate collagen and skincare remain unscheduled.

## Release sequence (parent only)

1. Keep all three lifecycle enable flags unset/false. Review the additive migration `20261214000000_supplements_lifecycle`.
2. Against the intended target database, run the repository's existing `SUPPLEMENTS_DATABASE_URL=<secret via secure env> npx prisma migrate deploy` path, then `npx prisma migrate status`. Never run a fixture or test command against production.
3. Deploy code only after migration. Hosted build generates the Prisma client normally; local shared dependencies are not regenerated or installed by the builder.
4. Configure separate `LIFECYCLE_TOKEN_SECRET`, retained T1 cron/Resend/Shopify credentials and the activation timestamp. Verify real delivery-field coverage and protected OFF response. Obtain owner approval of usage and reminder previews independently of review-mail approval.
5. Parent may separately configure scheduling and enable only approved channels. No backfill is provided or authorized here.

Rollback: set `SUPPLEMENTS_LIFECYCLE_ENABLED=false` first, disable scheduling, then revert application code if necessary. Retain the additive tables and ledger records so consent, opt-outs and uncertain sends survive rollback/redeployment. Never delete send or suppression records to retry. Token rotation invalidates outstanding links; retain unsubscribe capability when planning rotation. Provider acceptance is not proof of inbox delivery.
