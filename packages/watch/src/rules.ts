import { type DropRule, MIN_HISTORY_FOR_LOW } from "./types.ts";

/** True when `next` is below `previous` by at least both thresholds. */
export function isMeaningfulDrop(previous: number, next: number, rule: DropRule): boolean {
  if (!(next < previous)) return false;
  const drop = previous - next;
  return drop >= rule.min_drop_cents && (drop / previous) * 100 >= rule.min_drop_pct;
}

export interface SeriesBefore {
  low_cents: number | null;
  last_price_cents: number | null;
  /** How many checks found a price. */
  priced: number;
  /**
   * The low the next one is measured from: the one last alerted, or the baseline's. A price that falls a little at
   * each check would otherwise take its own low down with it and never alert.
   */
  low_alerted_cents: number | null;
  /** The target this series last alerted for; forgotten once a real price is above the target. */
  target_alerted_cents?: number | null;
}

export type RuleHit =
  | { kind: "new_low"; previous_low_cents: number; price_cents: number }
  | { kind: "below_target"; target_cents: number; price_cents: number };

/** Does a target's pattern (one series, or a prefix ending in "*") cover this series? */
export const patternCovers = (pattern: string, series: string): boolean => (pattern.endsWith("*") ? series.startsWith(pattern.slice(0, -1)) : pattern === series);

/** Which target applies to a series: an exact one, else the longest matching "prefix*", else the watch's. */
export function targetFor(series: string, targets: { pattern: string; target_cents: number; note: string | null }[], watchTarget: number | null): { target_cents: number; note: string | null; series_specific: boolean } | null {
  const exact = targets.find((t) => t.pattern === series);
  if (exact) return { target_cents: exact.target_cents, note: exact.note, series_specific: true };
  const prefix = targets
    .filter((t) => t.pattern.endsWith("*") && patternCovers(t.pattern, series))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0];
  if (prefix) return { target_cents: prefix.target_cents, note: prefix.note, series_specific: true };
  return watchTarget === null ? null : { target_cents: watchTarget, note: null, series_specific: false };
}

/**
 * Which rules a new price trips for one series. A series' first prices
 * (rule.min_history, default 3) never alert as a new low: they are its baseline.
 * Checks that found no price don't count toward it.
 * A target alerts once while the price stays under it, however it got there.
 */
export function evaluateSeries(before: SeriesBefore | undefined, price: number | null, target: number | null, rule: DropRule): RuleHit[] {
  if (price === null) return [];
  const hits: RuleHit[] = [];
  const from = before?.low_alerted_cents ?? before?.low_cents ?? null;
  if (before && before.priced >= baselineOf(rule) && from !== null && price < before.low_cents! && isMeaningfulDrop(from, price, rule)) {
    hits.push({ kind: "new_low", previous_low_cents: from, price_cents: price });
  }
  if (target !== null && price <= target && before?.target_alerted_cents !== target) hits.push({ kind: "below_target", target_cents: target, price_cents: price });
  return hits;
}

const baselineOf = (rule: DropRule) => Math.max(1, rule.min_history ?? MIN_HISTORY_FOR_LOW);

/**
 * The low to measure the next one from, after recording `price`: this one if it alerted, else the same as before.
 * While the series is still settling its baseline, or is quiet and can't alert, it follows the low.
 */
export function nextLowAlerted(before: SeriesBefore | undefined, price: number | null, opts: { alerted: boolean; quiet: boolean; rule: DropRule }): number | null {
  if (price === null) return before?.low_alerted_cents ?? null;
  if (opts.alerted) return price;
  const low = Math.min(price, before?.low_cents ?? price);
  if (opts.quiet || !before || before.priced < baselineOf(opts.rule)) return low;
  return before.low_alerted_cents ?? low;
}

export function formatMoney(cents: number, currency = "USD"): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.round(abs / 100).toLocaleString("en-US");
  return `${sign}${currency === "USD" ? "$" : `${currency} `}${whole}`;
}
