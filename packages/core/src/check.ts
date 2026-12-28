import { type Alert, getWatch, InvalidInput, type ProviderRegistry, type RunResult, resultDropAlerts, runChecks, sendPendingAlerts } from "@travel-hub/watch";
import { bookingAlerts } from "./bookingAlerts.ts";
import { afterChecks } from "./dealAlerts.ts";
import { type Deps, NAMESPACE } from "./deps.ts";
import { pageAlerts, pageProvider } from "./pages.ts";
import { flightProvider } from "./providers/flights.ts";
import { stayProvider } from "./providers/stays.ts";
import { syncReadinessFindings } from "./readiness.ts";
import { tripsTouched, updateTripBest } from "./tripAlerts.ts";
import { listTrips, settleWatches } from "./trips.ts";
import { applyUrgentMode } from "./urgent.ts";
import { refreshWeather } from "./weather.ts";

export function providers(deps: Deps): ProviderRegistry {
  return { flight: flightProvider(deps), stay: stayProvider(deps), page: pageProvider(deps) };
}

export interface CheckRun extends RunResult {
  trip_alerts: Alert[];
  /** Hotels and fares far under their usual price (any hotel meeting the stay's filters, not only the shortlist). */
  deal_alerts: Alert[];
  /** Hotels that beat a booked stay like for like (`beats_booking`). */
  booking_alerts: Alert[];
  /** Watched pages whose prices or watched words changed (`page_change`; recorded, not pushed). */
  page_alerts: Alert[];
  /** Watches whose last two checks came back with far fewer results than usual, and on urgent-only trips those failing for a day. */
  health_alerts: Alert[];
  push: { sent: number; error?: string };
}

/** One scheduled run: check due watches (or the given ones), re-rank touched trips, push alerts. */
export async function checkAndNotify(deps: Deps, opts: { ids?: number[] } = {}): Promise<CheckRun> {
  const release = deps.lock ? deps.lock() : () => {};
  if (!release) throw new InvalidInput("A price check is already running; try again in a minute or two.");
  try {
    return await checkAndNotifyUnlocked(deps, opts);
  } finally {
    release();
  }
}

async function checkAndNotifyUnlocked(deps: Deps, opts: { ids?: number[] }): Promise<CheckRun> {
  // A watch stops with its last date, and a booked stay's with its last day of free cancellation.
  for (const trip of await listTrips(deps.db)) await settleWatches(deps.db, trip, deps.now(), deps.timeZone);
  const result = await runChecks(deps.db, providers(deps), { now: deps.now, ids: opts.ids, namespace: NAMESPACE, log: deps.log });
  const trip_alerts: Alert[] = [];
  for (const trip of await tripsTouched(
    deps.db,
    result.touched.map((w) => w.owner_ref),
  )) {
    const a = await updateTripBest(deps.db, trip, deps.now());
    if (a) trip_alerts.push(a);
  }
  const deal_alerts = await afterChecks(deps.db, result.touched, result.alerts, deps.now());
  const booking_alerts: Alert[] = [];
  for (const trip of await tripsTouched(
    deps.db,
    result.touched.filter((w) => w.kind !== "page").map((w) => w.owner_ref),
  ))
    for (const w of result.touched.filter((x) => x.kind !== "page" && x.owner_ref?.startsWith(`trip:${trip.id}/`)))
      booking_alerts.push(...(await bookingAlerts(deps.db, trip, (await getWatch(deps.db, w.id))!, [...result.alerts, ...deal_alerts], deps.now(), deps.timeZone)));
  const page_alerts: Alert[] = [];
  for (const w of result.touched) page_alerts.push(...(await pageAlerts(deps.db, w, deps.now())));
  const health_alerts = await resultDropAlerts(deps.db, result.touched, deps.now());
  for (const trip of await listTrips(deps.db)) await syncReadinessFindings(deps, trip);
  // Last but the pushes: a slow weather service never holds up prices, and its errors stay with the packing list.
  for (const trip of await listTrips(deps.db)) await refreshWeather(deps, trip);
  health_alerts.push(...(await applyUrgentMode(deps.db, deps.now())));
  const push = await sendPendingAlerts(deps.db, deps.notifier, deps.now());
  return { ...result, trip_alerts, deal_alerts, booking_alerts, page_alerts, health_alerts, push };
}
