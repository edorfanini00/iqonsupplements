# Dormant candidate: activation gates remain open

This integration preserves reviewed code; it does not fix or waive the following gates. No merge, production deployment, activation or test/real send is authorized here.

1. **Conflict provenance lost when both failure writes fail.** A first conflict followed by failed primary and fallback writes leaves a stale `sending` claim. A second conflict can then produce `sent` with null message ID and zero successful provider responses. Reproduced on both frozen baseline and candidate in uncertainty reviewer B, `probe.mts:119`, scenario `conflict-total-write-loss`.
2. **Conflict → definite rejection → conflict.** The rejection replaces the conflict marker while uncertainty remains. A later conflict can produce `sent` without any successful provider response. Reproduced on both baseline and candidate with successful ledger writes in uncertainty reviewer B, `probe.mts:126`, scenario `conflict-rejection-conflict`.

Both are inherited and NOT FIXED. They do not block combining this reviewed dormant code. Parent must explicitly disposition both before activating sends or claiming reliable confirmed-delivery state. The corrected 48-hour duplicate-send failure is distinct from these confirmation limitations. No further fix loop was started.

Additional open gates:

- Two bounded independent attestations of the exact combined final head, dispatched by parent. Leaf approvals alone are insufficient.
- Final combined-head hosted Ubicloud CI and actual preview qualification; see integration REPORT.md for terminal results.
- Platform path/query/body/header/cookie/trace/drain retention and legacy bearer URL handling. Display cleanup and private response headers do not erase initial requests.
- Shared provider click/open tracking, actual deployed key/sender and provider retention qualification. No provider settings changed.
- Public image hosting/proxy qualification: protected preview redirects or login HTML200 do not qualify images. Keep preview protection enabled.
- Explicitly authorized real inbox/client/DKIM/link tests, quota allocation and channel-specific send approval. No mail sent by this integration.
- Real Postgres/provider boundary qualification where required; synthetic adapter evidence is not production concurrency proof.
- Existing test typing (`getTime` on `never`), existing workflow exclusions/opt-in skips and stale “zero PII” template comments remain separate follow-ups.

Original evidence: `private-boundary-phase1/uncertainty-fix/review-B/REPORT.md`, under the email-premium-redesign evidence root. An exact copy is in `reviews/uncertainty-B.md`; its relative probe/log links refer to that original directory. All four copied reports retain their original content and historical gate states.
