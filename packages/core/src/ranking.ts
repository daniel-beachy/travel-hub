import { listSeries, listWatches, type SeriesRow, type SqlDriver, type Watch } from "@travel-hub/watch";
import { daysBetween } from "./dates.ts";
import { NAMESPACE } from "./deps.ts";
import { type FlightDetail, type FlightOption, parseFlightSeries, pickWithin } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { type LegSpec, legLayoverLimit, type Meals, type StaySpec, type Trip, type TripSpec, tripOwner } from "./trips.ts";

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

export interface Transfer {
  /** "in": airport to the stay; "out": the stay to the airport; "daily": a cost every day of the stay (e.g. taxis to a dive shop). */
  way: "in" | "out" | "daily";
  airport: string;
  cents: number;
  note?: string;
}

export interface RankedStay {
  stay_id: string;
  after_leg: string;
  label: string;
  check_in: string;
  check_out: string;
  nights: number;
  hotel: StayOption;
  /** What the rate includes; "unknown" until research sets it (counted as room only). */
  meals: Meals | "unknown";
  meals_note?: string;
  taxes_cents: number;
  /** "google": Google's price with taxes and fees; "estimate": the stay's tax_pct. */
  taxes_source: "google" | "estimate";
  food_cents: number;
  /** Transfers both ways plus any daily cost this hotel adds. */
  ground_cents: number;
  transfers: Transfer[];
  /** Other hotels that would fit the same nights, cheapest first (hotel, taxes and food). */
  alternatives: (Pick<StayOption, "key" | "name" | "total_cents" | "nightly_cents" | "rating" | "stars"> & { meals: Meals | "unknown"; all_in_cents: number })[];
}

/** A stretch of nights in one place: a priced stay, or nights covered some other way (family, a group booking). */
export interface Place {
  /** The leg these nights follow. */
  after_leg: string;
  label: string;
  nights: number;
  paid: boolean;
  note?: string;
}

export interface RankedTrip {
  key: string;
  total_cents: number;
  /** Nights from the first flight's day to the last flight's landing day. */
  nights: number;
  /** total ÷ nights (the total when there are no nights). */
  per_night_cents: number;
  breakdown: { fares: number; bags: number; ground: number; stays: number; taxes: number; food: number; home: number };
  places: Place[];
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
  /** First flight on or after / on or before these days (YYYY-MM-DD). */
  leave_from?: string;
  leave_to?: string;
  /** Last flight lands on or before this day. */
  home_by?: string;
  /** "per_night" (default) or "total". */
  sort?: "per_night" | "total";
  /** Price every stay at this hotel key instead of the cheapest. */
  hotel?: string;
  /** Prefer nonstop fares where one exists (priced as the nonstop). */
  nonstop?: boolean;
  /** Only hotels on this meal plan ("room_only" includes hotels whose plan isn't checked yet). */
  meals?: MealTier;
  /** Price these stays at these hotels (stay id → hotel key), e.g. the agents' best-value pick. */
  stay_hotels?: Record<string, string>;
}

/** Hotel tiers by meal plan. */
export type MealTier = "all_inclusive" | "breakfast" | "room_only";
export const MEAL_TIERS: { id: MealTier; label: string }[] = [
  { id: "all_inclusive", label: "All-inclusive" },
  { id: "breakfast", label: "Breakfast included" },
  { id: "room_only", label: "Room only" },
];

export function mealTier(m: Meals | "unknown"): MealTier {
  return m === "all_inclusive" ? "all_inclusive" : m === "breakfast" ? "breakfast" : "room_only";
}

export interface RankResult {
  options: RankedTrip[];
  combinations: number;
  /** Cheapest total per first-leg date × origin: the trip's date grid. */
  grid: { date: string; from: string; total_cents: number | null; key: string | null }[];
  /** The cheapest option for each trip length, shortest first. */
  by_length: { nights: number; total_cents: number; per_night_cents: number; places: Place[]; key: string }[];
  missing: Record<string, string[]>;
  checked_at: RankInputs["checked_at"];
  notes: string[];
}

function hotelOk(h: StayOption, stay: StaySpec, opts: RankOptions): boolean {
  if (h.total_cents === null) return false;
  const fixed = opts.stay_hotels?.[stay.id];
  if (fixed) return h.key === fixed;
  if (opts.meals && mealTier(mealsFor(stay, h)) !== opts.meals) return false;
  if (opts.hotel) return h.key === opts.hotel;
  if (stay.shortlist?.length) return stay.shortlist.includes(h.key);
  if (stay.min_rating !== undefined && (h.rating ?? 0) < stay.min_rating) return false;
  if (stay.min_stars !== undefined && (h.stars ?? 0) < stay.min_stars) return false;
  return true;
}

export function mealsFor(stay: StaySpec, h: Pick<StayOption, "key" | "name">): Meals | "unknown" {
  return stay.hotels?.[h.key]?.meals ?? (/all[\s-]*inclusive/i.test(h.name) ? "all_inclusive" : "unknown");
}

/** Transfers for one hotel between these airports: the hotel's own cost where set, else the stay's. */
export function hotelTransfers(stay: StaySpec, key: string, nights: number, inAirport: string | null, outAirport: string | null): Transfer[] {
  const own = stay.hotels?.[key];
  const cost = (ap: string) => own?.ground?.[ap] ?? stay.ground[ap];
  const out: Transfer[] = [];
  if (inAirport && cost(inAirport) !== undefined) out.push({ way: "in", airport: inAirport, cents: cost(inAirport)!, note: stay.ground_notes?.[inAirport] });
  if (outAirport && cost(outAirport) !== undefined) out.push({ way: "out", airport: outAirport, cents: cost(outAirport)!, note: stay.ground_notes?.[outAirport] });
  if (own?.daily_local_cents) out.push({ way: "daily", airport: "", cents: own.daily_local_cents * nights, note: own.daily_local_note ?? `${nights} days` });
  return out;
}

/**
 * Hotel price plus taxes, food and transfers for these nights. Taxes are Google's
 * (its price with taxes and fees) when it gave one, else the stay's tax_pct.
 */
export function stayCosts(
  stay: StaySpec,
  h: StayOption,
  airports: { in: string | null; out: string | null } = { in: null, out: null },
): { meals: Meals | "unknown"; taxes: number; taxes_source: "google" | "estimate"; food: number; transfers: Transfer[]; ground: number; all_in: number } {
  const meals = mealsFor(stay, h);
  const total = h.total_cents ?? 0;
  const withTaxes = h.nightly_with_taxes_cents && h.nightly_cents && h.nightly_with_taxes_cents >= h.nightly_cents ? h.nightly_with_taxes_cents : null;
  const taxes = withTaxes ? (withTaxes - h.nightly_cents!) * h.nights : Math.round((total * (stay.tax_pct ?? 0)) / 100);
  const share = meals === "all_inclusive" ? 0 : meals === "breakfast" ? 0.75 : 1;
  const food = Math.round((stay.food_per_day_cents ?? 0) * h.nights * share);
  const transfers = hotelTransfers(stay, h.key, h.nights, airports.in, airports.out);
  const ground = transfers.reduce((s, t) => s + t.cents, 0);
  return { meals, taxes, taxes_source: withTaxes ? "google" : "estimate", food, transfers, ground, all_in: total + taxes + food + ground };
}

const landed = (l: RankedLeg) => l.option.arrive.slice(0, 10);

function placesFor(spec: TripSpec, legs: RankedLeg[], stays: RankedStay[]): Place[] {
  const places: Place[] = [];
  for (let i = 0; i + 1 < legs.length; i++) {
    const a = legs[i]!;
    const nights = daysBetween(landed(a), legs[i + 1]!.date);
    if (nights <= 0) continue;
    const stay = stays.find((s) => s.after_leg === a.leg_id);
    if (stay) places.push({ after_leg: a.leg_id, label: stay.label, nights, paid: true });
    else places.push({ after_leg: a.leg_id, label: spec.gap_places?.[a.leg_id] ?? a.to, nights, paid: false, note: spec.gap_notes?.[a.leg_id] });
  }
  return places;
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
      if (opts.home_by && landed(last) > opts.home_by) return;
      const breakdown = {
        fares: chosen.reduce((s, l) => s + l.fare_cents, 0),
        bags: chosen.reduce((s, l) => s + l.bag_cents, 0),
        ground: stays.reduce((s, st) => s + st.ground_cents, 0),
        stays: stays.reduce((s, st) => s + (st.hotel.total_cents ?? 0), 0),
        taxes: stays.reduce((s, st) => s + st.taxes_cents, 0),
        food: stays.reduce((s, st) => s + st.food_cents, 0),
        home: home?.cents ?? 0,
      };
      const total = Object.values(breakdown).reduce((a, b) => a + b, 0);
      const nights = Math.max(0, daysBetween(chosen[0]!.date, landed(last)));
      results.push({
        key: [...chosen.map((l) => `${l.leg_id}:${l.from}-${l.to}-${l.date}`), ...stays.map((s) => `${s.stay_id}:${s.hotel.key}`)].join("|"),
        total_cents: total,
        nights,
        per_night_cents: nights > 0 ? Math.round(total / nights) : total,
        breakdown,
        places: placesFor(spec, chosen, stays),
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
      if (i === 0 && opts.leave_from && f.date < opts.leave_from) continue;
      if (i === 0 && opts.leave_to && f.date > opts.leave_to) continue;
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
          const sorted = hotels.map((h) => ({ h, c: stayCosts(stay, h, { in: prev.to, out: f.from }) })).sort((a, b) => a.c.all_in - b.c.all_in);
          const { h: hotel, c } = sorted[0]!;
          nextStays = [
            ...stays,
            {
              stay_id: stay.id,
              after_leg: stay.after_leg,
              label: stay.label,
              check_in: arrival,
              check_out: f.date,
              nights,
              hotel,
              meals: c.meals,
              meals_note: stay.hotels?.[hotel.key]?.note,
              taxes_cents: c.taxes,
              taxes_source: c.taxes_source,
              food_cents: c.food,
              ground_cents: c.ground,
              transfers: c.transfers,
              alternatives: sorted.slice(1, 4).map(({ h: { key, name, total_cents, nightly_cents, rating, stars }, c: ac }) => ({ key, name, total_cents, nightly_cents, rating, stars, meals: ac.meals, all_in_cents: ac.all_in })),
            },
          ];
        } else if (f.from !== prev.to) continue;
      }
      walk(i + 1, [...chosen, { leg_id: leg.id, label: leg.label, from: f.from, to: f.to, date: f.date, fare_cents: option.price_cents, bag_cents: bagCents(spec, option), option, best_nonstop: f.best_nonstop }], nextStays);
    }
  }
  walk(0, [], []);

  // Cheapest total first; ties and the grid use it, then re-sort per night if asked.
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
  const lengths = new Map<number, RankedTrip>();
  for (const r of results) if (!lengths.has(r.nights)) lengths.set(r.nights, r);
  const by_length = [...lengths.values()]
    .sort((a, b) => a.nights - b.nights)
    .map((r) => ({ nights: r.nights, total_cents: r.total_cents, per_night_cents: r.per_night_cents, places: r.places, key: r.key }));
  if ((opts.sort ?? "per_night") === "per_night") results.sort((a, b) => a.per_night_cents - b.per_night_cents || a.total_cents - b.total_cents);
  for (const stay of spec.stays) {
    if (!inputs.stays.get(stay.id)?.size) notes.push(`No hotel prices yet for ${stay.label}; whole-trip totals need them.`);
    else if (stay.shortlist?.length && !opts.hotel) notes.push(`${stay.label}: priced at the cheapest of ${stay.shortlist.length} shortlisted hotels, counting taxes and food.`);
    if (stay.tax_pct === undefined) notes.push(`${stay.label}: taxes and fees are Google's where it gave a price with taxes; other hotels have no estimate (set tax_pct).`);
    else notes.push(`${stay.label}: taxes and fees are Google's where it gave a price with taxes, else estimated at ${stay.tax_pct}% of the hotel price${stay.tax_note ? ` (${stay.tax_note})` : ""}.`);
    if (stay.food_per_day_cents === undefined) notes.push(`No food budget for ${stay.label}: meals aren't counted.`);
    const unknown = (stay.shortlist ?? []).filter((k) => !stay.hotels?.[k]?.meals);
    if (unknown.length && stay.food_per_day_cents !== undefined) notes.push(`${stay.label}: meal plans not checked for ${unknown.length} shortlisted hotel${unknown.length > 1 ? "s" : ""}, counted as room only unless the name says all-inclusive.`);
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
    by_length,
    missing: Object.fromEntries(inputs.missing),
    checked_at: inputs.checked_at,
    notes,
  };
}

/** The agents' best-value hotel for one stay, with why. */
export interface HotelPick {
  stay_id: string;
  hotel_key: string;
  headline: string;
  reasoning: string;
  /** 0–10 value score, when the agent gave one. */
  score: number | null;
  /** The agents' value order for the stay's hotels, best first. */
  ranking: { key: string; score?: number; note?: string }[];
  set_at: string;
  run_id: number | null;
}

export interface Tier {
  id: MealTier | "pick";
  label: string;
  /** The best whole trip in this tier (per night or total, as sorted), or null when no hotel fits. */
  best: RankedTrip | null;
  /** Hotels priced in this tier across the trip's stays. */
  hotels: number;
  /** For the best-value tier: the picks behind it. */
  picks?: HotelPick[];
}

/**
 * The best whole trip at each meal plan, plus the agents' best-value pick, so a cheap
 * room-only hotel doesn't hide every other way to do the trip.
 */
export function rankTiers(spec: TripSpec, inputs: RankInputs, opts: RankOptions = {}, picks: HotelPick[] = []): Tier[] {
  if (spec.stays.length === 0) return [];
  const base = { ...opts, limit: 1, hotel: undefined, meals: undefined, stay_hotels: undefined };
  const count = (match: (h: StayOption, stay: StaySpec) => boolean) => {
    const keys = new Set<string>();
    for (const stay of spec.stays)
      for (const hotels of inputs.stays.get(stay.id)?.values() ?? [])
        for (const h of hotels) if (hotelOk(h, stay, base) && match(h, stay)) keys.add(`${stay.id}:${h.key}`);
    return keys.size;
  };
  const tiers: Tier[] = MEAL_TIERS.map((t) => ({
    id: t.id,
    label: t.label,
    best: rankTrip(spec, inputs, { ...base, meals: t.id }).options[0] ?? null,
    hotels: count((h, stay) => mealTier(mealsFor(stay, h)) === t.id),
  }));
  const usable = picks.filter((p) => spec.stays.some((s) => s.id === p.stay_id));
  if (usable.length) {
    const stay_hotels = Object.fromEntries(usable.map((p) => [p.stay_id, p.hotel_key]));
    tiers.unshift({
      id: "pick",
      label: "Best value",
      best: rankTrip(spec, inputs, { ...base, stay_hotels }).options[0] ?? null,
      hotels: usable.length,
      picks: usable,
    });
  }
  return tiers;
}

/** Every option a flight observation kept. */
export function storedOptions(d: FlightDetail): FlightOption[] {
  return [d.best, ...(d.others ?? []), ...(d.best_nonstop ? [d.best_nonstop] : [])];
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
        // Older checks stored fares before the layover limit existed: re-pick within it.
        const picked = d?.best ? pickWithin(storedOptions(d), legLayoverLimit(trip.spec, leg)) : null;
        if (r.last_price_cents === null || !picked?.best) {
          missing.push(r.series);
          continue;
        }
        fares.push({ series: r.series, ...s, option: picked.best, best_nonstop: picked.best_nonstop, observed_at: r.last_seen_at });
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
