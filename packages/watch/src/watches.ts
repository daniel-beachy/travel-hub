import { first, type SqlDriver, type SqlValue } from "./driver.ts";
import { InvalidInput, NotFound } from "./errors.ts";
import type { SeriesRow, SeriesTarget, Watch } from "./types.ts";

interface WatchDbRow extends Omit<Watch, "params" | "active"> {
  params: string;
  active: number;
}

export function rowToWatch(r: WatchDbRow): Watch {
  return { ...r, params: JSON.parse(r.params), active: r.active === 1 };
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
  active?: boolean;
}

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
  if (filter.activeOnly) where.push("active = 1");
  const rows = await db.all<WatchDbRow>(`SELECT * FROM watches ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id`, params);
  return rows.map(rowToWatch);
}

/**
 * Create a watch, or update the one with the same owner_ref. A change to
 * params makes it due now; prices already recorded are kept.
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
         active = ?, updated_at = ?, next_check_at = CASE WHEN ? THEN ? ELSE next_check_at END
       WHERE id = ?`,
      [
        input.kind,
        input.label,
        params,
        input.interval_minutes,
        input.min_drop_cents ?? null,
        input.min_drop_pct ?? null,
        input.active === false ? 0 : 1,
        ts,
        changed ? 1 : 0,
        ts,
        existing.id,
      ],
    );
    if (input.target_cents !== undefined) await db.run("UPDATE watches SET target_cents = ? WHERE id = ?", [input.target_cents, existing.id]);
    return getWatch(db, existing.id);
  }
  await db.run(
    `INSERT INTO watches (namespace, kind, label, params, owner_ref, interval_minutes, target_cents, min_drop_cents, min_drop_pct, active, created_at, updated_at, next_check_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

export async function setActive(db: SqlDriver, id: number, active: boolean, now: Date): Promise<Watch> {
  await getWatch(db, id);
  await db.run("UPDATE watches SET active = ?, updated_at = ?, next_check_at = CASE WHEN ? THEN ? ELSE next_check_at END WHERE id = ?", [
    active ? 1 : 0,
    now.toISOString(),
    active ? 1 : 0,
    now.toISOString(),
    id,
  ]);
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
    await db.run("UPDATE watches SET active = 0, updated_at = ? WHERE id = ?", [now.toISOString(), r.id]);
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
