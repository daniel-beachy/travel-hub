import { addAlert } from "./alerts.ts";
import { first, type SqlDriver } from "./driver.ts";
import type { Alert, Watch } from "./types.ts";
import { listWatches } from "./watches.ts";

/**
 * How well each watch's checks are going: failures, stale watches, and checks
 * that suddenly return far fewer results than usual (a provider quietly breaking
 * often looks like that before it errors).
 */

export type HealthLevel = "ok" | "warn" | "bad" | "paused";

export interface CheckPoint {
  id: number;
  started_at: string;
  status: string;
  /** Results the check returned (routes × days, or hotels × dates). */
  results: number;
  /** Results with a price. */
  priced: number;
  error: string | null;
  /** Searches that failed though the check went on. */
  failed: number;
  /** Searches the check set out to make; null for checks from before this was recorded. */
  searches: number | null;
}

export interface WatchHealth {
  watch: Pick<Watch, "id" | "kind" | "label" | "owner_ref" | "active" | "interval_minutes" | "last_checked_at" | "next_check_at" | "last_error" | "consecutive_errors">;
  level: HealthLevel;
  /** Plain reasons for anything not ok. */
  reasons: string[];
  last_ok_at: string | null;
  /** The latest successful check's results, and the usual (median of the ones before it). */
  results: number | null;
  usual_results: number | null;
  priced: number | null;
  usual_priced: number | null;
  /** Newest last. */
  history: CheckPoint[];
}

/** A drop to this share of the usual count or below is flagged. */
export const DROP_WARN = 0.6;
/** Watches that track text, not prices: a check without prices is normal for them. */
const UNPRICED_KINDS = new Set(["page"]);
const HISTORY = 20;
/** Failed searches in this many checks in a row are more than a hiccup. */
export const FAILED_WARN_CHECKS = 3;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/**
 * The usual count, scaled to the searches this check made: a trip's dates pass one by one, and a changed trip
 * searches more or fewer of them.
 */
function usualFor(last: CheckPoint, before: CheckPoint[], count: (c: CheckPoint) => number): number | null {
  return median(before.map((c) => (last.searches && c.searches ? Math.round((count(c) * last.searches) / c.searches) : count(c))));
}

export async function checkHistory(db: SqlDriver, watchId: number, limit = HISTORY): Promise<CheckPoint[]> {
  const rows = await db.all<CheckPoint>(
    `SELECT c.id, c.started_at, c.status, c.series_count AS results, c.error, c.searches, COALESCE(json_array_length(c.failed), 0) AS failed,
       (SELECT count(*) FROM observations o WHERE o.check_id = c.id AND o.price_cents IS NOT NULL) AS priced
     FROM checks c WHERE c.watch_id = ? ORDER BY c.id DESC LIMIT ?`,
    [watchId, limit],
  );
  return rows.reverse();
}

export function judgeWatch(w: Watch, history: CheckPoint[], now: Date): WatchHealth {
  const ok = history.filter((c) => c.status === "ok");
  const last = ok.at(-1) ?? null;
  const before = ok.slice(0, -1).slice(-10);
  const usual = last && usualFor(last, before, (c) => c.results);
  const usualPriced = last && usualFor(last, before, (c) => c.priced);
  const reasons: string[] = [];
  let level: HealthLevel = "ok";
  const raise = (l: "warn" | "bad", why: string) => {
    reasons.push(why);
    if (l === "bad" || level === "ok") level = l;
  };

  if (!w.active) {
    level = "paused";
    if (w.off_reason) reasons.push(w.off_reason);
  }
  else {
    if (w.consecutive_errors >= 2) raise("bad", `${w.consecutive_errors} failed checks in a row${w.last_error ? `: ${w.last_error.slice(0, 140)}` : ""}`);
    else if (w.consecutive_errors === 1) raise("warn", `The last check failed${w.last_error ? `: ${w.last_error.slice(0, 140)}` : ""}`);
    const age = w.last_checked_at ? (now.getTime() - Date.parse(w.last_checked_at)) / 60_000 : null;
    if (age === null) raise("warn", "Never checked yet");
    else if (age > w.interval_minutes * 3 + 60) raise("bad", `No check for ${Math.round(age / 60)} hours (due every ${Math.round(w.interval_minutes / 60)})`);
    else if (age > w.interval_minutes * 2 + 30) raise("warn", `Late: last checked ${Math.round(age / 60)} hours ago (due every ${Math.round(w.interval_minutes / 60)})`);
    if (last?.failed) {
      const streak = ok.length - 1 - ok.findLastIndex((c) => !c.failed);
      const what = `${last.failed} search${last.failed === 1 ? "" : "es"} failed in the last check`;
      if (streak >= FAILED_WARN_CHECKS) raise("warn", `${what}, and some have in each of the last ${streak}`);
      else reasons.push(`${what}; older prices stand in for now`);
    }
    if (last) {
      if (last.results === 0) raise("bad", "The last check returned no results at all");
      else if (usual && last.results <= usual * DROP_WARN) raise("warn", `Fewer results than usual: ${last.results} against about ${usual}`);
      if (last.results > 0 && last.priced === 0 && !UNPRICED_KINDS.has(w.kind)) raise("bad", "The last check returned results but no prices");
      else if (usualPriced && last.priced <= usualPriced * DROP_WARN) raise("warn", `Fewer prices than usual: ${last.priced} against about ${usualPriced}`);
    }
  }
  const { id, kind, label, owner_ref, active, interval_minutes, last_checked_at, next_check_at, last_error, consecutive_errors } = w;
  return {
    watch: { id, kind, label, owner_ref, active, interval_minutes, last_checked_at, next_check_at, last_error, consecutive_errors },
    level,
    reasons,
    last_ok_at: last?.started_at ?? null,
    results: last?.results ?? null,
    usual_results: usual,
    priced: last?.priced ?? null,
    usual_priced: usualPriced,
    history,
  };
}

export async function watchHealth(db: SqlDriver, opts: { namespace?: string; now: Date }): Promise<WatchHealth[]> {
  const out: WatchHealth[] = [];
  for (const w of await listWatches(db, { namespace: opts.namespace })) out.push(judgeWatch(w, await checkHistory(db, w.id), opts.now));
  const rank: Record<HealthLevel, number> = { bad: 0, warn: 1, ok: 2, paused: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || a.watch.id - b.watch.id);
}

/**
 * After checks: one `results_drop` alert per watch per day when its two latest
 * successful checks both came back far below usual (or empty). Errors already
 * raise `watch_error` on their own.
 */
export async function resultDropAlerts(db: SqlDriver, watches: Watch[], now: Date): Promise<Alert[]> {
  const out: Alert[] = [];
  for (const w of watches) {
    const ok = (await checkHistory(db, w.id, 14)).filter((c) => c.status === "ok");
    if (ok.length < 4) continue;
    const [a, b] = ok.slice(-2);
    const usual = b ? usualFor(b, ok.slice(0, -2), (c) => c.results) : null;
    if (!usual || !a || !b) continue;
    const low = (c: CheckPoint) => c.results === 0 || c.results <= (usualFor(c, ok.slice(0, -2), (x) => x.results) ?? 0) * DROP_WARN || (c.results > 0 && c.priced === 0 && !UNPRICED_KINDS.has(w.kind));
    if (!low(a) || !low(b)) continue;
    const since = new Date(now.getTime() - 86400_000).toISOString();
    const recent = await first(db, "SELECT id FROM alerts WHERE watch_id = ? AND kind = 'results_drop' AND created_at >= ?", [w.id, since]);
    if (recent) continue;
    out.push(
      await addAlert(
        db,
        {
          namespace: w.namespace,
          watch_id: w.id,
          owner_ref: w.owner_ref,
          kind: "results_drop",
          title: `Fewer results: ${w.label}`,
          message: `The last two checks returned ${a.results} and ${b.results} results (${a.priced} and ${b.priced} priced) against about ${usual} usually. The price source may be breaking.`,
          data: { results: [a.results, b.results], priced: [a.priced, b.priced], usual },
        },
        now,
      ),
    );
  }
  return out;
}
