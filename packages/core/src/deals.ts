import { formatMoney, type SqlDriver } from "@travel-hub/watch";
import { addDays, shortDate } from "./dates.ts";
import type { FlightInsights } from "./providers/flights.ts";

/**
 * How good a price is. Three yardsticks, best first:
 * 1. Google's own, which is season-aware (it knows past years): for flights the
 *    typical price range for that route at that time of year, for hotels the
 *    "N% less than usual" badge.
 * 2. The series' own history in the hub (needs a few checks).
 * 3. Nearby dates the watch also prices (same route on other days, same hotel on other check-ins).
 * The verdict comes from the first yardstick that has an answer; the summary gives all of them.
 */
export type DealVerdict = "great" | "good" | "typical" | "high" | "unknown";

export interface GoogleRangeSignal {
  kind: "typical_range";
  low_cents: number;
  high_cents: number;
  usual_cents: number | null;
  /** Where the price sits against Google's typical range. */
  position: "below" | "low_end" | "middle" | "high_end" | "above";
  text: string;
}

export interface GoogleUsualSignal {
  kind: "vs_usual";
  /** Percent under Google's usual price (negative: over it). */
  pct_below_usual: number;
  usual_cents: number;
  text: string;
}

export interface HistorySignal {
  observations: number;
  days: number;
  median_cents: number;
  low_cents: number;
  high_cents: number;
  /** Percent under the series' median (negative: over it). */
  pct_below_median: number;
  lowest_seen: boolean;
  text: string;
}

export interface NearbySignal {
  /** How many dates were compared, this one included. */
  compared: number;
  /** 1 = cheapest of them. */
  rank: number;
  cheapest_cents: number;
  cheapest_label: string;
  median_cents: number;
  pct_below_median: number;
  text: string;
}

export interface DealRating {
  verdict: DealVerdict;
  basis: "google" | "history" | "nearby" | "none";
  price_cents: number;
  /**
   * Percent under the usual price (negative: over it): Google's usual price when it gave one
   * (a hotel's "less than usual", a route's usual fare), else the series' own median after
   * enough checks. Null when neither is known. Deal alerts use this.
   */
  under_usual_pct: number | null;
  /** One line, e.g. "$156/night: Google says 31% less than usual (about $226); lowest of 9 checks". */
  summary: string;
  google: GoogleRangeSignal | GoogleUsualSignal | null;
  history: HistorySignal | null;
  nearby: NearbySignal | null;
}

export interface DealInput {
  price_cents: number;
  currency: string;
  /** Appended to prices in text, e.g. "/night" or " for 2". */
  unit?: string;
  /** "route" for flights, "hotel" for stays; used in text. */
  subject?: "route" | "hotel";
  google?: { kind: "range"; low_cents: number; high_cents: number; usual_cents: number | null } | { kind: "pct"; pct_below_usual: number } | null;
  /** Every price the series has had, oldest first, the current one included. Same unit as price_cents. */
  history?: { observed_at: string; price_cents: number | null }[];
  /** The other dates' current prices, same unit. */
  nearby?: { label: string; price_cents: number }[];
}

/** A series needs this many prices before its own history can rate it. */
export const HISTORY_MIN = 5;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const pctBelow = (ref: number, price: number) => (ref > 0 ? Math.round(((ref - price) / ref) * 100) : 0);

export function rateDeal(input: DealInput): DealRating {
  const money = (c: number) => `${formatMoney(c, input.currency)}${input.unit ?? ""}`;
  const price = input.price_cents;
  const subject = input.subject ?? "route";

  let google: DealRating["google"] = null;
  let googleVerdict: DealVerdict | null = null;
  const g = input.google;
  if (g?.kind === "range" && g.high_cents >= g.low_cents) {
    const span = g.high_cents - g.low_cents;
    const position: GoogleRangeSignal["position"] =
      price < g.low_cents ? "below" : price > g.high_cents ? "above" : price <= g.low_cents + span / 4 ? "low_end" : price >= g.high_cents - span / 4 ? "high_end" : "middle";
    const range = `${formatMoney(g.low_cents, input.currency)}–${formatMoney(g.high_cents, input.currency)}`;
    const text =
      position === "below"
        ? `${formatMoney(g.low_cents - price, input.currency)} under Google's typical ${range} for this ${subject} at this time of year`
        : position === "above"
          ? `${formatMoney(price - g.high_cents, input.currency)} over Google's typical ${range}`
          : `${position === "low_end" ? "low end" : position === "high_end" ? "high end" : "middle"} of Google's typical ${range}`;
    // The percent shown beside a fare is against this, so the reason has to name it.
    const usual = formatMoney(g.usual_cents ?? Math.round((g.low_cents + g.high_cents) / 2), input.currency);
    google = { kind: "typical_range", low_cents: g.low_cents, high_cents: g.high_cents, usual_cents: g.usual_cents, position, text: `${text}, usually about ${usual}` };
    googleVerdict = position === "below" ? "great" : position === "low_end" ? "good" : position === "above" ? "high" : "typical";
  } else if (g?.kind === "pct" && g.pct_below_usual > -100 && g.pct_below_usual < 100) {
    const usual = Math.round(price / (1 - g.pct_below_usual / 100));
    const pct = g.pct_below_usual;
    const about = formatMoney(usual, input.currency);
    const text = pct >= 0 ? `Google says ${pct}% less than usual (about ${about})` : `Google says ${-pct}% more than usual (about ${about})`;
    google = { kind: "vs_usual", pct_below_usual: pct, usual_cents: usual, text };
    googleVerdict = pct >= 25 ? "great" : pct >= 10 ? "good" : pct <= -10 ? "high" : "typical";
  }

  let history: HistorySignal | null = null;
  let historyVerdict: DealVerdict | null = null;
  const points = (input.history ?? []).filter((p): p is { observed_at: string; price_cents: number } => p.price_cents !== null);
  if (points.length >= 3) {
    const prices = points.map((p) => p.price_cents);
    const med = median(prices);
    const low = Math.min(...prices);
    const pct = pctBelow(med, price);
    const days = Math.max(0, Math.round((Date.parse(points.at(-1)!.observed_at) - Date.parse(points[0]!.observed_at)) / 86400_000));
    const lowest = price <= low;
    const vs = pct === 0 ? `at its median (${money(med)})` : pct > 0 ? `${pct}% under its median of ${money(med)}` : `${-pct}% over its median of ${money(med)}`;
    history = {
      observations: points.length,
      days,
      median_cents: med,
      low_cents: low,
      high_cents: Math.max(...prices),
      pct_below_median: pct,
      lowest_seen: lowest,
      text: `${lowest && points.length > 1 ? `lowest of ${points.length} checks, ` : ""}${vs} over ${days} day${days === 1 ? "" : "s"}`,
    };
    if (points.length >= HISTORY_MIN) historyVerdict = pct >= 20 ? "great" : pct >= 8 || (lowest && pct >= 3) ? "good" : pct <= -15 ? "high" : "typical";
  }

  let nearby: NearbySignal | null = null;
  let nearbyVerdict: DealVerdict | null = null;
  const others = input.nearby ?? [];
  if (others.length >= 1) {
    const all = [price, ...others.map((o) => o.price_cents)];
    const cheapest = others.reduce((m, o) => (o.price_cents < m.price_cents ? o : m), others[0]!);
    const rank = 1 + others.filter((o) => o.price_cents < price).length;
    const med = median(all);
    const pct = pctBelow(med, price);
    const text =
      rank === 1
        ? `cheapest of ${all.length} nearby dates`
        : `${ordinal(rank)} cheapest of ${all.length} nearby dates (${cheapest.label} is ${money(cheapest.price_cents)})`;
    nearby = { compared: all.length, rank, cheapest_cents: Math.min(price, cheapest.price_cents), cheapest_label: rank === 1 ? "this one" : cheapest.label, median_cents: med, pct_below_median: pct, text };
    if (all.length >= 3) nearbyVerdict = pct >= 15 ? "good" : pct <= -15 ? "high" : "typical";
  }

  const [verdict, basis]: [DealVerdict, DealRating["basis"]] = googleVerdict
    ? [googleVerdict, "google"]
    : historyVerdict
      ? [historyVerdict, "history"]
      : nearbyVerdict
        ? [nearbyVerdict, "nearby"]
        : ["unknown", "none"];
  const parts = [google?.text, history?.text, nearby?.text].filter(Boolean);
  let under: number | null = null;
  if (google?.kind === "vs_usual") under = google.pct_below_usual;
  else if (google?.kind === "typical_range") under = pctBelow(google.usual_cents ?? Math.round((google.low_cents + google.high_cents) / 2), price);
  else if (history && history.observations >= HISTORY_MIN) under = history.pct_below_median;
  return { verdict, basis, price_cents: price, under_usual_pct: under, summary: `${money(price)}: ${parts.length ? parts.join("; ") : "not enough to compare yet"}`, google, history, nearby };
}

function ordinal(n: number): string {
  return `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
}

export type Histories = Map<string, { observed_at: string; price_cents: number | null }[]>;

/** Every price of every series of a watch since a time, oldest first, by series. One query. */
export async function loadHistories(db: SqlDriver, watchId: number, sinceIso?: string): Promise<Histories> {
  const rows = await db.all<{ series: string; observed_at: string; price_cents: number | null }>(
    `SELECT series, observed_at, price_cents FROM observations WHERE watch_id = ? ${sinceIso ? "AND observed_at >= ?" : ""} ORDER BY series, observed_at`,
    sinceIso ? [watchId, sinceIso] : [watchId],
  );
  const out: Histories = new Map();
  for (const r of rows) {
    if (!out.has(r.series)) out.set(r.series, []);
    out.get(r.series)!.push({ observed_at: r.observed_at, price_cents: r.price_cents });
  }
  return out;
}

/** Days either side a "nearby" date may be. */
export const NEARBY_DAYS = 3;

/** Rate a fare: Google's typical range, its history, and the same route on nearby days. */
export function rateFare(
  fare: { series: string; from: string; to: string; date: string; price_cents: number; currency?: string; insights?: FlightInsights | null },
  sameWatch: { from: string; to: string; date: string; price_cents: number | null }[],
  histories: Histories,
  travelers: number,
): DealRating {
  const lo = addDays(fare.date, -NEARBY_DAYS);
  const hi = addDays(fare.date, NEARBY_DAYS);
  const i = fare.insights;
  return rateDeal({
    price_cents: fare.price_cents,
    currency: fare.currency ?? "USD",
    unit: travelers > 1 ? ` for ${travelers}` : "",
    subject: "route",
    google: i ? { kind: "range", low_cents: i.low_cents, high_cents: i.high_cents, usual_cents: i.usual_cents } : null,
    history: histories.get(fare.series),
    nearby: sameWatch
      .filter((f) => f.from === fare.from && f.to === fare.to && f.date !== fare.date && f.date >= lo && f.date <= hi && f.price_cents !== null)
      .map((f) => ({ label: shortDate(f.date), price_cents: f.price_cents! })),
  });
}

/** Rate a hotel stay per night: Google's "less than usual", its history, and its other check-in dates. */
export function rateStay(
  stay: { series: string; nightly_cents: number; nights: number; check_in: string; currency?: string; deal_pct?: number | null },
  otherCheckIns: { check_in: string; nightly_cents: number | null }[],
  histories: Histories,
): DealRating {
  const history = (histories.get(stay.series) ?? []).map((p) => ({ observed_at: p.observed_at, price_cents: p.price_cents === null ? null : Math.round(p.price_cents / Math.max(1, stay.nights)) }));
  return rateDeal({
    price_cents: stay.nightly_cents,
    currency: stay.currency ?? "USD",
    unit: "/night",
    subject: "hotel",
    google: typeof stay.deal_pct === "number" ? { kind: "pct", pct_below_usual: stay.deal_pct } : null,
    history,
    nearby: otherCheckIns.filter((o) => o.check_in !== stay.check_in && o.nightly_cents !== null).map((o) => ({ label: `checking in ${shortDate(o.check_in)}`, price_cents: o.nightly_cents! })),
  });
}

export const VERDICT_RANK: Record<DealVerdict, number> = { great: 3, good: 2, typical: 1, unknown: 0, high: -1 };

