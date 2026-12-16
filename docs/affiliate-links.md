# Affiliate share links (IQON Daily storefront)

Owner request (16 Dec 2026): every affiliate gets a link that applies their code automatically at checkout when a
customer shops through it. Health builds the matching `https://www.iqonhealth.com/r/<CODE>` link and shows both links on the
affiliate dashboard; this document covers the IQON Daily (Shopify) side.

## Link formats

| Form | Behavior |
|---|---|
| `https://www.iqondaily.com/r/<CODE>` | Case-insensitive. Lands on the home page, or on `?to=<path>` when that is a same-origin storefront path. |
| any storefront URL with `?code=<CODE>` | Same capture; lands on the same URL with the `code` parameter removed. |

`to` accepts only a path starting with `/`. Absolute URLs, `//host`, `/\host`, control characters, and the `/api`, `/account`,
`/affiliates`, `/_next` and `/r` paths fall back to `/`. The `?code=` form is handled by `proxy.ts` for storefront pages only:
never API routes, Next internals, static files, the account sign-in callback (its own OAuth `code`), the affiliate portal or `/r` itself.

## Capture (server side)

`lib/affiliate-links.server.ts` validates the code with one read-only Shopify Admin API query (`codeDiscountNodeByCode`)
through the existing `lib/affiliates/shopify-admin.ts` adapter. The code is stored only when all of these hold:

- the discount exists and is a `DiscountCodeBasic` with status `ACTIVE`;
- it belongs to an affiliate: Health titles every affiliate-owned discount on this store `IQON <affiliateId> <ownershipToken> v<n>`
  and may tag it with the `iqon.affiliate_owner` metafield. Either signal is accepted; a marketing code such as `SPRING10` has neither.

Unknown, paused (`EXPIRED`), scheduled or non-affiliate codes set nothing and show no error: the visitor simply lands.
If the Admin credentials are not configured, or Shopify cannot be reached, the link also lands normally without a cookie (fail closed).

Cookie: `iqon_affiliate_code`, HttpOnly, `SameSite=Lax`, `Secure` on https, `Path=/`, 30 days. The last valid link clicked wins;
a later invalid link does not clear an earlier valid one. The response is `302`, `Cache-Control: private, no-store` and
`X-Robots-Tag: noindex, nofollow`.

## Applying the code (cart)

`lib/shopify.server.ts` attaches the stored code to a non-empty bag through the **same** `cartDiscountCodesUpdate` mutation a typed
code uses, when the bag is read (`GET /api/cart`), or after an `add` or `update`. Shopify prices it; the storefront adds no pricing math.
Shopify carries cart discount codes into the hosted checkout, so the order records the code exactly like a typed one.

- The code is sent once; later reads do not re-send a code already on the bag.
- If Shopify reports the code not applicable (deactivated, or another order code already wins), the previous code list is restored
  and the cookie is cleared. Nothing is shown to the customer.
- A `discount` action is the customer's own code list. Removing the code with the bag's remove control clears the cookie, so the link
  does not re-apply it. Typing another code keeps both listed; Shopify decides which applies.
- Bundle tiers remain Shopify automatic discounts and are unchanged: a linked code sends exactly what typing it sends
  (asserted by snapshot equality in `tests/cart-routes.test.mjs`).
- A Shopify failure while attaching never breaks the bag; the link is kept for the next request.

## Attribution

The Shopify order carries the code in `discountCodes`; `normalizeOrder` maps it to `coupon_lines` and the existing ledger
ingestion matches `promoCode` case-insensitively and credits the affiliate once per order (idempotent across webhook replays).
Health remains the only attribution and payout authority; this storefront's affiliate webhook stays disabled (410).

## Dashboard

`components/affiliates/SupplementsCode.tsx` shows "Your IQON Daily link" with a Copy button once the Daily code is confirmed active.

## Configuration (owner action at deploy)

Link validation needs the read-only Admin credentials on the IQON Daily Vercel project:

- `SUPPLEMENTS_SHOPIFY_STORE_DOMAIN=nr9zd0-t5.myshopify.com`
- `SUPPLEMENTS_SHOPIFY_CLIENT_ID` and `SUPPLEMENTS_SHOPIFY_CLIENT_SECRET` (the existing qualified app's client-credentials pair,
  `read_discounts` scope; never a `NEXT_PUBLIC_` variable).

Without them every link lands normally and stores nothing. No database migration, no Shopify discount is created or edited.

## Rollback

Revert the commit. There is no schema change. Existing cookies expire within 30 days and are ignored once the code paths are gone.

## Tests

- `tests/ui/affiliate-links.test.ts`: capture rules, cookie attributes, open redirects, proxy `?code=`, read-only lookup (vitest, CI).
- `tests/cart-routes.test.mjs`: pre-apply through the existing path, once, identical to typing; customer override; bundle parity;
  silent drop; malformed cookie; Shopify failure (node:test, CI step "Storefront cart routes").
- `tests/affiliates/affiliate-link-attribution.test.ts`: order carries the code once; real-Postgres credit exactly once (CI).
- `tests/e2e/affiliate-link.e2e.mjs`: real Chromium at 390x844 and 1440x900 against the production build with the offline fixture
  (`npm run build:vercel && node --test tests/e2e/affiliate-link.e2e.mjs`, local evidence; screenshots in the task handoff).
