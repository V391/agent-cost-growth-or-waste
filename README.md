# Growth or waste: a cost-per-task ledger for a real agent pipeline

## What this is

When an agent pipeline's bill goes up, the bill alone can't tell you whether the extra money
bought more finished work or went on test runs, repeats and failed calls. I built a small ledger
that answers that for my own product, CareerCRM. It covers every priced agent action from
14 August to 7 December 2026: 575 priced actions and $7.60 of measured provider spend.
It sorts every dollar into one of four classes and checks each week whether the rise in spend was
growth or waste. I wrote the [spec](SPEC.md) before any code. The ledger is plain SQL views in
Postgres.

```mermaid
flowchart LR
    subgraph BUILT["How it is built"]
        direction TB
        A["CareerCRM priced actions<br/>575 priced actions, 14 Aug to 7 Dec<br/>drafts, resume scores, tailoring,<br/>people search, contact lookups"]
        B["Strip personal data<br/>salted hashes for users and roles<br/>no emails, prompts or text"]
        C{"Give every dollar<br/>one class"}
        A --> B --> C
    end
    subgraph FOUND["What it found"]
        direction TB
        D["Internal and test accounts<br/>68% of spend"]
        E["Delivered to real users<br/>29% of spend<br/>median $0.09 to serve one role"]
        F["Repeats and failed calls<br/>3% of spend"]
        G["Weekly check, 3 weeks in a row: WASTE<br/>weekly spend went from $0.05 to $3.14<br/>85% of the rise was not delivered work"]
        H["Estimates ran 4x over actual cost<br/>drafts and tailored resumes about 10x"]
    end
    C --> D
    C --> E
    C --> F
    D --> G
    E --> G
    C --> H
```

## What it found

| | |
|---|---|
| Measured spend, 14 Aug to 7 Dec 2026 | $7.60 over 575 priced agent actions |
| Went to internal and test accounts | 68% |
| Delivered to real users | 29% |
| Repeats (rework) and calls that produced nothing | 3% |
| Median cost to serve one role for a real user | $0.09 (19 roles) |
| Longest waste run | 3 weeks, 16 to 30 Nov: weekly spend went from $0.05 to $3.14, and 85% of the rise was internal, rework or no-output spend |
| Reserved estimate against measured actual, on calls that cost something | 4x overall; about 10x for drafts and tailored resumes |

1. **The bill rose three weeks running, and most of the rise was internal.** From 16 to 30
   November weekly spend went from $0.05 to $3.14. Usage from real users also rose in those weeks,
   so the bill alone looked like growth. The class split shows that 85% of the rise was not
   delivered work, almost all of it internal and test accounts: the weeks we ran QA rounds on the
   core flow. The driver per week was internal people discovery, then internal drafts, then
   internal people discovery again ([weekly table](results/weekly_growth_or_waste.csv)).
2. **Cost to serve a role is small and measurable.** A real user's role (scoring the resume,
   finding people, drafting the email) cost a median $0.09 in provider spend
   ([per role](results/cost_per_role_task.csv)).
3. **Estimates were far above actual cost.** CareerCRM reserves an estimate before each call,
   then settles at the measured cost. On calls that cost something, estimates ran 4x over overall;
   drafts and tailored resumes were about 10x ([per action](results/cost_by_action.csv)). The
   pre-call limit check counts that reservation, so for drafts and tailored resumes it was
   reserving about ten times the real cost of each call.
4. **Repeats are cheap here.** Regenerating a draft or re-running a step for the same role was
   3% of spend, together with calls that returned nothing. At this volume, test traffic is the
   thing to watch, not retries.

What I would do with this at CareerCRM: tag QA runs at the source so they never mix with customer
spend, and set estimates from the measured median per action instead of fixed prices.

## How the check works

Every event gets exactly one class, checked in this order: **internal** (founder, QA and test
accounts), **no output** (released, blocked or failed, or a people search that found nobody),
**rework** (a settled repeat of the same action for the same account and role), else
**delivered**. Each week's change in spend is then split into delivered spend and the rest. If
the rest is more than half of the rise, the week is **waste**, and the ledger names the
class and action that drove it. Full rules, outputs and acceptance criteria are in
[SPEC.md](SPEC.md).

| Part | File |
|---|---|
| Spec, decisions, assumptions | [SPEC.md](SPEC.md) |
| Ledger (classes, rollups, weekly check) as Postgres views | [src/ledger.sql](src/ledger.sql) |
| Loader and run | [src/ledger.ts](src/ledger.ts), [src/run.ts](src/run.ts) |
| Tests, one per acceptance criterion | [tests/ledger.test.ts](tests/ledger.test.ts) |
| Data (pseudonymised) and how it was exported | [data/](data/), [scripts/export-careercrm.mjs](scripts/export-careercrm.mjs) |
| Results written by the run | [results/](results/) |
| How to rebuild it from an empty folder | [HOW-IT-WAS-BUILT.md](HOW-IT-WAS-BUILT.md) |

## Run it

Needs Node 22.18 or later (it runs the TypeScript directly).

```
npm ci
npm run all
```

`npm run all` builds the ledger in an in-memory Postgres (PGlite), writes `results/`, then runs the
12 tests. The last test checks that every number in this README matches `results/summary.json`.

## What was cut or changed from the plan

- **No screen recording.** The weekly table and the diagram above show the same thing; I kept
  the repo to what can be checked.
- **The whole history, not one week.** One week of traces had too few events from real users to
  say anything, so the ledger runs on every priced action since metering started on 14 August.
- **Postgres via PGlite.** The views are standard Postgres SQL. PGlite runs them without a
  database server, so anyone can run the repo with `npm` alone.

## Assumptions

- I have not seen Mavvrik's data model. Attributing cost to user, role and use case borrows the
  framing Mavvrik publishes for agent cost tracking; it does not copy their schema.
- A settled call with an actual cost of $0 had no provider spend recorded (for example a cached
  answer). 7 calls were never measured; they add $0 and are counted separately, not at their
  estimate.
- The week of 7 December has one day of data.
- Dollar amounts are small because this is an early product. The point is the method and the
  split, which hold at any volume.

## Built with Claude Code

I built this with Claude Code and checked its output against the data. Where it was wrong, and
how that was caught:

1. **The first growth-or-waste rule was wrong.** It compared growth in delivered units with growth
   in spend, and called the week of 23 November growth because units went from 0 to 16. Reading
   the week against its class split showed most of the rise was internal. I replaced the rule with
   splitting the rise itself, wrote the reason into the spec, and added tests for both cases (A5).
2. **Resume scores were counted twice.** CareerCRM meters a score as two lines (an internal step
   and the model call), so delivered units for scores came out at 58 when there were 29 scores.
   Caught by checking the per-action table against how the metering code writes rows; fixed and
   tested (A4).
3. **The first data probe failed.** It assumed the Supabase client was installed in the product
   checkout; it was not. Switched the export to plain REST calls with no dependencies.
4. **One bulk edit did nothing.** A scripted find-and-replace reported success but changed no
   lines. Caught by counting matches afterwards (0) and redone by hand.
