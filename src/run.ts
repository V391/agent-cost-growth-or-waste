// Reads data/, builds the ledger, writes results/. The README's numbers come only from results/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { buildLedger, parseCsv, rows, type Row } from "./ledger.ts";

const events = parseCsv(readFileSync("data/careercrm-cost-events.csv", "utf8"));
const db = await buildLedger(events);

const toCsv = (r: Row[]) => {
  const cols = Object.keys(r[0] ?? {});
  return [cols.join(","), ...r.map((x) => cols.map((c) => String(x[c] ?? "")).join(","))].join("\n") + "\n";
};
mkdirSync("results", { recursive: true });
const out: Record<string, Row[]> = {
  cost_by_class: await rows(db, "select * from cost_by_class order by spend_usd desc"),
  cost_by_action: await rows(db, "select * from cost_by_action order by spend_usd desc"),
  cost_per_role_task: await rows(db, "select * from cost_per_role_task order by spend_usd desc"),
  weekly_growth_or_waste: await rows(db, "select * from weekly_growth_or_waste"),
};
for (const [name, r] of Object.entries(out)) writeFileSync(`results/${name}.csv`, toCsv(r));

const n = (v: unknown) => Number(v ?? 0);
const [t] = await rows(db, `
  select count(*) as events, min(created_at)::date as first_day, max(created_at)::date as last_day,
         round(sum(spend_usd), 4) as spend_usd,
         -- same filter as cost_by_action.estimate_to_actual_ratio: calls that cost something
         round(sum(estimated_cost_usd) filter (where source = 'usage_cost_reservations' and actual_cost_usd > 0), 4) as estimated_usd_measured_rows,
         round(sum(actual_cost_usd) filter (where source = 'usage_cost_reservations' and actual_cost_usd > 0), 4) as actual_usd_metered_rows,
         count(*) filter (where unmeasured) as unmeasured_events
  from classified`);
const cls = Object.fromEntries(out.cost_by_class.map((r) => [r.cost_class, r]));
const spend = n(t.spend_usd);
const share = (c: string) => Math.round((n(cls[c]?.spend_usd) / spend) * 100);
const roles = out.cost_per_role_task;
const roleSpend = roles.map((r) => n(r.spend_usd)).sort((a, b) => a - b);
const median = roleSpend.length ? (roleSpend[Math.floor((roleSpend.length - 1) / 2)] + roleSpend[Math.ceil((roleSpend.length - 1) / 2)]) / 2 : 0;
const wasteWeeks = out.weekly_growth_or_waste.filter((w) => w.verdict === "waste");
const biggest = [...out.weekly_growth_or_waste].sort((a, b) => n(b.driver_rise_usd) - n(a.driver_rise_usd))[0];

// Longest run of consecutive waste weeks: how much the bill rose over it, and how much of that was not delivered work.
const ww = out.weekly_growth_or_waste;
let best: Row[] = [], cur: Row[] = [];
for (const w of ww) { cur = w.verdict === "waste" ? [...cur, w] : []; if (cur.length > best.length) best = cur; }
const startIdx = ww.indexOf(best[0]);
const before = startIdx > 0 ? n(ww[startIdx - 1].spend_usd) : 0;
const rise = best.reduce((s, w) => s + n(w.spend_change_usd), 0);
const other = best.reduce((s, w) => s + n(w.other_part_usd), 0);
const longestWasteRun = {
  from_week: best[0]?.week, to_week: best.at(-1)?.week, weeks: best.length,
  weekly_spend_before_usd: before, weekly_spend_at_end_usd: n(best.at(-1)?.spend_usd),
  rise_usd: Math.round(rise * 10000) / 10000,
  not_delivered_share_of_rise_pct: Math.round((other / rise) * 100),
};

const summary = {
  period: `${t.first_day} to ${t.last_day}`,
  events: n(t.events),
  unmeasured_events: n(t.unmeasured_events),
  measured_spend_usd: spend,
  spend_share_pct: { delivered: share("delivered"), internal: share("internal"), rework: share("rework"), no_output: share("no_output") },
  estimate_to_actual_ratio_overall: Math.round((n(t.estimated_usd_measured_rows) / n(t.actual_usd_metered_rows)) * 10) / 10,
  outside_role_tasks: roles.length,
  outside_cost_per_role_task_median_usd: Math.round(median * 10000) / 10000,
  weeks: out.weekly_growth_or_waste.length,
  verdict_counts: out.weekly_growth_or_waste.reduce((m: Record<string, number>, w) => ((m[String(w.verdict)] = (m[String(w.verdict)] ?? 0) + 1), m), {}),
  waste_weeks: wasteWeeks.map((w) => ({ week: w.week, spend_usd: n(w.spend_usd), spend_change_usd: n(w.spend_change_usd), other_part_usd: n(w.other_part_usd), driver: w.driver })),
  longest_waste_run: longestWasteRun,
  last_week_is_partial: true,
  biggest_rise: { week: biggest.week, driver: biggest.driver, rise_usd: n(biggest.driver_rise_usd), verdict: biggest.verdict },
};
writeFileSync("results/summary.json", JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
console.table(out.weekly_growth_or_waste);
await db.close();
