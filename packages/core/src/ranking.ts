import { formatMoney, listSeries, listWatches, type SeriesRow, type SqlDriver, type Watch } from "@travel-hub/watch";
import { type Booking, bookedParts, dateOf, listBookings, needsTripPrice, paidCents } from "./bookings.ts";
import { dateSpan, daysBetween } from "./dates.ts";
import { NAMESPACE } from "./deps.ts";
import { hotelProfiles, ruledOut } from "./hotels.ts";
import { watchFreshness } from "./ratings.ts";
import { type FlightDetail, type FlightOption, parseFlightSeries, pickWithin } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { gapNote, type LegSpec, legLayoverLimit, legTimes, type Meals, type StaySpec, type Trip, type TripSpec, tripOwner } from "./trips.ts";

/** The cheapest current fare for one leg's route on one day. */
export interface LegFare {
  series: string;
  from: string;
  to: string;
  date: string;
  option: FlightOption;
  best_nonstop: FlightOption | null;
  observed_at: string;
  /** Set when this is the owners' booked flight, priced at what they paid. */
  booked_id?: number;
}

/** A hotel price in the ranking: Google's, or the owners' booked stay at what they paid. */
export type RankHotel = StayOption & { booked_id?: number; booked_meals?: Meals | null };

export interface RankInputs {
  /** By leg id. */
  fares: Map<string, LegFare[]>;
  /** By stay id, then "check_in|check_out": every hotel with a current price (see `watchFreshness`). */
  stays: Map<string, Map<string, RankHotel[]>>;
  /** Routes × dates with no current price, by leg id. */
  missing: Map<string, string[]>;
  checked_at: { flights: string | null; stays: string | null };
  /** What's booked, by leg id and stay id: those parts are fixed at what was paid. */
  booked?: { legs: Map<string, Booking>; stays: Map<string, Booking> };
  /** Hotels the owners said no to. */
  ruled_out?: Set<string>;
  /** Prices kept from an earlier check because the latest searches for them failed, by leg or stay label, with the oldest one's age. */
  older?: { label: string; what: "fare" | "hotel price"; count: number; hours: number }[];
  /** Some searches for a part that's still open failed lately, so the cheapest trip may be one they missed. */
  gaps?: boolean;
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
  booked_id?: number;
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
  /** "google": Google's price with taxes and fees; "estimate": the stay's tax_pct; "booked": included in what was paid. */
  taxes_source: "google" | "estimate" | "booked";
  /** The refundable rate's premium over Google's lowest, for stays booked refundable (in the hotel line of the breakdown). */
  refundable_cents: number;
  /** For stays booked refundable: whether the hotel's premium is known. Null otherwise. */
  refundable: "known" | "unknown" | null;
  /** Set when this is the owners' booked stay. */
  booked_id?: number;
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
  /** By stay id, then check-in: the check-out of the best option that checks in that day. */
  check_outs: Record<string, Record<string, string>>;
  missing: Record<string, string[]>;
  checked_at: RankInputs["checked_at"];
  notes: string[];
}

function hotelOk(h: RankHotel, stay: StaySpec, opts: RankOptions, ruled?: Set<string>): boolean {
  if (h.total_cents === null) return false;
  if (h.booked_id !== undefined) return true;
  // A "no" beats a pick made before it.
  if (ruled?.has(h.key) && opts.hotel !== h.key) return false;
  const fixed = opts.stay_hotels?.[stay.id];
  if (fixed) return h.key === fixed;
  if (opts.meals && mealTier(mealsFor(stay, h)) !== opts.meals) return false;
  if (opts.hotel) return h.key === opts.hotel;
  if (stay.shortlist?.length) return stay.shortlist.includes(h.key);
  if (stay.min_rating !== undefined && (h.rating ?? 0) < stay.min_rating) return false;
  if (stay.min_stars !== undefined && (h.stars ?? 0) < stay.min_stars) return false;
  return true;
}

export function mealsFor(stay: StaySpec, h: Pick<RankHotel, "key" | "name" | "booked_meals">): Meals | "unknown" {
  return h.booked_meals ?? stay.hotels?.[h.key]?.meals ?? (/all[\s-]*inclusive/i.test(h.name) ? "all_inclusive" : "unknown");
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
  h: RankHotel,
  airports: { in: string | null; out: string | null } = { in: null, out: null },
): {
  meals: Meals | "unknown";
  taxes: number;
  taxes_source: RankedStay["taxes_source"];
  refundable_cents: number;
  refundable: RankedStay["refundable"];
  food: number;
  transfers: Transfer[];
  ground: number;
  all_in: number;
} {
  const meals = mealsFor(stay, h);
  const total = h.total_cents ?? 0;
  const booked = h.booked_id !== undefined;
  const withTaxes = h.nightly_with_taxes_cents && h.nightly_cents && h.nightly_with_taxes_cents >= h.nightly_cents ? h.nightly_with_taxes_cents : null;
  const taxes = booked ? 0 : withTaxes ? (withTaxes - h.nightly_cents!) * h.nights : Math.round((total * (stay.tax_pct ?? 0)) / 100);
  const pct = stay.hotels?.[h.key]?.refundable_pct;
  const refundable: RankedStay["refundable"] = !stay.refundable || booked ? null : pct === undefined ? "unknown" : "known";
  const refundable_cents = refundable === "known" ? Math.round((total * pct!) / 100) : 0;
  const share = meals === "all_inclusive" ? 0 : meals === "breakfast" ? 0.75 : 1;
  const food = Math.round((stay.food_per_day_cents ?? 0) * h.nights * share);
  const transfers = hotelTransfers(stay, h.key, h.nights, airports.in, airports.out);
  const ground = transfers.reduce((s, t) => s + t.cents, 0);
  return { meals, taxes, taxes_source: booked ? "booked" : withTaxes ? "google" : "estimate", refundable_cents, refundable, food, transfers, ground, all_in: total + refundable_cents + taxes + food + ground };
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
    else places.push({ after_leg: a.leg_id, label: spec.gap_places?.[a.leg_id] ?? a.to, nights, paid: false, note: gapNote(spec, a.leg_id) });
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
        stays: stays.reduce((s, st) => s + (st.hotel.total_cents ?? 0) + st.refundable_cents, 0),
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
          // A booked flight is where it is; only open legs must fit the stay's airports.
          if (prev.booked_id === undefined && f.booked_id === undefined) {
            if (hasGround && (!(prev.to in ground) || !(f.from in ground))) continue;
            if (!hasGround && f.from !== prev.to) continue;
          }
          const bookedStay = inputs.booked?.stays.get(stay.id);
          let checkIn = arrival;
          let checkOut = f.date;
          if (bookedStay) {
            // Open legs must meet the booked dates; booked ones are taken as they are (trip_plan flags a mismatch).
            checkIn = dateOf(bookedStay.starts);
            checkOut = dateOf(bookedStay.ends!);
            if (prev.booked_id === undefined && arrival !== checkIn) continue;
            if (f.booked_id === undefined && f.date !== checkOut) continue;
          } else {
            const n = daysBetween(arrival, f.date);
            const minN = opts.min_nights ?? stay.min_nights ?? 1;
            const maxN = opts.max_nights ?? stay.max_nights ?? 30;
            if (n < minN || n > maxN) continue;
          }
          const nights = daysBetween(checkIn, checkOut);
          const hotels = (inputs.stays.get(stay.id)?.get(`${checkIn}|${checkOut}`) ?? []).filter((h) => hotelOk(h, stay, opts, inputs.ruled_out));
          if (hotels.length === 0) continue;
          const sorted = hotels.map((h) => ({ h, c: stayCosts(stay, h, { in: prev.to, out: f.from }) })).sort((a, b) => a.c.all_in - b.c.all_in);
          const { h: hotel, c } = sorted[0]!;
          nextStays = [
            ...stays,
            {
              stay_id: stay.id,
              after_leg: stay.after_leg,
              label: stay.label,
              check_in: checkIn,
              check_out: checkOut,
              nights,
              hotel,
              meals: c.meals,
              meals_note: hotel.booked_id !== undefined ? undefined : stay.hotels?.[hotel.key]?.note,
              taxes_cents: c.taxes,
              taxes_source: c.taxes_source,
              refundable_cents: c.refundable_cents,
              refundable: c.refundable,
              booked_id: hotel.booked_id,
              food_cents: c.food,
              ground_cents: c.ground,
              transfers: c.transfers,
              alternatives: sorted.slice(1, 4).map(({ h: { key, name, total_cents, nightly_cents, rating, stars }, c: ac }) => ({ key, name, total_cents, nightly_cents, rating, stars, meals: ac.meals, all_in_cents: ac.all_in })),
            },
          ];
        } else if (f.from !== prev.to) continue;
      }
      walk(
        i + 1,
        [...chosen, { leg_id: leg.id, label: leg.label, from: f.from, to: f.to, date: f.date, fare_cents: option.price_cents, bag_cents: bagCents(spec, option), option, best_nonstop: f.best_nonstop, booked_id: f.booked_id }],
        nextStays,
      );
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
  const check_outs: RankResult["check_outs"] = {};
  for (const r of results)
    for (const s of r.stays) {
      check_outs[s.stay_id] ??= {};
      check_outs[s.stay_id]![s.check_in] ??= s.check_out;
    }
  for (const leg of legs) {
    const b = inputs.booked?.legs.get(leg.id);
    if (b) notes.push(`${leg.label}: booked (${b.title}), priced at what you paid${unpaidNote(spec, b)}.`);
    else {
      const limits = [
        ...Object.entries(leg.depart_after ?? {}).map(([ap, t]) => `leaving ${ap} at ${t} or later`),
        ...Object.entries(leg.arrive_by ?? {}).map(([ap, t]) => `landing at ${ap} by ${t}`),
      ];
      if (limits.length) notes.push(`${leg.label}: only flights ${limits.join(" and ")}.`);
    }
  }
  for (const stay of spec.stays) {
    const b = inputs.booked?.stays.get(stay.id);
    if (b) {
      notes.push(`${stay.label}: booked at ${b.title}, ${dateSpan(dateOf(b.starts), dateOf(b.ends!))}, priced at what you paid, taxes included${unpaidNote(spec, b)}.`);
      continue;
    }
    if (stay.refundable) {
      const unknownPct = (stay.shortlist ?? []).filter((k) => stay.hotels?.[k]?.refundable_pct === undefined);
      notes.push(`${stay.label}: booked refundable, so hotels include their refundable rate's premium where known${unknownPct.length ? `; not known for ${unknownPct.length} shortlisted hotel${unknownPct.length > 1 ? "s" : ""}, priced at Google's lowest` : ""}.`);
    }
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
      const why = gapNote(spec, a.id);
      notes.push(why ? `No lodging between the “${a.label}” and “${b.label}” flights: ${why}.` : `Nights between the “${a.label}” and “${b.label}” flights aren't priced.`);
    }
  }
  for (const o of inputs.older ?? []) notes.push(`${o.label}: ${o.count} ${o.what}${o.count === 1 ? "" : "s"} kept from an earlier check (up to ${o.hours} hour${o.hours === 1 ? "" : "s"} before the latest one), because the search failed since.`);
  if (Object.keys(spec.bag_fees ?? {}).length === 0) notes.push("No bag fees set: totals assume every fare includes your bags.");
  return {
    options: results.slice(0, opts.limit ?? 10),
    combinations,
    grid,
    by_length,
    check_outs,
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
  /** Who said no to this hotel. If anyone did, it isn't priced and the team has to choose again. Empty once the stay is booked. */
  turned_down_by: string[];
}

export interface Tier {
  id: MealTier | "pick" | "booked";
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
  // Every stay booked: the only tier is what's booked.
  if (spec.stays.every((s) => inputs.booked?.stays.has(s.id))) return [{ id: "booked", label: "Booked stay + open parts", best: rankTrip(spec, inputs, base).options[0] ?? null, hotels: spec.stays.length }];
  const count = (match: (h: StayOption, stay: StaySpec) => boolean) => {
    const keys = new Set<string>();
    for (const stay of spec.stays)
      for (const hotels of inputs.stays.get(stay.id)?.values() ?? [])
        for (const h of hotels) if (hotelOk(h, stay, base, inputs.ruled_out) && match(h, stay)) keys.add(`${stay.id}:${h.key}`);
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

function noteOlder(inputs: RankInputs, label: string, what: "fare" | "hotel price", seen: string[], checked: string): void {
  if (!seen.length) return;
  const oldest = [...seen].sort()[0]!;
  inputs.older = [...(inputs.older ?? []), { label, what, count: seen.length, hours: Math.max(1, Math.round((Date.parse(checked) - Date.parse(oldest)) / 3600_000)) }];
}

/** Gather the latest prices for a trip's watches into ranking inputs. */
export async function loadRankInputs(db: SqlDriver, trip: Trip): Promise<RankInputs> {
  const watches = await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) });
  const byOwner = new Map<string, Watch>(watches.map((w) => [w.owner_ref!, w]));
  const booked = bookedParts(await listBookings(db, trip.id));
  const profiles = await hotelProfiles(db);
  const inputs: RankInputs = {
    fares: new Map(),
    stays: new Map(),
    missing: new Map(),
    checked_at: { flights: null, stays: null },
    booked,
    ruled_out: new Set([...profiles.values()].filter(ruledOut).map((p) => p.key)),
  };
  const latest = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));

  for (const leg of trip.spec.legs) {
    const w = byOwner.get(`${tripOwner(trip.id)}leg:${leg.id}`);
    const b = booked.legs.get(leg.id);
    if (b) {
      inputs.fares.set(leg.id, [bookedFare(b, trip.spec)]);
      if (w) inputs.checked_at.flights = latest(inputs.checked_at.flights, w.last_checked_at);
      continue;
    }
    const fares: LegFare[] = [];
    const missing: string[] = [];
    if (w) {
      inputs.checked_at.flights = latest(inputs.checked_at.flights, w.last_checked_at);
      const rows = await listSeries(db, w.id);
      const fresh = await watchFreshness(db, w);
      if (fresh.gaps) inputs.gaps = true;
      const seen = new Set<string>();
      const kept: string[] = [];
      for (const r of rows) {
        const s = parseFlightSeries(r.series);
        const d = r.last_detail as FlightDetail | null;
        if (!s || !leg.from.includes(s.from) || !leg.to.includes(s.to) || s.date < leg.dates.from || s.date > leg.dates.to || fresh.past(s.date)) continue;
        seen.add(r.series);
        // Older checks stored fares before the layover limit existed: re-pick within it.
        const picked = d?.best ? pickWithin(storedOptions(d), legLayoverLimit(trip.spec, leg), legTimes(leg)) : null;
        // A fare whose search keeps failing is no longer a price to count on.
        if (r.last_price_cents === null || !picked?.best || !fresh.current(r)) {
          missing.push(r.series);
          continue;
        }
        fares.push({ series: r.series, ...s, option: picked.best, best_nonstop: picked.best_nonstop, observed_at: r.last_seen_at });
        if (fresh.older(r)) kept.push(r.last_seen_at);
      }
      const params = w.params as { from: string[]; to: string[]; dates: string[] };
      for (const date of (params.dates ?? []).filter((d) => !fresh.past(d)))
        for (const from of params.from ?? [])
          for (const to of params.to ?? []) {
            const key = `${from}-${to}-${date}`;
            if (!seen.has(key) && from !== to) missing.push(key);
          }
      if (w.last_checked_at) noteOlder(inputs, leg.label, "fare", kept, w.last_checked_at);
    }
    inputs.fares.set(leg.id, fares);
    if (missing.length) inputs.missing.set(leg.id, missing);
  }

  for (const stay of trip.spec.stays) {
    const w = byOwner.get(`${tripOwner(trip.id)}stay:${stay.id}`);
    const b = booked.stays.get(stay.id);
    if (b) {
      const h = bookedHotel(b, trip.spec);
      inputs.stays.set(stay.id, new Map([[`${h.check_in}|${h.check_out}`, [h]]]));
      if (w) inputs.checked_at.stays = latest(inputs.checked_at.stays, w.last_checked_at);
      continue;
    }
    const pairs = new Map<string, RankHotel[]>();
    if (w?.last_checked_at) {
      inputs.checked_at.stays = latest(inputs.checked_at.stays, w.last_checked_at);
      const rows: SeriesRow[] = await listSeries(db, w.id);
      const fresh = await watchFreshness(db, w);
      if (fresh.gaps) inputs.gaps = true;
      const kept: string[] = [];
      for (const r of rows) {
        // Not hotels a working search no longer lists: they may be sold out.
        if (!fresh.current(r)) continue;
        const s = parseStaySeries(r.series);
        const o = r.last_detail as StayOption | null;
        if (!s || !o || r.last_price_cents === null) continue;
        const k = `${s.check_in}|${s.check_out}`;
        if (!pairs.has(k)) pairs.set(k, []);
        pairs.get(k)!.push({ ...o, total_cents: r.last_price_cents });
        if (fresh.older(r)) kept.push(r.last_seen_at);
      }
      noteOlder(inputs, stay.label, "hotel price", kept, w.last_checked_at);
    }
    inputs.stays.set(stay.id, pairs);
  }
  return inputs;
}

/** Why a booked part counts as nothing in the total, if it does. */
function unpaidNote(spec: TripSpec, b: Booking): string {
  if (needsTripPrice(spec, b)) return ` (paid ${formatMoney(b.price_cents!, b.currency)}; what that came to in ${spec.currency} isn't recorded, so it's counted as 0)`;
  return b.price_cents === null ? " (no price recorded: counted as 0)" : "";
}

/** A booked flight as a fare: what was paid in the trip's currency, at its booked times. */
export function bookedFare(b: Booking, spec: Pick<TripSpec, "currency">): LegFare {
  // "AS 1234, AS 567" is two flights: a code (which may end in a digit, like "U2") and its number may have a space between them.
  const flights = (b.flight_numbers ?? "").match(/(?:\b(?:[A-Z][A-Z0-9]|\d[A-Z])\s?)?\d{1,4}\b/gi)?.length ?? 0;
  return {
    series: `booked:${b.id}`,
    from: b.from!,
    to: b.to!,
    date: dateOf(b.starts),
    option: {
      price_cents: paidCents(spec, b) ?? 0,
      currency: spec.currency,
      stops: Math.max(0, flights - 1),
      duration_minutes: 0,
      airlines: b.airline ? [b.airline] : [],
      segments: [],
      depart: b.starts,
      arrive: b.ends ?? b.starts,
      booking_url: b.link,
    },
    best_nonstop: null,
    observed_at: b.updated_at,
    booked_id: b.id,
  };
}

/** A booked stay as a hotel price: what was paid in the trip's currency, taxes included. */
export function bookedHotel(b: Booking, spec: Pick<TripSpec, "currency">): RankHotel {
  const check_in = dateOf(b.starts);
  const check_out = dateOf(b.ends!);
  const nights = Math.max(1, daysBetween(check_in, check_out));
  const total = paidCents(spec, b) ?? 0;
  return {
    key: b.hotel_key ?? `booking:${b.id}`,
    name: b.title,
    nightly_cents: Math.round(total / nights),
    total_cents: total,
    nights,
    currency: spec.currency,
    stars: null,
    rating: null,
    reviews: null,
    amenities: [],
    deal_pct: null,
    latitude: null,
    longitude: null,
    check_in,
    check_out,
    booked_id: b.id,
    booked_meals: b.meals,
  };
}
