// Tests for the acceptance criteria in SPEC.md (A1 to A6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildLedger, parseCsv, rows } from "../src/ledger.ts";

let seq = 0;
/** One event with sensible defaults; override what the test is about. */
const ev = (o: Record<string, string> = {}) => ({
  event_id: `e${++seq}`, source: "usage_cost_reservations", user_ref: "u1", workspace_ref: "w1", role_ref: "r1",
  internal: "false", plan: "pro", action: "draft_generation", provider: "openai", status: "settled", outcome: "",
  estimated_cost_usd: "0.05", actual_cost_usd: "0.01", created_at: "2026-11-02T10:00:00Z", settled_at: "", ...o,
});
const classOf = async (events: ReturnType<typeof ev>[]) => {
  const db = await buildLedger(events);
  const r = await rows(db, "select event_id, cost_class, spend_usd::float as spend, unmeasured from classified order by created_at, event_id");
  await db.close();
  return r;
};

test("A1: each event gets exactly one class, checked in order", async () => {
  const r = await classOf([
    ev({ internal: "true", status: "released" }),           // internal wins over no_output
    ev({ status: "blocked", created_at: "2026-11-02T11:00:00Z" }),
    ev({ action: "people_search", source: "people_search_runs", outcome: "none_found", created_at: "2026-11-02T12:00:00Z" }),
    ev({ role_ref: "r2", created_at: "2026-11-02T13:00:00Z" }),
  ]);
  assert.deepEqual(r.map((x) => x.cost_class), ["internal", "no_output", "no_output", "delivered"]);
});

test("A1: class totals add up to total measured spend on the real data", async () => {
  const db = await buildLedger(parseCsv(readFileSync("data/careercrm-cost-events.csv", "utf8")));
  const [t] = await rows(db, "select sum(spend_usd)::float as s, count(*)::int as n from classified");
  const [c] = await rows(db, "select sum(spend_usd)::float as s, sum(events)::int as n from cost_by_class");
  const [d] = await rows(db, "select count(*)::int as n from (select event_id from classified group by event_id having count(*) > 1) x");
  await db.close();
  assert.equal(d.n, 0, "an event appears twice");
  assert.equal(c.n, t.n);
  assert.ok(Math.abs(Number(c.s) - Number(t.s)) < 0.0001, `${c.s} vs ${t.s}`);
});

test("A2: an unmeasured event adds no spend and is not costed at its estimate", async () => {
  const r = await classOf([ev({ actual_cost_usd: "", estimated_cost_usd: "0.50" })]);
  assert.equal(r[0].spend, 0);
  assert.equal(r[0].unmeasured, true);
});

test("A2: a measured $0 is spend of $0, not unmeasured", async () => {
  const r = await classOf([ev({ actual_cost_usd: "0" })]);
  assert.equal(r[0].unmeasured, false);
});

test("A3: only the earliest settled repeat is delivered; later ones are rework", async () => {
  const r = await classOf([
    ev({ created_at: "2026-11-02T10:00:00Z" }),
    ev({ created_at: "2026-11-02T10:05:00Z" }),
    ev({ created_at: "2026-11-02T10:09:00Z" }),
    ev({ created_at: "2026-11-02T10:10:00Z", user_ref: "u2" }), // other account: its own first
    ev({ created_at: "2026-11-02T10:11:00Z", action: "tailored_resume", provider: "llm" }), // other action
  ]);
  assert.deepEqual(r.map((x) => x.cost_class), ["delivered", "rework", "rework", "delivered", "delivered"]);
});

test("A3: a released attempt does not make the next settled one rework", async () => {
  const r = await classOf([ev({ status: "released" }), ev({ created_at: "2026-11-02T10:01:00Z" })]);
  assert.deepEqual(r.map((x) => x.cost_class), ["no_output", "delivered"]);
});

test("A4: internal accounts never count as delivered units", async () => {
  const db = await buildLedger([ev({ internal: "true" }), ev({ internal: "true", role_ref: "r9" })]);
  const [w] = await rows(db, "select delivered_units::int as u from weekly");
  await db.close();
  assert.equal(w.u, 0);
});

test("A4: a resume score's two metered lines count as one unit", async () => {
  const db = await buildLedger([
    ev({ action: "resume_score", provider: "internal", actual_cost_usd: "0.002" }),
    ev({ action: "resume_score", provider: "llm", actual_cost_usd: "0.03" }),
  ]);
  const [a] = await rows(db, "select delivered_units::int as u, cost_per_delivered_unit_usd::float as c from cost_by_action");
  await db.close();
  assert.equal(a.u, 1);
  assert.equal(a.c, 0.032);
});

const twoWeeks = async (week2: ReturnType<typeof ev>[]) => {
  const db = await buildLedger([ev({ actual_cost_usd: "1.00", created_at: "2026-11-02T10:00:00Z", role_ref: "base" }), ...week2]);
  const r = await rows(db, "select verdict, driver from weekly_growth_or_waste order by week");
  await db.close();
  return r[1];
};

test("A5: a rise that is mostly internal is waste, and the driver names it", async () => {
  const w = await twoWeeks([
    ev({ actual_cost_usd: "1.00", created_at: "2026-11-09T10:00:00Z", role_ref: "a" }),
    ev({ actual_cost_usd: "0.80", created_at: "2026-11-09T11:00:00Z", internal: "true", action: "referral_path", provider: "discovery" }),
    ev({ actual_cost_usd: "0.20", created_at: "2026-11-09T12:00:00Z", role_ref: "b" }),
  ]);
  assert.equal(w.verdict, "waste");
  assert.equal(w.driver, "internal / referral_path");
});

test("A5: a rise that is mostly delivered work is growth", async () => {
  const w = await twoWeeks([
    ev({ actual_cost_usd: "1.80", created_at: "2026-11-09T10:00:00Z", role_ref: "a" }),
    ev({ actual_cost_usd: "0.20", created_at: "2026-11-09T11:00:00Z", internal: "true" }),
  ]);
  assert.equal(w.verdict, "growth");
});

test("A5: a fall is down and a change under a cent is flat", async () => {
  assert.equal((await twoWeeks([ev({ actual_cost_usd: "0.40", created_at: "2026-11-09T10:00:00Z", role_ref: "a" })])).verdict, "down");
  assert.equal((await twoWeeks([ev({ actual_cost_usd: "1.005", created_at: "2026-11-09T10:00:00Z", role_ref: "a" })])).verdict, "flat");
});

test("A6: every number in the README matches results/summary.json", () => {
  const s = JSON.parse(readFileSync("results/summary.json", "utf8"));
  const readme = readFileSync("README.md", "utf8");
  const run = s.longest_waste_run;
  const expected = [
    `$${s.measured_spend_usd.toFixed(2)}`,
    `${s.events} priced`,
    `${s.spend_share_pct.internal}%`,
    `${s.spend_share_pct.delivered}%`,
    `$${run.weekly_spend_before_usd.toFixed(2)}`,
    `$${run.weekly_spend_at_end_usd.toFixed(2)}`,
    `${run.not_delivered_share_of_rise_pct}%`,
    `${s.estimate_to_actual_ratio_overall}x`,
    `$${s.outside_cost_per_role_task_median_usd.toFixed(2)}`,
  ];
  for (const x of expected) assert.ok(readme.includes(x), `README is missing ${x}`);
});
