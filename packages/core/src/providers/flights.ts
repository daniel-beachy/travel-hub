import { InvalidInput, NothingToCheck, type Provider, type Quote } from "@travel-hub/watch";
import { DATES_PASSED, isDate, shortDate, today } from "../dates.ts";
import type { Deps } from "../deps.ts";

export type MaxStops = "ANY" | "0" | "1" | "2+";

export interface FlightSegment {
  from: string;
  to: string;
  depart: string;
  arrive: string;
  airline: string;
  airline_name: string;
  flight: string;
}

export interface FlightOption {
  price_cents: number;
  currency: string;
  stops: number;
  duration_minutes: number;
  airlines: string[];
  segments: FlightSegment[];
  /** Local time at the departure airport, as Google gives it. */
  depart: string;
  /** Local time at the arrival airport. */
  arrive: string;
  booking_url: string | null;
}

export interface FlightSearch {
  from: string;
  to: string;
  date: string;
  passengers: number;
  max_stops?: MaxStops;
  airlines?: string[];
  /** e.g. "6-20": departure between 6:00 and 20:00. */
  depart_window?: string;
  currency?: string;
}

const AIRPORT = /^[A-Z]{3}$/;

/** Default longest layover a fare may have (Dan, 2026-12-07: nothing over 8 hours). */
export const DEFAULT_MAX_LAYOVER_HOURS = 8;

const minutesAt = (local: string) => Date.parse(`${local.slice(0, 16)}Z`) / 60_000;

/** Each connection's wait in minutes (both times are local to the connecting airport). */
export function layovers(o: Pick<FlightOption, "segments">): number[] {
  const out: number[] = [];
  for (let i = 1; i < o.segments.length; i++) out.push(Math.round(minutesAt(o.segments[i]!.depart) - minutesAt(o.segments[i - 1]!.arrive)));
  return out;
}

/** Does every layover fit the limit? null means no limit. */
export function layoverOk(o: Pick<FlightOption, "segments">, maxHours: number | null | undefined): boolean {
  if (maxHours === null || maxHours === undefined) return true;
  return layovers(o).every((m) => m <= maxHours * 60);
}

/** Times of day a leg can work with, per airport and local to it ("HH:MM"): what the trip to or from the stay allows. */
export interface LegTimes {
  /** Earliest usable departure, by departure airport. */
  depart_after?: Record<string, string>;
  /** Latest usable landing, by arrival airport. Landing between midnight and 05:00 counts as too late. */
  arrive_by?: Record<string, string>;
}

/** Landings after midnight and before this are the end of the day before: late, however early the clock looks. */
const RED_EYE_FROM = "05:00";

/**
 * Does the flight leave late enough and land early enough? Airports without a limit always pass.
 * It lands early enough on its departure date by `arrive_by`, or on a later date from 05:00 (a red-eye) by then.
 */
export function timesOk(o: Pick<FlightOption, "segments" | "depart" | "arrive">, times: LegTimes | undefined): boolean {
  const after = times?.depart_after?.[o.segments[0]?.from ?? ""];
  const by = times?.arrive_by?.[o.segments.at(-1)?.to ?? ""];
  if (after && o.depart.slice(11, 16) < after) return false;
  if (!by) return true;
  const landed = o.arrive.slice(11, 16);
  return landed <= by && (o.arrive.slice(0, 10) <= o.depart.slice(0, 10) || landed >= RED_EYE_FROM);
}

/** The cheapest option, and cheapest nonstop, among those within the layover limit and the leg's times. */
export function pickWithin(options: FlightOption[], maxHours: number | null | undefined, times?: LegTimes): { best: FlightOption | null; best_nonstop: FlightOption | null } {
  const ok = options.filter((o) => layoverOk(o, maxHours) && timesOk(o, times)).sort((a, b) => a.price_cents - b.price_cents || a.duration_minutes - b.duration_minutes);
  return { best: ok[0] ?? null, best_nonstop: ok.find((o) => o.stops === 0) ?? null };
}

export function validateSearch(s: FlightSearch): void {
  if (!AIRPORT.test(s.from) || !AIRPORT.test(s.to)) throw new InvalidInput(`Airports must be 3-letter codes: ${s.from} → ${s.to}`);
  if (!isDate(s.date)) throw new InvalidInput(`Bad date ${s.date}`);
  if (!(s.passengers >= 1 && s.passengers <= 9)) throw new InvalidInput("passengers must be 1–9");
}

export function fliArgs(s: FlightSearch): string[] {
  const args = ["flights", s.from, s.to, s.date, "-p", String(s.passengers), "--stops", s.max_stops ?? "ANY", "--currency", s.currency ?? "USD", "--format", "json"];
  if (s.airlines?.length) args.push("--airlines", s.airlines.join(","));
  if (s.depart_window) args.push("--time", s.depart_window);
  return args;
}

interface FliLeg {
  departure_airport: { code: string };
  arrival_airport: { code: string };
  departure_time: string;
  arrival_time: string;
  airline: { code: string; name: string };
  flight_number: string;
}
interface FliFlight {
  price: number;
  currency: string;
  stops: number;
  duration: number;
  legs: FliLeg[];
  booking_url?: string;
}

/**
 * Google Flights' own read on a route and day, from the search page (py/th_py.py):
 * the typical price range for similar trips at that time of year, which is
 * Google's season-aware yardstick. Cents, for the whole party searched.
 */
export interface FlightInsights {
  /** Low and high end of Google's "usually cost between" range. */
  low_cents: number;
  high_cents: number;
  /** Google's usual price for the search (its midpoint, roughly). */
  usual_cents: number | null;
  /** The cheapest fare Google saw now (before the hub's layover filter). */
  lowest_cents: number | null;
  /** Recent price history of this search, [date, cents], when Google includes it (usually only for one passenger). */
  history: [string, number][];
}

export function parseInsights(json: unknown): FlightInsights | null {
  const p = (json as { price_insights?: { low?: number; high?: number; usual?: number | null; lowest?: number | null; history?: unknown } } | null)?.price_insights;
  if (!p || typeof p.low !== "number" || typeof p.high !== "number" || p.high < p.low) return null;
  const c = (v: unknown) => (typeof v === "number" ? Math.round(v * 100) : null);
  const history = Array.isArray(p.history)
    ? p.history.filter((h): h is [string, number] => Array.isArray(h) && typeof h[0] === "string" && typeof h[1] === "number").map(([d, v]) => [d, Math.round(v * 100)] as [string, number])
    : [];
  return { low_cents: c(p.low)!, high_cents: c(p.high)!, usual_cents: c(p.usual), lowest_cents: c(p.lowest), history: history.slice(-90) };
}

/** fli's JSON → options sorted cheapest first. Prices are the total for every passenger. */
export function parseFlights(json: unknown): FlightOption[] {
  const data = json as { success?: boolean; flights?: FliFlight[]; error?: string };
  if (!data || data.success === false) throw new Error(`fli: ${data?.error ?? "search failed"}`);
  const out: FlightOption[] = [];
  for (const f of data.flights ?? []) {
    if (typeof f.price !== "number" || !Array.isArray(f.legs) || f.legs.length === 0) continue;
    const segments = f.legs.map((l) => ({
      from: l.departure_airport.code,
      to: l.arrival_airport.code,
      depart: l.departure_time,
      arrive: l.arrival_time,
      airline: l.airline.code,
      airline_name: l.airline.name,
      flight: `${l.airline.code}${l.flight_number}`,
    }));
    out.push({
      price_cents: Math.round(f.price * 100),
      currency: f.currency ?? "USD",
      stops: f.stops,
      duration_minutes: f.duration,
      airlines: [...new Set(segments.map((s) => s.airline))],
      segments,
      depart: segments[0]!.depart,
      arrive: segments.at(-1)!.arrive,
      booking_url: f.booking_url ?? null,
    });
  }
  return out.sort((a, b) => a.price_cents - b.price_cents || a.duration_minutes - b.duration_minutes);
}

export async function searchFlights(deps: Pick<Deps, "tools">, s: FlightSearch): Promise<FlightOption[]> {
  return (await searchFlightsWithInsights(deps, s)).options;
}

/** The options plus Google's price insights for the route and day, when it sent them. */
export async function searchFlightsWithInsights(deps: Pick<Deps, "tools">, s: FlightSearch): Promise<{ options: FlightOption[]; insights: FlightInsights | null }> {
  validateSearch(s);
  const json = await deps.tools.json("fli", fliArgs(s));
  return { options: parseFlights(json), insights: parseInsights(json) };
}

export interface FlightWatchParams {
  from: string[];
  to: string[];
  dates: string[];
  passengers: number;
  max_stops?: MaxStops;
  /** Skip fares with a longer layover; null for no limit. Default DEFAULT_MAX_LAYOVER_HOURS. */
  max_layover_hours?: number | null;
  /** Skip fares that leave too early or land too late for the stay. */
  times?: LegTimes;
  currency?: string;
}

/** Which of those decide what a fare means; more dates or airports don't. */
export const FLIGHT_TERMS = ["passengers", "max_stops", "max_layover_hours", "times", "currency"];

export const flightSeries = (from: string, to: string, date: string) => `${from}-${to}-${date}`;

export function parseFlightSeries(series: string): { from: string; to: string; date: string } | null {
  const m = /^([A-Z]{3})-([A-Z]{3})-(\d{4}-\d{2}-\d{2})$/.exec(series);
  return m ? { from: m[1]!, to: m[2]!, date: m[3]! } : null;
}

/** What a flight observation keeps: the cheapest option and a few others. */
export interface FlightDetail {
  best: FlightOption;
  /** The cheapest nonstop, if it isn't the best. */
  best_nonstop: FlightOption | null;
  others: FlightOption[];
  options_count: number;
  /** Google's typical range for this route and day, when it sent one. */
  insights?: FlightInsights | null;
}

/**
 * One quote per from × to × date: the cheapest fare for the whole party.
 * Calls are spaced out. A route that fails is skipped (its series just gets
 * no new price); the check fails only if every call fails. Days that are over
 * aren't searched: Google refuses them.
 */
export function flightProvider(deps: Pick<Deps, "tools" | "sleep" | "log" | "now" | "timeZone">): Provider {
  return async (raw) => {
    const p = raw as unknown as FlightWatchParams;
    const quotes: Quote[] = [];
    const errors: string[] = [];
    const failed: string[] = [];
    let calls = 0;
    const dates = p.dates.filter((d) => d >= today(deps));
    if (p.dates.length && !dates.length) throw new NothingToCheck(DATES_PASSED);
    for (const date of dates) {
      for (const from of p.from) {
        for (const to of p.to) {
          if (from === to) continue;
          if (calls++ > 0) await deps.sleep(1000);
          try {
            const { options: all, insights } = await searchFlightsWithInsights(deps, { from, to, date, passengers: p.passengers, max_stops: p.max_stops, currency: p.currency });
            const limit = p.max_layover_hours === undefined ? DEFAULT_MAX_LAYOVER_HOURS : p.max_layover_hours;
            const options = all.filter((o) => layoverOk(o, limit) && timesOk(o, p.times));
            const best = options[0] ?? null;
            const nonstop = options.find((o) => o.stops === 0) ?? null;
            const detail: FlightDetail | null = best
              ? { best, best_nonstop: nonstop && nonstop !== best ? nonstop : null, others: options.slice(1, 4), options_count: options.length, insights }
              : null;
            quotes.push({
              series: flightSeries(from, to, date),
              label: `${from} → ${to}, ${shortDate(date)}`,
              price_cents: best?.price_cents ?? null,
              currency: best?.currency ?? p.currency ?? "USD",
              detail,
              url: best?.booking_url ?? null,
            });
          } catch (err) {
            failed.push(flightSeries(from, to, date));
            errors.push(`${from}-${to} ${date}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    }
    if (quotes.length === 0 && errors.length > 0) throw new Error(errors.slice(0, 3).join("; "));
    if (errors.length) deps.log?.(`  ${errors.length} flight searches failed: ${errors[0]}`);
    return { provider: "fli", quotes, failed, searches: calls };
  };
}

/** Cheapest fare per day across a window, from Google's date grid (one call). */
export interface DatePrice {
  date: string;
  price_cents: number;
  currency: string;
}

export async function flightDates(
  deps: Pick<Deps, "tools">,
  s: { from: string; to: string; start: string; end: string; passengers: number; max_stops?: MaxStops; currency?: string },
): Promise<DatePrice[]> {
  validateSearch({ from: s.from, to: s.to, date: s.start, passengers: s.passengers });
  if (!isDate(s.end) || s.end < s.start) throw new InvalidInput("end must be a date on or after start");
  const json = (await deps.tools.json("fli", [
    "dates",
    s.from,
    s.to,
    "--from",
    s.start,
    "--to",
    s.end,
    "-p",
    String(s.passengers),
    "--stops",
    s.max_stops ?? "ANY",
    "--currency",
    s.currency ?? "USD",
    "--format",
    "json",
  ])) as { success?: boolean; dates?: { departure_date: string; price: number; currency: string }[]; error?: string };
  if (!json || json.success === false) throw new Error(`fli: ${json?.error ?? "date search failed"}`);
  return (json.dates ?? [])
    .filter((d) => typeof d.price === "number")
    .map((d) => ({ date: d.departure_date, price_cents: Math.round(d.price * 100), currency: d.currency ?? "USD" }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
