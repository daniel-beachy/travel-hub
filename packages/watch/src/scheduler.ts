import type { SqlDriver } from "./driver.ts";
import { NothingToCheck } from "./errors.ts";
import { recordFailure, recordQuotes, SearchChanged } from "./record.ts";
import type { Alert, ProviderRegistry, Watch } from "./types.ts";
import { listWatches } from "./watches.ts";

export interface CheckOutcome {
  watch_id: number;
  label: string;
  status: "ok" | "error" | "skipped";
  provider?: string;
  quotes?: number;
  error?: string;
  alerts: number;
}

export interface RunResult {
  outcomes: CheckOutcome[];
  alerts: Alert[];
  /** Watches that recorded new prices, so layers can react (e.g. re-rank a trip). */
  touched: Watch[];
}

/**
 * Check every due watch (or the given ones, due or not), one at a time.
 * A provider failure is recorded on its watch and never stops the run.
 */
export async function runChecks(
  db: SqlDriver,
  providers: ProviderRegistry,
  opts: { now: () => Date; ids?: number[]; namespace?: string; log?: (line: string) => void },
): Promise<RunResult> {
  const all = await listWatches(db, { namespace: opts.namespace, activeOnly: !opts.ids });
  const nowIso = opts.now().toISOString();
  const selected = opts.ids ? all.filter((w) => opts.ids!.includes(w.id)) : all.filter((w) => !w.next_check_at || w.next_check_at <= nowIso);
  const result: RunResult = { outcomes: [], alerts: [], touched: [] };
  for (const watch of selected) {
    const provider = providers[watch.kind];
    if (!provider) {
      result.outcomes.push({ watch_id: watch.id, label: watch.label, status: "skipped", error: `No provider for kind "${watch.kind}"`, alerts: 0 });
      continue;
    }
    const startedAt = opts.now().toISOString();
    opts.log?.(`checking ${watch.id} ${watch.label}`);
    try {
      const run = await provider(watch.params, {});
      const { alerts } = await recordQuotes(db, watch, { ...run, started_at: startedAt }, opts.now());
      result.alerts.push(...alerts);
      result.touched.push(watch);
      result.outcomes.push({ watch_id: watch.id, label: watch.label, status: "ok", provider: run.provider, quotes: run.quotes.length, alerts: alerts.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof SearchChanged || err instanceof NothingToCheck) {
        result.outcomes.push({ watch_id: watch.id, label: watch.label, status: "skipped", error: msg, alerts: 0 });
        opts.log?.(`  skipped: ${msg}`);
        continue;
      }
      opts.log?.(`  failed: ${msg}`);
      const alert = await recordFailure(db, watch, msg, startedAt, opts.now());
      if (alert) result.alerts.push(alert);
      result.outcomes.push({ watch_id: watch.id, label: watch.label, status: "error", error: msg, alerts: alert ? 1 : 0 });
    }
  }
  return result;
}
