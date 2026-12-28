import type { ToolRunner } from "@travel-hub/core";

/**
 * A made-up Google for the demo: answers the same calls as the real price tools, in the same shape, from
 * formulas. The same seed and time always give the same price. Airlines, hotels and prices are invented.
 */

/** 0..1 from a string: FNV-1a, then mixed so close strings land far apart. */
export function chance(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A smooth wander between -1 and 1 that turns about every `period` days. */
function drift(key: string, day: number, period: number): number {
  const x = day / period;
  const i = Math.floor(x);
  const f = x - i;
  const at = (n: number) => chance(`${key}#${n}`) * 2 - 1;
  return at(i) + (at(i + 1) - at(i)) * f * f * (3 - 2 * f);
}

/** A price that's off for a while: from and to are ISO dates, both included. */
export interface Sale {
  /** Start of the route-and-day ("ORD-ATH", "ORD-ATH-2031-05-09") or hotel name it applies to. */
  on: string;
  from: string;
  to: string;
  factor: number;
}

export interface Itinerary {
  /** Against the route's base fare. */
  factor: number;
  /** from, to, leaves, lands ("+1" and "+2" are days after the first departure), airline */
  segs: [string, string, string, string, string][];
}

export interface Hotel {
  name: string;
  nightly: number;
  stars: number;
  rating: number;
  reviews: number;
  amenities: string[];
  /** Leaves the search results now and then. */
  shy?: boolean;
}

export interface MadeUpWorld {
  seed: string;
  start: string;
  airlines: Record<string, string>;
  /** Hours ahead of UTC on the trip's dates, for flight durations. */
  utc: Record<string, number>;
  /** Base fare for the whole party, and the ways to fly it. */
  routes: Record<string, { fare: number; ways: Itinerary[]; dates?: Record<string, number> }>;
  /** By search text. */
  towns: Record<string, { hotels: Hotel[]; taxPct: number }>;
  sales: Sale[];
  /** Flight searches that go unanswered from a moment on: "HER-MKE-2031-05-24". */
  outages?: { on: string; from: string }[];
}

const key = (name: string) => `demo-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
export const hotelKey = key;

export function madeUpGoogle(w: MadeUpWorld, now: () => Date): ToolRunner {
  const dayNo = () => (now().getTime() - Date.parse(w.start)) / 86400_000;
  const sale = (what: string) => {
    const today = now().toISOString().slice(0, 10);
    return w.sales.filter((s) => what.startsWith(s.on) && today >= s.from && today <= s.to).reduce((f, s) => f * s.factor, 1);
  };
  const stamp = (date: string, t: string) => {
    const [clock, plus] = t.split("+");
    const d = new Date(Date.parse(`${date}T00:00:00Z`) + Number(plus ?? 0) * 86400_000).toISOString().slice(0, 10);
    return `${d}T${clock}:00`;
  };
  const utc = (local: string, airport: string) => Date.parse(`${local}Z`) - (w.utc[airport] ?? 0) * 3600_000;

  function flights(from: string, to: string, date: string) {
    const route = `${from}-${to}`;
    if (w.outages?.some((o) => o.on === `${route}-${date}` && now().toISOString() >= o.from)) throw new Error("No answer from Google Flights");
    const r = w.routes[route];
    if (!r) return { success: true, flights: [] };
    const usual = r.fare * (r.dates?.[date] ?? 1);
    const t = dayNo();
    const level = 1 + 0.08 * drift(`${w.seed}${route}`, t, 11) + 0.035 * drift(`${w.seed}${route}${date}`, t, 3);
    return {
      success: true,
      price_insights: { low: Math.round(usual * 0.93), high: Math.round(usual * 1.12), usual: Math.round(usual), lowest: null, history: [] },
      flights: r.ways.map((way, i) => {
        const segs = way.segs.map(([a, b, dep, arr, airline]) => ({ a, b, dep: stamp(date, dep), arr: stamp(date, arr), airline }));
        const wobble = 1 + 0.03 * drift(`${w.seed}${route}${date}way${i}`, t, 4);
        return {
          price: Math.round(usual * level * way.factor * wobble * sale(`${route}-${date}`)),
          currency: "USD",
          stops: segs.length - 1,
          duration: Math.round((utc(segs.at(-1)!.arr, to) - utc(segs[0]!.dep, from)) / 60_000),
          booking_url: `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${from} to ${to} on ${date} one way`)}`,
          legs: segs.map((s, n) => ({
            departure_airport: { code: s.a },
            arrival_airport: { code: s.b },
            departure_time: s.dep,
            arrival_time: s.arr,
            airline: { code: s.airline, name: w.airlines[s.airline]! },
            flight_number: String(100 + Math.floor(chance(`${s.a}${s.b}${s.airline}${i}${n}`) * 800)),
          })),
        };
      }),
    };
  }

  function hotel(h: Hotel, taxPct: number, checkIn: string, checkOut: string) {
    const t = dayNo();
    const level = 1 + 0.07 * drift(`${w.seed}${h.name}`, t, 13) + 0.03 * drift(`${w.seed}${h.name}${checkIn}`, t, 4);
    const nights = Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86400_000);
    const price = Math.round(h.nightly * level * sale(h.name) * (nights >= 7 ? 0.97 : 1));
    const under = Math.round((1 - price / h.nightly) * 100);
    return {
      name: h.name,
      entity_key: key(h.name),
      display_price: price,
      display_price_with_taxes: Math.round(price * (1 + taxPct / 100)),
      currency: "USD",
      star_class: h.stars,
      overall_rating: h.rating,
      review_count: h.reviews,
      amenities: h.amenities,
      // Google shows its "less than usual" badge only when the gap is worth a mention.
      deal_pct: Math.abs(under) >= 12 ? under : null,
    };
  }

  return {
    async json(tool, args) {
      const flag = (name: string) => args[args.indexOf(name) + 1]!;
      if (tool === "fli" && args[0] === "flights") return flights(args[1]!, args[2]!, args[3]!);
      const [ci, co] = [flag("--check-in"), flag("--check-out")];
      if (tool === "stays" && args[0] === "search") {
        const town = w.towns[args[1]!];
        const today = Math.floor(dayNo() / 3);
        const listed = (town?.hotels ?? []).filter((h) => !h.shy || chance(`${w.seed}${h.name}${today}`) > 0.35);
        return { success: true, hotels: listed.map((h) => hotel(h, town!.taxPct, ci, co)) };
      }
      if (tool === "stays" && args[0] === "details")
        for (const town of Object.values(w.towns)) {
          const h = town.hotels.find((x) => key(x.name) === args[1]);
          if (h) return { success: true, hotel: hotel(h, town.taxPct, ci, co) };
        }
      throw new Error(`The demo has no answer for ${tool} ${args.join(" ")}`);
    },
    async text() {
      throw new Error("The demo has no answer for that");
    },
  };
}
