# Reviewer A — correction-round1

**Verdict: APPROVE** for exact SHA **`7f35b121a68ee8f2699bb4c85bec911aab995383`**, relative to `0bba91ce70ab51d4208a22c7eaa905e6ae24fe1e`.

**Blocking findings: none in this delta or its reviewed immediate persistence interactions.** This is a HIGH-risk independent code-review approval, not release or sending approval. Hosted CI on the final combined head remains pending.

## Scope and independence

Read `DELTA-REVIEW.md`, the original uncertainty brief, requesting-code-review, security-boundary-verification, and `~/.hermes/policies/RISK-TIERED-REVIEW.md`. The builder's parent `REPORT.md` was used only for navigation. No other reviewer's report or probe was read or reused. All evidence generated here is under `review-A`.

Reviewed the complete two-file delta: `lib/reviews/job.ts` (+18/-2) and `tests/reviews/unit.test.ts` (+251), plus the production ledger adapter, schema/default/unique key, candidate selection, sender classifications, telemetry/private-response interactions, and relevant synthetic fixtures. No fresh global privacy audit was undertaken. The source worktree was clean at the required SHA before testing and remained clean afterward; [final identity and source hashes](final-identity.json) match committed bytes.

## Required dispositions

| Behavior | Disposition | Independent evidence |
| --- | --- | --- |
| Original duplicate send: provider accepts, `markSent` throws before commit, retry after retention expiry | **FIXED** | Baseline produces **two fake deliveries at 48h**, then fails the one-delivery assertion. Candidate produces **one**, with `failed/sendUncertain=true` followed by terminal `sent_unconfirmed`. Verified for requests and reminders using the actual production store adapter. |
| `markSent` commits but its response throws | **FIXED / safe behavior preserved** | Row remains `sent`, message ID remains intact, fallback matches zero rows, exception propagates, and later retry makes no provider call. |
| Fallback `markFailed` commits but its response throws | **FIXED** | Committed uncertain failure remains protected; 48h retry terminalizes without another send. |
| All outcome writes fail before commit | **FIXED for duplicate-send safety** | Row remains `sending` (its initial uncertainty field may still be false). Fresh and exactly-five-minute claims stay busy; strictly stale claims preserve the body and acquire uncertainty. Expired claims terminalize without sending. This does not claim successful persistence or durable outcome provenance during total outage. |
| Primary `markFailed` throws before or after commit, including fallback failure combinations | **FIXED / safe behavior preserved** | Six combinations retain either uncertain `failed` or protected `sending`; no additional attempt at 48h. Committed primary errors are not overwritten by fallback. |

Production locations: `lib/reviews/job.ts:514` initializes prior uncertainty; `:542` treats provider invocation as potentially accepted; `:572` distinguishes acceptance/ambiguity from definite rejection; `:573` preserves conflict classification when needed; `:617` passes this state to fallback and `:618` rethrows the original failure.

The production implementation, not only `MemoryStore`, supports these conclusions:

- `lib/orders/webhooks/store.ts:118` only gives unrestricted retry to certainly-unsent failed rows. Lines 120–137 bound uncertain/stale retries by original `createdAt`, preserve the snapshot, and expire to `sent_unconfirmed` with the claim token removed.
- `lib/orders/webhooks/store.ts:144` checks the current token after reclaim. Lines 150 and 154 prevent old owners from finishing a replacement claim. The failure update at lines 154–155 also requires `sending` and only sets uncertainty true, never clears it; therefore a committed success cannot become resendable through fallback.
- `prisma/schema.prisma:514` defaults uncertainty to false and `:521` enforces the `(kind, dedupeKey)` unique key. Candidate selection at `lib/reviews/store.ts:516` retains failed/sending review requests as retry candidates.

## Executed evidence

All runtime tests used **Node v22.23.2**, synthetic recipients/secrets, injected fake providers/lookups, a clean allowlisted environment, and a preload that rejects JS socket connections and `fetch`. No provider credentials or DB URL were supplied. Dependencies and test setup were inspected before invocation; nothing was installed.

1. [Targeted repository tests](targeted-tests.log): **29 passed, zero failed** — all 25 new delivery regressions plus four privacy cases. [Exact command/environment](targeted-tests.json).
2. [Independent production-adapter probe](scratch/adapter-probe.mts): **24 passed** on candidate. [Output](adapter-candidate-green.log), [command/environment](adapter-candidate-green.json). This invokes `prismaTransactionalEmailStore` with a strict synthetic Prisma table implementation that interprets its actual predicates and mutations, injecting failures before/after writes. It does not substitute `MemoryStore` for the ledger under test; memory fixtures supply synthetic review candidates.
3. [Independent baseline RED](adapter-baseline-red.log): same probe, exit 1 at **`2 !== 1`**, after two fake deliveries at 48h. [Receipt](adapter-baseline-red.json). Baseline `job.ts` was obtained with `git show` into this evidence directory; only relative import paths were rewritten to unchanged candidate dependencies. No baseline checkout or source edit occurred.
4. [Private boundary tests](private-boundary-tests.log): **3 passed, zero failed**. Before-claim, after-claim, and after-commit failures return private 503 responses without an in-request resend or exception leakage. [Receipt](private-boundary-tests.json).
5. [Changed-file ESLint](changed-lint.log): passed with zero diagnostics. [Receipt](changed-lint.json).
6. `git diff --check BASE HEAD`: passed.

The adapter probe additionally covers accepted replay with lost persistence, exact body replay, a 24-hour fake-provider retention model, the 23-hour cutoff at -1/0/+1ms, exact stale boundary, stale-owner writes before and after replacement completion, definite rejection retries, and conflict-marker preservation after primary write failure. The repository tests cover thrown transport outcomes, pre-send failures, permanent rejection, prior uncertainty on later rejection, repeated conflicts, and existing conflict-confirmation policy. Inspection found no new logging/privacy regression or unrelated change.

## Limits, follow-ups, and activation gates

**Non-blocking follow-ups:** retain the inherited test-typing cleanup separately. I did not run a typecheck or independently revalidate the two reported `getTime` diagnostics; neither is attributed to this delta. Total ledger unavailability cannot durably record provider ID or conflict provenance; the existing stale-claim confirmation policy remains unchanged. This approval establishes bounded replay/no post-window duplicate for the scoped correction, not a new reconciliation guarantee.

**Not checked here:** actual Postgres locking/availability and real provider retention or delivery. The adapter harness verifies production query construction and sequential state transitions, not PostgreSQL's runtime concurrency behavior. No real DB integration test, full suite, build, or browser run was performed. Native Codex session provisioning/model/subscription metadata was not independently audited or changed.

**Production activation gates:** the parent must obtain the other independent exact-head HIGH review, pass hosted CI on the final combined head, and satisfy the existing Phase 1 release/privacy/send-activation requirements. Any later source delta requires appropriate delta review. No PR, push, merge, deployment, migration, flag/config/provider change, real message, or production-data operation was performed. This report does not assert a live sending-flag value.
