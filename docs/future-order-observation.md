# Future-only Daily discovery — parent rollout contract

This change is a local candidate, not an active release. HIGH risk: authenticated writes and email discovery. Parent owns two independent exact-head reviews, hosted CI, provider qualification, subscriptions, configuration, production rollout and verification. No migration is required. All approved email templates/assets are unchanged.

## What is recorded

The existing `supplements_transactional_emails` table has string kind/status columns and a unique `(kind,dedupe_key)` key. New kinds are **facts**, never email attempts:

- `shopify_observation_event`: exact `<topic>:<X-Shopify-Event-Id>` receipt, status `observed`, attempt count zero. Receipt and facts commit in one transaction. No body or recipient is stored in the receipt.
- `order_observation`: numeric order ID key; status `observed`; current order snapshot, actual Shopify order `createdAt` and version `updatedAt`. The snapshot includes provenance and the explicit observation cutoff.
- `fulfillment_observation`: numeric fulfillment ID key; status `observed` only for Shopify `SUCCESS`, otherwise `observed_inactive`. Snapshot retains the fulfillment's actual creation/fulfilled-record timestamp, Shopify update version, delivery status/date and exact fulfilled line quantities, independently of current refunded quantity.

All these rows have null `sent_at`, `resend_message_id`, and claim token, zero attempts, and false send uncertainty. They never call claim/markSent or the custom confirmation sender. They are not evidence that any email was sent, accepted or delivered. No review_backfill rows are created.

Each authenticated, allowlisted event fetches **only its order by ID**, through the existing shop-bound Admin client, then atomically records complete bounded facts. Fulfillment callbacks work even if orders/paid was missed. Duplicate events do not repeat lookup after a committed receipt. Source-version checks prevent stale order/fulfillment snapshots replacing newer ones; an inactive fulfillment wins at equal version. A transient lookup/transaction failure returns503 and leaves no receipt if rolled back. A commit that completes after the HTTP budget remains idempotent on retry.

The query refuses incomplete line pagination or 50-or-more fulfillment results rather than treating a partial order as complete. Scope/PCD errors, missing orders or missing required factual fields fail closed and retry. Parent must monitor persistent503 and webhook removal/retry exhaustion; there is no historical reconciliation/import job here.

## Explicit mode and canonical time

`SUPPLEMENTS_ORDER_WEBHOOK_MODE=observe` is mandatory on the serving deployment **before registering Daily callbacks**. In this mode the route does not construct a custom email sender, and the handler cannot enter either confirmation dispatch branch. Resend is not needed for observation. `disabled` acknowledges without observing or sending; unknown values return503. Unset mode retains existing confirmation behavior for other consumers. The preflight saw no subscriptions to this Daily route, but it only saw the inspected app; it did not prove there are no admin/other-app consumers. This is why absence was not silently redefined.

At the first coordinated activation choose a new actual UTC instant `T`, in exact `YYYY-MM-DDTHH:mm:ss.sssZ` form. Do not use a timestamp from tests, preflight, or this document. Do not backdate to capture orders from a preparation interval. Set:

```
SUPPLEMENTS_ORDER_WEBHOOK_MODE=observe
SUPPLEMENTS_ORDER_OBSERVE_NOT_BEFORE=T
REVIEW_REQUESTS_ENABLED_AT=T
LIFECYCLE_USAGE_NOT_BEFORE=T
LIFECYCLE_REMINDERS_NOT_BEFORE=T
```

Deploy/read back this coherent configuration with all four sending flags false until the parent's coordinated enable step. Missing/invalid/future observation cutoff blocks observation and enabled observer jobs. The webhook trigger time **and actual order creation time** must be at/afterT; a post-T update to a pre-T order cannot seed it. Fulfillment facts beforeT are excluded. Only event-related point reads occur; no Shopify order-list import runs.

In observer mode reviews use the exact observation cutoff, without the legacy48-hour grace or7-day clamp. A first review job after14/21days still has the original correctT. Existing first-enabled markers are retained, never deleted. Review discovery additionally requires an observed order created at/after the active cutoff, excluding legacy seed/confirmation-only backlog. Non-observer consumers retain their original policy.

For re-enable after a deliberate no-catch-up pause, parent chooses a newT and moves the canonical observation and usage cutoffs forward together; never move a cutoff backward. Reset reminder activation on every restart as required by the existing due-day policy. Preserve all old rows and explicit consent. Reviews from pre-restart orders are excluded by the new order cutoff; opt-in reminders still require a current allowed due day and their final live checks.

## Discovery and capacity

Review discovery includes successful fulfillment facts, orders oldest first, with the existing1000-order scan and50-successful-send cap. Eligibility uses actual fulfillment creation time, not webhook receipt time or email acceptance: supplements14days, skincare/mixed21days. It retains current paid/cancellation/refund/product checks, suppression, renewal cooldown, follow-up eligibility and uncertain-send controls.

For an order with observation facts, those facts are authoritative for review products. Only products on an active (`observed`, Shopify `SUCCESS`) fulfillment qualify. A fulfillment cancelled after the initial request therefore yields no reminder, even while the order stays paid; mixed shipments remind only for still-active products. The legacy request-snapshot reminder fallback and backfill-seed shipment facts apply only to orders without observation facts.

Usage discovery rotates at most25 distinct order IDs per run. It includes recently updated successful fulfillment facts for an observed order created afterT even when order creation falls outside the120-day scan window. This prevents a late delivery update being stranded solely by order age. A new orders/paid callback is not required. Usage still performs the existing fresh Shopify SUCCESS + DELIVERED + nonfuture deliveredAt and complete quantity check; actual delivery must be after the usage cutoff and no more than14days old. Paid or merely fulfilled is not delivered. Each fulfillment has one usage preference; address changes cannot reuse another address's preference. Reorder still requires explicit versioned consent and final status/quantity/suppression checks. The366-day selection promise is unchanged.

No additional cron is committed here. `/api/jobs/lifecycle`, Node runtime,60-second route budget and existing bearer authentication are correct, and preflight verified Vercel Pro. **Shared provider quota/headroom and contention remain unqualified**, so the brief's capacity condition for adding the cron is not met. Parent should add exactly `17 * * * *` for `/api/jobs/lifecycle` once that qualification is complete, preserving review cron `0 14 * * *`. Do not add a second scheduler. Vercel sends `CRON_SECRET`; if `SUPPLEMENTS_CRON_SECRET` is set it must agree with that effective transport. OFF flags must be verified on the new serving deployment before any scheduler can dispatch.

25 scans/hour is an admission bound, not25 emails/hour or a delivery guarantee. Measure the active discovered population and wrap time against the14-day usage window. Each order may have multiple fulfillments and each job also revalidates live state. Existing35s lifecycle and40s review budgets and8s sender timeout remain. Monitor growing queue age and failed webhook deliveries; do not imply guaranteed capacity from these caps.

## App scopes and subscription plan (not executed)

Target existing app client `77f3ffdbcad348dee236d98dc169bd0f`, shop `nr9zd0-t5.myshopify.com`, shop ID `gid://shopify/Shop/100386242855`. Existing Admin transport is pinned to2026-07. Query `FutureOrderObservation` was schema-validated against2026-07, but validation does not grant scopes or prove real app access.

Required data access for this exact query: `read_orders`, `read_products`, and `read_customers` (nested customer ID/first name), plus approved protected-customer-data access for order email/name. The existing delivery/status readers also need their current order/product access. GraphQL reads of fulfillments and fulfillment line items inside this query use the read_orders alternative. Webhook subscriptions are different: in Admin API 2026-07, `FULFILLMENTS_CREATE`/`FULFILLMENTS_UPDATE` require `read_fulfillments` (or the approval-gated, app-attributed-only `read_marketplace_orders`), and `FULFILLMENT_EVENTS_CREATE`/`FULFILLMENT_EVENTS_DELETE` require `read_fulfillments`. The observer's registration therefore needs the read-only `read_fulfillments` grant. The exact reviewed scope plan is current grants plus `read_all_orders`, `read_customers` and `read_fulfillments`. Do not add write_orders, write_customers, fulfillment write scopes, or marketplace scopes for this observer.

`read_all_orders` qualification remains the separately assigned worker's job. It is needed for older-order final lookups, late deliveries beyond60days, and the existing up-to366-day opt-in promise. Do not silently shorten that promise or bypass live refund checks. A read scope never authorizes backfill. Parent must read back actual grants and run the exact query on an approved synthetic owner order; no query against customers was run by this builder.

Preserve the existing `ORDERS_PAID` callback to `https://www.iqonhealth.com/api/affiliates/webhooks/shopify` unchanged. Do not modify Health code, subscriptions or Shopify native order/shipping notifications. Native notifications stay ON.

After reviewed observer code/config is effective, register these five topics to **`https://www.iqondaily.com/api/webhooks/shopify/orders`**, JSON format, using the existing app and its existing webhook signing secret:

1. `ORDERS_PAID` (`orders/paid`).
2. `FULFILLMENTS_CREATE` (`fulfillments/create`).
3. `FULFILLMENTS_UPDATE` (`fulfillments/update`).
4. `FULFILLMENT_EVENTS_CREATE` (`fulfillment_events/create`).
5. `FULFILLMENT_EVENTS_DELETE` (`fulfillment_events/delete`), to refresh changed/removed delivery events.

Use no restrictive filter or payload includeFields that removes order ID. Both fulfillment-event topics carry `order_id`. Preserve Shopify event-ID and triggered-at headers. Do not copy a webhook delivery ID into the event-ID header. The app's webhook API version is app-level; read it back, do not change it globally as part of this task without accounting for Health.

Before creating subscriptions, paginate the app's complete current list; skip an already exact topic+destination+format match instead of creating a duplicate. Save the five new IDs for isolated rollback. Afterward paginate/read back the exact five tuples, API version, format, no unintended filters, app/shop identities and granted scopes. Capture sanitized delivery success/failure counts and zero order_confirmation/shipping_confirmation deltas; no recipients or token-bearing URLs in evidence. Qualification must use actual runtime credentials; a different profile key is insufficient.

Read-only configuration query and registration operation for the parent:

```graphql
query ObservationRegistrationReadback($after: String) {
  shop { id myshopifyDomain }
  currentAppInstallation { app { apiKey } accessScopes { handle } }
  webhookSubscriptions(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id topic uri format apiVersion { handle } includeFields }
  }
}
```

```graphql
mutation RegisterDailyObservation($topic: WebhookSubscriptionTopic!, $subscription: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $subscription) {
    webhookSubscription { id topic uri format }
    userErrors { field message }
  }
}
```

For each topic use subscription `{ "uri": "https://www.iqondaily.com/api/webhooks/shopify/orders", "format": "JSON" }`. These operations are plans, not instructions for the builder to execute. The parent must also inspect admin/other-app callbacks if relying on their absence.

Parent aggregate wave readback should replace the old confirmation-only counts with counts of `order_observation`/`fulfillment_observation` and include the active cutoff, cursor and oldest facts. Raw counts remain upper bounds, not final send-eligible counts. Use a read-only transaction; never call an enabled job to count.

## Conservative rollback

First stop dispatch: all four sending flags false and verify the serving runtime; in-flight sends may finish. Keep observation on if safe to preserve new facts, or set mode disabled to stop writes and acknowledge callbacks. Preserve all receipts, preferences, suppression, first-enable markers, claims and uncertain sends. Do not delete evidence or replay ambiguous mail.

Before rolling back to any older handler that ignores the observer mode, remove **only the newly created Daily subscription IDs** and account for queued retries/in-flight requests. The older handler can send custom confirmations regardless of lifecycle flags. Do not point active Daily subscriptions at a legacy handler. Prefer keeping the accepted observer handler with send flags OFF over reverting ingress code. Health subscriptions and native Shopify notifications remain untouched throughout.

References: [webhook headers/topics](https://shopify.dev/docs/api/webhooks/2026-07), [verification and duplicate delivery](https://shopify.dev/docs/apps/build/webhooks/verify-deliveries), [Order access and60-day limit](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Order), [Fulfillment timestamps](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/Fulfillment), [FulfillmentEvent access](https://shopify.dev/docs/api/admin-graphql/2026-07/objects/FulfillmentEvent), [registration mutation/version](https://shopify.dev/docs/api/admin-graphql/2026-07/mutations/webhookSubscriptionCreate).
