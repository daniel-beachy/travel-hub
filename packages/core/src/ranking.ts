import { listSeries, listWatches, type SeriesRow, type SqlDriver, type Watch } from "@travel-hub/watch";
import { daysBetween } from "./dates.ts";
import { NAMESPACE } from "./deps.ts";
import { type FlightDetail, type FlightOption, parseFlightSeries } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { type LegSpec, type StaySpec, type Trip, type TripSpec, tripOwner } from "./trips.ts";

/** The cheapest current fare for one leg's route on one day. */
export interface LegFare {
  series: string;
  from: string;
  to: string;
  date: string;
  option: FlightOption;
  best_nonstop: FlightOption | null;
  observed_at: string;
}

export interface RankInputs {
  /** By leg id. */
  fares: Map<string, LegFare[]>;
  /** By stay id, then "check_in|check_out": every hotel priced in the latest check. */
  stays: Map<string, Map<string, StayOption[]>>;
  /** Routes × dates with no current price, by leg id. */
  missing: Map<string, string[]>;
  checked_at: { flights: string | null; stays: string | null };
}

export interface RankedLeg {
  leg_id: string;
  label: string;
  from: string;
  to: string;
  date: string;
  fare_cents: number;
  bag_cents: number;
  option: FlightOption;
  best_nonstop: FlightOption | null;
}

export interface RankedStay {
  stay_id: string;
  label: string;
  check_in: string;
  check_out: string;
  nights: number;
  hotel: StayOption;
  ground_cents: number;
  /** Other hotels that would fit the same nights, cheapest first. */
  alternatives: Pick<StayOption, "key" | "name" | "total_cents" | "nightly_cents" | "rating" | "stars">[];
}

export interface RankedTrip {
  key: string;
  total_cents: number;
  breakdown: { fares: number; bags: number; ground: number; stays: number; home: number };
  legs: RankedLeg[];
  stays: RankedStay[];
  home: { airport: string; cents: number; note?: string } | null;
}

export interface RankOptions {
  limit?: number;
  /** Only these first-leg origins. */
  from?: string[];
  /** Override the stay nights window for every stay. */
  min_nights?: number;
  max_nights?: number;
  /** Price every stay at this hotel key instead of the cheapest. */
  hotel?: string;
  /** Prefer nonstop fares where one exists (priced as the nonstop). */
  nonstop?: boolean;
}

export interface RankResult {
  options: RankedTrip[];
  combinations: number;
  /** Cheapest total per first-leg date × origin: the trip's date grid. */
  grid: { date: string; from: string; total_cents: number | null; key: string | null }[];
  missing: Record<string, string[]>;
  checked_at: RankInputs["checked_at"];
  notes: string[];
}

function hotelOk(h: StayOption, stay: StaySpec, opts: RankOptions): boolean {
  if (h.total_cents === null) return false;
  if (opts.hotel) return h.key === opts.hotel;
  if (stay.shortlist?.length) return stay.shortlist.includes(h.key);
  if (stay.min_rating !== undefined && (h.rating ?? 0) < stay.min_rating) return false;
  if (stay.min_stars !== undefined && (h.stars ?? 0) < stay.min_stars) return false;
  return true;
}

function bagCents(spec: TripSpec, o: FlightOption): number {
  const fees = spec.bag_fees ?? {};
  return o.segments.reduce((sum, s) => sum + (fees[s.airline] ?? 0) * spec.travelers, 0);
}

/** Rank every way to do the trip by door-to-door cost. Pure: tests feed it inputs directly. */
export function rankTrip(spec: TripSpec, inputs: RankInputs, opts: RankOptions = {}): RankResult {
  const legs = spec.legs;
  const stayAfter = new Map<string, StaySpec>(spec.stays.map((s) => [s.after_leg, s]));
  const notes: string[] = [];
  const results: RankedTrip[] = [];
  let combinations = 0;

  const fareChoice = (f: LegFare): FlightOption => (opts.nonstop && f.best_nonstop ? f.best_nonstop : f.option);

  function walk(i: number, chosen: RankedLeg[], stays: RankedStay[]) {
    if (i === legs.length) {
      combinations++;
      const last = chosen.at(-1)!;
      const home = spec.home_ground?.[last.to];
      const breakdown = {
        fares: chosen.reduce((s, l) => s + l.fare_cents, 0),
        bags: chosen.reduce((s, l) => s + l.bag_cents, 0),
        ground: stays.reduce((s, st) => s + st.ground_cents, 0),
        stays: stays.reduce((s, st) => s + (st.hotel.total_cents ?? 0), 0),
        home: home?.cents ?? 0,
      };
      results.push({
        key: [...chosen.map((l) => `${l.leg_id}:${l.from}-${l.to}-${l.date}`), ...stays.map((s) => `${s.stay_id}:${s.hotel.key}`)].join("|"),
        total_cents: breakdown.fares + breakdown.bags + breakdown.ground + breakdown.stays + breakdown.home,
        breakdown,
        legs: [...chosen],
        stays: [...stays],
        home: home ? { airport: last.to, cents: home.cents, note: home.note } : null,
      });
      return;
    }
    const leg: LegSpec = legs[i]!;
    const prev = chosen.at(-1);
    const stay = prev ? stayAfter.get(prev.leg_id) : undefined;
    for (const f of inputs.fares.get(leg.id) ?? []) {
      if (i === 0 && opts.from && !opts.from.includes(f.from)) continue;
      const option = fareChoice(f);
      let nextStays = stays;
      if (prev) {
        const arrival = prev.option.arrive.slice(0, 10);
        if (f.date < arrival) continue;
        if (stay) {
          const ground = stay.ground;
          const hasGround = Object.keys(ground).length > 0;
          if (hasGround && (!(prev.to in ground) || !(f.from in ground))) continue;
          if (!hasGround && f.from !== prev.to) continue;
          const nights = daysBetween(arrival, f.date);
          const minN = opts.min_nights ?? stay.min_nights ?? 1;
          const maxN = opts.max_nights ?? stay.max_nights ?? 30;
          if (nights < minN || nights > maxN) continue;
          const hotels = (inputs.stays.get(stay.id)?.get(`${arrival}|${f.date}`) ?? []).filter((h) => hotelOk(h, stay, opts));
          if (hotels.length === 0) continue;
          const sorted = [...hotels].sort((a, b) => a.total_cents! - b.total_cents!);
          const hotel = sorted[0]!;
          nextStays = [
            ...stays,
            {
              stay_id: stay.id,
              label: stay.label,
              check_in: arrival,
              check_out: f.date,
              nights,
              hotel,
              ground_cents: (ground[prev.to] ?? 0) + (ground[f.from] ?? 0),
              alternatives: sorted.slice(1, 4).map(({ key, name, total_cents, nightly_cents, rating, stars }) => ({ key, name, total_cents, nightly_cents, rating, stars })),
            },
          ];
        } else if (f.from !== prev.to) continue;
      }
      walk(i + 1, [...chosen, { leg_id: leg.id, label: leg.label, from: f.from, to: f.to, date: f.date, fare_cents: option.price_cents, bag_cents: bagCents(spec, option), option, best_nonstop: f.best_nonstop }], nextStays);
    }
  }
  walk(0, [], []);

  results.sort((a, b) => a.total_cents - b.total_cents);
  const first = legs[0]!;
  const origins = opts.from ?? first.from;
  const firstDates = [...new Set((inputs.fares.get(first.id) ?? []).map((f) => f.date))].sort();
  const grid = firstDates.flatMap((date) =>
    origins.map((from) => {
      const best = results.find((r) => r.legs[0]!.date === date && r.legs[0]!.from === from);
      return { date, from, total_cents: best?.total_cents ?? null, key: best?.key ?? null };
    }),
  );
  for (const stay of spec.stays) {
    if (!inputs.stays.get(stay.id)?.size) notes.push(`No hotel prices yet for ${stay.label}; whole-trip totals need them.`);
    else if (stay.shortlist?.length && !opts.hotel) notes.push(`${stay.label}: priced at the cheapest of ${stay.shortlist.length} shortlisted hotels.`);
  }
  for (let i = 0; i + 1 < legs.length; i++) {
    const a = legs[i]!;
    const b = legs[i + 1]!;
    if (!stayAfter.has(a.id) && b.dates.to > a.dates.from) {
      const why = spec.gap_notes?.[a.id];
      notes.push(why ? `No lodging between the “${a.label}” and “${b.label}” flights: ${why}.` : `Nights between the “${a.label}” and “${b.label}” flights aren't priced.`);
    }
  }
  if (Object.keys(spec.bag_fees ?? {}).length === 0) notes.push("No bag fees set: totals assume every fare includes your bags.");
  return {
    options: results.slice(0, opts.limit ?? 10),
    combinations,
    grid,
    missing: Object.fromEntries(inputs.missing),
    checked_at: inputs.checked_at,
    notes,
  };
}

/** Gather the latest prices for a trip's watches into ranking inputs. */
export async function loadRankInputs(db: SqlDriver, trip: Trip): Promise<RankInputs> {
  const watches = await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) });
  const byOwner = new Map<string, Watch>(watches.map((w) => [w.owner_ref!, w]));
  const inputs: RankInputs = { fares: new Map(), stays: new Map(), missing: new Map(), checked_at: { flights: null, stays: null } };
  const latest = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));

  for (const leg of trip.spec.legs) {
    const w = byOwner.get(`${tripOwner(trip.id)}leg:${leg.id}`);
    const fares: LegFare[] = [];
    const missing: string[] = [];
    if (w) {
      inputs.checked_at.flights = latest(inputs.checked_at.flights, w.last_checked_at);
      const rows = await listSeries(db, w.id);
      const seen = new Set<string>();
      for (const r of rows) {
        const s = parseFlightSeries(r.series);
        const d = r.last_detail as FlightDetail | null;
        if (!s || !leg.from.includes(s.from) || !leg.to.includes(s.to) || s.date < leg.dates.from || s.date > leg.dates.to) continue;
        seen.add(r.series);
        if (r.last_price_cents === null || !d?.best) {
          missing.push(r.series);
          continue;
        }
        fares.push({ series: r.series, ...s, option: d.best, best_nonstop: d.best_nonstop ?? (d.best.stops === 0 ? d.best : null), observed_at: r.last_seen_at });
      }
      const params = w.params as { from: string[]; to: string[]; dates: string[] };
      for (const date of params.dates ?? [])
        for (const from of params.from ?? [])
          for (const to of params.to ?? []) {
            const key = `${from}-${to}-${date}`;
            if (!seen.has(key) && from !== to) missing.push(key);
          }
    }
    inputs.fares.set(leg.id, fares);
    if (missing.length) inputs.missing.set(leg.id, missing);
  }

  for (const stay of trip.spec.stays) {
    const w = byOwner.get(`${tripOwner(trip.id)}stay:${stay.id}`);
    const pairs = new Map<string, StayOption[]>();
    if (w?.last_checked_at) {
      inputs.checked_at.stays = latest(inputs.checked_at.stays, w.last_checked_at);
      const rows: SeriesRow[] = await listSeries(db, w.id);
      // Only hotels the latest successful check returned; older rows may be sold out.
      const lastOk = rows.reduce<string | null>((m, r) => latest(m, r.last_seen_at), null);
      for (const r of rows) {
        if (r.last_seen_at !== lastOk) continue;
        const s = parseStaySeries(r.series);
        const o = r.last_detail as StayOption | null;
        if (!s || !o || r.last_price_cents === null) continue;
        const k = `${s.check_in}|${s.check_out}`;
        if (!pairs.has(k)) pairs.set(k, []);
        pairs.get(k)!.push({ ...o, total_cents: r.last_price_cents });
      }
    }
    inputs.stays.set(stay.id, pairs);
  }
  return inputs;
}
