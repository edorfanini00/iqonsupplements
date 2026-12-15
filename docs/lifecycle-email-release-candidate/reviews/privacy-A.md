# Independent HIGH review A — APPROVE

Exact reviewed HEAD: `0bba91ce70ab51d4208a22c7eaa905e6ae24fe1e`  
Base: `c2605be6e85827f824ae5c65d55552d0982e9313`  
Repository: `/Users/edorfanini/Projects/iqondaily-review-requests-r2`

APPROVE for the bounded Phase 1 code change. No HIGH or MEDIUM correctness/security defect found in the reviewed diff. This is one independent review, not release, deployment, provider activation, or send approval. Platform URL retention and shared provider tracking remain unresolved activation gates.

## Independence and scope

Fresh independent Codex reviewer session; no builder conclusions or other reviewer results were read. Read REVIEW-A.md, SECURITY-FIX-BRIEF.md, SECURITY-IMPLEMENT.md, security-boundary-verification, requesting-code-review, and RISK-TIERED-REVIEW. HIGH because bearer authorization, sensitive review data, suppression writes and shared sender behavior cross security boundaries. No subagents or alternate model/provider routes were invoked; the runtime model label was not separately verified by a tool.

Verified required SHA and empty porcelain status before review and after all checks. No implementation changes, branch changes, live secrets, provider access, production DB access, sends, infrastructure operations, push, PR, merge or deployment. Evidence is confined to this review-A directory. The explicitly authorized browser test temporarily created its own synthetic fixture route and removed it; its local Next server and Chromium process exited.

Protected resources: bearer tokens, selected-order review content/default display name, review/suppression mutations, email ledgers and operational output. Review-purpose tokens authorize only their included order/products; unsubscribe-purpose tokens authorize opt-out, including mailbox POSTs without browser credentials. Invalid/expired/wrong-purpose credentials cannot grant those mutations. Review writes still require exact Origin and acceptable Fetch Metadata. GET documents do not mutate; unexpected datastore failures return generic private 503 responses.

## Findings

No blocking findings.

LOW, existing documentation follow-up: `lib/reviews/emails.ts:53` and `:55` still describe tokens as containing “zero PII.” The corrected description at `lib/reviews/token.ts:15` and `docs/review-requests.md:72` accurately treats readable order/product identifiers as linkable and the token as bearer authority. Reproduce with `rg -n 'zero PII' lib/reviews/emails.ts`. This predates the patch, and the implementation brief expressly freezes that template file, so it is not a Phase 1 blocker or a request to alter the frozen source.

## Acceptance matrix

FIXED includes preserved requirements verified on this head. NOT FIXED external gates are deliberately outside Phase 1.

| Item | Status | Evidence |
| --- | --- | --- |
| Private pages bypass storefront layout, catalog serialization and React/RSC bootstrap | FIXED | `app/review/[token]/route.ts:7`, `app/review/unsubscribe/[token]/route.ts:5`, `app/review/route.ts:3`, `lib/reviews/private-document.ts:7`; privacy units and browser direct-load checks show one first-party script, no private-page external requests, no public sentinel. |
| Valid, invalid, expired, missing-products and unavailable states | FIXED | `lib/reviews/private-pages.ts:10–20,43–51`; privacy unit state matrix; browser valid/invalid/expired review and unsubscribe, and unavailable review. Missing products is exercised through injected product lookup because signed production tokens contain known handles. |
| Synchronous URL cleanup on valid and error documents; honest reload state | FIXED | `public/review/private-form.js:5`, `lib/reviews/private-document.ts:13`; browser reload/back/forward assertions. This changes displayed history only. |
| CSP, cache, referrer, robots and nosniff response controls | FIXED | `lib/reviews/private-document.ts:5–8`, `lib/reviews/private-response.ts:2–7`; unit header checks and browser operation under the document policy. CSP permits only same-origin script/style/image/connect/form, forbids base/frame embedding, and has no inline-script allowance. Browser reports zero page errors. |
| Private data escaping/minimal serialization | FIXED | `lib/reviews/private-document.ts:2–3`, `lib/reviews/private-pages.ts:21,31–39`; hostile HTML/script strings remain escaped; token occurrence checks locate only hidden form fields; browser updates use textContent (`public/review/private-form.js:34–38`). Hidden bearer inputs intentionally remain sensitive. |
| Native document boundary and public runtime removal | FIXED | Browser exercises actual public layout with captured Shopify/Google scripts and sentinels, then native anchor and Next fallback; both produce a fresh document. Public/private exit links in generated HTML are native anchors. Source search found no generated production bearer Next Link/router transition/prefetch. See fallback qualification below. |
| Neutral rating selection, requested-product order, display-name prefill, keyboard and recovery | FIXED | `lib/reviews/private-pages.ts:15–39`, `public/review/private-form.js:7–44`; 390/1280 screenshots inspected, no overflow, initial rating 4/name prefill, radio ArrowRight/Tab, focused safe error, successful retry without losing text. |
| Published/pending review editing and rejected lock | FIXED | `lib/reviews/private-pages.ts:26–32`; browser checks published/pending Edit buttons, rejected absence, successful edit/reopen; unchanged `lib/reviews/store.ts:329` retains authoritative rejected lock and idempotent/update semantics. |
| Review method/CSRF/body/rate/purpose/product authorization | FIXED | Unchanged `lib/reviews/submit.ts`; 41-test privacy/review run retains CSRF/origin, escaping, body, token and rate checks; real browser JSON POST successfully passes the existing Origin validator. No validator relaxation. |
| RFC8058 and no-JS human unsubscribe | FIXED | `lib/reviews/unsubscribe.ts:65`, unchanged token/body logic plus early method guard; URL-encoded and multipart query-token POSTs succeed without Origin/cookies, malformed/expired/wrong-purpose inputs cannot suppress, duplicates retain order/address idempotency; browser native no-JS form works. Existing bounded body behavior remains. |
| Unsupported private API methods carry safe headers and do not mutate | FIXED | `app/api/reviews/submit/route.ts:27–32`, `app/api/reviews/unsubscribe/route.ts:14–19`, `next.config.ts:25`; actual local HTTP GET/HEAD/OPTIONS/PUT/PATCH/DELETE return 405, private/no-store, no-referrer; fixture events stay empty through GET/method phase. |
| Unexpected job/submit/unsubscribe failures have fixed private responses | FIXED | `lib/reviews/private-response.ts:11–14`; API dynamic imports and work are inside the boundary. Privacy tests inject pre/post claim and before/after committed mutation failures: generic 503, fixed logs, no claimed success or retry. |
| Review telemetry drops arbitrary identifiers/errors and uses random correlation | FIXED | `lib/reviews/telemetry.ts:3–27`, `lib/reviews/job.ts:147,231,553,600`; markers in message/name/stack/cause/URL/recipient/order/message fields excluded from captured output and newly persisted failure strings. Unknown sender errors become fixed categories. |
| Shared sender/image/public-reader error hygiene and business semantics | FIXED | `lib/orders/webhooks/sender.ts:64,80,122`, `lib/orders/emails/images.ts:98`, `lib/reviews/public.ts:81`; 13 selected shared units pass configuration/permanent/uncertain classification, conflict handling/replay, default sender and image fallback. Lifecycle caller uses the same preserved outcome booleans and fixed failure categories. |
| Four flags, cutoff/TTL/trigger/consent/cron and approved presentation remain unchanged | FIXED | `source-invariants.json` records equal base/head Git object IDs for review email, lifecycle tree, config/constants/eligibility/store/submit, cron, image tree and public layout/privacy/store shell/reviews. Review kill-switch unit and two targeted lifecycle flag/suppression units pass. Browser explicitly sets all four flags false. No claim of live environment readback. |
| Privacy test included in hosted CI selection | FIXED | `.github/workflows/ci.yml` adds only tests/reviews/privacy.test.ts to the existing review step; runner label unchanged by this diff. |
| Builder RED proof, lint/typecheck, production build and final-head hosted CI result | NOT CHECKED | Not independently replayed/read in this bounded review. No local full suite, build or typecheck run. Parent must verify exact-head hosted CI and builder evidence. |
| Platform path/query/body/header retention and legacy URLs | NOT FIXED | Known external activation gate. Initial requests still contain bearer URLs. Browser cleanup and response headers do not erase server/platform retention. No platform configuration read or changed. |
| Shared Resend open/click tracking and sender qualification | NOT FIXED | Known external activation gate from the brief; no provider access or changes. Phase 1 is not end-to-end bearer privacy or send readiness. |

### Navigation qualification

The synthetic Next Link case first issues one RSC fetch in the public document, then the framework falls back to a full document because the response is HTML. `browser/network.json` records it. This proves the final document does not retain the public runtime; it does not prove the public document never requested the bearer URL. No production bearer Next Link was found, and native anchors are the required production boundary. Do not use this fallback test as permission to introduce bearer Next Links, prefetch or router transitions. Actual native navigation and direct email-link loads remain the relevant isolated paths.

## Checks executed

All commands ran in the reviewed repository with a fresh environment (`env -i`, only PATH/HOME/TMPDIR supplied; browser receives only its harness-defined synthetic environment). No dotenv credential file was present: only .env.example was listed. Inspected the browser fixture hook and its imported fake Shopify hooks before execution; database operations use the in-memory injected Prisma object, server fetch rejects external destinations, and browser third-party scripts are served from committed captures with other external requests aborted.

1. `node --import tsx --test tests/reviews/privacy.test.ts tests/reviews/unit.test.ts` — 41 passed, 0 failed; `privacy-unit.tap`.
2. `node --import tsx --test --test-name-pattern='sender privacy|Resend errors|Resend invalid_idempotent_request|idempotency conflict|uncertain attempt|certain rejection|order emails default|images:|image lookup privacy' tests/orders/webhook-handler.test.ts tests/orders/templates.test.ts` — 13 passed, 0 failed; `shared-unit.tap`.
3. `node --import tsx --test --test-name-pattern='independent usage/reminder permissions|unsubscribe GET is safe' tests/lifecycle/unit.test.ts` — 2 passed, 0 failed; `lifecycle-unit.tap`.
4. `E2E_SCREENSHOTS=/Users/edorfanini/.hermes/workspace/iqondaily-growth-program/email-premium-redesign/private-boundary-phase1/review-A/browser node --test tests/e2e/review-private-boundary.e2e.mjs` — 1 passed, 0 failed, approximately 100 seconds; `browser.tap`, `browser/browser-result.json`, `browser/network.json`, `browser/fixture-events.jsonl` and screenshots. No page errors. The fixture's single review write and suppression writes occur only after explicit test POSTs.
5. Read entire changed runtime path and diffs; inspected untouched submit/store/token/lifecycle/shared sender consumers for regressions. Audited generated links and compared protected Git objects (`source-invariants.json`). Examined review phone/desktop and unsubscribe phone screenshots; browser also captured invalid states, public positive controls and keyboard-error screenshot.

Total: 56 targeted Node unit tests and one browser scenario passed. No duplicated full regression.

## Remaining limits and final state

Browser execution uses Next development webpack and desktop Chromium at mobile/desktop viewport widths; it does not qualify deployed production headers/platform logging, Safari/iOS, real mailbox/provider processing or actual inbox rendering. CSP is reviewed in source and exercised by the browser, but its full policy value is not separately captured in the committed harness's network artifact. API failure injection exercises the response helper around handlers with synthetic stores, not a real datastore outage. Public positive controls verify captured marketing/consent execution; this is not a full replay of unchanged public consent/attribution suites.

Final HEAD is the exact requested SHA and git status --porcelain=v1 is empty. Owned fixture absent; localhost:3998 has no listener; recorded owned test/Next/Chromium PIDs have exited. Generated ignored Next development cache was not deleted because it pre-existed and is not source. No implementation, other reviewer evidence, shared secrets or unrelated processes were modified.
