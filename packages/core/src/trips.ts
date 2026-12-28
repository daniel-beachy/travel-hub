import { first, InvalidInput, listWatches, NotFound, retireWatches, type SqlDriver, setWanted, upsertWatch, type Watch } from "@travel-hub/watch";
import { type Booking, bookedParts, listBookings } from "./bookings.ts";
import { addDays, DATES_PASSED, dateRange, dayAt, daysBetween, isDate } from "./dates.ts";
import { NAMESPACE } from "./deps.ts";
import { keepPageWatches } from "./pages.ts";
import { DEFAULT_MAX_LAYOVER_HOURS, FLIGHT_TERMS, type FlightWatchParams, type LegTimes, type MaxStops } from "./providers/flights.ts";
import { STAY_TERMS, type StayWatchParams } from "./providers/stays.ts";
import { rebaseTrip } from "./tripAlerts.ts";

export interface LegSpec extends LegTimes {
  id: string;
  label: string;
  from: string[];
  to: string[];
  /** Inclusive departure-date window. */
  dates: { from: string; to: string };
  max_stops?: MaxStops;
  /** Longest layover allowed on this leg, in hours; overrides the trip's. null: no limit. */
  max_layover_hours?: number | null;
}

/** What a hotel's rate includes. Set during planning research; Google's data doesn't say. */
export type Meals = "all_inclusive" | "breakfast" | "none";
export const MEALS: Meals[] = ["all_inclusive", "breakfast", "none"];

export interface HotelInfo {
  meals?: Meals;
  note?: string;
  /** This hotel's own transfer cost per airport, each way, for the party; replaces the stay's `ground` for that airport (e.g. a resort far from town). */
  ground?: Record<string, number>;
  /** A daily cost this hotel adds for the party, e.g. taxis to an off-site dive shop. */
  daily_local_cents?: number;
  daily_local_note?: string;
  /** How much more this hotel's free-cancellation rate costs than Google's lowest, in percent, from a quote (e.g. 19). */
  refundable_pct?: number;
  /** Where the refundable quote came from and its deadline, e.g. "Expedia $1,200 vs $1,000, free cancel to Mar 1". */
  refundable_note?: string;
}

/** "all": push every alert. "important": push only targets, whole-trip changes and failing checks; new lows and deals are kept for Claude and the dashboard. "urgent": only an agent's own push, an urgent finding and a check that has failed for a day (`urgent.ts`). */
export type PushMode = "all" | "important" | "urgent";
export const PUSH_MODES: PushMode[] = ["all", "important", "urgent"];

/** Default "deal" alert: any hotel or fare this far under its usual price (Google's, or its own history). */
export const DEFAULT_DEAL_PCT = 30;

export interface TripAlerts {
  min_drop_cents?: number;
  min_drop_pct?: number;
  /** Which alerts reach the phone (default "all"). */
  push?: PushMode;
  /**
   * Alert when any hotel that meets the stay's filters (shortlisted or not) or any fare is at least this % under
   * its usual price: Google's "less than usual" for hotels, Google's typical range for fares, else its own median.
   * Default 30; null turns deal alerts off.
   */
  deal_pct?: number | null;
}

export interface StaySpec {
  id: string;
  label: string;
  /** What to search Google Hotels for, e.g. "Lisbon". */
  query: string;
  /** The stay runs from this leg's arrival to the next leg's departure. */
  after_leg: string;
  before_leg: string;
  min_nights?: number;
  max_nights?: number;
  min_rating?: number;
  min_stars?: number;
  /** Hotel keys (from search_stays) to rank and alert on. Empty: the cheapest hotel that meets the filters. */
  shortlist?: string[];
  /** Cost for the whole party between an airport and the stay, each way, e.g. { LIS: 4000, OPO: 9000 }. */
  ground: Record<string, number>;
  ground_note?: string;
  /** Per airport: how you get between it and the stay, e.g. { LIS: "metro + walk, 40 minutes" }. */
  ground_notes?: Record<string, string>;
  /** Taxes and fees as a percent of the hotel price (Google's prices usually leave them out), e.g. 19. */
  tax_pct?: number;
  tax_note?: string;
  /** Food for the whole party per day at hotels whose rate doesn't include meals. Breakfast-only hotels count 75% of it. */
  food_per_day_cents?: number;
  food_note?: string;
  /** By hotel key: what the rate includes, from research. */
  hotels?: Record<string, HotelInfo>;
  /** The owners book refundable here: price each hotel with its refundable premium (refundable_pct) where known. */
  refundable?: boolean;
}

export interface TripSpec {
  travelers: number;
  currency: string;
  legs: LegSpec[];
  stays: StaySpec[];
  /** Extra cost per final arrival airport (e.g. a longer drive), with a note. */
  home_ground?: Record<string, { cents: number; note?: string }>;
  /** Per airline code: cents per traveler per flight for what the fare leaves out (e.g. a carry-on). */
  bag_fees?: Record<string, number>;
  bag_note?: string;
  /** Longest layover allowed on any leg, in hours (default 8). null: no limit. */
  max_layover_hours?: number | null;
  /** Per leg id: why nothing is priced between that leg and the next (e.g. "staying with family"). */
  gap_notes?: Record<string, string>;
  /** Per leg id: the place name for the nights after that leg when there's no stay (e.g. "Porto"). */
  gap_places?: Record<string, string>;
  alerts?: TripAlerts;
  /** The trip's notebook folder (brief, journal, research) under the trips root. Default: a folder named like the slug, or one whose travel-hub-trip.json has this slug. */
  folder?: string;
  /** Check intervals in minutes. */
  intervals?: { flights?: number; stays?: number };
}

/** Why nothing is priced after a leg, ready to show: without a trailing source tag like "(Sam, 2030-01-05)". */
export function gapNote(spec: TripSpec, legId: string): string | undefined {
  const note = spec.gap_notes?.[legId]?.replace(/\s*\((?:[^(),]{1,40},\s*)?\d{4}-\d{2}-\d{2}\)/g, "").trim();
  return note || undefined;
}

export type TripStatus = "planning" | "booked" | "done" | "archived";

export interface Trip {
  id: number;
  slug: string;
  name: string;
  status: TripStatus;
  spec: TripSpec;
  notes: string | null;
  created_at: string;
  updated_at: string;
  best_total_cents: number | null;
  best_key: string | null;
  best_at: string | null;
  alerted_total_cents: number | null;
}

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const AIRPORT = /^[A-Z]{3}$/;
const STATUSES: TripStatus[] = ["planning", "booked", "done", "archived"];
const STOPS: MaxStops[] = ["ANY", "0", "1", "2+"];

function fail(msg: string): never {
  throw new InvalidInput(msg);
}

function cents(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) fail(`${what} must be a whole number of cents, 0 or more`);
  return v;
}

function layoverHours(v: unknown, what: string): number | null {
  if (v === null) return null;
  if (typeof v !== "number" || !(v >= 1 && v <= 48)) fail(`${what} must be hours from 1 to 48, or null for no limit`);
  return v;
}

/** The layover limit for one leg: the leg's, else the trip's, else 8 hours. */
export function legLayoverLimit(spec: TripSpec, leg: LegSpec): number | null {
  if (leg.max_layover_hours !== undefined) return leg.max_layover_hours;
  if (spec.max_layover_hours !== undefined) return spec.max_layover_hours;
  return DEFAULT_MAX_LAYOVER_HOURS;
}

function clockTimes(v: unknown, airports: string[], what: string): Record<string, string> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object") fail(`${what} must be an object of airport: "HH:MM"`);
  const entries = Object.entries(v as Record<string, unknown>).map(([ap, t]): [string, string] => {
    if (!airports.includes(ap.toUpperCase())) fail(`${what}.${ap} isn't one of this leg's airports (${airports.join(", ")})`);
    if (typeof t !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) fail(`${what}.${ap} must be a 24-hour local time like "12:00"`);
    return [ap.toUpperCase(), t];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** A leg's usable times of day, or undefined when it has none. */
export function legTimes(leg: LegSpec): LegTimes | undefined {
  return leg.depart_after || leg.arrive_by ? { depart_after: leg.depart_after, arrive_by: leg.arrive_by } : undefined;
}

/** Check a spec and fill defaults. Throws InvalidInput with a message Claude can act on. */
export function validateSpec(input: unknown): TripSpec {
  const s = input as TripSpec;
  if (!s || typeof s !== "object") fail("spec must be an object");
  const travelers = s.travelers ?? 2;
  if (!Number.isInteger(travelers) || travelers < 1 || travelers > 9) fail("travelers must be 1–9");
  if (!Array.isArray(s.legs) || s.legs.length === 0) fail("spec.legs needs at least one leg");
  const legIds = new Set<string>();
  const legs = s.legs.map((l, i) => {
    if (!ID.test(l?.id ?? "")) fail(`legs[${i}].id must be a short lowercase id like "out"`);
    if (legIds.has(l.id)) fail(`Duplicate leg id ${l.id}`);
    legIds.add(l.id);
    const from = (l.from ?? []).map((a) => String(a).toUpperCase());
    const to = (l.to ?? []).map((a) => String(a).toUpperCase());
    if (!from.length || !to.length || ![...from, ...to].every((a) => AIRPORT.test(a))) fail(`legs[${i}] from/to must be lists of 3-letter airport codes`);
    if (!isDate(l.dates?.from) || !isDate(l.dates?.to) || l.dates.to < l.dates.from) fail(`legs[${i}].dates needs from and to (days that exist, YYYY-MM-DD), to on or after from`);
    if (daysBetween(l.dates.from, l.dates.to) > 13) fail(`legs[${i}].dates spans more than two weeks; use flight_dates to explore wide windows`);
    if (l.max_stops !== undefined && !STOPS.includes(l.max_stops)) fail(`legs[${i}].max_stops must be one of ${STOPS.join(", ")}`);
    if (i > 0 && l.dates.to < s.legs[i - 1]!.dates.from) fail(`legs[${i}] ends before the previous leg starts`);
    if (l.max_layover_hours !== undefined) layoverHours(l.max_layover_hours, `legs[${i}].max_layover_hours`);
    return { id: l.id, label: l.label?.trim() || l.id, from, to, dates: { from: l.dates.from, to: l.dates.to }, max_stops: l.max_stops ?? "ANY",
      max_layover_hours: l.max_layover_hours,
      depart_after: clockTimes(l.depart_after, from, `legs[${i}].depart_after`),
      arrive_by: clockTimes(l.arrive_by, to, `legs[${i}].arrive_by`),
    };
  });
  const order = legs.map((l) => l.id);
  const stayIds = new Set<string>();
  const stays = (s.stays ?? []).map((st, i) => {
    if (!ID.test(st?.id ?? "")) fail(`stays[${i}].id must be a short lowercase id`);
    if (stayIds.has(st.id)) fail(`Duplicate stay id ${st.id}`);
    stayIds.add(st.id);
    const a = order.indexOf(st.after_leg);
    const b = order.indexOf(st.before_leg);
    if (a < 0 || b !== a + 1) fail(`stays[${i}] must sit between two consecutive legs (after_leg, before_leg)`);
    if (!st.query?.trim()) fail(`stays[${i}].query is required (e.g. a town name)`);
    const ground: Record<string, number> = {};
    for (const [ap, v] of Object.entries(st.ground ?? {})) {
      if (!AIRPORT.test(ap)) fail(`stays[${i}].ground keys must be airport codes`);
      ground[ap] = cents(v, `stays[${i}].ground.${ap}`);
    }
    const minN = st.min_nights ?? 1;
    const maxN = st.max_nights ?? 30;
    if (!(minN >= 1 && maxN >= minN)) fail(`stays[${i}] min_nights/max_nights are inconsistent`);
    const strings = (v: unknown, what: string): Record<string, string> | undefined => {
      if (v === undefined) return undefined;
      if (!v || typeof v !== "object") fail(`stays[${i}].${what} must be an object of strings`);
      return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string")) as Record<string, string>;
    };
    if (st.tax_pct !== undefined && !(typeof st.tax_pct === "number" && st.tax_pct >= 0 && st.tax_pct <= 60)) fail(`stays[${i}].tax_pct must be a percent from 0 to 60`);
    const hotels: Record<string, HotelInfo> = {};
    for (const [key, h] of Object.entries(st.hotels ?? {})) {
      if (h?.meals !== undefined && !MEALS.includes(h.meals)) fail(`stays[${i}].hotels.${key}.meals must be one of ${MEALS.join(", ")}`);
      const info: HotelInfo = { meals: h?.meals, note: typeof h?.note === "string" ? h.note : undefined };
      if (h?.ground !== undefined) {
        info.ground = {};
        for (const [ap, v] of Object.entries(h.ground ?? {})) {
          if (!AIRPORT.test(ap)) fail(`stays[${i}].hotels.${key}.ground keys must be airport codes`);
          info.ground[ap] = cents(v, `stays[${i}].hotels.${key}.ground.${ap}`);
        }
      }
      if (h?.daily_local_cents !== undefined) info.daily_local_cents = cents(h.daily_local_cents, `stays[${i}].hotels.${key}.daily_local_cents`);
      if (typeof h?.daily_local_note === "string") info.daily_local_note = h.daily_local_note;
      if (h?.refundable_pct !== undefined) {
        if (typeof h.refundable_pct !== "number" || h.refundable_pct < 0 || h.refundable_pct > 100) fail(`stays[${i}].hotels.${key}.refundable_pct must be a percent from 0 to 100`);
        info.refundable_pct = h.refundable_pct;
      }
      if (typeof h?.refundable_note === "string") info.refundable_note = h.refundable_note;
      hotels[key] = info;
    }
    return {
      id: st.id,
      label: st.label?.trim() || st.query,
      query: st.query.trim(),
      after_leg: st.after_leg,
      before_leg: st.before_leg,
      min_nights: minN,
      max_nights: maxN,
      min_rating: st.min_rating,
      min_stars: st.min_stars,
      shortlist: st.shortlist ?? [],
      ground,
      ground_note: st.ground_note,
      ground_notes: strings(st.ground_notes, "ground_notes"),
      tax_pct: st.tax_pct,
      tax_note: st.tax_note,
      food_per_day_cents: st.food_per_day_cents === undefined ? undefined : cents(st.food_per_day_cents, `stays[${i}].food_per_day_cents`),
      food_note: typeof st.food_note === "string" ? st.food_note : undefined,
      hotels,
      refundable: st.refundable === true ? true : undefined,
    };
  });
  const bag_fees: Record<string, number> = {};
  for (const [al, v] of Object.entries(s.bag_fees ?? {})) {
    if (!/^[A-Z0-9]{2}$/.test(al)) fail("bag_fees keys must be 2-character airline codes");
    bag_fees[al] = cents(v, `bag_fees.${al}`);
  }
  const home_ground: Record<string, { cents: number; note?: string }> = {};
  for (const [ap, v] of Object.entries(s.home_ground ?? {})) {
    if (!AIRPORT.test(ap)) fail("home_ground keys must be airport codes");
    home_ground[ap] = { cents: cents(v?.cents, `home_ground.${ap}.cents`), note: v?.note };
  }
  return {
    travelers,
    currency: s.currency ?? "USD",
    legs,
    stays,
    home_ground,
    bag_fees,
    bag_note: s.bag_note,
    max_layover_hours: s.max_layover_hours === undefined ? undefined : layoverHours(s.max_layover_hours, "max_layover_hours"),
    gap_notes: s.gap_notes && typeof s.gap_notes === "object" ? Object.fromEntries(Object.entries(s.gap_notes).filter(([, v]) => typeof v === "string")) : undefined,
    gap_places: s.gap_places && typeof s.gap_places === "object" ? Object.fromEntries(Object.entries(s.gap_places).filter(([, v]) => typeof v === "string")) : undefined,
    alerts: validateAlerts(s.alerts),
    folder: typeof s.folder === "string" && /^[\w.-]+$/.test(s.folder) ? s.folder : undefined,
    intervals: { flights: s.intervals?.flights ?? 360, stays: s.intervals?.stays ?? 720 },
  };
}

function validateAlerts(a: unknown): TripAlerts | undefined {
  if (a === undefined || a === null) return undefined;
  if (typeof a !== "object") fail("alerts must be an object");
  const x = a as TripAlerts;
  const out: TripAlerts = {};
  if (x.min_drop_cents !== undefined) out.min_drop_cents = cents(x.min_drop_cents, "alerts.min_drop_cents");
  if (x.min_drop_pct !== undefined) {
    if (typeof x.min_drop_pct !== "number" || x.min_drop_pct < 0 || x.min_drop_pct > 90) fail("alerts.min_drop_pct must be a percent from 0 to 90");
    out.min_drop_pct = x.min_drop_pct;
  }
  if (x.push !== undefined) {
    if (!PUSH_MODES.includes(x.push)) fail(`alerts.push must be one of ${PUSH_MODES.join(", ")}`);
    out.push = x.push;
  }
  if (x.deal_pct !== undefined) {
    if (x.deal_pct !== null && (typeof x.deal_pct !== "number" || x.deal_pct < 5 || x.deal_pct > 90)) fail("alerts.deal_pct must be a percent from 5 to 90, or null to turn deal alerts off");
    out.deal_pct = x.deal_pct;
  }
  return out;
}

/** The trip's deal-alert threshold in percent, or null when off. */
export const dealPct = (spec: TripSpec): number | null => (spec.alerts?.deal_pct === undefined ? DEFAULT_DEAL_PCT : spec.alerts.deal_pct);

interface TripRow extends Omit<Trip, "spec"> {
  spec: string;
}
const toTrip = (r: TripRow): Trip => ({ ...r, spec: JSON.parse(r.spec) });

export async function listTrips(db: SqlDriver, opts: { includeArchived?: boolean } = {}): Promise<Trip[]> {
  const rows = await db.all<TripRow>(`SELECT * FROM trips ${opts.includeArchived ? "" : "WHERE status != 'archived'"} ORDER BY created_at DESC`);
  return rows.map(toTrip);
}

export async function getTrip(db: SqlDriver, idOrSlug: number | string): Promise<Trip> {
  const r =
    typeof idOrSlug === "number" || /^\d+$/.test(String(idOrSlug))
      ? await first<TripRow>(db, "SELECT * FROM trips WHERE id = ?", [Number(idOrSlug)])
      : await first<TripRow>(db, "SELECT * FROM trips WHERE slug = ?", [String(idOrSlug)]);
  if (!r) throw new NotFound(`No trip ${idOrSlug}`);
  return toTrip(r);
}

export const tripOwner = (tripId: number) => `trip:${tripId}/`;

/** The stay's possible (check-in, check-out) pairs: arrival dates of the leg before (and the day after, for red-eyes) × departure dates of the leg after. */
export function stayPairs(spec: TripSpec, stay: StaySpec): { check_in: string; check_out: string }[] {
  const before = spec.legs.find((l) => l.id === stay.after_leg)!;
  const after = spec.legs.find((l) => l.id === stay.before_leg)!;
  const ins = dateRange(before.dates.from, addDays(before.dates.to, 1));
  const outs = dateRange(after.dates.from, after.dates.to);
  const pairs: { check_in: string; check_out: string }[] = [];
  for (const i of ins)
    for (const o of outs) {
      const n = daysBetween(i, o);
      if (n >= (stay.min_nights ?? 1) && n <= (stay.max_nights ?? 30)) pairs.push({ check_in: i, check_out: o });
    }
  return pairs;
}

/**
 * Does the trip want this stay's prices? While it's being planned; once it's booked, only while the
 * stay's booking can still be cancelled for free, so a hotel that beats it can still be switched to.
 */
function stayWanted(trip: Trip, stay: StaySpec, booked: Map<string, Booking>, day: string): Wanted {
  const until = booked.get(stay.id)?.refundable_until;
  if (trip.status === "booked" ? !until || until < day : trip.status !== "planning") return { active: false, off_reason: null };
  const pairs = stayPairs(trip.spec, stay);
  return daysLeft(!pairs.length || pairs.some((p) => p.check_in >= day));
}

/** A leg's fares are wanted while the trip is being planned and there's a day left to fly. */
const legWanted = (trip: Trip, leg: LegSpec, day: string): Wanted => (trip.status === "planning" ? daysLeft(leg.dates.to >= day) : { active: false, off_reason: null });

interface Wanted {
  active: boolean;
  off_reason: string | null;
}
const daysLeft = (any: boolean): Wanted => (any ? { active: true, off_reason: null } : { active: false, off_reason: DATES_PASSED });

/** Switch a trip's price watches on or off as its dates, its bookings and their cancellation dates say. */
export async function settleWatches(db: SqlDriver, trip: Trip, now: Date, timeZone?: string): Promise<void> {
  if (trip.status !== "booked" && trip.status !== "planning") return;
  const booked = trip.status === "booked" ? bookedParts(await listBookings(db, trip.id)).stays : new Map<string, Booking>();
  const day = dayAt(now, timeZone);
  const want = new Map<string, Wanted>([
    ...trip.spec.legs.map((l) => [`${tripOwner(trip.id)}leg:${l.id}`, legWanted(trip, l, day)] as const),
    ...trip.spec.stays.map((s) => [`${tripOwner(trip.id)}stay:${s.id}`, stayWanted(trip, s, booked, day)] as const),
  ]);
  for (const w of await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) })) {
    const to = want.get(w.owner_ref!);
    if (to && (w.wanted !== to.active || w.off_reason !== to.off_reason)) await setWanted(db, w.id, to.active, now, to.off_reason);
  }
}

/** Create or update a trip's watches from its spec; watches for removed legs or stays are switched off. */
export async function syncTripWatches(db: SqlDriver, trip: Trip, now: Date, timeZone?: string): Promise<Watch[]> {
  const spec = trip.spec;
  const booked = trip.status === "booked" ? bookedParts(await listBookings(db, trip.id)).stays : new Map<string, Booking>();
  const drop = { min_drop_cents: spec.alerts?.min_drop_cents ?? null, min_drop_pct: spec.alerts?.min_drop_pct ?? null };
  const watches: Watch[] = [];
  for (const leg of spec.legs) {
    const params: FlightWatchParams = {
      from: leg.from,
      to: leg.to,
      dates: dateRange(leg.dates.from, leg.dates.to),
      passengers: spec.travelers,
      max_stops: leg.max_stops,
      max_layover_hours: legLayoverLimit(spec, leg),
      times: legTimes(leg),
      currency: spec.currency,
    };
    watches.push(
      await upsertWatch(
        db,
        {
          namespace: NAMESPACE,
          kind: "flight",
          label: `${trip.name}: ${leg.label}`,
          params: params as unknown as Record<string, unknown>,
          owner_ref: `${tripOwner(trip.id)}leg:${leg.id}`,
          interval_minutes: spec.intervals?.flights ?? 360,
          terms: FLIGHT_TERMS,
          ...legWanted(trip, leg, dayAt(now, timeZone)),
          ...drop,
        },
        now,
      ),
    );
  }
  for (const stay of spec.stays) {
    const params: StayWatchParams = { query: stay.query, pairs: stayPairs(spec, stay), adults: spec.travelers, currency: spec.currency, shortlist: stay.shortlist };
    watches.push(
      await upsertWatch(
        db,
        {
          namespace: NAMESPACE,
          kind: "stay",
          label: `${trip.name}: ${stay.label} stays`,
          params: params as unknown as Record<string, unknown>,
          owner_ref: `${tripOwner(trip.id)}stay:${stay.id}`,
          interval_minutes: spec.intervals?.stays ?? 720,
          terms: STAY_TERMS,
          ...stayWanted(trip, stay, booked, dayAt(now, timeZone)),
          ...drop,
        },
        now,
      ),
    );
  }
  await retireWatches(
    db,
    NAMESPACE,
    tripOwner(trip.id),
    [...watches.map((w) => w.owner_ref!), ...(await keepPageWatches(db, trip, now))],
    now,
  );
  return watches;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "trip"
  );
}

/** Create a trip, or update it when `id_or_slug` names one. Its watches follow its spec. */
export async function saveTrip(
  db: SqlDriver,
  input: { id_or_slug?: string | number; name?: string; status?: TripStatus; spec?: unknown; notes?: string | null; slug?: string },
  now: Date,
  timeZone?: string,
): Promise<{ trip: Trip; watches: Watch[] }> {
  const ts = now.toISOString();
  if (input.status !== undefined && !STATUSES.includes(input.status)) fail(`status must be one of ${STATUSES.join(", ")}`);
  return db.transaction(async () => {
    let trip: Trip;
    let respecced = false;
    if (input.id_or_slug !== undefined) {
      const existing = await getTrip(db, input.id_or_slug);
      const spec = input.spec === undefined ? existing.spec : validateSpec(input.spec);
      respecced = JSON.stringify(spec) !== JSON.stringify(existing.spec);
      await db.run("UPDATE trips SET name = ?, status = ?, spec = ?, notes = ?, updated_at = ? WHERE id = ?", [
        input.name?.trim() || existing.name,
        input.status ?? existing.status,
        JSON.stringify(spec),
        input.notes === undefined ? existing.notes : input.notes,
        ts,
        existing.id,
      ]);
      trip = await getTrip(db, existing.id);
    } else {
      if (!input.name?.trim()) fail("name is required for a new trip");
      const spec = validateSpec(input.spec);
      let slug = input.slug ? slugify(input.slug) : slugify(input.name);
      for (let n = 2; await first(db, "SELECT 1 FROM trips WHERE slug = ?", [slug]); n++) slug = `${slugify(input.slug ?? input.name)}-${n}`;
      await db.run("INSERT INTO trips (slug, name, status, spec, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [
        slug,
        input.name.trim(),
        input.status ?? "planning",
        JSON.stringify(spec),
        input.notes ?? null,
        ts,
        ts,
      ]);
      trip = await getTrip(db, slug);
    }
    const watches = await syncTripWatches(db, trip, now, timeZone);
    if (respecced) trip = await rebaseTrip(db, trip, now);
    return { trip, watches };
  });
}
