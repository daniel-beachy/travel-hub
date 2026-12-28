import type { SqlDriver } from "@travel-hub/watch";
import { type Booking, bookedParts, dateOf, listBookings } from "./bookings.ts";
import { addDays, addMonths, dayAt, daysBetween, today } from "./dates.ts";
import type { Deps } from "./deps.ts";
import { airportPlace } from "./places.ts";
import type { Trip } from "./trips.ts";

/**
 * The weather where a trip goes, for the packing list: the forecast for days close enough to have one,
 * and for the rest what those dates were like in the last few years. Each day says which it is.
 */
export type WeatherKind = "forecast" | "usual";

export interface WeatherDay {
  date: string;
  high_c: number;
  low_c: number;
  /** How likely rain or snow is that day, 0 to 1. For usual weather: the share of years that had some. */
  wet: number;
  /** Is what falls likely to be snow? */
  snow: boolean;
  kind: WeatherKind;
}

export interface Spot {
  name: string;
  lat: number;
  lon: number;
}

/** Where weather comes from. The server uses Open-Meteo; the demo and tests make theirs up. */
export interface WeatherSource {
  label: string;
  url: string | null;
  /** The first of these names it knows, in that country when one is given. */
  locate(names: string[], country: string | null): Promise<Spot | null>;
  usual(at: Spot, from: string, to: string): Promise<WeatherDay[]>;
  forecast(at: Spot, from: string, to: string): Promise<WeatherDay[]>;
}

/** A place the trip stays in, between two flights. */
export interface TripPlace {
  /** The leg that lands there. */
  leg_id: string;
  label: string;
  /** Names to look it up by, best first. */
  names: string[];
  country: string | null;
  /** The widest window the trip still leaves open; its real days once flights are booked. */
  from: string;
  to: string;
}

export interface PlaceWeather {
  leg_id: string;
  /** What was asked. When this changes, so must the days. */
  asked: string;
  spot: Spot | null;
  days: WeatherDay[];
  source: { label: string; url: string | null } | null;
  usual_at: string | null;
  forecast_at: string | null;
  /** The last try, whether or not it worked. */
  tried_at: string;
  error: string | null;
}

export const WEATHER_TABLE = `
CREATE TABLE trip_weather (
  trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  leg_id TEXT NOT NULL,
  weather TEXT NOT NULL,
  PRIMARY KEY (trip_id, leg_id)
);
`;

/** Days ahead a forecast is worth packing by. Open-Meteo gives 16, but the last of them say little. */
export const FORECAST_DAYS = 10;
const FORECAST_EVERY_MS = 12 * 3600_000;
const RETRY_MS = 6 * 3600_000;
/** A name nobody knows today won't be known in six hours either. */
const UNKNOWN_MS = 7 * 86400_000;
const YEARS = 5;

/** The places a trip stays in, with their widest dates. A one-way trip gets a week at the other end. */
export function tripPlaces(trip: Trip, bookings: Booking[]): TripPlace[] {
  const { spec } = trip;
  const booked = bookedParts(bookings).legs;
  const home = new Set(spec.legs[0]!.from);
  return spec.legs.flatMap((leg, i): TripPlace[] => {
    const next = spec.legs[i + 1];
    if (!next && (spec.legs.length > 1 || leg.to.some((a) => home.has(a)))) return [];
    const b = booked.get(leg.id);
    const n = next && booked.get(next.id);
    const from = b ? dateOf(b.ends ?? b.starts) : leg.dates.from;
    const to = n ? dateOf(n.starts) : next ? next.dates.to : addDays(from, 7);
    const stay = spec.stays.find((s) => s.after_leg === leg.id);
    const label = stay?.label ?? spec.gap_places?.[leg.id] ?? (b?.to ?? leg.to.join("/"));
    const tidy = (s: string) => s.split(",")[0]!.trim();
    // "Chania Crete" is a hotel search and "Quebec City" is listed as Québec: try each shorter and shorter.
    const shorter = (s: string) => tidy(s).split(/\s+/).map((_, k, words) => words.slice(0, words.length - k).join(" ")).filter((x, k) => k === 0 || !NO_PLACE.test(x));
    const names = [...new Set([tidy(label), tidy(stay?.query ?? ""), ...shorter(label), ...shorter(stay?.query ?? "")])].filter((s) => s.length > 2 && !/^[A-Z]{3}(\/|$)/.test(s));
    return [{ leg_id: leg.id, label, names, country: airportPlace(b?.to ?? leg.to[0]!)?.country ?? null, from, to: later(from, to) }];
  });
}

/** What's left of a name that says nothing about where: "Old" of "Old Town Dubrovnik". */
const NO_PLACE = /^(?:the|old|new|san|santa|saint|st\.?|los|las|cape|lake|mount|port|north|south|east|west|central|downtown|city|town|old town|beach|island|hotel|grand|la|el|le)$/i;

const earlier = (a: string, b: string) => (b < a ? b : a);
const later = (a: string, b: string) => (b > a ? b : a);
const askedFor = (p: TripPlace) => JSON.stringify([p.names, p.country, p.from, p.to]);

export async function loadWeather(db: SqlDriver, trip: Trip): Promise<Map<string, PlaceWeather>> {
  const rows = await db.all<{ leg_id: string; weather: string }>("SELECT leg_id, weather FROM trip_weather WHERE trip_id = ?", [trip.id]);
  return new Map(rows.map((r) => [r.leg_id, JSON.parse(r.weather) as PlaceWeather]));
}

/** Look up what's missing or old. A source that doesn't answer leaves the days there were, and is asked again hours later. */
export async function refreshWeather(deps: Pick<Deps, "db" | "now" | "timeZone" | "weather" | "log">, trip: Trip): Promise<void> {
  const { db, weather: source } = deps;
  if (!source || trip.status === "archived") return;
  const now = deps.now();
  const at = now.toISOString();
  const day = today(deps);
  const since = (t: string | null) => (t ? now.getTime() - Date.parse(t) : Number.POSITIVE_INFINITY);
  const saved = await loadWeather(db, trip);
  for (const p of tripPlaces(trip, await listBookings(db, trip.id))) {
    if (!p.names.length) continue;
    const old = saved.get(p.leg_id);
    const asked = askedFor(p);
    const same = old?.asked === asked;
    const over = p.to < day;
    const until = addDays(day, FORECAST_DAYS);
    const wantsUsual = !same || !old.usual_at;
    const wantsForecast = !over && p.from <= until && (!same || since(old.forecast_at) >= FORECAST_EVERY_MS);
    if ((over && same && old.usual_at) || (!wantsUsual && !wantsForecast)) continue;
    if (same && old.error && since(old.tried_at) < RETRY_MS) continue;
    if (same && old.usual_at === null && old.error === null && old.spot === null && since(old.tried_at) < UNKNOWN_MS) continue;

    const inside = (d: WeatherDay) => d.date >= p.from && d.date <= p.to;
    // Other dates in the same town: its days still hold until the new ones are in. Another town: start over.
    const town = same || (!!old && JSON.stringify((JSON.parse(old.asked) as unknown[]).slice(0, 2)) === JSON.stringify([p.names, p.country]));
    const next: PlaceWeather = { leg_id: p.leg_id, asked, spot: town ? old!.spot : null, days: town ? old!.days.filter(inside) : [], source: { label: source.label, url: source.url }, usual_at: same ? old.usual_at : null, forecast_at: same ? old.forecast_at : null, tried_at: at, error: null };
    /** Put new days in: a forecast replaces usual weather, and usual weather never replaces a forecast. */
    const add = (days: WeatherDay[], kind: WeatherKind) => {
      const kept = new Map(next.days.filter((d) => (kind === "forecast" ? d.kind === "usual" || d.date < day : d.kind === "forecast")).map((d) => [d.date, d]));
      for (const d of days.filter(inside)) if (kind === "forecast" || !kept.has(d.date)) kept.set(d.date, d);
      next.days = [...kept.values()].sort((a, b) => a.date.localeCompare(b.date));
    };
    try {
      next.spot ??= await source.locate(p.names, p.country);
      if (next.spot && wantsUsual) {
        const found = await source.usual(next.spot, p.from, p.to);
        if (!same) next.days = [];
        add(found, "usual");
        next.usual_at = at;
      }
      if (next.spot && wantsForecast) {
        add(await source.forecast(next.spot, later(p.from, day), earlier(p.to, until)), "forecast");
        next.forecast_at = at;
      }
    } catch (err) {
      next.error = err instanceof Error ? err.message : String(err);
      deps.log?.(`Weather for ${p.label}: ${next.error}`);
    }
    await db.run("INSERT INTO trip_weather (trip_id, leg_id, weather) VALUES (?, ?, ?) ON CONFLICT(trip_id, leg_id) DO UPDATE SET weather = excluded.weather", [trip.id, p.leg_id, JSON.stringify(next)]);
  }
}

// ---------- Open-Meteo ----------

const DAILY = "temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum";
/** Under this many millimeters nobody gets wet. */
const WET_MM = 1;

interface Daily {
  time: string[];
  temperature_2m_max: (number | null)[];
  temperature_2m_min: (number | null)[];
  precipitation_sum: (number | null)[];
  snowfall_sum: (number | null)[];
  precipitation_probability_max?: (number | null)[];
}

/**
 * Open-Meteo: free for non-commercial use, no account or key. Only a place name, its coordinates and dates are sent.
 * Usual weather is the average of the same dates in its record of the last five years.
 */
export function openMeteo(getJson: (url: string) => Promise<unknown>, now: () => Date): WeatherSource {
  const daily = async (url: string, at: Spot, from: string, to: string, fields: string): Promise<Daily> => {
    const q = new URLSearchParams({ latitude: String(at.lat), longitude: String(at.lon), start_date: from, end_date: to, daily: fields, timezone: "auto" });
    const d = ((await getJson(`${url}?${q}`)) as { daily?: Daily }).daily;
    if (!Array.isArray(d?.time) || !Array.isArray(d.temperature_2m_max) || !Array.isArray(d.temperature_2m_min)) throw new Error("Open-Meteo sent something else than weather");
    return d;
  };
  return {
    label: "Open-Meteo",
    url: "https://open-meteo.com/",
    async locate(names, country) {
      for (const name of names) {
        const q = new URLSearchParams({ name, count: "5", language: "en", ...(country ? { countryCode: country } : {}) });
        const { results = [] } = (await getJson(`https://geocoding-api.open-meteo.com/v1/search?${q}`)) as { results?: { name: string; latitude: number; longitude: number; country_code?: string }[] };
        const hit = results.find((r) => !country || r.country_code === country);
        if (hit) return { name: hit.name, lat: hit.latitude, lon: hit.longitude };
      }
      return null;
    },
    async usual(at, from, to) {
      const length = daysBetween(from, to) + 1;
      // The record runs a few days behind.
      const known = addDays(dayAt(now(), "UTC"), -7);
      const starts: string[] = [];
      for (let back = 0; starts.length < YEARS && back < 50; back++) {
        const start = addMonths(from, -12 * back);
        if (addDays(start, length - 1) <= known) starts.push(start);
      }
      const years: Daily[] = [];
      for (const s of starts) years.push(await daily("https://archive-api.open-meteo.com/v1/archive", at, s, addDays(s, length - 1), DAILY));
      const out: WeatherDay[] = [];
      for (let i = 0; i < length; i++) {
        const seen = years.filter((y) => typeof y.temperature_2m_max[i] === "number" && typeof y.temperature_2m_min[i] === "number");
        if (!seen.length) continue;
        const mean = (pick: (y: Daily) => number) => seen.reduce((n, y) => n + pick(y), 0) / seen.length;
        out.push({ date: addDays(from, i), high_c: mean((y) => y.temperature_2m_max[i]!), low_c: mean((y) => y.temperature_2m_min[i]!), wet: mean((y) => Number((y.precipitation_sum?.[i] ?? 0) >= WET_MM)), snow: mean((y) => Number((y.snowfall_sum?.[i] ?? 0) >= WET_MM)) >= 0.4, kind: "usual" });
      }
      return out;
    },
    async forecast(at, from, to) {
      const d = await daily("https://api.open-meteo.com/v1/forecast", at, from, to, `${DAILY},precipitation_probability_max`);
      return d.time.flatMap((date, i): WeatherDay[] => {
        const high = d.temperature_2m_max[i];
        const low = d.temperature_2m_min[i];
        if (typeof high !== "number" || typeof low !== "number") return [];
        const chance = d.precipitation_probability_max?.[i];
        return [{ date, high_c: high, low_c: low, wet: typeof chance === "number" ? chance / 100 : Number((d.precipitation_sum?.[i] ?? 0) >= WET_MM), snow: (d.snowfall_sum?.[i] ?? 0) >= WET_MM, kind: "forecast" }];
      });
    },
  };
}
