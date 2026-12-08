import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

export type Row = Record<string, string | number | boolean | null>;

const LEDGER_SQL = readFileSync(new URL("./ledger.sql", import.meta.url), "utf8");

/** Parses the exported CSV (no embedded commas in this export, but quotes are handled). */
export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.trim().split(/\r?\n/);
  const split = (line: string) => {
    const out: string[] = [];
    let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q && c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = !q;
      else if (c === "," && !q) { out.push(cur); cur = ""; }
      else cur += c;
    }
    out.push(cur);
    return out;
  };
  const head = split(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(split(l).map((v, i) => [head[i], v])));
}

/** Builds the ledger in an in-memory Postgres and loads the events. */
export async function buildLedger(events: Record<string, string>[]): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(LEDGER_SQL);
  const blank = (v: string | undefined) => (v === undefined || v === "" ? null : v);
  for (const e of events) {
    await db.query(
      `insert into cost_events values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        e.event_id, e.source, e.user_ref, blank(e.workspace_ref), blank(e.role_ref),
        e.internal === "true", blank(e.plan), e.action, blank(e.provider), e.status, blank(e.outcome),
        blank(e.estimated_cost_usd), blank(e.actual_cost_usd), e.created_at, blank(e.settled_at),
      ]
    );
  }
  return db;
}

export async function rows(db: PGlite, sql: string): Promise<Row[]> {
  const res = await db.query<Row>(sql);
  return res.rows.map((r) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]))
  );
}
