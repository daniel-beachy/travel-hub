import { type Alert, addAlert, alertsSince, DEFAULT_DROP, formatMoney, getWatch, isMeaningfulDrop, type SqlDriver, skipPush, updateAlert, type Watch } from "@travel-hub/watch";
import { daysBetween, shortDate } from "./dates.ts";
import type { DealRating } from "./deals.ts";
import { NAMESPACE } from "./deps.ts";
import { hotelProfiles, ruledOut } from "./hotels.ts";
import { parseFlightSeries } from "./providers/flights.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { rateWatch } from "./ratings.ts";
import { dealPct, getTrip, type Trip } from "./trips.ts";

/** A deal alert for the same hotel or route waits this long before repeating, unless the price falls further. */
export const DEAL_REPEAT_DAYS = 7;
/** At most this many deal alerts per watch per check, best first. */
export const DEAL_ALERTS_PER_CHECK = 5;
export const QUIET_REASON = "trip pushes only targets, whole-trip changes and failing checks";

/** The signal part of a rating, short enough for a push line. */
export function dealNote(r: DealRating): string | null {
  return r.google?.text ?? r.history?.text ?? r.nearby?.text ?? null;
}

const tripIdOf = (ownerRef: string | null) => {
  const m = ownerRef ? /^trip:(\d+)\//.exec(ownerRef) : null;
  return m ? Number(m[1]) : null;
};

interface Candidate {
  series: string;
  group: string;
  title: string;
  message: string;
  rating: DealRating;
  price_cents: number;
  url: string | null;
}

/**
 * After a run: add each new low or target hit's deal rating to its message,
 * raise deal alerts for any hotel or fare far under its usual price (shortlisted
 * or not), and keep new lows and deals off the phone for trips set to push only
 * important alerts. Returns the deal alerts it raised.
 */
export async function afterChecks(db: SqlDriver, touched: Watch[], runAlerts: Alert[], now: Date): Promise<Alert[]> {
  const deals: Alert[] = [];
  const trips = new Map<number, Trip>();
  const profiles = await hotelProfiles(db);
  for (const w of touched) {
    const tripId = tripIdOf(w.owner_ref);
    if (tripId === null) continue;
    if (!trips.has(tripId)) trips.set(tripId, await getTrip(db, tripId).catch(() => null as unknown as Trip));
    const trip = trips.get(tripId);
    if (!trip) continue;
    const watch = await getWatch(db, w.id);
    const rated = await rateWatch(db, watch, trip.spec.travelers, now);

    for (const a of runAlerts) {
      if (a.watch_id !== watch.id || !a.series || (a.kind !== "new_low" && a.kind !== "below_target")) continue;
      const r = rated.ratings.get(a.series);
      const note = r && r.basis !== "none" ? dealNote(r) : null;
      if (r && note) await updateAlert(db, a.id, { message: `${a.message} · ${note}`, data: { ...(a.data as object), deal: r } });
    }

    const threshold = dealPct(trip.spec);
    if (threshold === null) continue;
    const alerted = new Set(runAlerts.filter((a) => a.watch_id === watch.id).map((a) => a.series));
    const candidates: Candidate[] = [];
    for (const row of rated.rows) {
      if (row.last_seen_at !== watch.last_checked_at || alerted.has(row.series)) continue;
      const r = rated.ratings.get(row.series);
      if (!r || r.under_usual_pct === null || r.under_usual_pct < threshold) continue;
      if (watch.kind === "flight") {
        const s = parseFlightSeries(row.series);
        if (!s) continue;
        candidates.push({ series: row.series, group: `${s.from}-${s.to}`, title: `Deal: ${s.from} → ${s.to}, ${shortDate(s.date)}`, message: r.summary, rating: r, price_cents: r.price_cents, url: row.last_url });
      } else if (watch.kind === "stay") {
        const s = parseStaySeries(row.series);
        const o = row.last_detail as StayOption | null;
        const stayId = /\/stay:([^/]+)$/.exec(watch.owner_ref ?? "")?.[1];
        const stay = trip.spec.stays.find((x) => x.id === stayId);
        if (!s || !o || !stay || row.last_price_cents === null || ruledOut(profiles.get(s.key))) continue;
        const shortlisted = (stay.shortlist ?? []).includes(s.key);
        if (!shortlisted && ((stay.min_rating !== undefined && (o.rating ?? 0) < stay.min_rating) || (stay.min_stars !== undefined && (o.stars ?? 0) < stay.min_stars))) continue;
        candidates.push({
          series: row.series,
          group: s.key,
          title: `Deal: ${o.name}, ${shortDate(s.check_in)} (${o.nights} nights)`,
          message: `${r.summary}. ${formatMoney(row.last_price_cents, o.currency)} for ${o.nights} nights${shortlisted ? "" : " (off the shortlist)"}.`,
          rating: r,
          price_cents: r.price_cents,
          url: row.last_url,
        });
      }
    }
    // One per hotel or route: its deepest discount.
    const best = new Map<string, Candidate>();
    for (const c of candidates) {
      const cur = best.get(c.group);
      if (!cur || c.rating.under_usual_pct! > cur.rating.under_usual_pct! || (c.rating.under_usual_pct === cur.rating.under_usual_pct && c.price_cents < cur.price_cents)) best.set(c.group, c);
    }
    const since = new Date(now.getTime() - DEAL_REPEAT_DAYS * 86400_000).toISOString();
    // A recent deal, new low or tripwire for the same hotel or route counts: no repeat unless the price fell further.
    const groupOf = (series: string | null) => (series ? (watch.kind === "stay" ? parseStaySeries(series)?.key : (() => { const f = parseFlightSeries(series); return f ? `${f.from}-${f.to}` : undefined; })()) : undefined);
    const unitPrice = (a: Alert): number | undefined => {
      const p = (a.data as { price_cents?: number } | null)?.price_cents;
      if (typeof p !== "number") return undefined;
      if (a.kind === "deal" || watch.kind !== "stay") return p;
      const s = a.series ? parseStaySeries(a.series) : null;
      return s ? Math.round(p / Math.max(1, daysBetween(s.check_in, s.check_out))) : undefined;
    };
    const recent = (await alertsSince(db, since, { namespace: NAMESPACE })).filter((a) => a.watch_id === watch.id && (a.kind === "deal" || a.kind === "new_low" || a.kind === "below_target"));
    const rule = { min_drop_cents: trip.spec.alerts?.min_drop_cents ?? DEFAULT_DROP.min_drop_cents, min_drop_pct: trip.spec.alerts?.min_drop_pct ?? DEFAULT_DROP.min_drop_pct };
    const ordered = [...best.values()].sort((a, b) => b.rating.under_usual_pct! - a.rating.under_usual_pct!);
    let raised = 0;
    for (const c of ordered) {
      if (raised >= DEAL_ALERTS_PER_CHECK) break;
      const prev = recent.filter((a) => groupOf(a.series) === c.group).at(-1);
      const prevPrice = prev ? unitPrice(prev) : undefined;
      // An alert from before the search changed priced something else, so there's no telling whether this fell further.
      const comparable = !prev || !watch.prices_from || prev.created_at >= watch.prices_from;
      if (prev && !(comparable && typeof prevPrice === "number" && isMeaningfulDrop(prevPrice, c.price_cents, rule))) continue;
      deals.push(
        await addAlert(
          db,
          {
            namespace: NAMESPACE,
            watch_id: watch.id,
            series: c.series,
            owner_ref: watch.owner_ref,
            kind: "deal",
            title: c.title,
            message: c.message,
            data: { group: c.group, price_cents: c.price_cents, under_usual_pct: c.rating.under_usual_pct, threshold_pct: threshold, deal: c.rating, url: c.url, watch_label: watch.label },
          },
          now,
        ),
      );
      raised++;
    }
  }
  await applyPushMode(db, [...runAlerts, ...deals], trips);
  return deals;
}

/** Trips set to push "important" keep new lows and deals off the phone; they stay on record for Claude and the dashboard. */
export async function applyPushMode(db: SqlDriver, alerts: Alert[], known: Map<number, Trip> = new Map()): Promise<void> {
  const quiet: number[] = [];
  for (const a of alerts) {
    if (a.kind !== "new_low" && a.kind !== "deal") continue;
    const tripId = tripIdOf(a.owner_ref);
    if (tripId === null) continue;
    if (!known.has(tripId)) known.set(tripId, await getTrip(db, tripId).catch(() => null as unknown as Trip));
    if (known.get(tripId)?.spec.alerts?.push === "important") quiet.push(a.id);
  }
  if (quiet.length) await skipPush(db, quiet, QUIET_REASON);
}
