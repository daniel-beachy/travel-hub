import { type Alert, alertsSince, InvalidInput, listWatches, type SqlDriver, type Watch } from "@travel-hub/watch";
import type { DealRating } from "./deals.ts";
import { NAMESPACE } from "./deps.ts";
import { hotelProfiles } from "./hotels.ts";
import { brief, briefDeal, hotelCard } from "./present.ts";
import { type FlightDetail, parseFlightSeries, pickWithin } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { storedOptions } from "./ranking.ts";
import { rateWatch, watchFreshness } from "./ratings.ts";
import { getTrip, legLayoverLimit, legTimes, listTrips, type Trip, tripOwner } from "./trips.ts";

export interface ChangeItem {
  watch_id: number;
  kind: "flight" | "stay";
  series: string;
  label: string;
  /** Price now (whole stay for hotels, whole party for fares); null when it's no longer offered. */
  price_cents: number | null;
  /** The price at `since` (the latest one recorded then); null for a series first seen after it. */
  before_cents: number | null;
  change_cents: number | null;
  change_pct: number | null;
  /** The lowest price this series has had, ever. */
  low_cents: number | null;
  /** Below every price recorded before `since`. */
  new_low: boolean;
  first_seen_at: string;
  last_seen_at: string;
  deal: ReturnType<typeof briefDeal>;
  flight?: ReturnType<typeof brief> & { route: string; date: string };
  /** The stay; the hotel itself (rating, links, profile) is in the trip's `hotels` by key. */
  hotel?: {
    key: string;
    name: string;
    check_in: string;
    nights: number;
    nightly_cents: number | null;
    nightly_with_taxes_cents: number | null;
    shortlisted: boolean;
  };
  url: string | null;
}

/** One hotel that appears in the lists: what it is, where to see photos, and its research profile. */
export type ChangeHotel = {
  name: string;
  rating: number | null;
  stars: number | null;
  shortlisted: boolean;
  meets_filters: boolean;
  meals: string | null;
} & ReturnType<typeof hotelCard>;

export interface TripChanges {
  trip: { id: number; slug: string; name: string };
  checks: number;
  /** Prices that fell below everything recorded before `since`. */
  new_lows: ChangeItem[];
  /** Moves of at least min_move_pct either way, biggest first. */
  moves: ChangeItem[];
  /** Hotels and dates first priced after `since`. */
  new: ChangeItem[];
  /** Still offered at the last check up to `since`, not offered (or not in Google's latest results) now. Listed once, when it goes. */
  gone: ChangeItem[];
  /** Cheapest current deals by how far they sit under their usual price, any hotel or fare. */
  top_deals: ChangeItem[];
  /** By hotel key, for every hotel in the lists above. */
  hotels: Record<string, ChangeHotel>;
  alerts: { id: number; kind: string; title: string; message: string; created_at: string; pushed: boolean; push_skipped: string | null }[];
  counts: { series: number; new_lows: number; moves: number; new: number; gone: number };
}

export interface ChangesOptions {
  /** ISO time or YYYY-MM-DD (midnight UTC). */
  since: string;
  trip?: string | number;
  /** Smallest move to list, in percent (default 5). */
  min_move_pct?: number;
  /** Items per list (default 10). */
  limit?: number;
  /** Hotels to include: every hotel the watch records (default), those meeting the stay's filters, or the shortlist. */
  hotels?: "all" | "filtered" | "shortlist";
}

export function parseSince(since: string, now: Date): string {
  const s = since.trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00.000Z` : s;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new InvalidInput('since must be an ISO time ("2030-03-01T08:00:00Z") or a date (YYYY-MM-DD)');
  if (t > now.getTime()) throw new InvalidInput("since is in the future");
  return new Date(t).toISOString();
}

const pct = (before: number, now: number) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

/**
 * What changed across a trip's watches since a time: every fare and every hotel
 * the watches record (not only the shortlist), with each price's deal rating,
 * flight details and hotel links. Built for a daily Claude watcher.
 */
export async function changesSince(db: SqlDriver, opts: ChangesOptions, now: Date): Promise<{ since: string; until: string; trips: TripChanges[] }> {
  const since = parseSince(opts.since, now);
  const trips = opts.trip !== undefined ? [await getTrip(db, opts.trip)] : (await listTrips(db)).filter((t) => t.status === "planning");
  const out: TripChanges[] = [];
  for (const trip of trips) out.push(await tripChanges(db, trip, since, opts, now));
  return { since, until: now.toISOString(), trips: out };
}

async function tripChanges(db: SqlDriver, trip: Trip, since: string, opts: ChangesOptions, now: Date): Promise<TripChanges> {
  const minMove = opts.min_move_pct ?? 5;
  const limit = opts.limit ?? 10;
  const hotelsMode = opts.hotels ?? "all";
  // Page watches have no prices to compare; what changed on them is in the alerts.
  const watches = (await listWatches(db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) })).filter((w) => w.kind !== "page");
  const items: Item[] = [];
  const cards = new Map<string, ChangeHotel>();
  let checks = 0;
  const profiles = await hotelProfiles(db);
  for (const w of watches) {
    checks += (await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM checks WHERE watch_id = ? AND started_at >= ? AND status = 'ok'", [w.id, since]))[0]?.n ?? 0;
    items.push(...(await watchChanges(db, trip, w, since, now, profiles, hotelsMode, cards)));
  }
  const byPct = (a: ChangeItem, b: ChangeItem) => Math.abs(b.change_pct ?? 0) - Math.abs(a.change_pct ?? 0);
  const new_lows = items.filter((i) => i.new_lows_flag).sort((a, b) => (a.change_pct ?? 0) - (b.change_pct ?? 0));
  const moves = items.filter((i) => i.change_pct !== null && i.price_cents !== null && Math.abs(i.change_pct) >= minMove).sort(byPct);
  const fresh = items.filter((i) => i.before_cents === null && i.first_seen_at >= since && i.price_cents !== null).sort((a, b) => (b.deal?.under_usual_pct ?? -999) - (a.deal?.under_usual_pct ?? -999));
  const gone = items.filter((i) => i.before_cents !== null && i.price_cents === null);
  const top = items.filter((i) => i.price_cents !== null && (i.deal?.under_usual_pct ?? 0) > 0).sort((a, b) => (b.deal?.under_usual_pct ?? 0) - (a.deal?.under_usual_pct ?? 0));
  const alerts: Alert[] = await alertsSince(db, since, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id) });
  const used = new Set<string>();
  const clean = (list: Item[]) =>
    list.slice(0, limit).map(({ new_lows_flag: _f, ...i }) => {
      if (i.hotel) used.add(i.hotel.key);
      return i;
    });
  const lists = { new_lows: clean(new_lows), moves: clean(moves), new: clean(fresh), gone: clean(gone), top_deals: clean(top) };
  return {
    trip: { id: trip.id, slug: trip.slug, name: trip.name },
    checks,
    ...lists,
    hotels: Object.fromEntries([...used].map((k) => [k, cards.get(k)!])),
    alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message, created_at: a.created_at, pushed: !!a.notified_at && !a.notify_error, push_skipped: a.push_skipped })),
    counts: { series: items.length, new_lows: new_lows.length, moves: moves.length, new: fresh.length, gone: gone.length },
  };
}

type Item = ChangeItem & { new_lows_flag?: boolean };

async function watchChanges(
  db: SqlDriver,
  trip: Trip,
  w: Watch,
  since: string,
  now: Date,
  profiles: Awaited<ReturnType<typeof hotelProfiles>>,
  hotelsMode: "all" | "filtered" | "shortlist",
  cards: Map<string, ChangeHotel>,
): Promise<Item[]> {
  const before = new Map(
    (
      await db.all<{ series: string; price_cents: number | null; at: string }>(
        `SELECT o.series, o.price_cents, b.at FROM observations o
         JOIN (SELECT series, MAX(observed_at) AS at FROM observations WHERE watch_id = ? AND observed_at <= ? AND observed_at >= ? GROUP BY series) b
           ON b.series = o.series AND b.at = o.observed_at
         WHERE o.watch_id = ?`,
        [w.id, since, w.prices_from ?? "", w.id],
      )
    ).map((r) => [r.series, r]),
  );
  const minBefore = new Map(
    (await db.all<{ series: string; low: number | null }>("SELECT series, MIN(price_cents) AS low FROM observations WHERE watch_id = ? AND observed_at <= ? AND observed_at >= ? GROUP BY series", [w.id, since, w.prices_from ?? ""])).map((r) => [r.series, r.low]),
  );
  const then = await watchFreshness(db, w, since);
  const rated = await rateWatch(db, w, trip.spec.travelers, now);
  const items: Item[] = [];
  const stayId = /\/stay:([^/]+)$/.exec(w.owner_ref ?? "")?.[1];
  const stay = trip.spec.stays.find((s) => s.id === stayId);
  const legId = /\/leg:([^/]+)$/.exec(w.owner_ref ?? "")?.[1];
  const leg = trip.spec.legs.find((l) => l.id === legId);
  for (const r of rated.rows) {
    const current = rated.fresh.current(r);
    const price = current ? r.last_price_cents : null;
    const was = before.get(r.series);
    // A price that had already gone by then isn't news now, unless it's back.
    const b = was && (price !== null || then.current({ series: r.series, last_seen_at: was.at })) ? was.price_cents : null;
    const day = parseFlightSeries(r.series)?.date ?? parseStaySeries(r.series)?.check_in;
    if (price === null && day && rated.fresh.past(day)) continue; // its day came, which isn't a change in what's offered
    if (r.last_seen_at < since && b === price) continue; // untouched since
    const low = minBefore.get(r.series) ?? null;
    const base: Item = {
      watch_id: w.id,
      kind: w.kind as "flight" | "stay",
      series: r.series,
      label: r.label ?? r.series,
      price_cents: price,
      before_cents: b,
      change_cents: b !== null && price !== null ? price - b : null,
      change_pct: b !== null && price !== null ? pct(b, price) : null,
      low_cents: r.low_cents,
      new_low: price !== null && low !== null && price < low,
      first_seen_at: r.first_seen_at,
      last_seen_at: r.last_seen_at,
      deal: price !== null ? briefDeal(rated.ratings.get(r.series) as DealRating | undefined) : null,
      url: r.last_url,
    };
    base.new_lows_flag = base.new_low;
    if (w.kind === "flight") {
      const s = parseFlightSeries(r.series);
      const d = r.last_detail as FlightDetail | null;
      const picked = d?.best ? pickWithin(storedOptions(d), leg ? legLayoverLimit(trip.spec, leg) : null, leg ? legTimes(leg) : undefined).best : null;
      if (s && picked && price !== null) {
        base.flight = { route: `${s.from}→${s.to}`, date: s.date, ...brief(picked, trip.spec.travelers) };
        if (base.url === base.flight.booking_url) base.url = null; // the same link, once
      }
    } else if (w.kind === "stay") {
      const s = parseStaySeries(r.series);
      const o = r.last_detail as StayOption | null;
      if (!s || !o) continue;
      const shortlisted = (stay?.shortlist ?? []).includes(s.key);
      const meets = shortlisted || !stay || ((stay.min_rating === undefined || (o.rating ?? 0) >= stay.min_rating) && (stay.min_stars === undefined || (o.stars ?? 0) >= stay.min_stars));
      if (hotelsMode === "shortlist" && !shortlisted) continue;
      if (hotelsMode === "filtered" && !meets) continue;
      base.hotel = {
        key: s.key,
        name: o.name,
        check_in: s.check_in,
        nights: o.nights,
        nightly_cents: current ? o.nightly_cents : null,
        nightly_with_taxes_cents: current ? (o.nightly_with_taxes_cents ?? null) : null,
        shortlisted,
      };
      const card = cards.get(s.key);
      if (!card || (o.fid && !card.links.google_maps?.includes("cid=")))
        cards.set(s.key, { name: o.name, rating: o.rating, stars: o.stars, shortlisted, meets_filters: meets, meals: stay?.hotels?.[s.key]?.meals ?? null, ...hotelCard(o, stay?.query, profiles.get(s.key)) });
    }
    items.push(base);
  }
  return items;
}
