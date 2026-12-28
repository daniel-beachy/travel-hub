import { daysBetween, today } from "./dates.ts";
import { type Alert, type Freshness, listAlerts, listWatches, type SeriesRow, type Watch } from "@travel-hub/watch";
import { tripPicks } from "./agency.ts";
import { type Booking, bookedParts, listBookings, type TripPlan, tripPlan } from "./bookings.ts";
import type { DealRating } from "./deals.ts";
import type { Deps } from "./deps.ts";
import { NAMESPACE } from "./deps.ts";
import { type HotelProfile, hotelLinks, hotelProfiles, loved, ruledOut } from "./hotels.ts";
import { type FlightDetail, type FlightOption, type LegTimes, parseFlightSeries, pickWithin } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { type HotelPick, loadRankInputs, type RankOptions, type RankResult, rankTiers, rankTrip, storedOptions, type Tier } from "./ranking.ts";
import { loadReadiness, type Readiness } from "./readiness.ts";
import { rateWatch } from "./ratings.ts";
import { getTrip, legLayoverLimit, legTimes, type Trip, tripOwner } from "./trips.ts";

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
  /** When this route and day was last searched with an answer, if the latest check's search failed. With no price: that was too long ago to count. */
  older_seen_at: string | null;
  /** How good the current fare is (Google's typical range, its history, nearby days). */
  deal: DealRating | null;
}

export interface HotelRow {
  key: string;
  name: string;
  stars: number | null;
  rating: number | null;
  reviews: number | null;
  shortlisted: boolean;
  /** Meets the stay's rating and star filters (shortlisted hotels always do). */
  meets_filters: boolean;
  /** Photos, map and reviews: Google Hotels, Google Maps, TripAdvisor, plus the profile's own links. */
  links: Record<string, string>;
  profile: HotelProfile | null;
  /** One of the owners said no: left out of rankings and alerts. */
  ruled_out: boolean;
  loved: boolean;
  /** The owners' booked hotel for this stay. */
  booked: boolean;
  /** By "check_in|check_out": the stay's total and nightly price for exactly those nights. */
  prices: Record<
    string,
    {
      total_cents: number | null;
      nightly_cents: number | null;
      nightly_with_taxes_cents: number | null;
      nights: number;
      low_cents: number | null;
      series: string;
      deal: DealRating | null;
      /** When Google last showed this price, if the latest check missed it (its search failed). */
      older_seen_at: string | null;
    }
  >;
}

/** One check-in day, with the check-out its best trip uses. Other lengths are in each hotel's `prices`. */
export interface StayDates {
  check_in: string;
  check_out: string;
  nights: number;
}

export interface TripOverview {
  trip: Trip;
  ranking: RankResult;
  /** The best whole trip per meal plan, plus the agents' best-value pick. */
  tiers: Tier[];
  picks: HotelPick[];
  legs: { id: string; label: string; watch: Watch | null; fares: FareCell[] }[];
  stays: { id: string; label: string; watch: Watch | null; dates: StayDates[]; hotels: HotelRow[]; booking: Booking | null }[];
  alerts: Alert[];
  /** Bookings, the day-by-day plan and the fit check. */
  plan: TripPlan;
  readiness: Readiness;
}

function fareCell(r: SeriesRow, maxLayoverHours: number | null, times: LegTimes | undefined, deal: DealRating | null, fresh: Freshness): FareCell | null {
  const s = parseFlightSeries(r.series);
  if (!s) return null;
  const stored = r.last_detail as FlightDetail | null;
  // Older checks stored fares before the layover limit existed: re-pick within it.
  const picked = stored?.best && fresh.current(r) ? pickWithin(storedOptions(stored), maxLayoverHours, times) : null;
  const d = picked ? { best: picked.best, best_nonstop: picked.best_nonstop } : null;
  return {
    series: r.series,
    ...s,
    price_cents: r.last_price_cents === null || !picked ? null : (picked?.best?.price_cents ?? null),
    low_cents: r.low_cents,
    high_cents: r.high_cents,
    observations: r.observations,
    last_seen_at: r.last_seen_at,
    best: d?.best ?? null,
    best_nonstop: d?.best_nonstop ?? (d?.best?.stops === 0 ? d.best : null),
    url: r.last_url,
    older_seen_at: fresh.older(r) ? r.last_seen_at : null,
    deal,
  };
}

/**
 * The check-out to show for each check-in: the one the best trip checking in that day uses, or, when no trip
 * does, the one closest in nights to the best trip's stay.
 */
function stayDates(pairs: { check_in: string; check_out: string }[], ranking: RankResult, stayId: string): StayDates[] {
  const best = ranking.options[0]?.stays.find((s) => s.stay_id === stayId);
  const byCheckIn = new Map<string, StayDates[]>();
  for (const p of pairs) byCheckIn.set(p.check_in, [...(byCheckIn.get(p.check_in) ?? []), { check_in: p.check_in, check_out: p.check_out, nights: daysBetween(p.check_in, p.check_out) }]);
  return [...byCheckIn.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([checkIn, choices]) => {
      const off = (d: StayDates) => (best ? Math.abs(d.nights - best.nights) : 0);
      const nearest = [...choices].sort((a, b) => off(a) - off(b) || a.nights - b.nights)[0]!;
      return choices.find((d) => d.check_out === ranking.check_outs[stayId]?.[checkIn]) ?? nearest;
    });
}

/** Everything the dashboard and Claude need about one trip. */
export async function tripOverview(deps: Pick<Deps, "db" | "now" | "timeZone">, idOrSlug: string | number, opts: RankOptions = {}): Promise<TripOverview> {
  const trip = await getTrip(deps.db, idOrSlug);
  const watches = await listWatches(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) });
  const byOwner = new Map(watches.map((w) => [w.owner_ref, w]));
  const inputs = await loadRankInputs(deps.db, trip);
  const ranking = rankTrip(trip.spec, inputs, opts);
  const picks = await tripPicks(deps.db, trip.id);
  const tiers = rankTiers(trip.spec, inputs, opts, picks);

  const legs: TripOverview["legs"] = [];
  for (const leg of trip.spec.legs) {
    const watch = byOwner.get(`${tripOwner(trip.id)}leg:${leg.id}`) ?? null;
    const rated = watch ? await rateWatch(deps.db, watch, trip.spec.travelers, deps.now()) : null;
    const fares = rated
      ? rated.rows
          .map((r) => fareCell(r, legLayoverLimit(trip.spec, leg), legTimes(leg), rated.ratings.get(r.series) ?? null, rated.fresh))
          .filter((c): c is FareCell => !!c && leg.from.includes(c.from) && leg.to.includes(c.to) && c.date >= leg.dates.from && c.date <= leg.dates.to)
      : [];
    fares.sort((a, b) => a.date.localeCompare(b.date) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    legs.push({ id: leg.id, label: leg.label, watch, fares });
  }

  const profiles = await hotelProfiles(deps.db);
  const allBookings = await listBookings(deps.db, trip.id, { includeCancelled: true });
  const booked = bookedParts(allBookings);
  const stays: TripOverview["stays"] = [];
  for (const stay of trip.spec.stays) {
    const watch = byOwner.get(`${tripOwner(trip.id)}stay:${stay.id}`) ?? null;
    const hotels = new Map<string, HotelRow>();
    const pairs = new Map<string, { check_in: string; check_out: string }>();
    if (watch) {
      const rated = await rateWatch(deps.db, watch, trip.spec.travelers, deps.now());
      const rows = rated.rows;
      for (const r of rows) {
        const s = parseStaySeries(r.series);
        const o = r.last_detail as StayOption | null;
        if (!s || !o) continue;
        const nights = `${s.check_in}|${s.check_out}`;
        pairs.set(nights, s);
        let h = hotels.get(s.key);
        if (!h) {
          const shortlisted = (stay.shortlist ?? []).includes(s.key);
          h = {
            key: s.key,
            name: o.name,
            stars: o.stars,
            rating: o.rating,
            reviews: o.reviews,
            shortlisted,
            meets_filters: shortlisted || ((stay.min_rating === undefined || (o.rating ?? 0) >= stay.min_rating) && (stay.min_stars === undefined || (o.stars ?? 0) >= stay.min_stars)),
            links: { ...hotelLinks({ key: s.key, name: o.name, fid: o.fid, query: stay.query }), ...(profiles.get(s.key)?.links ?? {}) },
            profile: profiles.get(s.key) ?? null,
            ruled_out: ruledOut(profiles.get(s.key)),
            loved: loved(profiles.get(s.key)),
            booked: booked.stays.get(stay.id)?.hotel_key === s.key,
            prices: {},
          };
          hotels.set(s.key, h);
        }
        if (o.fid && !h.links.google_maps?.includes("cid=")) h.links = { ...h.links, ...hotelLinks({ key: s.key, name: o.name, fid: o.fid, query: stay.query }), ...(profiles.get(s.key)?.links ?? {}) };
        const current = rated.fresh.current(r);
        h.prices[nights] = {
          total_cents: current ? r.last_price_cents : null,
          nightly_cents: current ? o.nightly_cents : null,
          nightly_with_taxes_cents: current ? (o.nightly_with_taxes_cents ?? null) : null,
          nights: o.nights,
          low_cents: r.low_cents,
          series: r.series,
          deal: current ? (rated.ratings.get(r.series) ?? null) : null,
          older_seen_at: current && rated.fresh.older(r) ? r.last_seen_at : null,
        };
      }
    }
    const sorted = [...hotels.values()].sort((a, b) => {
      if (a.booked !== b.booked) return a.booked ? -1 : 1;
      if (a.shortlisted !== b.shortlisted) return a.shortlisted ? -1 : 1;
      if (a.ruled_out !== b.ruled_out) return a.ruled_out ? 1 : -1;
      const min = (h: HotelRow) => Math.min(...Object.values(h.prices).map((p) => p.nightly_cents ?? Number.POSITIVE_INFINITY));
      return min(a) - min(b);
    });
    stays.push({ id: stay.id, label: stay.label, watch, dates: stayDates([...pairs.values()], ranking, stay.id), hotels: sorted, booking: booked.stays.get(stay.id) ?? null });
  }

  const alerts = await listAlerts(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id), limit: 20 });
  const plan = tripPlan(trip, allBookings, today(deps));
  return { trip, ranking, tiers, picks, legs, stays, alerts, plan, readiness: await loadReadiness(deps, trip) };
}
