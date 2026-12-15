# Premium lifecycle email previews

Local visual redesign of review requests (single and multiple products), review reminders, product guidance and requested reorder reminders. Risk: LOW, presentation and existing copy only. Send flags, jobs, consent handlers, bearer URLs, approved direction sources, unsubscribe handlers and order receipts are unchanged.

The source templates use `lib/lifecycle/presentation.ts`. Product photography comes from existing catalog/editorial assets and is converted locally into `public/images/email/premium-lifecycle/`. New JPEGs are **not hosted and not send ready**. Do not send, activate, upload, push, merge or deploy as part of preview work.

From the repository root, using installed dependencies:

```sh
node --import tsx scripts/prepare-premium-email-assets.ts
node --import tsx scripts/render-premium-email-previews.ts "$EVIDENCE_DIRECTORY"
node --import tsx scripts/compose-premium-email-sheets.ts "$EVIDENCE_DIRECTORY"
node --import tsx scripts/check-premium-email-contracts.ts "$OWNED_SCRATCH_DIRECTORY" "$EVIDENCE_DIRECTORY/qa"
node --import tsx --test tests/reviews/templates.test.ts tests/lifecycle/unit.test.ts
```

Use an owned scratch TMPDIR for Chrome. The renderer uses installed Chrome, or `CHROME_PATH`; it does not install a browser, start the app, connect to a database, or import a sender. The contact-sheet helper uses the existing installed Sharp package.

The renderer creates eight fixtures: the five original variants plus skincare review, skincare usage, and colostrum usage. Each has a normal full-page render at 390, 402 and 1280 in light and CSS simulated-dark treatment, four 844px first-fold captures, and a separately labeled blocked-image capture. Normal renders decode local copied JPEG/PNG assets without request substitution. Dark previews are not actual Gmail/Outlook tests.

Open `index.html` or `html/*.preview.html` locally with the adjacent assets directory. Those preview HTMLs use relative local image paths. `*.draft.html` uses absolute HTTPS image paths but requires approved hosting before sending. All fixture identities and tokens are synthetic. Plain-text parts are included. The baseline contract check reconstructs the two original template modules from c2605be into the supplied scratch directory and compares links/headers plus every approved direction and caution for all 19 catalog products.
