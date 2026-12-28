import { type Freshness, listSeries, priceFreshness, pricesSince, type SeriesRow, type SqlDriver, type Watch } from "@travel-hub/watch";
import { type DealRating, type Histories, loadHistories, rateFare, rateStay } from "./deals.ts";
import { type FlightDetail, parseFlightSeries } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";

/** How far back a series' own history counts for its rating. */
export const HISTORY_DAYS = 120;

export interface RatedWatch {
  rows: SeriesRow[];
  histories: Histories;
  /** By series: its rating, for every series with a current price. */
  ratings: Map<string, DealRating>;
  /** Which rows' prices still stand; the others are sold out, dropped from Google's 25, or too old. */
  fresh: Freshness;
}

/** Which of a watch's prices still stand. A hotel search lists what's on offer; a fare has a search of its own. */
export const watchFreshness = (db: SqlDriver, watch: Watch): Promise<Freshness> => priceFreshness(db, watch, { listings: watch.kind === "stay" });

/**
 * Rate every current price of one watch: fares against Google's typical range,
 * their history and the same route on nearby days; hotels against Google's
 * "less than usual", their history and their other check-ins.
 */
export async function rateWatch(db: SqlDriver, watch: Watch, travelers: number, now: Date): Promise<RatedWatch> {
  const rows = await listSeries(db, watch.id);
  const histories = await loadHistories(db, watch.id, pricesSince(watch, new Date(now.getTime() - HISTORY_DAYS * 86400_000).toISOString()));
  const ratings = new Map<string, DealRating>();
  const fresh = await watchFreshness(db, watch);
  if (watch.kind === "flight") {
    const fares = rows.flatMap((r) => {
      const s = parseFlightSeries(r.series);
      return s && fresh.current(r) ? [{ ...s, series: r.series, price_cents: r.last_price_cents, detail: r.last_detail as FlightDetail | null, currency: r.currency }] : [];
    });
    for (const f of fares) {
      if (f.price_cents === null) continue;
      ratings.set(f.series, rateFare({ ...f, price_cents: f.price_cents, insights: f.detail?.insights ?? null }, fares, histories, travelers));
    }
    return { rows, histories, ratings, fresh };
  }
  if (watch.kind === "stay") {
    const byHotel = new Map<string, { series: string; check_in: string; nights: number; nightly_cents: number | null; o: StayOption }[]>();
    for (const r of rows) {
      const s = parseStaySeries(r.series);
      const o = r.last_detail as StayOption | null;
      if (!s || !o || !fresh.current(r)) continue;
      if (!byHotel.has(s.key)) byHotel.set(s.key, []);
      byHotel.get(s.key)!.push({ series: r.series, check_in: s.check_in, nights: o.nights, nightly_cents: r.last_price_cents === null ? null : (o.nightly_cents ?? Math.round(r.last_price_cents / Math.max(1, o.nights))), o });
    }
    for (const list of byHotel.values())
      for (const x of list) {
        if (x.nightly_cents === null) continue;
        ratings.set(x.series, rateStay({ series: x.series, nightly_cents: x.nightly_cents, nights: x.nights, check_in: x.check_in, currency: x.o.currency, deal_pct: x.o.deal_pct }, list, histories));
      }
    return { rows, histories, ratings, fresh };
  }
  return { rows, histories, ratings, fresh };
}
