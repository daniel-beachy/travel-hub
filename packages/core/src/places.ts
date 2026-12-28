import { AIRPORTS } from "./airports.ts";
import { addDays } from "./dates.ts";

export interface Place {
  /** ISO 3166 two-letter code. */
  country: string;
  /** IANA time zone. */
  zone: string;
}

let index: Map<string, Place> | null = null;

/** Where an airport is, or null when the table doesn't know its code. */
export function airportPlace(code: string): Place | null {
  if (!index) {
    index = new Map();
    for (const [key, codes] of Object.entries(AIRPORTS)) {
      const [country, zone] = key.split(" ") as [string, string];
      for (let i = 0; i < codes.length; i += 3) index.set(codes.slice(i, i + 3), { country, zone });
    }
  }
  return index.get(code) ?? null;
}

/** "Greece" for "GR"; the code itself if there's no such country. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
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
