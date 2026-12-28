import { AIRPORTS } from "./airports.ts";
import { addDays } from "./dates.ts";

export interface AirportPlace {
  /** ISO 3166 two-letter code. */
  country: string;
  /** IANA time zone. */
  zone: string;
}

let index: Map<string, AirportPlace> | null = null;

/** Where an airport is, or null when the table doesn't know its code. */
export function airportPlace(code: string): AirportPlace | null {
  if (!index) {
    index = new Map();
    for (const [key, codes] of Object.entries(AIRPORTS)) {
      const [country, zone] = key.split(" ") as [string, string];
      for (let i = 0; i < codes.length; i += 3) index.set(codes.slice(i, i + 3), { country, zone });
    }
  }
  return index.get(code) ?? null;
}

const NAMES: Record<string, string> = { GB: "the UK", CZ: "Czechia", TR: "Türkiye" };
/** Names that read wrong without "the". */
const THE = new Set("US NL BS DO PH AE MV KY SC MH KM GM CF CG CD SB FO FK CK TC VI VG".split(" "));

/** "Greece" for "GR", "the Netherlands" for "NL"; the code itself if there's no such country. */
export function countryName(code: string): string {
  try {
    const name = NAMES[code] ?? new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
    return THE.has(code) ? `the ${name}` : name;
  } catch {
    return code;
  }
}

/** Minutes ahead of UTC in a zone at noon UTC on a day, by which time that day's clock change has happened. */
export function utcOffset(zone: string, date: string): number {
  const at = Date.parse(`${date}T12:00:00Z`);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(at).map((x) => [x.type, x.value]),
  );
  return Math.round((Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute)) - at) / 60_000);
}

/** The days a zone's clocks change, after `from` and up to `to`, with the minutes gained. */
export function clockChanges(zone: string, from: string, to: string): { date: string; minutes: number }[] {
  const out: { date: string; minutes: number }[] = [];
  let was = utcOffset(zone, from);
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) {
    const is = utcOffset(zone, d);
    if (is !== was) out.push({ date: d, minutes: is - was });
    was = is;
  }
  return out;
}
