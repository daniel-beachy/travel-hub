import { first, type SqlDriver } from "./driver.ts";
import type { SeriesRow, Watch } from "./types.ts";

/**
 * How long a price stands after the searches that would refresh it stop working: two days,
 * or three checks if that's longer.
 */
export const KEEP_PRICE_MS = 2 * 86400_000;
export const KEEP_PRICE_CHECKS = 3;

const keepMs = (w: Pick<Watch, "interval_minutes">) => Math.max(KEEP_PRICE_MS, KEEP_PRICE_CHECKS * w.interval_minutes * 60_000);

/** Does a failed search's name cover a series? It's the series itself, or the end of it after a "|" (every listing on those dates). */
export const covers = (failed: string, series: string): boolean => series === failed || series.endsWith(`|${failed}`);

export interface Freshness {
  /** The check it's judged by: the latest, or the latest up to the time asked about. Null before the first. */
  checked_at: string | null;
  /** Still a price to go by: seen in the latest search for it, or in one before a failure that hasn't lasted too long. */
  current(r: Pick<SeriesRow, "series" | "last_seen_at">): boolean;
  /** Not seen in the watch's latest check. */
  older(r: Pick<SeriesRow, "last_seen_at">): boolean;
  /**
   * The latest check missed some searches, and that's recent: the cheapest price may be one it didn't see.
   * Failures that have lasted longer than prices are kept are how things are, not a gap to wait out.
   */
  gaps: boolean;
}

interface CheckRow {
  finished_at: string;
  status: string;
  failed: string | null;
}

/**
 * Which of a watch's stored prices are still current. `listings`: each search returns whatever is on offer,
 * so a series a working search left out is gone; otherwise every series has a search of its own.
 * Ages count up to the watch's latest check, so a paused watch keeps its last prices.
 * `at`: judge as it stood then instead; the rows asked about need their last_seen_at from then.
 */
export async function priceFreshness(db: SqlDriver, watch: Watch, opts: { listings: boolean; at?: string }): Promise<Freshness> {
  const latest = opts.at === undefined ? watch.last_checked_at : ((await first<{ at: string | null }>(db, "SELECT MAX(finished_at) AS at FROM checks WHERE watch_id = ? AND finished_at <= ?", [watch.id, opts.at]))?.at ?? null);
  if (!latest) return { checked_at: null, current: () => true, older: () => false, gaps: false };
  const start = new Date(Date.parse(latest) - keepMs(watch)).toISOString();
  const checks = await db.all<CheckRow>("SELECT finished_at, status, failed FROM checks WHERE watch_id = ? AND finished_at >= ? AND finished_at <= ? AND finished_at >= ? ORDER BY finished_at DESC, id DESC", [
    watch.id,
    start,
    latest,
    watch.prices_from ?? "",
  ]);
  const ok = checks.filter((c) => c.status === "ok").map((c) => ({ at: c.finished_at, failed: c.failed ? (JSON.parse(c.failed) as string[]) : [] }));
  const missed = (c: CheckRow) => c.status !== "ok" || !!c.failed;
  const before = await db.all<{ id: number }>("SELECT id FROM checks WHERE watch_id = ? AND finished_at < ? AND finished_at >= ? LIMIT 1", [watch.id, start, watch.prices_from ?? ""]);
  return {
    checked_at: latest,
    current(r) {
      if (r.last_seen_at < start) return false;
      if (!opts.listings) return true;
      const answered = ok.find((c) => c.at <= r.last_seen_at || !c.failed.some((f) => covers(f, r.series)));
      return !answered || answered.at <= r.last_seen_at;
    },
    older: (r) => r.last_seen_at < latest,
    gaps: !!checks[0] && missed(checks[0]) && (before.length === 0 || !checks.every(missed)),
  };
}
