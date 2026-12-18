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

## Click counting

IQON Health's database is the only click store; this storefront only reports. On a landing (`/r/<CODE>` or `?code=`),
`captureAffiliateLink` reports the click when all of these hold (`lib/affiliate-link-clicks.ts`):

- the code is an active affiliate code (or the read-only Shopify lookup is unavailable: Health re-verifies). Paused,
  unknown and marketing codes are never reported;
- it is a person's `GET` document navigation: not `HEAD`, not a prefetch/prerender (`Purpose`, `Sec-Purpose`, `X-Purpose`,
  `X-Moz`, `Next-Router-Prefetch`, `RSC`), not a subresource (`Sec-Fetch-Dest` other than `document`), and the user agent
  is not a crawler, link-preview fetcher (iMessage/WhatsApp/Slack/Discord/Telegram/facebookexternalhit, ...), headless
  browser or HTTP library. In-app browsers (Instagram, TikTok, Snapchat, Pinterest, Facebook) count;
- this browser has not counted the same code in the last hour (`iqon_aff_seen=<CODE>`, HttpOnly, SameSite=Lax,
  Secure in production, Max-Age 3600; it holds only the code). The cookie is set only when Health accepted the click
  within the budget below, so a lost click never silences that browser for an hour;
- this IP has counted fewer than 60 clicks in the current 10-minute window (`clickCountAllowed`, on the shared
  Postgres-backed `enforceRateLimit` in `lib/affiliates/rate-limit.ts`, loaded on first use so the proxy bundle does not
  instantiate Prisma at module load; key `share-link-click`; checked alongside the Shopify lookup, so it adds at most
  250 ms when Shopify answers first). Any person's navigation with a well-formed, non-repeated code spends a slot, since
  Shopify has not answered yet. Over the cap the shopper still lands with the code cookie; the click is simply not
  reported, so a flood here cannot become a flood of signed POSTs to Health. A limiter error, or no answer within 250 ms,
  fails open and the click is reported.

The landing waits at most 600 ms for Health's answer (`LINK_CLICK_WRITE_BUDGET_MS`; Health's own `/r` gives its database
write 1.5 s, but a shopper landing here must not hang on a slow Health): `lib/affiliate-link-clicks.server.ts`
(`reportLinkClickWithinBudget`) resolves false at the budget (fail open: the shopper is redirected with the code cookie and
without the repeat cookie), hands the in-flight POST to `after()` so it finishes after the response (3 second timeout) and
still counts on Health, and swallows every error. Never silently (T56): a report that is not counted and is not an expected
`202` logs one line, a `console.warn` when the relay is not configured ("[affiliate-link-clicks] relay not configured,
click not reported") and a `console.error` with the path and status or the error name for anything else ("[affiliate-link-clicks]
/api/integrations/body/link-clicks answered 503, click GRACIE10 not counted"); the code may appear, never the secret, the
visitor hash, an IP or a user agent. Sign up reports log the same way.
Only a `202` with `counted:true` is an accepted click; `counted:false` (the code is not a confirmed affiliate code or is
paused, `repeat:true`: the same person within the hour, or `queued:true`: Health finishes the write itself) sets no
repeat cookie and logs nothing. It POSTs
`{"code","source","visitor"}` to Health
`/api/integrations/body/link-clicks` using the existing relay identity (`x-iqon-portal`, `Origin`, shared secret; the same
`SHARED_AFFILIATE_*` variables as the affiliate relay) plus `x-iqon-click-timestamp` and `x-iqon-click-signature`
(HMAC-SHA256 of `<unix seconds>\n<body>` with the shared secret; Health rejects anything older than 5 minutes). No new public
endpoint here, and Health's endpoint accepts nothing without both checks. When the relay variables are absent nothing is sent.

Unique clicks (T56, owner Dec 17: "the same person can only be counted once within an hour"): a person counts once per
hour per link, on both stores. A person is the repeat cookie above OR a keyed fingerprint, so a cookie-less in-app
browser, a private tab or three fast taps still count once. This storefront computes
`visitor = HMAC-SHA256(SHARED_AFFILIATE_RELAY_SECRET, "iqon-link-visitor-v1\n" + client IP + "\n" + normalized user agent)`
(`clickVisitorHash` in `lib/affiliate-link-clicks.server.ts`; client IP read like the shared limiter, user agent trimmed,
whitespace collapsed, lowercased, at most 512 characters) and sends only that 64-character hex hash inside the signed
body. Health keys it again with the store and code, keeps only that key for one hour
(`affiliate_link_click_keys`) and answers `counted:false, repeat:true` for a repeat. Without the relay secret no visitor
is sent and only the cookie applies. Deploy order: IQON Health first (it rejects unknown body fields), then this
storefront. Rollback safety: an IQON Health build older than unique clicks answers `400` "Invalid click" to a body with
`visitor`; the click report then logs a warning and resends once, at once, as `{"code","source"}` (signed again, inside
the same 3 second timeout), so a Health rollback loses the per-person rule, never the click.

Privacy: no raw IP address, user agent or cookie leaves this storefront or is stored; only the one-hour keyed hash
above. The user agent is otherwise only read in memory to skip bots. Health stores one counter per affiliate, New York
day, store and source.

## Sign ups from share links (T42)

Owner ask (Dec 17, 2026): see not only clicks but how many people sign up from each affiliate's link, in the admin and
on the affiliate's own dashboard. On this storefront a sign up is the native `/account` passwordless sign-in that
**created** the Shopify customer while the browser still carried the link cookie (`iqon_affiliate_code`, set by a counted
`/r/<CODE>` landing). An existing customer logging in is never a sign up.

- Decision (`lib/customer-account/link-signup.ts`): after the session is created in `callbackRoute`, and only when the
  link cookie is present, one extra Customer Account read (`IQONLinkSignupCustomer`: id, `creationDate`, email). The
  customer is new when it is the signed-in customer and `creationDate` lies within the login transaction's lifetime
  (10 minutes) before the callback. Shopify creates the customer when the passwordless code is verified, moments before
  the redirect back, so a genuine first sign-in always falls inside that window.
- Report (`reportLinkSignup` in `lib/affiliate-link-clicks.server.ts`): `POST <Health>/api/integrations/body/link-signups`,
  signed exactly like a click (relay identity, timestamp + HMAC of the body), body `{accountKey, code, emailHmac}`:
  `accountKey` = SHA-256 of `daily:<customer gid>` (the once-per-account key), `emailHmac` = HMAC-SHA256 of the lowercased
  email with the relay secret so Health can refuse the affiliate's own account without receiving the email (null when
  Shopify returned none). No email, name, gid, IP or user agent travels; Health stores only the hashes.
- Health applies the shared rules: the code must belong to an active affiliate, the account must not be the affiliate's
  own, nothing before the tracking start, once per account. It answers `202 {counted:true}` only when it stored the row.
- Bounded like a click (600 ms budget, 3 s timeout, `after` handoff); every failure is swallowed. The sign-in response is
  identical whether or not the report happened. The relay env (`SHARED_AFFILIATE_*`) unset means nothing is sent.
- No schema change on this storefront; the `affiliate_link_signups` table and its migration live in IQON Health.

## Dashboard

`components/affiliates/SupplementsCode.tsx` shows "Your Supplements & Skincare link" (owner label, Dec 16) with a Copy button once the Daily code is confirmed active.
`components/affiliates/LinkClicksCard.tsx` is the "Your links" section (owner steer 2, Dec 16): one period switcher (Today /
7 days / 30 days / All time, default 30 days; `components/affiliates/shared/LinkClicksPeriod.tsx`), a summary row of total
clicks and orders across both links, then one card per link with the same anatomy (label "Peptides" or "Supplements &
Skincare", domain as muted text, truncating link field with Copy / Copied, that link's clicks and orders for the period and
one conversion line), read through the relayed `GET /api/affiliates/link-clicks`. Any number that cannot be read says
"Not available". Link tracking started from zero on Dec 16, 2026 (New York; `LINK_TRACKING_START_DAY` in
`lib/affiliate-link-clicks.ts`, the same constant as IQON Health's `LINK_TRACKING_START`): IQON Health counts only clicks
and code orders on or after it, "All time" means since then and the copy says "Since Dec 16, 2026". Orders are "Orders with
your code" (orders carry no share link attribution). Conversion (`conversionLabel`, T56, the same rule as IQON Health) is
orders divided by unique clicks, shown from the first click with one decimal and no cap: it can pass 100% because orders
with the code also come from people who typed it at checkout without clicking ("3,200.0%" for 2 clicks and 64 orders,
"0.0%" for clicks and no orders, "No clicks yet" with no clicks, "Not available" when either count could not be read). The
cards say "Conversion is orders divided by unique clicks." (`CONVERSION_DEFINITION`); counts are exact (`formatCount`) and a count of 1 reads "Click". Sign ups
(T42) sit between clicks and orders on every card and in the summary ("Sign up" for 1), with a "Sign up rate" line under
the conversion that follows exactly the same rule (`signupRateLabel`); an older Health or a failed read says "Not available",
never 0. The admin roster's Clicks column shows the all-time total only, linked to that affiliate's row in the
admin Link clicks view (`/affiliates/admin/link-clicks`, sidebar item next to Affiliates; steer 3): totals for the period,
the same switcher, search, a sortable table from 1024px (compact cards on phones) with Peptides clicks, Supplements &
Skincare clicks, total clicks, orders, conversion, sign ups and sign up rate per affiliate (all sortable), 50 per page, and
Export CSV (Health adds the "Sign ups" and "Sign up rate" columns). The month over month tiles gain a "Sign ups"
measure, second, when Health sends it; the admin month over month table and phone cards always carry the column and show
"Not available" from an older Health. The trend readout and range sentence add "N sign ups" when the points carry them and
leave sign ups out when Health says `signupsAvailable: false` (never a made-up 0). On sign-in the one extra customer read
is abandoned after `LINK_SIGNUP_READ_BUDGET_MS` (1.5 s) and the wait on the Health report after `LINK_CLICK_WRITE_BUDGET_MS`
(600 ms, the same budget as a click; a slower report still finishes in `after` within the 3 s timeout), so a slow Shopify
or Health never holds the redirect. Its data is the relayed
`GET /api/affiliates/admin/link-clicks` (`?format=csv&period=` for the export; `lib/affiliates/shared-route-allowlist.ts`),
which IQON Health answers with the same two queries as the affiliate dashboard, admin session only (401 / 403 enforced
there). The relay never reflects `Content-Disposition`, so the export anchor carries its own `download` name.

Trends and month over month (T37, Dec 16): IQON Health computes both (its `lib/affiliates/link-trends.ts`) and sends them in
the same two payloads as top-level `trend` and `mom` fields, preformatted, so this portal never redoes the math.
`lib/affiliate-link-trends.ts` holds the types, the shape checks (a malformed field reads as not available, an absent one
means an older Health and the blocks are not shown) and the same honesty rules: every link metric starts from zero on
Dec 16, 2026 (New York, the T39 reset; `LINK_TRACKING_START_DAY` in `lib/affiliate-link-clicks.ts`), counts are exact ("1 click", "2 orders with code"), a conversion rate is shown for every day and range with at least one
click, with no cap ("No clicks yet" otherwise; the chart's Conversion tab says "No clicks in this range yet" when nothing
is drawn), and until last month lies entirely
after the tracking start every month over month tile says "Tracking started Dec 16, 2026" (no percentage before a full
prior period exists; a previous period of 0 reads "None in the same days last month"). `components/affiliates/shared/ClickTrendChart.tsx`
(plain SVG, redesigned on the owner's steer of Dec 16 2026, T41: the headline total for the range with its change against the same number of days before, only when they were all tracked, a smooth monotone area in the brand ink with a soft gradient, Clicks / Conversion tabs instead of a second axis, three faint gridlines, start / middle / end dates, a crosshair with a floating card on hover, tap or arrow keys, a reveal that prefers-reduced-motion turns off, "First clicks will show here" on a flat baseline when the range is empty; 7 / 30 / 90 days, "Both links" / "Peptides" /
"Supplements & Skincare", a summary sentence and a pointer readout, fits 390px) and `components/affiliates/shared/MomTiles.tsx`
(six tiles since T42: clicks, sign ups, orders with code, conversion, sales, commission earned; up or down arrow with "Up 12.5%" / "Down 3.0%" /
"No change" in the theme's neutral colors, never green or red; the conversion's change is in percentage points when Health
sends `points`, "Down 0.6 pts from 2.7%", T41; one footnote beneath, "Refunds can lower past months.") sit below the link cards
in `LinkClicksCard.tsx` ("Daily clicks", "Month over month"). In the month tracking began Health's caption reads "Since
Dec 16, no full month yet to compare"; "Not available" in the conversion slot is set in the muted style like a null counter;
in the admin roster "No clicks yet" is set in the sentence style so it stays on one line in the phone card; the
chart's range and link pills draw their focus ring inside the button so the scrolling pill never clips it (all T41). The admin Link clicks view draws every affiliate combined in its totals section, has a second
table view "Month over month" (six columns since T42, sorted by the change, affiliates with nothing to compare last) and opens a row
into that affiliate's own chart and tiles through the same relayed path with `?view=trend&affiliate=<id>` (Health enforces
admin only and answers 400 / 404 for a bad view or id; no allowlist change: the path already relays with its query).

## Configuration (owner action at deploy)

Link validation needs the read-only Admin credentials on the IQON Daily Vercel project:

- `SUPPLEMENTS_SHOPIFY_STORE_DOMAIN=nr9zd0-t5.myshopify.com`
- `SUPPLEMENTS_SHOPIFY_CLIENT_ID` and `SUPPLEMENTS_SHOPIFY_CLIENT_SECRET` (the existing qualified app's client-credentials pair,
  `read_discounts` scope; never a `NEXT_PUBLIC_` variable).

Without them every link lands normally and stores nothing. No database migration, no Shopify discount is created or edited.

## Rollback

Revert the commit. There is no schema change on this storefront (the click counter migration lives in IQON Health and must
stay deployed there before this storefront reports; if Health is older, reports get a 404, are not counted and each logs one error line). Existing cookies expire within 30 days and are ignored once the code paths are gone.

## Tests

- `tests/ui/affiliate-links.test.ts`: capture rules, cookie attributes, open redirects, proxy `?code=`, read-only lookup (vitest, CI).
- `tests/ui/affiliate-link-clicks.test.ts`: which landings are reported, repeat cookie, bots/HEAD/prefetch, the signed
  report (headers, HMAC, no visitor data, timeout, never throws, never silent: one log line per failed report, the one
  resend without `visitor` after a 400), the signed sign up report (T42: hashed body, never the
  gid or email, 202 counted only, budget), the sign up rate rule, relayed read (vitest, CI).
- `tests/ui/affiliate-link-clicks-ui.test.ts`: dashboard "Your links" card (period switcher, summary, per-link clicks / sign ups / orders / conversion / sign up rate, unavailable states, older-Health payloads), roster Clicks column and the admin Link clicks view (sign ups and sign up rate columns, totals, sort).
- `tests/customer-account/link-signup.test.ts`: T42 sign-in hook against the fake provider and a real session store: a
  customer created during the login with the link cookie is reported once (hash + HMAC body, signed), an existing customer
  or a sign-in without the cookie never is, and a Health outage, refusal or failed read leaves the sign-in untouched
  (`scripts/account-test-db.sh node --import tsx --test tests/customer-account/link-signup.test.ts`, CI customer-account step).
- `tests/ui/affiliate-link-trends-ui.test.ts`: T37 helpers and shape checks (exact counts, conversion from the first click with no cap, "Tracking started"), the
  trend chart, the month over month tiles, both blocks on the dashboard card and the admin view (combined chart and tiles, the
  "Month over month" table view and sort, the open row's relayed `?view=trend&affiliate=` fetch, older-Health payloads).
- `tests/cart-routes.test.mjs`: pre-apply through the existing path, once, identical to typing; customer override; bundle parity;
  silent drop; malformed cookie; Shopify failure (node:test, CI step "Storefront cart routes").
- `tests/affiliates/affiliate-link-attribution.test.ts`: order carries the code once; real-Postgres credit exactly once (CI).
- `tests/e2e/affiliate-link.e2e.mjs`: real Chromium at 390x844 and 1440x900 against the production build with the offline fixture
  (`npm run build:vercel && node --test tests/e2e/affiliate-link.e2e.mjs`, local evidence; screenshots in the task handoff).
- `tests/e2e/affiliate-link-login.e2e.mjs`: the code survives customer sign-in. Land through `/r/<CODE>`, sign in through
  Shopify's hosted page (MOCK provider, the browser leaves the domain and returns through the real `/account/callback`), add
  from the home page: the code is applied in the bag, the checkout summary and the cart handed to Shopify's checkout; a
  paused code is never applied (`npm run build:vercel && scripts/account-test-db.sh node --test tests/e2e/affiliate-link-login.e2e.mjs`).
