# Integration conflict report

Four inspected commits were cherry-picked, in order: d985bf8, d25f206, 0bba91c, 7f35b12, onto fetched origin/main c2605be. All applied cleanly. No semantic source conflict, source edit or shared source-file merge occurred.

The only overlapping path is `.github/workflows/ci.yml`: Git mechanically retained d25f206’s Ubicloud label and 0bba91c’s privacy-test selection. Integration adds a separate Ubicloud Chromium job, preserving all existing steps, test selections, services, exclusions, timeout and permissions. Its clean environment contains no production credentials and its frozen harness uses synthetic stores/OFF flags. Browser installation and artifact retention are CI-only additions.

All 36 visual paths match d985bf8. All 34 security paths (including deleted paths; workflow excluded) match 7f35b12. Additional documentation contains exact approved screenshots/reviews, provenance and unresolved gates. Original branches/worktrees and evidence remain unchanged. No reset, force push, merge or production operation.

See `source-provenance.json`, `artifact-provenance.json` and `FOLLOWUPS.md`. Original PR65 remains open for parent disposition. Original reviews approve leaf commits only; combined-head approval is not inferred. Original evidence root: `/Users/edorfanini/.hermes/workspace/iqondaily-growth-program/email-premium-redesign/`.
