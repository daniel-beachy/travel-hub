import { type Alert, first, InvalidInput, type SqlDriver } from "@travel-hub/watch";
import { type AgentRun, startRun } from "./agency.ts";
import { quietBecauseBooked } from "./bookingAlerts.ts";
import { getTrip, type Trip } from "./trips.ts";

/**
 * Waking the team early: when a tripwire the team set (a target, `below_target`) fires on a
 * trip being planned, the hub may start a trip lead run itself instead of waiting for the
 * daily one. Off until the owner turns it on; at most one early run per trip per cooldown.
 * This module decides and records; the server starts the run (the `claude` command line).
 */

export const WAKE_KEY = "agency.wake";

export interface WakeSettings {
  enabled: boolean;
  /** Hours between early runs for one trip. */
  cooldown_hours: number;
  /** The trip lead's instructions, relative to the trips folder the run starts in. */
  instructions: string;
}

export const WAKE_DEFAULTS: WakeSettings = { enabled: false, cooldown_hours: 12, instructions: "agency/trip-lead.md" };

export async function getWake(db: SqlDriver): Promise<WakeSettings> {
  const r = await first<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", [WAKE_KEY]);
  if (!r) return { ...WAKE_DEFAULTS };
  try {
    return { ...WAKE_DEFAULTS, ...(JSON.parse(r.value) as Partial<WakeSettings>) };
  } catch {
    return { ...WAKE_DEFAULTS };
  }
}

export async function setWake(db: SqlDriver, input: { enabled?: unknown; cooldown_hours?: unknown; instructions?: unknown }): Promise<WakeSettings> {
  const next = await getWake(db);
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw new InvalidInput("enabled must be true or false");
    next.enabled = input.enabled;
  }
  if (input.cooldown_hours !== undefined) {
    const h = Number(input.cooldown_hours);
    if (!Number.isFinite(h) || h < 1 || h > 168) throw new InvalidInput("cooldown_hours must be 1 to 168");
    next.cooldown_hours = h;
  }
  if (input.instructions !== undefined) {
    const s = String(input.instructions);
    if (!/^[\w./-]+\.md$/.test(s) || s.includes("..")) throw new InvalidInput("instructions must be a relative .md path");
    next.instructions = s;
  }
  await db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [WAKE_KEY, JSON.stringify(next)]);
  return next;
}

export interface WakePlan {
  trip: Trip;
  /** One line per tripwire that fired. */
  reasons: string[];
}

const tripIdOf = (owner: string | null) => {
  const m = owner?.match(/^trip:(\d+)\//);
  return m ? Number(m[1]) : null;
};

/** Which planning trips should wake the team now, from the alerts a check just raised. */
export async function planWakes(db: SqlDriver, alerts: Alert[], now: Date, settings?: WakeSettings): Promise<WakePlan[]> {
  const s = settings ?? (await getWake(db));
  if (!s.enabled) return [];
  const byTrip = new Map<number, string[]>();
  for (const a of alerts) {
    if (a.kind !== "below_target" && a.kind !== "beats_booking") continue;
    // A target on a booked flight or stay no longer wakes anyone; a hotel that beats the booking does.
    if (a.kind === "below_target" && quietBecauseBooked((await first<{ s: string | null }>(db, "SELECT push_skipped AS s FROM alerts WHERE id = ?", [a.id]))?.s)) continue;
    const id = tripIdOf(a.owner_ref);
    if (id === null) continue;
    byTrip.set(id, [...(byTrip.get(id) ?? []), `${a.title}: ${a.message}`]);
  }
  const since = new Date(now.getTime() - s.cooldown_hours * 3_600_000).toISOString();
  const plans: WakePlan[] = [];
  for (const [id, reasons] of byTrip) {
    const trip = await getTrip(db, id).catch(() => null);
    if (trip?.status !== "planning") continue;
    const recent = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM agent_runs WHERE trip_id = ? AND role = 'trip_lead' AND trigger LIKE 'urgent%' AND started_at >= ?", [id, since]);
    if ((recent?.n ?? 0) > 0) continue;
    plans.push({ trip, reasons });
  }
  return plans;
}

/** Record the early run before it starts (so the cooldown holds even if it fails) and write its prompt. */
export async function recordWake(db: SqlDriver, plan: WakePlan, now: Date, settings?: WakeSettings): Promise<{ run: AgentRun; prompt: string }> {
  const s = settings ?? (await getWake(db));
  const run = await startRun(db, { role: "trip_lead", trip: plan.trip.id, trigger: `urgent: ${plan.reasons[0]}`.slice(0, 200), model: null, work: "full" }, now);
  const prompt = [
    `You are the travel agency's trip lead, woken early by Travel Hub because a tripwire fired on the trip "${plan.trip.name}" (slug ${plan.trip.slug}).`,
    `Read ${s.instructions} in this folder and follow its section "Woken early" for this trip only.`,
    `Your run is already recorded as run_id ${run.id}: don't call start_run; pass run_id ${run.id} to the other agency tools and call finish_run with it at the end.`,
    "This run started from the command line, so the app's usage and session tools may be missing: leave usage_pct and session_link out, and link the alert to the agency desk (http://127.0.0.1:5210/) instead of a session.",
    "What fired:",
    ...plan.reasons.map((r) => `- ${r}`),
  ].join("\n");
  return { run, prompt };
}
