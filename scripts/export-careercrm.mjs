#!/usr/bin/env node
// Exports CareerCRM's priced agent actions to data/careercrm-cost-events.csv, pseudonymised.
//
// Needs: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (read-only use) and PSEUDONYM_SALT (any secret
// string, never committed). Optional: INTERNAL_USER_IDS_FILE, a file of user ids (one per line)
// that are the founder's or test accounts; their rows are kept but flagged internal=true.
//
// What leaves the database: action, status, provider, plan, estimated and actual cost, timestamps,
// and salted hashes of user / workspace / role ids. No emails, names, prompts, request ids or text.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const { SUPABASE_URL: U, SUPABASE_SERVICE_ROLE_KEY: K, PSEUDONYM_SALT: SALT } = process.env;
if (!U || !K || !SALT) throw new Error("Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and PSEUDONYM_SALT");
const internal = new Set(
  process.env.INTERNAL_USER_IDS_FILE
    ? readFileSync(process.env.INTERNAL_USER_IDS_FILE, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : []
);
const pseudo = (kind, id) => (id ? `${kind}_${createHash("sha256").update(`${SALT}:${id}`).digest("hex").slice(0, 10)}` : "");

async function all(table, cols) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${U}/rest/v1/${table}?select=${cols}&order=created_at.asc`, {
      headers: { apikey: K, Authorization: `Bearer ${K}`, Range: `${from}-${from + 999}` },
    });
    if (!res.ok) throw new Error(`${table}: ${res.status} ${await res.text()}`);
    const page = await res.json();
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

const rows = [];
for (const r of await all(
  "usage_cost_reservations",
  "id,user_id,workspace_id,plan,action,status,estimated_cost_usd,actual_cost_usd,provider,related_application_id,created_at,settled_at"
)) {
  rows.push({
    event_id: pseudo("ev", r.id),
    source: "usage_cost_reservations",
    user_ref: pseudo("u", r.user_id),
    workspace_ref: pseudo("w", r.workspace_id),
    role_ref: pseudo("r", r.related_application_id),
    internal: internal.has(r.user_id),
    plan: r.plan,
    action: r.action,
    provider: r.provider ?? "",
    status: r.status,
    outcome: "",
    estimated_cost_usd: Number(r.estimated_cost_usd ?? 0),
    actual_cost_usd: r.actual_cost_usd === null ? "" : Number(r.actual_cost_usd),
    created_at: r.created_at,
    settled_at: r.settled_at ?? "",
  });
}
for (const r of await all(
  "people_search_runs",
  "id,owner_user_id,workspace_id,application_id,outcome,candidates_found,saved,cost_usd,error_code,created_at"
)) {
  rows.push({
    event_id: pseudo("ev", r.id),
    source: "people_search_runs",
    user_ref: pseudo("u", r.owner_user_id),
    workspace_ref: pseudo("w", r.workspace_id),
    role_ref: pseudo("r", r.application_id),
    internal: internal.has(r.owner_user_id),
    plan: "",
    action: "people_search",
    provider: "people_search",
    status: r.error_code ? "failed" : "settled",
    outcome: r.outcome ?? "",
    estimated_cost_usd: "",
    actual_cost_usd: r.cost_usd === null ? "" : Number(r.cost_usd),
    created_at: r.created_at,
    settled_at: "",
  });
}
rows.sort((a, b) => a.created_at.localeCompare(b.created_at));

const cols = Object.keys(rows[0]);
const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
mkdirSync("data", { recursive: true });
writeFileSync("data/careercrm-cost-events.csv", [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n");
console.log(`wrote ${rows.length} rows (${rows.filter((r) => r.internal).length} internal) to data/careercrm-cost-events.csv`);
