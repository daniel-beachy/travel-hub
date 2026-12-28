import { type Alert, addAlert, composePush, ERROR_ALERT_AFTER, first, InvalidInput, listWatches, type SqlDriver, skipPush } from "@travel-hub/watch";
import { type Finding, type FindingInput, saveFinding } from "./agency.ts";
import { type Deps, NAMESPACE } from "./deps.ts";
import { AGENT_PUSHES_PER_DAY, recentAgentPushes } from "./push.ts";
import { getTrip, listTrips, PUSH_MODES, type PushMode, type Trip, tripOwner } from "./trips.ts";

/**
 * Trips set to push only what's urgent: what can't wait until tomorrow morning. An agent's own push goes out as
 * always, and so does a finding it calls urgent. Prices of every kind stay on record for the team and the
 * dashboard. A failing check waits on the Health page, and reaches the phone after a full day.
 */
export const URGENT_REASON = "trip pushes only what's urgent";
const DAY = 86400_000;
/** The alert kind for a finding that went to the phone by itself. */
const FINDING = "urgent_finding";

export const pushMode = (trip: Pick<Trip, "spec">): PushMode => trip.spec.alerts?.push ?? "all";

/** Change what reaches the phone, and nothing else: no search changes, so no price starts over. */
export async function setPushMode(db: SqlDriver, trip: Trip, mode: unknown, now: Date): Promise<Trip> {
  if (!PUSH_MODES.includes(mode as PushMode)) throw new InvalidInput(`push must be one of ${PUSH_MODES.join(", ")}`);
  await db.run("UPDATE trips SET spec = ?, updated_at = ? WHERE id = ?", [JSON.stringify({ ...trip.spec, alerts: { ...trip.spec.alerts, push: mode as PushMode } }), now.toISOString(), trip.id]);
  return getTrip(db, trip.id);
}

/** Runs last in a check, before the push: keep an urgent-only trip's alerts off the phone, but speak up about a day of failures. */
export async function applyUrgentMode(db: SqlDriver, now: Date): Promise<Alert[]> {
  const raised: Alert[] = [];
  for (const trip of await listTrips(db)) {
    if (pushMode(trip) !== "urgent") continue;
    const waiting = await db.all<{ id: number }>("SELECT id FROM alerts WHERE namespace = ? AND owner_ref LIKE ? AND notified_at IS NULL AND push_skipped IS NULL AND kind <> ? AND NOT (kind = 'watch_error' AND json_extract(data, '$.failing_since') IS NOT NULL)", [NAMESPACE, `${tripOwner(trip.id)}%`, FINDING]);
    await skipPush(db, waiting.map((a) => a.id), URGENT_REASON);

    for (const w of await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id), activeOnly: true })) {
      if (w.consecutive_errors < ERROR_ALERT_AFTER) continue;
      const since = await failingSince(db, w.id);
      if (!since || now.getTime() - Date.parse(since) < DAY) continue;
      // Once for each stretch of failures.
      if (await first(db, "SELECT id FROM alerts WHERE watch_id = ? AND kind = 'watch_error' AND json_extract(data, '$.failing_since') = ?", [w.id, since])) continue;
      raised.push(
        await addAlert(
          db,
          { namespace: NAMESPACE, watch_id: w.id, owner_ref: w.owner_ref, kind: "watch_error", title: `Check failing for a day: ${w.label}`, message: `${w.consecutive_errors} failures in a row and no new prices. Last error: ${(w.last_error ?? "").slice(0, 160)}`, data: { error: w.last_error, failing_since: since } },
          now,
        ),
      );
    }
  }
  return raised;
}

/** When the first of the failures in a row happened. */
async function failingSince(db: SqlDriver, watchId: number): Promise<string | null> {
  const r = await first<{ since: string | null }>(db, "SELECT MIN(started_at) AS since FROM checks WHERE watch_id = ? AND status = 'error' AND id > COALESCE((SELECT MAX(id) FROM checks WHERE watch_id = ? AND status = 'ok'), 0)", [watchId, watchId]);
  return r?.since ?? null;
}

/**
 * Save a finding, and push it when it has just become urgent on a trip that pushes only urgent things. If the push
 * fails, the next check sends it.
 */
export async function raiseFinding(deps: Pick<Deps, "db" | "now" | "notifier" | "log">, input: FindingInput): Promise<{ finding: Finding; created: boolean; pushed?: boolean }> {
  const { db } = deps;
  const now = deps.now();
  const before = await first<{ priority: string }>(db, "SELECT priority FROM findings WHERE key = ?", [String(input.key ?? "").trim()]);
  const saved = await saveFinding(db, input, now);
  const f = saved.finding;
  if (f.priority !== "urgent" || before?.priority === "urgent" || f.trip_id === null || (f.status !== "new" && f.status !== "seen")) return saved;
  if (pushMode(await getTrip(db, f.trip_id)) !== "urgent") return saved;
  const alert = await addAlert(db, { namespace: NAMESPACE, owner_ref: tripOwner(f.trip_id), kind: FINDING, title: f.title, message: f.action ?? "Details are on the desk.", data: { finding_id: f.id } }, now);
  // The same guard against a loop as an agent's own pushes.
  if ((await recentAgentPushes(db, now)) >= AGENT_PUSHES_PER_DAY) {
    await skipPush(db, [alert.id], `already ${AGENT_PUSHES_PER_DAY} pushes from agents in 24 hours`);
    return { ...saved, pushed: false };
  }
  if (!deps.notifier) return { ...saved, pushed: false };
  try {
    await deps.notifier.send({ ...composePush([alert]), priority: 4, tags: ["mag"] });
    await db.run("UPDATE alerts SET notified_at = ? WHERE id = ?", [now.toISOString(), alert.id]);
    return { ...saved, pushed: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db.run("UPDATE alerts SET notify_error = ? WHERE id = ?", [msg, alert.id]);
    deps.log?.(`Urgent finding not pushed yet: ${msg}`);
    return { ...saved, pushed: false };
  }
}
