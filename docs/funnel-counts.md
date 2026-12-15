# First-party daily funnel counts (IQON Daily storefront)

Measurement option (a) from the Dec 2026 measurement-contract memo: **unjoined** daily totals per product handle.
Options (b) (cart-to-paid key) and (c) (pre-cart identifier) were rejected and are not built.

## What is counted

One row per UTC day, product handle and step, holding a single integer count:

| Step | When the browser sends it |
|---|---|
| `landing` | The first counted product-page view in a browser tab session. A `sessionStorage` boolean (`iqon:funnel-landed` = `"1"`) marks the tab. It holds no identifier. |
| `product_view` | Every product-page view, including the landing view. |
| `add_to_cart` | Only after `/api/cart` confirms a successful add and returns the added line. Failed adds are not counted. |
| `handoff_click` | A real activation of the prepared Shopify checkout link: pointer click, keyboard Enter or middle click. It counts once per prepared link, for each distinct catalog handle in the bag. It is sent with `fetch(..., {keepalive: true})`, never awaited, and never prevents or delays the navigation. A link that points to `/checkout` (the review step) is not counted. |

Handles must be in the storefront catalog (`lib/catalog.ts`). Requests for any other value are dropped.

## Consent and feature flag

- The browser sends nothing unless **all** of these are true:
  - the server sets `FUNNEL_COUNTS_ENABLED=1`, which is passed to the client by `app/layout.tsx`;
  - native Shopify consent is loaded and fresh, and reports `analytics === true` (`lib/shopify-consent.ts`);
  - Global Privacy Control is not set.
- If consent is still unresolved, nothing is sent. A product view is sent only once consent loads.
- With the flag absent or set to any other value, the client sends nothing, and `POST /api/funnel` returns 204 without writing.
- The default is **off** in every environment.
- The existing `marketing && saleOfData` gates for Google and Meta, and the existing GPC handling, are unchanged.
- No cookie, vendor or Shopify/Hydrogen analytics is added.

## Ingest: `POST /api/funnel`

- Accepts JSON `{handle, step}` only. Any other field is ignored.
- Always returns `204` with no body, so the response says nothing about validation or storage.
- Writes nothing when any of these is true:
  - the flag is off, or there is no database;
  - the request is not a same-origin browser POST: `Origin` must equal the site origin, `Sec-Fetch-Site` must be absent or `same-origin`, and the content type must be `application/json`;
  - the user agent is missing or matches a common bot or tool pattern (checked in memory, never stored);
  - the body is over 256 bytes;
  - the step or handle is invalid.
- The client sends the request without cookies (`credentials: "omit"`). The Referer is reduced to the origin (`strict-origin`), so no path, query or click ID is sent.
- A write is one atomic statement: `INSERT ... ON CONFLICT (date, handle, step) DO UPDATE SET count = count + 1`.
- On a database error, only a fixed message and the error code are logged. The request and body are never logged.

## Read: `GET /api/funnel/daily?from=YYYY-MM-DD&to=YYYY-MM-DD`

- Requires the existing admin session through `requireAdminSession` (`lib/affiliates/auth-guards.ts`); no new auth is added. The route sits outside `/api/affiliates/*`, so `proxy.ts` does not relay it.
- The local `app/api/affiliates/admin/*` route files also import this guard, but in production `proxy.ts` relays every `/api/affiliates/*` request to the shared service, so those local handlers do not run there. This route is therefore the **first live direct caller** of `requireAdminSession`; verify it live before relying on it (see the enable checklist).
- The range uses inclusive UTC days, at most 366 days.
- Returns `{ok, from, to, rows: [{date, handle, step, count}]}` with `Cache-Control: no-store`.

Equivalent read-only SQL:

```sql
SELECT to_char("date", 'YYYY-MM-DD') AS date, handle, step, count
FROM supplements_funnel_daily_counts
WHERE "date" BETWEEN DATE '2026-12-15' AND DATE '2026-12-31'
ORDER BY "date", handle, step;
```

## Migration and rollback

- Migration: `prisma/migrations/20261215000000_supplements_funnel_daily_counts/migration.sql`. It creates one table, `supplements_funnel_daily_counts`, with these columns:
  - `date DATE`;
  - `handle TEXT`, a lowercase slug of at most 100 characters;
  - `step TEXT`, one of the four steps;
  - `count INTEGER >= 0`;
  - primary key `(date, handle, step)`.
- Deploys never run migrations (`build:vercel` only runs `prisma generate`). Apply the migration with `prisma migrate deploy` before setting the flag. Until then, an enabled endpoint still returns 204 and stores nothing.
- Rollback, in this order:
  1. Unset `FUNNEL_COUNTS_ENABLED`, or set it to anything other than `1`, and redeploy. The client stops sending and the endpoint stops writing.
  2. Optionally, run `down.sql` from the same directory (`DROP TABLE IF EXISTS "supplements_funnel_daily_counts";`).
  3. Then delete that migration's row from `_prisma_migrations` so a later deploy can apply it again.

## Known limits

- **Unjoined.** The four totals are separate counts, not the same visitors. Never divide them into a per-visitor conversion rate.
- **Consented visitors only.** Visitors without analytics consent, with GPC, or whose consent has not loaded are not counted. All four steps undercount.
- **Bots and QA are not fully filtered.** The user-agent pattern drops common crawlers and tools only. A script can forge headers, and internal QA in a normal browser is counted. There is no per-client rate limit, because no identifier is processed.
- **Landing per tab.** Some browsers copy `sessionStorage` into a duplicated tab. A blocked `sessionStorage` sends no landing, but still sends `product_view`.
- **Catalog.** Only handles in `lib/catalog.ts` are counted. A product sold only through Shopify tags, and absent from the catalog file, is not counted until it is added there.
- **UTC days.** Dates are UTC server days, not America/New_York days.
- **`product_view` counts document loads, not perceived page views.** It is sent once per product-page document load (with consent). The consent-freshness boundary in `lib/shopify-consent.ts` reloads the page when the window regains focus (`lib/shopify-consent.ts:87`), and also on a back/forward-cache restore or a consent change in another tab. Each reload sends another `product_view`. Switching away from a product tab and back therefore adds a view, so the total exceeds the page views a visitor would perceive. The `landing` step is not repeated by these reloads, because the tab's `sessionStorage` flag survives them.
- **`handoff_click` counts handles, not clicks.** One checkout activation adds 1 for **each distinct catalog handle** in the bag. A bag with three different products adds 3. The total is the number of product handles handed off to checkout, not the number of checkout clicks or checkouts.

## Enable checklist

Do these in order. Do not skip a step, and do not set the flag first.

1. **Owner approval.** The owner approves turning on first-party counting in production.
2. **Apply the migration.** Run `prisma migrate deploy` against the production database, so `supplements_funnel_daily_counts` exists. Deploys never do this (see "Migration and rollback").
   - If the flag is set before this step, nothing is stored, but every counted request logs `[api/funnel] count not stored (P2010)`. That is log noise, not data loss beyond the missing counts; apply the migration to stop it.
3. **Rate-limit the ingest.** Add a Vercel Firewall rate-limit rule on `POST /api/funnel`, keyed by client IP. The endpoint has no per-client limit of its own, because it processes no identifier.
4. **Set the flag.** Set `FUNNEL_COUNTS_ENABLED=1` for Production and redeploy.
5. **Verify the read route live.**
   - A real admin session gets `200` from `GET /api/funnel/daily?from=YYYY-MM-DD&to=YYYY-MM-DD`.
   - A request without an admin session (signed out, or a non-admin affiliate) gets `401` or `403`.
   - This matters because this route is the first live direct caller of `requireAdminSession`: the `/api/affiliates/*` callers are relayed by `proxy.ts` and never ran it in production.
   - Fallback: if the admin route does not return `200` for a real admin, read the counts with the read-only SQL above until the route is fixed. If a non-admin ever gets `200`, unset the flag and treat it as a security issue.
