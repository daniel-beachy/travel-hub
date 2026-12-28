import { first, type SqlDriver, type SqlValue } from "./driver.ts";
import { InvalidInput, NotFound } from "./errors.ts";
import type { SeriesRow, SeriesTarget, Watch } from "./types.ts";

interface WatchDbRow extends Omit<Watch, "params" | "active" | "wanted" | "paused"> {
  params: string;
  active: number;
  paused: number;
}

export function rowToWatch(r: WatchDbRow): Watch {
  return { ...r, params: JSON.parse(r.params), active: r.active === 1 && r.paused === 0, wanted: r.active === 1, paused: r.paused === 1 };
}

export interface WatchInput {
  namespace: string;
  kind: string;
  label: string;
  params: Record<string, unknown>;
  owner_ref?: string | null;
  interval_minutes: number;
  target_cents?: number | null;
  min_drop_cents?: number | null;
  min_drop_pct?: number | null;
  /** Whether its owner (a trip) wants it checked. Never touches a pause. */
  active?: boolean;
  /** Why it isn't wanted, if `active` is false. */
  off_reason?: string | null;
  /** The params that decide what a price means (e.g. "passengers"). When one changes, older prices stop counting. */
  terms?: string[];
}

const offReason = (input: WatchInput) => (input.active === false ? (input.off_reason ?? null) : null);

export async function getWatch(db: SqlDriver, id: number): Promise<Watch> {
  const r = await first<WatchDbRow>(db, "SELECT * FROM watches WHERE id = ?", [id]);
  if (!r) throw new NotFound(`No watch ${id}`);
  return rowToWatch(r);
}

export async function listWatches(db: SqlDriver, filter: { namespace?: string; ownerPrefix?: string; activeOnly?: boolean } = {}): Promise<Watch[]> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (filter.namespace) {
    where.push("namespace = ?");
    params.push(filter.namespace);
  }
  if (filter.ownerPrefix) {
    where.push("owner_ref LIKE ?");
    params.push(`${filter.ownerPrefix}%`);
  }
  if (filter.activeOnly) where.push("active = 1 AND paused = 0");
  const rows = await db.all<WatchDbRow>(`SELECT * FROM watches ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id`, params);
  return rows.map(rowToWatch);
}

/** JSON with sorted keys, so the same value always reads the same. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? "";
}

/**
 * What a watch prices has changed, so its recorded prices no longer compare with the next ones:
 * forget every series' latest, low and high (the observations stay on record).
 */
export async function restartPrices(db: SqlDriver, id: number, now: Date): Promise<void> {
  await db.run("UPDATE watches SET prices_from = ? WHERE id = ?", [now.toISOString(), id]);
  await db.run(
    `UPDATE series SET last_price_cents = NULL, last_detail = NULL, last_url = NULL, low_cents = NULL, low_at = NULL, high_cents = NULL, observations = 0, priced = 0, low_alerted_cents = NULL,
       target_alerted_cents = NULL, target_alerted_price_cents = NULL
     WHERE watch_id = ?`,
    [id],
  );
}

/** The later of a watch's `prices_from` and another start: prices before it don't compare. */
export function pricesSince(watch: Pick<Watch, "prices_from">, sinceIso?: string): string | undefined {
  if (!watch.prices_from) return sinceIso;
  return sinceIso && sinceIso > watch.prices_from ? sinceIso : watch.prices_from;
}

/**
 * Create a watch, or update the one with the same owner_ref. A change to
 * params makes it due now; prices already recorded are kept, and keep counting
 * unless one of `terms` changed.
 */
export async function upsertWatch(db: SqlDriver, input: WatchInput, now: Date): Promise<Watch> {
  if (!(input.interval_minutes >= 15)) throw new InvalidInput("interval_minutes must be at least 15");
  const ts = now.toISOString();
  const existing = input.owner_ref
    ? await first<WatchDbRow>(db, "SELECT * FROM watches WHERE namespace = ? AND owner_ref = ?", [input.namespace, input.owner_ref])
    : undefined;
  const params = JSON.stringify(input.params);
  if (existing) {
    const changed = existing.params !== params;
    await db.run(
      `UPDATE watches SET kind = ?, label = ?, params = ?, interval_minutes = ?, min_drop_cents = ?, min_drop_pct = ?,
         active = ?, off_reason = ?, updated_at = ?, next_check_at = CASE WHEN ? THEN ? ELSE next_check_at END
       WHERE id = ?`,
      [
        input.kind,
        input.label,
        params,
        input.interval_minutes,
        input.min_drop_cents ?? null,
        input.min_drop_pct ?? null,
        input.active === false ? 0 : 1,
        offReason(input),
        ts,
        changed ? 1 : 0,
        ts,
        existing.id,
      ],
    );
    const old = JSON.parse(existing.params) as Record<string, unknown>;
    if ((input.terms ?? []).some((t) => canonical(old[t]) !== canonical(input.params[t]))) await restartPrices(db, existing.id, now);
    if (input.target_cents !== undefined) await db.run("UPDATE watches SET target_cents = ? WHERE id = ?", [input.target_cents, existing.id]);
    return getWatch(db, existing.id);
  }
  await db.run(
    `INSERT INTO watches (namespace, kind, label, params, owner_ref, interval_minutes, target_cents, min_drop_cents, min_drop_pct, active, off_reason, created_at, updated_at, next_check_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.namespace,
      input.kind,
      input.label,
      params,
      input.owner_ref ?? null,
      input.interval_minutes,
      input.target_cents ?? null,
      input.min_drop_cents ?? null,
      input.min_drop_pct ?? null,
      input.active === false ? 0 : 1,
      offReason(input),
      ts,
      ts,
      ts,
    ],
  );
  const row = await first<{ id: number }>(db, "SELECT last_insert_rowid() AS id");
  return getWatch(db, row!.id);
}

export async function setTarget(db: SqlDriver, id: number, targetCents: number | null, now: Date): Promise<Watch> {
  await getWatch(db, id);
  await db.run("UPDATE watches SET target_cents = ?, updated_at = ? WHERE id = ?", [targetCents, now.toISOString(), id]);
  return getWatch(db, id);
}

/**
 * Set, change or clear (target_cents null) a target on one series of a watch,
 * or on every series matching a pattern ending in "*" (e.g. "PDX-CUN-*").
 */
export async function setSeriesTarget(db: SqlDriver, watchId: number, pattern: string, targetCents: number | null, note: string | null, now: Date): Promise<SeriesTarget[]> {
  await getWatch(db, watchId);
  const p = pattern.trim();
  if (!p || p === "*") throw new InvalidInput("series must name a series, or a prefix ending in * (use the watch target for every series)");
  if (targetCents === null) await db.run("DELETE FROM series_targets WHERE watch_id = ? AND pattern = ?", [watchId, p]);
  else
    await db.run(
      `INSERT INTO series_targets (watch_id, pattern, target_cents, note, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(watch_id, pattern) DO UPDATE SET target_cents = excluded.target_cents, note = excluded.note`,
      [watchId, p, targetCents, note, now.toISOString()],
    );
  return listSeriesTargets(db, watchId);
}

export async function listSeriesTargets(db: SqlDriver, watchId?: number): Promise<SeriesTarget[]> {
  return watchId === undefined
    ? db.all<SeriesTarget>("SELECT * FROM series_targets ORDER BY watch_id, pattern")
    : db.all<SeriesTarget>("SELECT * FROM series_targets WHERE watch_id = ? ORDER BY pattern", [watchId]);
}

/** The owner pauses or resumes a watch. A resumed one is due now, if what it belongs to still wants it. */
export async function setPaused(db: SqlDriver, id: number, paused: boolean, now: Date): Promise<Watch> {
  return setFlag(db, id, "paused", paused, !paused, now);
}

/** What a watch belongs to (a trip) wants it checked, or no longer does. A pause stays as it is. */
export async function setWanted(db: SqlDriver, id: number, wanted: boolean, now: Date, why: string | null = null): Promise<Watch> {
  await db.run("UPDATE watches SET off_reason = ? WHERE id = ?", [wanted ? null : why, id]);
  return setFlag(db, id, "active", wanted, wanted, now);
}

async function setFlag(db: SqlDriver, id: number, column: "paused" | "active", value: boolean, due: boolean, now: Date): Promise<Watch> {
  await getWatch(db, id);
  const ts = now.toISOString();
  await db.run(`UPDATE watches SET ${column} = ?, updated_at = ?, next_check_at = CASE WHEN ? THEN ? ELSE next_check_at END WHERE id = ?`, [value ? 1 : 0, ts, due ? 1 : 0, ts, id]);
  return getWatch(db, id);
}

/** Deactivate watches of an owner prefix that are not in `keep` (e.g. a leg removed from a trip). */
export async function retireWatches(db: SqlDriver, namespace: string, ownerPrefix: string, keep: string[], now: Date): Promise<number> {
  const rows = await db.all<{ id: number; owner_ref: string }>("SELECT id, owner_ref FROM watches WHERE namespace = ? AND owner_ref LIKE ? AND active = 1", [
    namespace,
    `${ownerPrefix}%`,
  ]);
  let n = 0;
  for (const r of rows) {
    if (keep.includes(r.owner_ref)) continue;
    await db.run("UPDATE watches SET active = 0, off_reason = NULL, updated_at = ? WHERE id = ?", [now.toISOString(), r.id]);
    n++;
  }
  return n;
}

interface SeriesDbRow extends Omit<SeriesRow, "last_detail"> {
  last_detail: string | null;
}

export async function listSeries(db: SqlDriver, watchId: number): Promise<SeriesRow[]> {
  const rows = await db.all<SeriesDbRow>("SELECT * FROM series WHERE watch_id = ? ORDER BY series", [watchId]);
  return rows.map((r) => ({ ...r, last_detail: r.last_detail ? JSON.parse(r.last_detail) : null }));
}

export interface HistoryPoint {
  observed_at: string;
  price_cents: number | null;
}

export async function seriesHistory(db: SqlDriver, watchId: number, series: string, sinceIso?: string): Promise<HistoryPoint[]> {
  return db.all<HistoryPoint>(
    `SELECT observed_at, price_cents FROM observations WHERE watch_id = ? AND series = ? ${sinceIso ? "AND observed_at >= ?" : ""} ORDER BY observed_at`,
    sinceIso ? [watchId, series, sinceIso] : [watchId, series],
  );
}

/** Settings are small JSON values keyed by name. */
export async function getSetting<T>(db: SqlDriver, key: string): Promise<T | undefined> {
  const r = await first<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", [key]);
  return r ? (JSON.parse(r.value) as T) : undefined;
}

export async function setSetting(db: SqlDriver, key: string, value: unknown): Promise<void> {
  await db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, JSON.stringify(value)]);
}
