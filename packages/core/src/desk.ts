import { type WatchHealth, watchHealth } from "@travel-hub/watch";
import { type AgentRun, type Finding, lastRunByRole, listFindings, listNotes, listQuestions, listRuns, tripPicks, usageSummary } from "./agency.ts";
import { type Booking, listBookings, tripPlan } from "./bookings.ts";
import { addDays, daysBetween, today } from "./dates.ts";
import { type Deps, NAMESPACE } from "./deps.ts";
import { tripFolder } from "./notebook.ts";
import { loadPacking } from "./packing.ts";
import { loadReadiness } from "./readiness.ts";
import { listTrips, type Trip, tripOwner } from "./trips.ts";
import { allWork, type TripWork, tripWork } from "./work.ts";

/** Health of every watch plus the agents' runs, for the Health page and the desk. */
export async function hubHealth(deps: Pick<Deps, "db" | "now">) {
  const now = deps.now();
  const watches = await watchHealth(deps.db, { namespace: NAMESPACE, now });
  const trips = await listTrips(deps.db);
  const tripOf = (w: WatchHealth) => {
    const id = Number(/^trip:(\d+)\//.exec(w.watch.owner_ref ?? "")?.[1]);
    const t = trips.find((x) => x.id === id);
    return t ? { id: t.id, slug: t.slug, name: t.name } : null;
  };
  const runs = await listRuns(deps.db, { since: new Date(now.getTime() - 14 * 86400_000).toISOString(), limit: 500 });
  const agents: { level: "ok" | "warn" | "bad"; text: string }[] = [];
  for (const r of runs.filter((r) => r.status === "running" && now.getTime() - Date.parse(r.started_at) > 3 * 3600_000))
    agents.push({ level: "warn", text: `A ${r.role.replace("_", " ")} run started ${r.started_at.slice(0, 16).replace("T", " ")} never finished` });
  const failed = runs.filter((r) => r.status === "failed" && now.getTime() - Date.parse(r.started_at) < 7 * 86400_000);
  if (failed.length) agents.push({ level: "warn", text: `${failed.length} agent run${failed.length > 1 ? "s" : ""} failed this week` });
  if (runs.length) {
    for (const t of trips.filter((t) => t.status === "planning")) {
      const lead = runs.find((r) => r.role === "trip_lead" && r.trip_id === t.id);
      const hours = lead ? (now.getTime() - Date.parse(lead.started_at)) / 3600_000 : null;
      if (hours === null) agents.push({ level: "warn", text: `No trip lead run yet for ${t.name}` });
      else if (hours > 50) agents.push({ level: "bad", text: `${t.name}: no trip lead run for ${Math.round(hours / 24)} days` });
      else if (hours > 30) agents.push({ level: "warn", text: `${t.name}: the daily trip lead run is late (${Math.round(hours)} hours)` });
    }
  }
  const count = (l: string) => watches.filter((w) => w.level === l).length + agents.filter((a) => a.level === l).length;
  return {
    checked_at: now.toISOString(),
    summary: { ok: count("ok"), warn: count("warn"), bad: count("bad"), paused: watches.filter((w) => w.level === "paused").length },
    watches: watches.map((w) => ({ ...w, trip: tripOf(w) })),
    agents: { issues: agents, runs: runs.slice(0, 30), team_started: runs.length > 0 },
  };
}

export interface DeskTrip {
  id: number;
  slug: string;
  name: string;
  status: Trip["status"];
  starts: string;
  days_away: number;
  currency: string;
  best_total_cents: number | null;
  open_findings: number;
  open_questions: number;
  last_lead_run: AgentRun | null;
  has_brief: boolean;
  findings: Finding[];
}

/** The agency desk: what needs the owner, each trip's latest, deadlines, the team's week and health. */
export async function agencyDesk(deps: Pick<Deps, "db" | "now" | "timeZone" | "notebook">) {
  const now = deps.now();
  const day = today(deps);
  const trips = (await listTrips(deps.db)).filter((t) => t.status === "planning" || t.status === "booked");
  // Nothing about a trip that's done or archived needs anyone; what belongs to no trip always shows.
  const live = (x: { trip_id: number | null }) => x.trip_id === null || trips.some((t) => t.id === x.trip_id);
  const findings = (await listFindings(deps.db, now, { limit: 300, time_zone: deps.timeZone })).filter(live);
  const questions = (await listQuestions(deps.db, { status: "open" })).filter(live);
  const runs = await listRuns(deps.db, { since: new Date(now.getTime() - 30 * 86400_000).toISOString(), limit: 500 });
  const tripName = new Map(trips.map((t) => [t.id, { slug: t.slug, name: t.name, currency: t.spec.currency }]));

  const needs = [
    ...findings.filter((f) => f.action).map((f) => ({ type: "finding" as const, finding: f, trip: f.trip_id ? (tripName.get(f.trip_id) ?? null) : null })),
    ...questions.map((q) => ({ type: "question" as const, question: q, trip: q.trip_id ? (tripName.get(q.trip_id) ?? null) : null })),
  ];
  const rank = { urgent: 0, high: 1, normal: 2, low: 3 } as const;
  needs.sort((a, b) => {
    const pa = a.type === "finding" ? rank[a.finding.priority] : 2;
    const pb = b.type === "finding" ? rank[b.finding.priority] : 2;
    const da = a.type === "finding" ? (a.finding.due_on ?? "9999") : "9999";
    const db = b.type === "finding" ? (b.finding.due_on ?? "9999") : "9999";
    return pa - pb || da.localeCompare(db);
  });

  const deskTrips: DeskTrip[] = [];
  for (const t of trips) {
    const starts = t.spec.legs[0]!.dates.from;
    const folder = deps.notebook ? await tripFolder(deps.notebook, t) : null;
    const hasBrief = !!(folder && deps.notebook && (await deps.notebook.read(folder, "brief.md")) !== null);
    const mine = findings.filter((f) => f.trip_id === t.id);
    deskTrips.push({
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      starts,
      days_away: daysBetween(day, starts),
      currency: t.spec.currency,
      best_total_cents: t.best_total_cents,
      open_findings: mine.length,
      open_questions: questions.filter((q) => q.trip_id === t.id).length,
      last_lead_run: runs.find((r) => r.trip_id === t.id && r.role === "trip_lead") ?? null,
      has_brief: hasBrief,
      findings: mine.filter((f) => !f.action).slice(0, 4),
    });
  }
  deskTrips.sort((a, b) => a.starts.localeCompare(b.starts));

  const horizon = addDays(day, 45);
  const deadlines = [
    ...findings.filter((f) => f.due_on && f.due_on <= horizon).map((f) => ({ date: f.due_on!, text: f.title, trip: f.trip_id ? (tripName.get(f.trip_id) ?? null) : null, finding_id: f.id })),
    ...deskTrips.filter((t) => t.starts <= horizon && t.starts >= day).map((t) => ({ date: t.starts, text: `${t.name} starts`, trip: { slug: t.slug, name: t.name, currency: t.currency }, finding_id: null })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  const health = await hubHealth(deps);
  const notes = await listNotes(deps.db, { limit: 20 });
  return {
    today: day,
    needs,
    trips: deskTrips,
    deadlines,
    runs: runs.slice(0, 12),
    usage: await usageSummary(deps.db, now),
    notes: notes.filter((n) => !n.handled_at || now.getTime() - Date.parse(n.handled_at) < 7 * 86400_000),
    health: { summary: health.summary, issues: [...health.watches.filter((w) => w.level === "bad" || w.level === "warn").map((w) => ({ level: w.level, text: `${w.watch.label}: ${w.reasons[0] ?? ""}` })), ...health.agents.issues].slice(0, 6) },
  };
}

/** Everything one agent run needs in one call. */
/** What's booked and what the fit check says, short enough for a run's context. */
function planBrief(trip: Trip, bookings: Booking[], day: string) {
  const p = tripPlan(trip, bookings, day);
  return {
    booked: p.bookings.map((b) => `${b.kind}: ${b.title}, ${b.starts}${b.ends ? ` to ${b.ends}` : ""}${b.refundable_until ? `, free cancellation through ${b.refundable_until}` : ""}`),
    checks: p.checks,
    deadlines: p.deadlines.filter((d) => d.days_left >= 0),
  };
}

/** What's still open on the readiness list, and which flights wait for it. */
async function readinessBrief(deps: Pick<Deps, "db" | "now" | "timeZone">, trip: Trip) {
  const r = await loadReadiness(deps, trip);
  return {
    open: r.items.filter((i) => i.status === "open" && !i.waits).map((i) => ({ key: i.key, who: i.who, title: i.title, due_on: i.due_on, check: i.check ?? undefined })),
    not_ready_to_book: r.flights.filter((f) => !f.ready_to_book).map((f) => `${f.label}: ${f.why}`),
  };
}

/** In an agent's words: is there a list, what's undecided, and has the debrief been asked for after the trip? */
async function packingBrief(deps: Pick<Deps, "db" | "now" | "timeZone" | "notebook">, trip: Trip) {
  const p = await loadPacking(deps, trip);
  return { list_found: p.files.list.found, to_pack: p.to_pack, packed: p.packed, to_decide: p.to_decide, debrief: p.phase === "before" ? null : p.debrief ? "done" : "not asked yet" };
}

const workOf = (w: TripWork) => ({ work: w.work, work_reasons: w.reasons, last_full_run_at: w.last_full_run_at });

export async function agencyContext(deps: Pick<Deps, "db" | "now" | "timeZone" | "notebook">, trip: Trip | null) {
  const now = deps.now();
  const trip_id = trip?.id;
  const runs = await listRuns(deps.db, { trip_id, limit: 10 });
  const folder = trip && deps.notebook ? await tripFolder(deps.notebook, trip) : null;
  const health = await hubHealth(deps);
  const watchIssues = health.watches
    .filter((w) => (w.level === "bad" || w.level === "warn") && (!trip || w.watch.owner_ref?.startsWith(tripOwner(trip.id))))
    .map((w) => ({ watch_id: w.watch.id, label: w.watch.label, level: w.level, reasons: w.reasons }));
  // For a trip, also what's about no trip in particular ("keep hotels under $200"), marked as general.
  const about = { trip_id, general: true };
  const mark = <T extends { trip_id: number | null }>(items: T[]): (T & { general?: true })[] => items.map((x) => (trip && x.trip_id === null ? { ...x, general: true } : x));
  return {
    now: now.toISOString(),
    trip: trip ? { id: trip.id, slug: trip.slug, name: trip.name, status: trip.status, starts: trip.spec.legs[0]!.dates.from, best_total_cents: trip.best_total_cents, ...workOf(await tripWork(deps, trip)) } : null,
    trips: trip ? undefined : (await allWork(deps)).map((w) => ({ ...w.trip, ...workOf(w) })),
    notebook: folder && deps.notebook ? { folder: deps.notebook.where(folder), brief: `${deps.notebook.where(folder)}/brief.md`, journal: `${deps.notebook.where(folder)}/journal.md` } : null,
    last_run_by_role: await lastRunByRole(deps.db, trip_id),
    recent_runs: runs.map((r) => ({ id: r.id, role: r.role, started_at: r.started_at, status: r.status, summary: r.summary })),
    open_findings: mark(await listFindings(deps.db, now, { ...about, time_zone: deps.timeZone })),
    open_questions: mark(await listQuestions(deps.db, { ...about, status: "open" })),
    answers_to_use: mark(await listQuestions(deps.db, { ...about, status: "unused" })),
    notes_from_owner: mark(await listNotes(deps.db, { ...about, unhandled: true })),
    picks: trip ? await tripPicks(deps.db, trip.id) : [],
    plan: trip ? planBrief(trip, await listBookings(deps.db, trip.id), today(deps)) : null,
    readiness: trip ? await readinessBrief(deps, trip) : null,
    packing: trip ? await packingBrief(deps, trip) : null,
    health: watchIssues,
    usage_this_week: await usageSummary(deps.db, now),
  };
}
