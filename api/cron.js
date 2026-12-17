// Runs every morning (see vercel.json). Closes out people who never replied after 2 follow-ups,
// then sends one phone notification listing who to follow up with today.
import { sql, today, addDays, RULES, logEvent } from "./_lib.js";
import { notifyAll } from "./push.js";

export async function GET(req) {
  const auth = req.headers.get("authorization") || "";
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) return new Response("Unauthorized", { status: 401 });
  const t = today();

  const closed = await sql`UPDATE nudge.people SET status='no_reply', next_due=NULL, stage=NULL, updated_at=now()
    WHERE status='waiting' AND stage='close' AND next_due <= ${t} RETURNING id, name`;
  for (const p of closed) await logEvent(p.id, "no_reply", "No reply after 2 follow-ups. Stopped nudging.");

  // Sunday: a 15-minute weekly review of the week ahead.
  // Sunday: bring back 2 people who have been quiet ${RULES.dormantAfter}+ days (no reply, or kept warm with no date), then a 15-minute review.
  const sunday = new Date(t + "T12:00:00Z").getUTCDay() === 0;
  let woke = [];
  if (sunday) {
    woke = await sql`UPDATE nudge.people SET status='keep_warm', stage='checkin', next_due=${t}, followups_sent=0,
        next_step=COALESCE(NULLIF(next_step, ''), 'Re-engage with a short, real update'), updated_at=now()
      WHERE id IN (SELECT id FROM nudge.people WHERE (status='no_reply' OR (status='keep_warm' AND next_due IS NULL))
        AND COALESCE(last_outreach, last_met, updated_at::date) <= ${addDays(t, -RULES.dormantAfter)}
        ORDER BY (priority='high') DESC, COALESCE(last_outreach, last_met) DESC NULLS LAST LIMIT 2) RETURNING id, name`;
    for (const p of woke) await logEvent(p.id, "dormant", `Quiet for ${RULES.dormantAfter}+ days. Worth one fresh check-in with a real update.`);
    const [r] = await sql`SELECT
      count(*) FILTER (WHERE next_due BETWEEN ${t} AND ${addDays(t, 7)} AND status IN ('waiting','replied','keep_warm','to_contact'))::int AS week,
      count(*) FILTER (WHERE status IN ('waiting','replied','to_contact') AND (next_step IS NULL OR next_step = ''))::int AS nostep
      FROM nudge.people`;
    await notifyAll({ title: "Orbit weekly review (15 min)", body: `${r.week} people due this week${r.nostep ? `, ${r.nostep} with no next step` : ""}${woke.length ? `, ${woke.map((p) => p.name).join(" and ")} back for a check-in` : ""}. Open Review to plan your week.`, url: "/?tab=review", tag: "weekly" });
  }

  const due = await sql`SELECT name, stage, hold_reason, followups_sent, next_step FROM nudge.people
    WHERE next_due <= ${t} AND status IN ('waiting','replied','keep_warm','to_contact') ORDER BY (priority = 'high') DESC, next_due, name`;
  const jobs = await sql`SELECT firm, next_action FROM career.applications WHERE status NOT IN ('Closed','Withdrawn','Rejected')
    AND (next_action_date <= ${t} OR (deadline_date BETWEEN ${t} AND (${t}::date + 3) AND status IN ('Idea','Not started')))`;
  const tasks = await sql`SELECT title FROM career.tasks WHERE done = false AND due_date <= ${t}`;
  const ideas = await sql`SELECT title FROM nudge.ideas WHERE run_date = ${t} AND status = 'new' ORDER BY score DESC`;
  if (!due.length && !jobs.length && !tasks.length && !ideas.length) return Response.json({ due: 0, closed: closed.length, woke: woke.length });

  const label = (p) => p.stage === "hold" ? `${p.name} (done with ${p.hold_reason || "it"} yet?)` : p.stage === "meeting" ? `${p.name} (how did it go?)` : p.stage === "thanks" ? `${p.name} (thank-you)` : p.stage === "checkin" ? `${p.name} (check in)` : p.stage === "schedule" ? `${p.name} (set a time)` : p.name;
  const parts = [];
  if (due.length) parts.push(`${due.length} ${due.length === 1 ? "follow-up" : "follow-ups"}: ${due.slice(0, 3).map(label).join(", ")}${due.length > 3 ? ` +${due.length - 3}` : ""}`);
  if (jobs.length) parts.push(`${jobs.length} job ${jobs.length === 1 ? "step" : "steps"}: ${jobs.slice(0, 2).map((j) => j.firm).join(", ")}${jobs.length > 2 ? ` +${jobs.length - 2}` : ""}`);
  if (tasks.length) parts.push(`${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} due`);
  if (ideas.length) parts.push(`${ideas.length} new ideas, top: ${ideas[0].title}`);
  const body = parts.join(" · ") + ".";
  const sent = await notifyAll({ title: "Orbit", body, url: "/", tag: "daily" });
  return Response.json({ due: due.length, jobs: jobs.length, tasks: tasks.length, closed: closed.length, woke: woke.length, sent });
}
