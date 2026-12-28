import { type Alert, addAlert, DEFAULT_DROP, formatMoney, isMeaningfulDrop, type SqlDriver } from "@travel-hub/watch";
import { shortDate } from "./dates.ts";
import { NAMESPACE } from "./deps.ts";
import { loadRankInputs, type RankedTrip, rankTrip } from "./ranking.ts";
import { getTrip, type Trip, tripOwner } from "./trips.ts";

export function describeTrip(r: RankedTrip): string {
  const legs = r.legs.map((l) => `${l.from}→${l.to} ${shortDate(l.date)} (${l.option.airlines.join("/")}${l.option.stops === 0 ? ", nonstop" : `, ${l.option.stops} stop${l.option.stops > 1 ? "s" : ""}`})`);
  const stays = r.stays.map((s) => `${s.nights} nights at ${s.hotel.name}`);
  return [...legs, ...stays].join("; ");
}

/**
 * Re-rank a trip after new prices and alert when the cheapest whole trip
 * dropped meaningfully since the last alert. The first ranking only sets the
 * baseline. If prices rise meaningfully, the baseline follows them up, so a
 * later fall alerts again, except while some searches are failing.
 */
export async function updateTripBest(db: SqlDriver, trip: Trip, now: Date): Promise<Alert | null> {
  const inputs = await loadRankInputs(db, trip);
  const best = rankTrip(trip.spec, inputs, { limit: 1, sort: "total" }).options[0];
  if (!best) return null;
  const rule = { min_drop_cents: trip.spec.alerts?.min_drop_cents ?? DEFAULT_DROP.min_drop_cents, min_drop_pct: trip.spec.alerts?.min_drop_pct ?? DEFAULT_DROP.min_drop_pct };
  const baseline = trip.alerted_total_cents;
  let alert: Alert | null = null;
  let nextBaseline = baseline;
  // With searches missing, a higher total may only mean the cheap one wasn't seen: don't measure the next drop from it.
  if (baseline === null) nextBaseline = inputs.gaps ? null : best.total_cents;
  else if (isMeaningfulDrop(baseline, best.total_cents, rule)) {
    const changed = trip.best_key !== null && trip.best_key !== best.key;
    alert = await addAlert(
      db,
      {
        namespace: NAMESPACE,
        owner_ref: tripOwner(trip.id),
        kind: "trip_best",
        title: `${trip.name}: whole trip ${formatMoney(best.total_cents, trip.spec.currency)}`,
        message: `Down from ${formatMoney(baseline, trip.spec.currency)}${changed ? " with a new combination" : ""}. ${describeTrip(best)}.`,
        data: { trip_id: trip.id, total_cents: best.total_cents, previous_cents: baseline, key: best.key },
      },
      now,
    );
    nextBaseline = best.total_cents;
  } else if (!inputs.gaps && isMeaningfulDrop(best.total_cents, baseline, rule)) nextBaseline = best.total_cents;
  await db.run("UPDATE trips SET best_total_cents = ?, best_key = ?, best_at = ?, alerted_total_cents = ? WHERE id = ?", [
    best.total_cents,
    best.key,
    now.toISOString(),
    nextBaseline,
    trip.id,
  ]);
  return alert;
}

/**
 * After the trip itself changed (its spec, a booking, a hotel ruled out or back in): take the
 * cheapest whole trip at the stored prices as the new baseline, so only a later price
 * change can alert. Null when nothing is priced yet.
 */
export async function rebaseTrip(db: SqlDriver, trip: Trip, now: Date): Promise<Trip> {
  const best = rankTrip(trip.spec, await loadRankInputs(db, trip), { limit: 1, sort: "total" }).options[0] ?? null;
  await db.run("UPDATE trips SET best_total_cents = ?, best_key = ?, best_at = ?, alerted_total_cents = ? WHERE id = ?", [
    best?.total_cents ?? null,
    best?.key ?? null,
    best ? now.toISOString() : null,
    best?.total_cents ?? null,
    trip.id,
  ]);
  return getTrip(db, trip.id);
}

/** Trips whose watches are among `ownerRefs`. */
export async function tripsTouched(db: SqlDriver, ownerRefs: (string | null)[]): Promise<Trip[]> {
  const ids = new Set<number>();
  for (const ref of ownerRefs) {
    const m = ref ? /^trip:(\d+)\//.exec(ref) : null;
    if (m) ids.add(Number(m[1]));
  }
  const trips: Trip[] = [];
  for (const id of ids) trips.push(await getTrip(db, id));
  return trips;
}
