# Spec: cost-per-task ledger with a growth-or-waste check

I wrote this spec before writing any code. The code and tests in this repo follow it.

## Problem

When an agent pipeline's bill goes up, the bill alone cannot say whether the money bought more
finished work (growth) or went to tests, repeats and failed steps (waste). Mavvrik's homepage
puts it as "When the bill goes up, see whether it's growth or waste."

## Input

One row per priced agent action from CareerCRM (`data/careercrm-cost-events.csv`). Each row is
one call that CareerCRM priced before running it: a reservation with an estimate, then a measured
actual cost.

| field | meaning |
|---|---|
| `event_id` | pseudonymous id of the priced action |
| `source` | `usage_cost_reservations` (the metered actions) or `people_search_runs` (people lookups) |
| `user_ref`, `workspace_ref`, `role_ref` | salted hashes; `role_ref` is the job role the action was for |
| `internal` | `true` for founder, QA and test accounts |
| `action` | `draft_generation`, `tailored_resume`, `resume_score`, `referral_path`, `contact_reveal`, `notes_image_read`, `people_search` |
| `provider` | who was paid: `openai`, `llm`, `discovery`, `email_provider`, `people_search`, `internal` |
| `status` | `settled`, `released` (reserved, then not charged), `blocked` (stopped by a usage limit), `estimated` (never settled), `failed` |
| `outcome` | people lookups only: `people_saved`, `none_found`, `all_rejected`, `no_domain`, `provider_error`, `provider_timeout` |
| `estimated_cost_usd` | what was reserved before the call |
| `actual_cost_usd` | what was measured after the call; empty when never measured |

## Entities

- **Event**: one priced action (one row).
- **Unit of work**: one event that delivered something a real person asked for. A resume score is
  metered as two lines (an internal step and the model call); it counts as one unit, and both
  lines' cost goes to it.
- **Role task**: everything one account did for one job role (`user_ref` + `role_ref`), the
  cost to serve one role.
- **Week**: Monday-start UTC week of `created_at`.

## Attribution: every event gets exactly one class

Checked in this order; the first match wins.

1. `internal`: the account is internal (`internal = true`). Test and QA spend, not customer spend.
2. `no_output`: the action produced nothing for the user. `status` is `released`, `blocked`,
   `estimated` or `failed`, or a people lookup ended `none_found`, `all_rejected` or `no_domain`.
3. `rework`: a settled action that repeats an earlier settled action of the same kind for the same
   account and role (`user_ref` + `role_ref` + `action` + `provider`). The first one is the work;
   later ones are regenerations and retries.
4. `delivered`: everything else.

## Outputs

1. `results/cost_by_class.csv`: events and measured spend per class.
2. `results/cost_by_action.csv`: per action, delivered units, measured spend, cost per delivered
   unit, and estimate-to-actual ratio.
3. `results/cost_per_role_task.csv`: cost to serve one role for outside accounts, split by class.
4. `results/weekly_growth_or_waste.csv`: per week, total spend, delivered units, the change in
   spend against the week before split into delivered and other spend, the verdict, and the class
   and action that drove the change.
5. `results/summary.json`: the headline numbers the README quotes.

## Growth-or-waste rule

For each week, compared with the week before (the nearest earlier week with any events), split
the change in spend into delivered spend and everything else (internal, rework, no output):

- `growth`: spend rose and at least half of the rise was delivered spend.
- `waste`: spend rose and more than half of the rise was internal, rework or no-output spend.
- `down`: spend fell.
- `flat`: spend changed by less than $0.01.

The driver is the (class, action) pair whose spend rose the most against the week before.

Why this rule and not "did delivered units grow as fast as spend": my first version used that
ratio, and it called the week of 23 November `growth` because delivered units went from 0 to 16,
even though most of that week's rise was internal test drafts. A ratio against a week of zero units
says nothing. Splitting the rise itself answers the question directly.

The driver is the (class, action) pair whose spend rose the most against the week before.

## Acceptance criteria

- A1. Every event gets exactly one class; the class totals add up to total measured spend.
- A2. An event that was never measured (`actual_cost_usd` empty) adds no spend and is counted as
  unmeasured, never as $0 spent and never as its estimate.
- A3. Within a repeat group, only the earliest settled event is `delivered`; the rest are `rework`.
- A4. Internal accounts are never counted as delivered units.
- A5. A week whose $1.00 rise is $0.80 internal is `waste`; a week whose $1.00 rise is $0.80
  delivered is `growth`; a week where spend falls is `down`.
- A6. Every number in the README is read from `results/`, written by `npm run all`.

## Decisions

- **ADR-1, Postgres for the ledger.** The classes and rollups are SQL views in Postgres, run in
  PGlite (Postgres compiled to WebAssembly) so the repo runs with `npm` alone, no database to install.
  The same SQL runs on any Postgres.
- **ADR-2, measured cost only.** CareerCRM charges usage against `coalesce(actual, estimate)`. This
  ledger uses only measured cost, because estimates run high and would make waste look bigger
  than it is.
- **ADR-3, rework by repeat, not by error code.** CareerCRM does not log a retry flag per call, so a
  repeat of the same action for the same role is the closest signal you can see from outside. Some
  repeats are wanted (a user asks for a new draft); the README says so.
- **ADR-4, weekly, not daily.** At this volume most days have no spend from outside accounts, so a
  daily ratio is noise. Weekly keeps the check readable.

## Assumptions

- Mavvrik's Agent Cost & Usage product attributes cost to user, session and use case. I have not
  seen its data model. This ledger only borrows that framing; it does not copy their schema.
- `actual_cost_usd = 0` on a settled event means no provider spend was recorded for that call
  (for example, an answer served from cache). It is counted as $0, not as unmeasured.
