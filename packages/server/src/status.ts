import { listWatches } from "@travel-hub/watch";
import { NAMESPACE } from "@travel-hub/core";
import { type AppContext, subscribeUrl } from "./context.ts";
import { pyToolVersions } from "./pyTools.ts";
import { scheduleLoaded } from "./schedule.ts";

export async function hubStatus(ctx: AppContext): Promise<Record<string, unknown>> {
  const watches = await listWatches(ctx.deps.db, { namespace: NAMESPACE });
  const active = watches.filter((w) => w.active);
  const last = watches.reduce<string | null>((m, w) => (w.last_checked_at && (!m || w.last_checked_at > m) ? w.last_checked_at : m), null);
  const next = active.reduce<string | null>((m, w) => (w.next_check_at && (!m || w.next_check_at < m) ? w.next_check_at : m), null);
  return {
    data_dir: ctx.paths.root,
    schedule: { installed: await scheduleLoaded(), every_minutes: 30 },
    notifications: ctx.topic ? { configured: true, service: "ntfy", subscribe_url: subscribeUrl(ctx.topic), topic: ctx.topic } : { configured: false },
    price_tools: await pyToolVersions(),
    watches: { total: watches.length, active: active.length, failing: active.filter((w) => w.last_error).map((w) => ({ id: w.id, label: w.label, error: w.last_error })) },
    last_check_at: last,
    next_check_at: next,
  };
}

export async function sendTestPush(ctx: AppContext): Promise<void> {
  if (!ctx.deps.notifier) throw new Error("Phone notifications aren't set up. Run: npm run th -- notify setup");
  await ctx.deps.notifier.send({ title: "Travel Hub test", message: "Price alerts will arrive here.", tags: ["airplane"], priority: 3 });
}
