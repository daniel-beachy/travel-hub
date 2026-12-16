import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { join } from "node:path";
import { type Deps, finishRun, getWake, planWakes, recordWake } from "@travel-hub/core";
import type { Alert } from "@travel-hub/watch";

/** Where the `claude` command line is, or null. */
export function claudeBin(): string | null {
  for (const p of [process.env.TH_CLAUDE_BIN, "/opt/homebrew/bin/claude", "/usr/local/bin/claude", join(process.env.HOME ?? "", ".local/bin/claude")]) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

/** Tools an early run may use without asking: the hub's tools, reading and writing notes, the brain's commit script, Mac Hub alerts. */
export const WAKE_TOOLS = ["mcp__travel-hub", "Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch", "Agent", "Bash(*/_system/commit.sh:*)", "Bash(*/MacHub:*)"];

/** Is the command line signed in? A tiny run that answers in a second or two. */
export function claudeSignedIn(bin: string): { ok: boolean; message: string } {
  const r = spawnSync(bin, ["-p", "Reply with OK.", "--output-format", "json"], { encoding: "utf8", timeout: 120_000 });
  try {
    const out = JSON.parse(r.stdout) as { is_error?: boolean; result?: string };
    return { ok: !out.is_error, message: out.result ?? "" };
  } catch {
    return { ok: false, message: (r.stderr || r.stdout || String(r.error ?? "no output")).trim().slice(0, 300) };
  }
}

export interface WakeStarted {
  trip: string;
  run_id: number;
  pid?: number;
  error?: string;
}

/**
 * After a check: start one trip lead run per planning trip whose tripwire fired (when turned on).
 * Each run starts detached in the trips folder and writes its output to logs/wake-<run>.log.
 */
export async function wakeTeam(deps: Deps, alerts: Alert[], opts: { tripsRoot: string | null; logs: string; log?: (s: string) => void }): Promise<WakeStarted[]> {
  const settings = await getWake(deps.db);
  if (!settings.enabled) return [];
  const plans = await planWakes(deps.db, alerts, deps.now(), settings);
  if (!plans.length) return [];
  const bin = claudeBin();
  const started: WakeStarted[] = [];
  for (const plan of plans) {
    const { run, prompt } = await recordWake(deps.db, plan, deps.now(), settings);
    const fail = async (error: string) => {
      await finishRun(deps.db, { run_id: run.id, status: "failed", summary: `Couldn't wake the team: ${error}` }, deps.now());
      started.push({ trip: plan.trip.slug, run_id: run.id, error });
      opts.log?.(`wake ${plan.trip.slug}: ${error}`);
    };
    if (!bin) {
      await fail("the claude command line isn't installed");
      continue;
    }
    if (!opts.tripsRoot) {
      await fail("no trips folder (TH_TRIPS_DIR)");
      continue;
    }
    try {
      const out = openSync(join(opts.logs, `wake-${run.id}.log`), "a");
      const child = spawn(bin, ["-p", prompt, "--allowedTools", ...WAKE_TOOLS], { cwd: opts.tripsRoot, detached: true, stdio: ["ignore", out, out] });
      child.unref();
      started.push({ trip: plan.trip.slug, run_id: run.id, pid: child.pid });
      opts.log?.(`woke the trip lead for ${plan.trip.slug} (run ${run.id}, pid ${child.pid})`);
    } catch (err) {
      await fail(err instanceof Error ? err.message : String(err));
    }
  }
  return started;
}
