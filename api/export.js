// GET: everyone as a CSV file (opens in Google Sheets or Excel).
import { sql, isAuthed, unauthorized, today } from "./_lib.js";

const COLS = ["name", "company", "role", "kind", "status", "next_step", "next_due", "last_outreach", "last_met", "email", "phone", "linkedin", "context", "summary", "links", "notes"];
const cell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export async function GET(req) {
  if (!isAuthed(req)) return unauthorized();
  const rows = await sql`SELECT name, company, role, kind, status, next_step, next_due::text AS next_due, last_outreach::text AS last_outreach, last_met::text AS last_met,
      email, phone, linkedin, context, summary, links, notes FROM nudge.people WHERE status <> 'archived' ORDER BY next_due NULLS LAST, name`;
  const lines = [COLS.join(",")].concat(rows.map((r) => COLS.map((c) => cell(c === "links" ? (r.links || []).map((l) => `${l.label}: ${l.url}`).join(" | ") : r[c])).join(",")));
  return new Response(lines.join("\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="Orbit people ${today()}.csv"` } });
}
