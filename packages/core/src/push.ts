import { type Alert, addAlert, InvalidInput, type SqlDriver } from "@travel-hub/watch";
import { type Deps, NAMESPACE } from "./deps.ts";

/** Most agent pushes in 24 hours; a guard against a loop, not a budget. */
export const AGENT_PUSHES_PER_DAY = 12;

export interface AgentPush {
  title: string;
  message: string;
  /** What tapping the notification opens (http, https or claude:// link). */
  click?: string;
  /** ntfy priority 1–5 (default 4: a judged alert worth a look). */
  priority?: number;
  tags?: string[];
}

/**
 * Send one push to the owner's phone through the hub's ntfy topic, for an agent
 * that judged something worth it (the daily deal watcher). The topic stays in
 * the Keychain; the agent never sees it. Each push is kept as an `agent_push`
 * alert so it shows in the dashboard and in list_alerts.
 */
export async function sendAgentPush(deps: Pick<Deps, "db" | "notifier" | "now">, p: AgentPush, source = "agent"): Promise<Alert> {
  const title = p.title?.trim();
  const message = p.message?.trim();
  if (!title) throw new InvalidInput("title is required");
  if (!message) throw new InvalidInput("message is required");
  if (title.length > 120) throw new InvalidInput("title must be 120 characters or fewer");
  if (message.length > 1500) throw new InvalidInput("message must be 1500 characters or fewer");
  if (p.click !== undefined && !/^(https?|claude):\/\//.test(p.click)) throw new InvalidInput("click must be an http(s) or claude:// link");
  const priority = p.priority ?? 4;
  if (!Number.isInteger(priority) || priority < 1 || priority > 5) throw new InvalidInput("priority must be 1–5");
  if (!deps.notifier) throw new InvalidInput("Phone notifications aren't set up on this Mac. The owner runs: npm run th -- notify setup");
  const now = deps.now();
  const recent = await recentAgentPushes(deps.db, now);
  if (recent >= AGENT_PUSHES_PER_DAY) throw new InvalidInput(`Already ${recent} agent pushes in the last 24 hours; that looks like a loop. Nothing sent.`);
  const alert = await addAlert(deps.db, { namespace: NAMESPACE, kind: "agent_push", title, message, data: { click: p.click ?? null, priority, source } }, now);
  try {
    await deps.notifier.send({ title, message, click: p.click, priority, tags: p.tags ?? ["mag"] });
    await deps.db.run("UPDATE alerts SET notified_at = ? WHERE id = ?", [now.toISOString(), alert.id]);
    return { ...alert, notified_at: now.toISOString() };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Not retried later: a judged message can go stale. The agent can send again.
    await deps.db.run("UPDATE alerts SET notify_error = ?, push_skipped = 'send failed' WHERE id = ?", [msg, alert.id]);
    throw new Error(`The push didn't go out: ${msg}`);
  }
}

/** Pushes agents caused in the last 24 hours: their own, and findings they called urgent. */
export async function recentAgentPushes(db: SqlDriver, now: Date): Promise<number> {
  const since = new Date(now.getTime() - 86400_000).toISOString();
  const rows = await db.all<{ n: number }>("SELECT COUNT(*) AS n FROM alerts WHERE kind IN ('agent_push', 'urgent_finding') AND created_at >= ? AND notified_at IS NOT NULL", [since]);
  return rows[0]?.n ?? 0;
}
