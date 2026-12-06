import type { DropRule } from "./types.ts";

/** True when `next` is below `previous` by at least both thresholds. */
export function isMeaningfulDrop(previous: number, next: number, rule: DropRule): boolean {
  if (!(next < previous)) return false;
  const drop = previous - next;
  return drop >= rule.min_drop_cents && (drop / previous) * 100 >= rule.min_drop_pct;
}

export interface SeriesBefore {
  low_cents: number | null;
  last_price_cents: number | null;
  observations: number;
}

export type RuleHit =
  | { kind: "new_low"; previous_low_cents: number; price_cents: number }
  | { kind: "below_target"; target_cents: number; price_cents: number };

/**
 * Which rules a new price trips for one series. The first observation of a
 * series never alerts as a new low: there is nothing to compare it with.
 */
export function evaluateSeries(before: SeriesBefore | undefined, price: number | null, target: number | null, rule: DropRule): RuleHit[] {
  if (price === null) return [];
  const hits: RuleHit[] = [];
  if (before && before.observations > 0 && before.low_cents !== null && isMeaningfulDrop(before.low_cents, price, rule)) {
    hits.push({ kind: "new_low", previous_low_cents: before.low_cents, price_cents: price });
  }
  if (target !== null && price <= target) {
    const wasAbove = !before || before.last_price_cents === null || before.last_price_cents > target;
    if (wasAbove) hits.push({ kind: "below_target", target_cents: target, price_cents: price });
  }
  return hits;
}

export function formatMoney(cents: number, currency = "USD"): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.round(abs / 100).toLocaleString("en-US");
  return `${sign}${currency === "USD" ? "$" : `${currency} `}${whole}`;
}
