# Data

`careercrm-cost-events.csv`: every priced agent action in CareerCRM from 14 August to
7 December 2026 (575 rows), exported by `scripts/export-careercrm.mjs`. Column meanings are in
`SPEC.md` under Input.

This is real usage data from CareerCRM, my own product, pseudonymised:

- User, workspace, role and event ids are salted SHA-256 hashes; the salt is not published, so
  they cannot be traced back.
- No emails, names, prompts, generated text, provider request ids or charge ids are included.
- `internal = true` marks founder, QA and test accounts, using CareerCRM's own rule for them.
