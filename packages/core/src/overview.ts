import { type Alert, listAlerts, listSeries, listWatches, type SeriesRow, type Watch } from "@travel-hub/watch";
import type { Deps } from "./deps.ts";
import { NAMESPACE } from "./deps.ts";
import { type FlightDetail, type FlightOption, parseFlightSeries, pickWithin } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { loadRankInputs, type RankOptions, type RankResult, rankTrip, storedOptions } from "./ranking.ts";
import { getTrip, legLayoverLimit, type Trip, tripOwner } from "./trips.ts";

export interface FareCell {
  series: string;
  from: string;
  to: string;
  date: string;
  price_cents: number | null;
  low_cents: number | null;
  high_cents: number | null;
  observations: number;
  last_seen_at: string;
  best: FlightOption | null;
  best_nonstop: FlightOption | null;
  url: string | null;
}

export interface HotelRow {
  key: string;
  name: string;
  stars: number | null;
  rating: number | null;
  reviews: number | null;
  shortlisted: boolean;
  /** By check-in date: the stay's total and nightly price for that check-in. */
  prices: Record<string, { total_cents: number | null; nightly_cents: number | null; nights: number; low_cents: number | null; series: string }>;
}

export interface TripOverview {
  trip: Trip;
  ranking: RankResult;
  legs: { id: string; label: string; watch: Watch | null; fares: FareCell[] }[];
  stays: { id: string; label: string; watch: Watch | null; check_ins: string[]; hotels: HotelRow[] }[];
  alerts: Alert[];
}

function fareCell(r: SeriesRow, maxLayoverHours: number | null): FareCell | null {
  const s = parseFlightSeries(r.series);
  if (!s) return null;
  const stored = r.last_detail as FlightDetail | null;
  // Older checks stored fares before the layover limit existed: re-pick within it.
  const picked = stored?.best ? pickWithin(storedOptions(stored), maxLayoverHours) : null;
  const d = picked ? { best: picked.best, best_nonstop: picked.best_nonstop } : null;
  return {
    series: r.series,
    ...s,
    price_cents: r.last_price_cents === null ? null : (picked?.best?.price_cents ?? null),
    low_cents: r.low_cents,
    high_cents: r.high_cents,
    observations: r.observations,
    last_seen_at: r.last_seen_at,
    best: d?.best ?? null,
    best_nonstop: d?.best_nonstop ?? (d?.best?.stops === 0 ? d.best : null),
    url: r.last_url,
  };
}

/** Everything the dashboard and Claude need about one trip. */
export async function tripOverview(deps: Pick<Deps, "db">, idOrSlug: string | number, opts: RankOptions = {}): Promise<TripOverview> {
  const trip = await getTrip(deps.db, idOrSlug);
  const watches = await listWatches(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) });
  const byOwner = new Map(watches.map((w) => [w.owner_ref, w]));
  const ranking = rankTrip(trip.spec, await loadRankInputs(deps.db, trip), opts);

  const legs: TripOverview["legs"] = [];
  for (const leg of trip.spec.legs) {
    const watch = byOwner.get(`${tripOwner(trip.id)}leg:${leg.id}`) ?? null;
    const fares = watch
      ? (await listSeries(deps.db, watch.id))
          .map((r) => fareCell(r, legLayoverLimit(trip.spec, leg)))
          .filter((c): c is FareCell => !!c && leg.from.includes(c.from) && leg.to.includes(c.to) && c.date >= leg.dates.from && c.date <= leg.dates.to)
      : [];
    fares.sort((a, b) => a.date.localeCompare(b.date) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    legs.push({ id: leg.id, label: leg.label, watch, fares });
  }

  const stays: TripOverview["stays"] = [];
  for (const stay of trip.spec.stays) {
    const watch = byOwner.get(`${tripOwner(trip.id)}stay:${stay.id}`) ?? null;
    const hotels = new Map<string, HotelRow>();
    const checkIns = new Set<string>();
    if (watch) {
      const rows = await listSeries(deps.db, watch.id);
      const lastOk = rows.map((r) => r.last_seen_at).sort().at(-1) ?? "";
      for (const r of rows) {
        const s = parseStaySeries(r.series);
        const o = r.last_detail as StayOption | null;
        if (!s || !o) continue;
        checkIns.add(s.check_in);
        let h = hotels.get(s.key);
        if (!h) {
          h = { key: s.key, name: o.name, stars: o.stars, rating: o.rating, reviews: o.reviews, shortlisted: (stay.shortlist ?? []).includes(s.key), prices: {} };
          hotels.set(s.key, h);
        }
        const current = r.last_seen_at === lastOk;
        h.prices[s.check_in] = {
          total_cents: current ? r.last_price_cents : null,
          nightly_cents: current ? o.nightly_cents : null,
          nights: o.nights,
          low_cents: r.low_cents,
          series: r.series,
        };
      }
    }
    const sorted = [...hotels.values()].sort((a, b) => {
      if (a.shortlisted !== b.shortlisted) return a.shortlisted ? -1 : 1;
      const min = (h: HotelRow) => Math.min(...Object.values(h.prices).map((p) => p.nightly_cents ?? Number.POSITIVE_INFINITY));
      return min(a) - min(b);
    });
    stays.push({ id: stay.id, label: stay.label, watch, check_ins: [...checkIns].sort(), hotels: sorted });
  }

  const alerts = await listAlerts(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id), limit: 20 });
  return { trip, ranking, legs, stays, alerts };
}
