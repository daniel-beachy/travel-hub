import { first, type SqlDriver, type SqlValue } from "./driver.ts";
import { NotFound } from "./errors.ts";
import type { Alert, NewAlert, Notifier } from "./types.ts";

interface AlertDbRow extends Omit<Alert, "data"> {
  data: string | null;
}

const toAlert = (r: AlertDbRow): Alert => ({ ...r, data: r.data ? JSON.parse(r.data) : null });

export async function addAlert(db: SqlDriver, a: NewAlert, now: Date): Promise<Alert> {
  await db.run(
    "INSERT INTO alerts (namespace, watch_id, series, owner_ref, kind, title, message, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [a.namespace, a.watch_id ?? null, a.series ?? null, a.owner_ref ?? null, a.kind, a.title, a.message, a.data === undefined ? null : JSON.stringify(a.data), now.toISOString()],
  );
  const r = await first<AlertDbRow>(db, "SELECT * FROM alerts WHERE id = last_insert_rowid()");
  return toAlert(r!);
}

export async function listAlerts(
  db: SqlDriver,
  filter: { namespace?: string; includeDismissed?: boolean; ownerPrefix?: string; limit?: number } = {},
): Promise<Alert[]> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (filter.namespace) {
    where.push("namespace = ?");
    params.push(filter.namespace);
  }
  if (!filter.includeDismissed) where.push("dismissed_at IS NULL");
  if (filter.ownerPrefix) {
    where.push("owner_ref LIKE ?");
    params.push(`${filter.ownerPrefix}%`);
  }
  params.push(filter.limit ?? 100);
  const rows = await db.all<AlertDbRow>(`SELECT * FROM alerts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, params);
  return rows.map(toAlert);
}

export async function dismissAlert(db: SqlDriver, id: number, now: Date): Promise<Alert> {
  const r = await first<AlertDbRow>(db, "SELECT * FROM alerts WHERE id = ?", [id]);
  if (!r) throw new NotFound(`No alert ${id}`);
  await db.run("UPDATE alerts SET dismissed_at = COALESCE(dismissed_at, ?) WHERE id = ?", [now.toISOString(), id]);
  return toAlert((await first<AlertDbRow>(db, "SELECT * FROM alerts WHERE id = ?", [id]))!);
}

/** Keep an alert on record without pushing it, saying why (e.g. "trip pushes only targets"). */
export async function skipPush(db: SqlDriver, ids: number[], reason: string): Promise<void> {
  for (const id of ids) await db.run("UPDATE alerts SET push_skipped = ? WHERE id = ? AND notified_at IS NULL", [reason, id]);
}

/** Add context a layer knows (e.g. a deal rating) to an alert before it's pushed. */
export async function updateAlert(db: SqlDriver, id: number, patch: { title?: string; message?: string; data?: unknown }): Promise<Alert> {
  const r = await first<AlertDbRow>(db, "SELECT * FROM alerts WHERE id = ?", [id]);
  if (!r) throw new NotFound(`No alert ${id}`);
  await db.run("UPDATE alerts SET title = ?, message = ?, data = ? WHERE id = ?", [
    patch.title ?? r.title,
    patch.message ?? r.message,
    patch.data === undefined ? r.data : JSON.stringify(patch.data),
    id,
  ]);
  return toAlert((await first<AlertDbRow>(db, "SELECT * FROM alerts WHERE id = ?", [id]))!);
}

/** Alerts created at or after a time, oldest first. */
export async function alertsSince(db: SqlDriver, sinceIso: string, filter: { namespace?: string; ownerPrefix?: string } = {}): Promise<Alert[]> {
  const where = ["created_at >= ?"];
  const params: SqlValue[] = [sinceIso];
  if (filter.namespace) {
    where.push("namespace = ?");
    params.push(filter.namespace);
  }
  if (filter.ownerPrefix) {
    where.push("owner_ref LIKE ?");
    params.push(`${filter.ownerPrefix}%`);
  }
  return (await db.all<AlertDbRow>(`SELECT * FROM alerts WHERE ${where.join(" AND ")} ORDER BY id`, params)).map(toAlert);
}

/**
 * Push every alert not yet sent, as one notification. Pushing never blocks
 * recording: a failure is kept on the alerts and retried next time.
 * Alerts older than two days are marked sent without pushing, so an outage
 * doesn't end in a flood of stale prices.
 */
export async function sendPendingAlerts(db: SqlDriver, notifier: Notifier | null, now: Date, opts: { click?: string } = {}): Promise<{ sent: number; error?: string }> {
  const pending = (await db.all<AlertDbRow>("SELECT * FROM alerts WHERE notified_at IS NULL AND dismissed_at IS NULL AND push_skipped IS NULL ORDER BY id")).map(toAlert);
  if (pending.length === 0) return { sent: 0 };
  const stale = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const fresh = pending.filter((a) => a.created_at >= stale);
  const staleIds = pending.filter((a) => a.created_at < stale).map((a) => a.id);
  for (const id of staleIds) await db.run("UPDATE alerts SET notified_at = ?, notify_error = 'skipped: stale' WHERE id = ?", [now.toISOString(), id]);
  if (fresh.length === 0) return { sent: 0 };
  if (!notifier) return { sent: 0, error: "No notifier set up" };
  const push = composePush(fresh);
  try {
    await notifier.send({ ...push, click: opts.click });
    for (const a of fresh) await db.run("UPDATE alerts SET notified_at = ?, notify_error = NULL WHERE id = ?", [now.toISOString(), a.id]);
    return { sent: fresh.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    for (const a of fresh) await db.run("UPDATE alerts SET notify_error = ? WHERE id = ?", [msg, a.id]);
    return { sent: 0, error: msg };
  }
}

const ORDER: Record<string, number> = { urgent_finding: -1, trip_best: 0, below_target: 1, deal: 2, new_low: 3, watch_error: 4, results_drop: 4, summary: 5 };

/** One push for many alerts: the most important first, then a line each. */
export function composePush(alerts: Alert[]): { title: string; message: string; tags: string[]; priority: number } {
  const sorted = [...alerts].sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9) || a.id - b.id);
  const top = sorted[0]!;
  const errorsOnly = sorted.every((a) => a.kind === "watch_error" || a.kind === "results_drop");
  const title = sorted.length === 1 ? top.title : `${top.title} (+${sorted.length - 1} more)`;
  const lines = sorted.slice(0, 12).map((a) => (sorted.length === 1 ? a.message : `• ${a.title}: ${a.message}`));
  if (sorted.length > 12) lines.push(`…and ${sorted.length - 12} more in Travel Hub`);
  const important = sorted.some((a) => a.kind === "urgent_finding" || a.kind === "trip_best" || a.kind === "below_target");
  return {
    title,
    message: lines.join("\n"),
    tags: [errorsOnly ? "warning" : "chart_with_downwards_trend"],
    priority: errorsOnly ? 2 : important ? 4 : 3,
  };
}
