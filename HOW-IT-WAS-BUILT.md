# How it was built

The steps, in the order I did them. With the committed data file you can rebuild everything from
step 4 on. Steps 1 to 3 need CareerCRM's database and are listed so you can see where the data
came from.

## 1. Read the problem

- Mavvrik's homepage (https://www.mavvrik.ai/): "When the bill goes up, see whether it's growth or
  waste."
- Mavvrik's post on agent cost tracking
  (https://www.mavvrik.ai/blog/ai-agent-cost-tracking-enterprise-stack/): one task spans model
  calls, retrievals, paid APIs and tool runs, with cost attributed to customer, user, session and
  use case.

## 2. Find the data in CareerCRM

- Read CareerCRM's migrations for tables holding per-call cost. The metered ledger is
  `usage_cost_reservations` (`supabase/migrations/20260812153000_usage_burn_accounting.sql`):
  one row per priced action, with an estimate reserved before the call and the measured cost
  after it. Its pre-call limit check is `v_used + p_estimated_cost_usd > v_limit` in the same
  file. People lookups are priced separately in `people_search_runs`.
- Listed tables and row counts read-only through the database REST API. `usage_provider_events`
  was empty, so it is not used.

## 3. Export, pseudonymised

```
SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... PSEUDONYM_SALT=<random secret> \
INTERNAL_USER_IDS_FILE=<file of founder, QA and test account ids> \
node scripts/export-careercrm.mjs
```

- The internal list uses CareerCRM's own rule for internal accounts (role, test flag, founder and
  QA addresses). The list and the salt are not committed.
- Output: `data/careercrm-cost-events.csv`, 575 rows (546 metered actions and 29 people lookups),
  of which 430 are internal. No emails, names, prompts, request ids or text leave the database.
  Ids are salted hashes.

## 4. Write the spec

`SPEC.md`: entities, the four classes and their order, outputs, the growth-or-waste rule,
acceptance criteria A1 to A6, decisions and assumptions. Written before the code.

## 5. Build the ledger

```
npm init -y
npm install --save-exact @electric-sql/pglite
```

- `src/ledger.sql`: the `cost_events` table and the views `classified`, `cost_by_class`,
  `cost_by_action`, `cost_per_role_task`, `weekly`, `weekly_growth_or_waste`.
- `src/ledger.ts`: CSV parsing, loading the events into PGlite, reading views.
- `src/run.ts`: writes every view to `results/*.csv` and the headline numbers to
  `results/summary.json`.

## 6. Check it, and fix what was wrong

- First run: the weekly rule compared delivered-unit growth with spend growth. It called the week
  of 23 November `growth`, because units went from 0 to 16, though most of the rise was internal.
  I changed the rule to split each week's rise into delivered and other spend (SPEC.md explains
  why).
- The per-action table showed 58 delivered resume scores where there were 29: each score is
  metered as two lines. Fixed with `is_unit` in `classified`.
- The overall estimate ratio first used a different filter from the per-action one. I made both
  use only calls whose measured cost was above $0.

## 7. Tests

`tests/ledger.test.ts` has 12 tests, one or more per acceptance criterion, built on small
hand-made events, plus:

- A1 on the real data: no event is counted twice, and class totals equal total spend.
- A6: every headline number in the README is present in `results/summary.json`.

```
npm run all
```

## Where each README number comes from

| README number | Source |
|---|---|
| 575 priced actions, 14 Aug to 7 Dec, $7.60 | `results/summary.json`: `events`, `period`, `measured_spend_usd` |
| 68% internal, 29% delivered, 3% rework and no output | `summary.json`: `spend_share_pct` (rework 2 + no output 1) |
| Median $0.09 to serve one role (19 roles) | `summary.json`: `outside_cost_per_role_task_median_usd`, `outside_role_tasks`; rows in `results/cost_per_role_task.csv` |
| $0.05 to $3.14 over 16 to 30 Nov, 85% not delivered | `summary.json`: `longest_waste_run` |
| Weekly drivers | `results/weekly_growth_or_waste.csv`: `driver` |
| 4x overall, about 10x for drafts and tailored resumes | `summary.json`: `estimate_to_actual_ratio_overall`; `results/cost_by_action.csv`: `estimate_to_actual_ratio` (9.78, 10.18) |
