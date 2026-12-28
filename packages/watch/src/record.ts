import { addAlert } from "./alerts.ts";
import { first, type SqlDriver } from "./driver.ts";
import { evaluateSeries, formatMoney, nextLowAlerted, type SeriesBefore, targetFor } from "./rules.ts";
import { type Alert, DEFAULT_DROP, type DropRule, type Quote, type Watch } from "./types.ts";
import { listSeriesTargets } from "./watches.ts";

export function dropRuleFor(watch: Watch, fallback: DropRule = DEFAULT_DROP): DropRule {
  return {
    min_drop_cents: watch.min_drop_cents ?? fallback.min_drop_cents,
    min_drop_pct: watch.min_drop_pct ?? fallback.min_drop_pct,
    min_history: fallback.min_history,
  };
}

/** The search was changed while a check of it was running, so what it found answers an old question. */
export class SearchChanged extends Error {}

/**
 * Record one successful check: a row per quote, the series cache, and any
 * alerts the new prices trip. Runs in one transaction.
 */
export async function recordQuotes(
  db: SqlDriver,
  watch: Watch,
  run: { provider: string; quotes: Quote[]; failed?: string[]; searches?: number; started_at: string },
  now: Date,
): Promise<{ check_id: number; alerts: Alert[] }> {
  const ts = now.toISOString();
  return db.transaction(async () => {
    const current = await first<{ prices_from: string | null }>(db, "SELECT prices_from FROM watches WHERE id = ?", [watch.id]);
    if ((current?.prices_from ?? null) !== watch.prices_from) throw new SearchChanged("The search changed while it was being checked; the next check prices the new one");
    await db.run("INSERT INTO checks (watch_id, started_at, finished_at, status, provider, series_count, failed, searches) VALUES (?, ?, ?, 'ok', ?, ?, ?, ?)", [
      watch.id,
      run.started_at,
      ts,
      run.provider,
      run.quotes.length,
      run.failed?.length ? JSON.stringify(run.failed) : null,
      run.searches ?? null,
    ]);
    const check = await first<{ id: number }>(db, "SELECT last_insert_rowid() AS id");
    const checkId = check!.id;
    const rule = dropRuleFor(watch);
    const targets = await listSeriesTargets(db, watch.id);
    const alerts: Alert[] = [];
    for (const q of run.quotes) {
      const before = await first<SeriesBefore & { label: string | null }>(
        db,
        "SELECT low_cents, last_price_cents, priced, low_alerted_cents, target_alerted_cents, label FROM series WHERE watch_id = ? AND series = ?",
        [watch.id, q.series],
      );
      const detail = q.detail === undefined ? null : JSON.stringify(q.detail);
      await db.run("INSERT INTO observations (watch_id, check_id, series, observed_at, price_cents, currency, detail, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
        watch.id,
        checkId,
        q.series,
        ts,
        q.price_cents,
        q.currency,
        detail,
        q.url ?? null,
      ]);
      await db.run(
        `INSERT INTO series (watch_id, series, label, currency, first_seen_at, last_seen_at, last_price_cents, last_detail, last_url, low_cents, low_at, high_cents, observations, priced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(watch_id, series) DO UPDATE SET
           label = COALESCE(excluded.label, series.label),
           currency = excluded.currency,
           last_seen_at = excluded.last_seen_at,
           last_price_cents = excluded.last_price_cents,
           last_detail = excluded.last_detail,
           last_url = excluded.last_url,
           low_at = CASE WHEN excluded.low_cents IS NOT NULL AND (series.low_cents IS NULL OR excluded.low_cents < series.low_cents) THEN excluded.low_at ELSE series.low_at END,
           low_cents = CASE WHEN excluded.low_cents IS NOT NULL AND (series.low_cents IS NULL OR excluded.low_cents < series.low_cents) THEN excluded.low_cents ELSE series.low_cents END,
           high_cents = CASE WHEN excluded.high_cents IS NOT NULL AND (series.high_cents IS NULL OR excluded.high_cents > series.high_cents) THEN excluded.high_cents ELSE series.high_cents END,
           observations = series.observations + 1,
           priced = series.priced + excluded.priced`,
        [
          watch.id,
          q.series,
          q.label ?? null,
          q.currency,
          ts,
          ts,
          q.price_cents,
          detail,
          q.url ?? null,
          q.price_cents,
          q.price_cents === null ? null : ts,
          q.price_cents,
          q.price_cents === null ? 0 : 1,
        ],
      );
      const label = q.label ?? before?.label ?? q.series;
      const target = targetFor(q.series, targets, watch.target_cents);
      // A quiet series (a hotel off the shortlist) still trips a target set on it specifically.
      const hits = evaluateSeries(before, q.price_cents, target?.target_cents ?? null, rule).filter((h) => !q.quiet || (h.kind === "below_target" && target?.series_specific));
      const low = nextLowAlerted(before, q.price_cents, { alerted: hits.some((h) => h.kind === "new_low"), quiet: !!q.quiet, rule });
      if (low !== (before?.low_alerted_cents ?? null)) await db.run("UPDATE series SET low_alerted_cents = ? WHERE watch_id = ? AND series = ?", [low, watch.id, q.series]);
      const reached = hits.find((h) => h.kind === "below_target");
      if (reached) await setAlerted(db, watch.id, q.series, reached.target_cents, reached.price_cents);
      // Only a real price above the target makes it ready to alert again; a check that found none says nothing.
      else if (before?.target_alerted_cents != null && q.price_cents !== null && q.price_cents > (target?.target_cents ?? 0)) await setAlerted(db, watch.id, q.series, null, null);
      for (const hit of hits) {
        if (hit.kind === "new_low") {
          alerts.push(
            await addAlert(
              db,
              {
                namespace: watch.namespace,
                watch_id: watch.id,
                series: q.series,
                owner_ref: watch.owner_ref,
                kind: "new_low",
                title: `New low: ${label}`,
                message: `${formatMoney(hit.price_cents, q.currency)} (was ${formatMoney(hit.previous_low_cents, q.currency)})`,
                data: { ...hit, url: q.url ?? null, watch_label: watch.label },
              },
              now,
            ),
          );
        } else {
          alerts.push(
            await addAlert(
              db,
              {
                namespace: watch.namespace,
                watch_id: watch.id,
                series: q.series,
                owner_ref: watch.owner_ref,
                kind: "below_target",
                title: `Under target: ${label}`,
                message: `${formatMoney(hit.price_cents, q.currency)} (target ${formatMoney(hit.target_cents, q.currency)}${target?.note ? `: ${target.note}` : ""})`,
                data: { ...hit, url: q.url ?? null, watch_label: watch.label, target_note: target?.note ?? null, series_target: target?.series_specific ?? false },
              },
              now,
            ),
          );
        }
      }
    }
    const next = new Date(now.getTime() + watch.interval_minutes * 60_000).toISOString();
    await db.run("UPDATE watches SET last_checked_at = ?, next_check_at = ?, last_error = NULL, consecutive_errors = 0 WHERE id = ?", [ts, next, watch.id]);
    return { check_id: checkId, alerts };
  });
}

const setAlerted = (db: SqlDriver, watchId: number, series: string, target: number | null, price: number | null) =>
  db.run("UPDATE series SET target_alerted_cents = ?, target_alerted_price_cents = ? WHERE watch_id = ? AND series = ?", [target, price, watchId, series]);

/** After this many failures in a row, a watch raises one `watch_error` alert. */
export const ERROR_ALERT_AFTER = 3;

/**
 * Record a failed check. Retries sooner than the normal interval (but backs
 * off), and raises one alert when failures reach ERROR_ALERT_AFTER.
 */
export async function recordFailure(db: SqlDriver, watch: Watch, err: string, startedAt: string, now: Date): Promise<Alert | null> {
  const ts = now.toISOString();
  const failures = watch.consecutive_errors + 1;
  const retryMinutes = Math.min(watch.interval_minutes, 30 * 2 ** (failures - 1));
  await db.run("INSERT INTO checks (watch_id, started_at, finished_at, status, error) VALUES (?, ?, ?, 'error', ?)", [watch.id, startedAt, ts, err.slice(0, 2000)]);
  await db.run("UPDATE watches SET last_checked_at = ?, next_check_at = ?, last_error = ?, consecutive_errors = ? WHERE id = ?", [
    ts,
    new Date(now.getTime() + retryMinutes * 60_000).toISOString(),
    err.slice(0, 500),
    failures,
    watch.id,
  ]);
  if (failures !== ERROR_ALERT_AFTER) return null;
  return addAlert(
    db,
    {
      namespace: watch.namespace,
      watch_id: watch.id,
      owner_ref: watch.owner_ref,
      kind: "watch_error",
      title: `Check failing: ${watch.label}`,
      message: `${failures} failures in a row. Last error: ${err.slice(0, 160)}`,
      data: { error: err.slice(0, 500) },
    },
    now,
  );
}
