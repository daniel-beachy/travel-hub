import { type Alert, alertsSince, first, formatMoney, getSetting, InvalidInput, judgeWatch, checkHistory, listSeries, listWatches, type SqlDriver, setSetting, type Watch } from "@travel-hub/watch";
import { listNotes, listQuestions, tripPicks } from "./agency.ts";
import { beatsFor, quietBecauseBooked } from "./bookingAlerts.ts";
import { bookedParts, listBookings } from "./bookings.ts";
import { daysBetween, today } from "./dates.ts";
import { type Deps, NAMESPACE } from "./deps.ts";
import { getHotelProfile } from "./hotels.ts";
import { flightSeries } from "./providers/flights.ts";
import { staySeries } from "./providers/stays.ts";
import { loadRankInputs, type RankedTrip, rankTrip } from "./ranking.ts";
import { rateWatch, watchFreshness } from "./ratings.ts";
import { dealPct, listTrips, type Trip, tripOwner } from "./trips.ts";

/**
 * Whether a scheduled agent run has anything to do on a trip, worked out here so a run can ask
 * before it loads anything else:
 * - `full`: something happened since the last full run, or is about to, or a week has passed.
 * - `light`: nothing did, but flights are still being watched.
 * - `none`: nothing did, and there's no flight left to watch.
 */
export const WORK_LEVELS = ["none", "light", "full"] as const;
export type WorkLevel = (typeof WORK_LEVELS)[number];

export interface TripWork {
  trip: { id: number; slug: string; name: string; status: Trip["status"] };
  work: WorkLevel;
  /** Plain reasons, most pressing first. */
  reasons: string[];
  last_full_run_at: string | null;
}

export interface WorkRules {
  /** A fare or stay on the preferred dates counts as moved past both of these, either way. */
  move_pct: number;
  move_cents: number;
  /** A deadline this close, in days. */
  deadline_days: number;
  /** A full run at least this often, in days. */
  full_every_days: number;
}

export const WORK_RULES: WorkRules = { move_pct: 10, move_cents: 5000, deadline_days: 7, full_every_days: 7 };
const RULES_KEY = "agency.work";
/** A weekly run that starts a little earlier than last week's still counts as a week later. */
const SLACK_MS = 2 * 3600_000;

export async function getWorkRules(db: SqlDriver): Promise<WorkRules> {
  return { ...WORK_RULES, ...(await getSetting<Partial<WorkRules>>(db, RULES_KEY)) };
}

const LIMITS: Record<keyof WorkRules, [number, number]> = { move_pct: [1, 90], move_cents: [0, 10_000_000], deadline_days: [0, 60], full_every_days: [1, 60] };

export async function setWorkRules(db: SqlDriver, input: Partial<Record<keyof WorkRules, unknown>>): Promise<WorkRules> {
  const next = await getWorkRules(db);
  for (const k of Object.keys(LIMITS) as (keyof WorkRules)[]) {
    if (input[k] === undefined) continue;
    const n = Number(input[k]);
    const [lo, hi] = LIMITS[k];
    if (!Number.isFinite(n) || n < lo || n > hi) throw new InvalidInput(`${k} must be ${lo} to ${hi}`);
    next[k] = n;
  }
  await setSetting(db, RULES_KEY, next);
  return next;
}

/** The fares and stays behind the trip's best options now (per night, in total, and at the team's picks), as [watch id, series]. */
export async function preferredSeries(db: SqlDriver, trip: Trip): Promise<[number, string][]> {
  const inputs = await loadRankInputs(db, trip);
  const picks = await tripPicks(db, trip.id);
  const best: (RankedTrip | undefined)[] = [
    rankTrip(trip.spec, inputs, { limit: 1 }).options[0],
    rankTrip(trip.spec, inputs, { limit: 1, sort: "total" }).options[0],
    picks.length ? rankTrip(trip.spec, inputs, { limit: 1, stay_hotels: Object.fromEntries(picks.map((p) => [p.stay_id, p.hotel_key])) }).options[0] : undefined,
  ];
  const watches = new Map((await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) })).map((w) => [w.owner_ref, w.id]));
  const out = new Map<string, [number, string]>();
  const add = (owner: string, series: string) => {
    const id = watches.get(`${tripOwner(trip.id)}${owner}`);
    if (id !== undefined) out.set(`${id} ${series}`, [id, series]);
  };
  for (const r of best) {
    if (!r) continue;
    for (const l of r.legs) if (l.booked_id === undefined) add(`leg:${l.leg_id}`, flightSeries(l.from, l.to, l.date));
    for (const s of r.stays) if (s.booked_id === undefined) add(`stay:${s.stay_id}`, staySeries(s.hotel.key, s.check_in, s.check_out));
  }
  return [...out.values()];
}

/** What a full run writes down as it's recorded: each trip's preferred fares and stays, to compare with later. */
export async function preferredNow(db: SqlDriver, trip: Trip | null): Promise<Record<string, [number, string][]>> {
  const out: Record<string, [number, string][]> = {};
  for (const t of trip ? [trip] : (await listTrips(db)).filter((x) => x.status === "planning")) out[t.id] = await preferredSeries(db, t);
  return out;
}

interface FullRun {
  started_at: string;
  preferred: string | null;
}

/** The last full run that covered this trip: its trip lead's, or a whole-agency weekly review. Failed ones don't count. */
async function lastFullRun(db: SqlDriver, trip: Trip): Promise<FullRun | undefined> {
  return first<FullRun>(
    db,
    `SELECT started_at, preferred FROM agent_runs
     WHERE work = 'full' AND status IN ('ok', 'quiet') AND ((role = 'trip_lead' AND trip_id = ?) OR (role = 'weekly_review' AND (trip_id = ? OR trip_id IS NULL)))
     ORDER BY started_at DESC LIMIT 1`,
    [trip.id, trip.id],
  );
}

/** Alerts since then whose price still stands: a drop that's already gone isn't work. */
async function standingAlerts(db: SqlDriver, trip: Trip, watches: Watch[], since: string, now: Date, timeZone?: string): Promise<string[]> {
  const out: string[] = [];
  const alerts = (await alertsSince(db, since, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) })).filter((a) => !quietBecauseBooked(a.push_skipped));
  const booked = bookedParts(await listBookings(db, trip.id));
  for (const w of watches) {
    const mine = alerts.filter((a) => a.watch_id === w.id && a.series && (!w.prices_from || a.created_at >= w.prices_from));
    const targets = mine.filter((a) => a.kind === "below_target");
    const deals = mine.filter((a) => a.kind === "deal");
    const beats = mine.filter((a) => a.kind === "beats_booking");
    if (!targets.length && !deals.length && !beats.length) continue;
    const rated = await rateWatch(db, w, trip.spec.travelers, now);
    const rows = new Map(rated.rows.map((r) => [r.series, r]));
    const price = (a: Alert) => {
      const r = rows.get(a.series!);
      return r && rated.fresh.current(r) ? r.last_price_cents : null;
    };
    const names = (kind: string, list: Alert[]) => {
      const labels = [...new Set(list.map((a) => rows.get(a.series!)?.label ?? a.title))];
      if (labels.length) out.push(`${kind}: ${labels.slice(0, 2).join("; ")}${labels.length > 2 ? ` and ${labels.length - 2} more` : ""}`);
    };
    names(
      "Target hit",
      targets.filter((a) => {
        const p = price(a);
        return p !== null && p <= ((a.data as { target_cents?: number } | null)?.target_cents ?? 0);
      }),
    );
    const threshold = dealPct(trip.spec);
    names(
      "Deal",
      deals.filter((a) => price(a) !== null && threshold !== null && (rated.ratings.get(a.series!)?.under_usual_pct ?? -1) >= threshold),
    );
    const stayId = w.owner_ref?.split("/stay:")[1];
    const booking = stayId ? booked.stays.get(stayId) : undefined;
    if (beats.length && booking) {
      const still = new Set((await beatsFor(db, trip, w, booking, now, timeZone)).map((b) => b.series));
      names("Beats your booking", beats.filter((a) => still.has(a.series!)));
    }
  }
  return out;
}

/** Fares and stays on the preferred dates, then or now, that moved past the rules since. Each is compared only with itself: same route and day, or same hotel, dates and rate. */
async function moves(db: SqlDriver, trip: Trip, watches: Watch[], run: FullRun, rules: WorkRules): Promise<string[]> {
  const then = run.preferred ? ((JSON.parse(run.preferred) as Record<string, [number, string][]>)[trip.id] ?? []) : [];
  const wanted = new Map([...then, ...(await preferredSeries(db, trip))].map((x) => [`${x[0]} ${x[1]}`, x]));
  const found: { size: number; text: string }[] = [];
  const cur = trip.spec.currency;
  for (const w of watches) {
    const mine = [...wanted.values()].filter(([id]) => id === w.id).map(([, series]) => series);
    if (!mine.length) continue;
    const fresh = await watchFreshness(db, w);
    const rows = new Map((await listSeries(db, w.id)).map((r) => [r.series, r]));
    for (const series of mine) {
      const r = rows.get(series);
      if (!r) continue;
      const before = await first<{ price_cents: number | null }>(
        db,
        "SELECT price_cents FROM observations WHERE watch_id = ? AND series = ? AND observed_at <= ? AND observed_at >= ? ORDER BY observed_at DESC LIMIT 1",
        [w.id, series, run.started_at, w.prices_from ?? ""],
      );
      const was = before?.price_cents ?? null;
      const is = fresh.current(r) ? r.last_price_cents : null;
      const name = r.label ?? series;
      if (was === is) continue;
      if (was === null) found.push({ size: 1000, text: `Priced since the last full run: ${name}, ${formatMoney(is!, cur)}` });
      else if (is === null) found.push({ size: 1000, text: `No longer offered: ${name}, was ${formatMoney(was, cur)}` });
      else {
        const pct = (Math.abs(is - was) / Math.max(1, was)) * 100;
        if (Math.abs(is - was) >= rules.move_cents && pct >= rules.move_pct) found.push({ size: pct, text: `${name} ${is < was ? "fell" : "rose"} ${Math.round(pct)}%, ${formatMoney(was, cur)} to ${formatMoney(is, cur)}` });
      }
    }
  }
  found.sort((a, b) => b.size - a.size);
  return [...found.slice(0, 3).map((f) => f.text), ...(found.length > 3 ? [`${found.length - 3} more prices on the preferred dates moved`] : [])];
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Best-value picks someone has said no to since the last full run. */
async function turnedDown(db: SqlDriver, trip: Trip, since: string): Promise<string[]> {
  const out: string[] = [];
  for (const p of await tripPicks(db, trip.id)) {
    const feedback = (await getHotelProfile(db, p.hotel_key))?.feedback ?? [];
    const by = p.turned_down_by.filter((who) => feedback.some((f) => f.who === who && f.at > since));
    const stay = trip.spec.stays.find((s) => s.id === p.stay_id);
    if (stay && by.length) out.push(`${by.join(" and ")} said no to the best-value pick for ${stay.label}: choose another`);
  }
  return out;
}

export async function tripWork(deps: Pick<Deps, "db" | "now" | "timeZone">, trip: Trip, given?: WorkRules): Promise<TripWork> {
  const { db } = deps;
  const now = deps.now();
  const day = today(deps);
  const rules = given ?? (await getWorkRules(db));
  const run = await lastFullRun(db, trip);
  const open = trip.status === "planning" || trip.status === "booked";
  const reasons: string[] = [];

  // What the owner said, on this trip or to the whole team. It waits until a run deals with it.
  const mine = (x: { trip_id: number | null }) => x.trip_id === trip.id || (x.trip_id === null && open);
  if (trip.status !== "archived") {
    const notes = (await listNotes(db, { unhandled: true, limit: 200 })).filter(mine).length;
    if (notes) reasons.push(`${count(notes, "note")} from the owner to deal with`);
    const answers = (await listQuestions(db, { status: "unused" })).filter(mine).length;
    if (answers) reasons.push(`${count(answers, "answer")} to use`);
  }
  let flights = false;
  if (open) {
    const all = await listBookings(db, trip.id, { includeCancelled: true });
    const watches = (await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) })).filter((w) => w.active);
    const booked = bookedParts(all);
    flights = watches.some((w) => w.kind === "flight" && !booked.legs.has(w.owner_ref?.split("/leg:")[1] ?? ""));
    if (run) {
      reasons.push(...(await standingAlerts(db, trip, watches, run.started_at, now, deps.timeZone)));
      const changed = all.filter((b) => b.updated_at > run.started_at);
      if (changed.length) reasons.push(`${changed.length === 1 ? "A booking" : `${changed.length} bookings`} added or changed: ${changed.slice(0, 3).map((b) => b.title).join(", ")}`);
      reasons.push(...(await turnedDown(db, trip, run.started_at)));
      reasons.push(...(await moves(db, trip, watches, run, rules)));
    }
    // The readiness list's own findings are left out: they wait for the owner, and a question isn't work.
    const due = [
      ...all.filter((b) => b.status === "booked" && b.refundable_until).map((b) => ({ text: `free cancellation on ${b.title} ends`, on: b.refundable_until! })),
      ...(
        await db.all<{ title: string; due_on: string }>(
          "SELECT title, due_on FROM findings WHERE trip_id = ? AND due_on IS NOT NULL AND key NOT LIKE 'readiness:%' AND (status IN ('new', 'seen', 'accepted') OR (status = 'snoozed' AND snoozed_until <= ?))",
          [trip.id, day],
        )
      ).map((f) => ({ text: f.title, on: f.due_on })),
    ]
      .map((d) => ({ ...d, left: daysBetween(day, d.on) }))
      .filter((d) => d.left >= 0 && d.left <= rules.deadline_days)
      .sort((a, b) => a.left - b.left);
    for (const d of due.slice(0, 3)) reasons.push(`Deadline ${d.left === 0 ? "today" : `in ${count(d.left, "day")}`}: ${d.text}`);
    const sick: { name: string; why: string }[] = [];
    for (const w of watches) {
      const h = judgeWatch(w, await checkHistory(db, w.id), now);
      if (h.level === "warn" || h.level === "bad") sick.push({ name: w.label.replace(`${trip.name}: `, ""), why: h.reasons[0]! });
    }
    if (sick.length === 1) reasons.push(`Watch not healthy: ${sick[0]!.name}. ${sick[0]!.why}`);
    else if (sick.length) reasons.push(`${sick.length} watches not healthy: ${sick.map((x) => x.name).join(", ")}. ${[...new Set(sick.map((x) => x.why))].slice(0, 2).join("; ")}`);
    if (!run) reasons.push("No full run recorded yet");
    else if (now.getTime() - Date.parse(run.started_at) >= rules.full_every_days * 86400_000 - SLACK_MS) reasons.push(`No full run for ${rules.full_every_days} days`);
  }
  const base = { trip: { id: trip.id, slug: trip.slug, name: trip.name, status: trip.status }, last_full_run_at: run?.started_at ?? null };
  if (reasons.length) return { ...base, work: "full", reasons };
  if (flights) return { ...base, work: "light", reasons: ["Nothing new since the last full run; flights are still being watched"] };
  return { ...base, work: "none", reasons: [open ? "Nothing new since the last full run, and no flight left to watch" : `The trip is ${trip.status}`] };
}

/** Every trip that isn't archived. */
export async function allWork(deps: Pick<Deps, "db" | "now" | "timeZone">): Promise<TripWork[]> {
  const rules = await getWorkRules(deps.db);
  const out: TripWork[] = [];
  for (const t of await listTrips(deps.db)) out.push(await tripWork(deps, t, rules));
  return out;
}
