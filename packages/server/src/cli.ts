import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { allWork, changesSince, checkAndNotify, describeTrip, getTrip, getWake, getWorkRules, listTrips, loadRankInputs, NAMESPACE, rankTrip, saveTrip, sendAgentPush, setWake, setWorkRules, shortDate, tripGuide } from "@travel-hub/core";
import { formatMoney, listAlerts, listWatches } from "@travel-hub/watch";
import { type AppContext, openContext, subscribeUrl } from "./context.ts";
import { DEFAULT_GUIDE_DIR, guideFile, guideSyncDir, setGuideSyncDir, syncGuides, writeGuide } from "./guideFiles.ts";
import { APP_PATH, appBuildBlocker, buildDashboard, buildMacApp } from "./macApp.ts";
import { runMcpServer } from "./mcp.ts";
import { tripsRoot } from "./notebookStore.ts";
import { NTFY_TOPIC_KEY, newTopic, ntfyNotifier } from "./ntfy.ts";
import { installPyTools, pyToolVersions } from "./pyTools.ts";
import { claudeAddArgs, defaultPlistOptions, installSchedule, registerWithClaudeCode, scheduleLoaded, uninstallSchedule } from "./schedule.ts";
import { DEFAULT_PORT, startServer } from "./serve.ts";
import { hubStatus } from "./status.ts";
import { claudeBin, claudeSignedIn, wakeTeam } from "./wake.ts";

const HELP = `Travel Hub

  th install                 set up everything: price tools, schedule, Claude MCP, Mac app
  th setup                   install the Python price tools into .venv
  th check [--all] [ids...]  check due watches (or all, or the given ids) and push alerts
  th serve [--port 5210]     run the dashboard and API on 127.0.0.1
  th mcp                     the MCP server for Claude (Claude starts this itself)
  th trip save <file.json>   create or update a trip from {"name", "trip"?, "status"?, "notes"?, "spec"}
  th trip list               saved trips
  th trip show <id|slug>     a trip's cheapest whole-trip options
  th guide <id|slug> [--out <file>]
                             write a trip's offline guide (private: it has confirmation numbers)
  th guide sync on [--dir <folder>] | off | status
                             keep booked trips' guides in a synced folder for the phone
                             (default: iCloud Drive › Travel Guides)
  th watches                 every watch with its latest check
  th alerts                  recent alerts
  th notify setup|test|show  phone notifications through ntfy
  th notify send --title T --message M [--click URL] [--priority 1-5]
                             send one push to the phone (for agents; the topic stays in the Keychain)
  th changes --since <ISO time|YYYY-MM-DD> [--trip <id|slug>]
                             what changed in watched prices since then, as JSON
  th agency wake on|off|status
                             let a tripwire on a planning trip start a trip lead run early
                             (needs the claude command line signed in to your plan)
  th agency work [--move-pct 10] [--move-dollars 50] [--deadline-days 7] [--full-every-days 7]
                             is there anything for the team to do on each trip? The options change what counts
  th schedule install|uninstall|status
  th mcp-register            register the MCP server with Claude Code (user scope)
  th app                     build Travel Hub.app into ~/Applications
  th status                  what's set up and working
`;

const ts = () => new Date().toISOString().replace("T", " ").slice(0, 19);

async function withContext<T>(fn: (ctx: AppContext) => Promise<T>, log?: (s: string) => void): Promise<T> {
  const ctx = await openContext({ log });
  try {
    return await fn(ctx);
  } finally {
    ctx.close();
  }
}

async function check(args: string[]): Promise<number> {
  const scheduled = args.includes("--scheduled");
  const all = args.includes("--all");
  const ids = args.filter((a) => /^\d+$/.test(a)).map(Number);
  const log = (s: string) => console.log(scheduled ? `${ts()} ${s}` : s);
  return withContext(async (ctx) => {
    let selected: number[] | undefined = ids.length ? ids : undefined;
    if (all) selected = (await listWatches(ctx.deps.db, { namespace: NAMESPACE, activeOnly: true })).map((w) => w.id);
    try {
      // Before the checks, so a booking reaches the phone even when no price is due.
      await syncGuides(ctx.deps).then(
        (paths) => {
          for (const p of paths) log(`guide updated: ${p}`);
        },
        (err) => log(`guide sync failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      const run = await checkAndNotify(ctx.deps, { ids: selected });
      if (run.outcomes.length === 0) {
        if (!scheduled) console.log("Nothing due. Use --all to check everything now.");
        return 0;
      }
      for (const o of run.outcomes) log(`${o.status === "ok" ? "ok   " : "FAIL "} #${o.watch_id} ${o.label}: ${o.status === "ok" ? `${o.quotes} prices, ${o.alerts} alerts` : o.error}`);
      for (const a of run.trip_alerts) log(`trip ${a.title}: ${a.message}`);
      for (const a of run.deal_alerts) log(`deal ${a.title}: ${a.message}`);
      if (run.push.sent) log(`pushed ${run.push.sent} alert(s)`);
      if (run.push.error) log(`push failed: ${run.push.error}`);
      await wakeTeam(ctx.deps, [...run.alerts, ...run.trip_alerts, ...run.booking_alerts], { tripsRoot: tripsRoot(ctx.paths.root), logs: ctx.paths.logs, log }).catch((err) =>
        log(`wake failed: ${err instanceof Error ? err.message : String(err)}`),
      );
      return run.outcomes.some((o) => o.status === "error") ? 2 : 0;
    } catch (err) {
      log(err instanceof Error ? err.message : String(err));
      return scheduled ? 0 : 1;
    }
  }, log);
}

async function agency(args: string[]): Promise<number> {
  const [sub, arg] = args;
  if (sub === "work")
    return withContext(async (ctx) => {
      const flag = (name: string) => {
        const i = args.indexOf(`--${name}`);
        return i >= 0 ? (args[i + 1] ?? "") : undefined;
      };
      const dollars = flag("move-dollars");
      const input = { move_pct: flag("move-pct"), move_cents: dollars === undefined ? undefined : Math.round(Number(dollars) * 100), deadline_days: flag("deadline-days"), full_every_days: flag("full-every-days") };
      const rules = Object.values(input).some((v) => v !== undefined) ? await setWorkRules(ctx.deps.db, input) : await getWorkRules(ctx.deps.db);
      for (const w of await allWork(ctx.deps)) console.log(`${w.trip.slug}: ${w.work}\n${w.reasons.map((r) => `  - ${r}`).join("\n")}`);
      console.log(`Counts as a move: ${rules.move_pct}% and ${formatMoney(rules.move_cents)} · deadlines within ${rules.deadline_days} days · a full run every ${rules.full_every_days} days`);
      return 0;
    });
  if (sub !== "wake") throw new Error("Usage: th agency wake on|off|status, or th agency work");
  return withContext(async (ctx) => {
    if (arg === "on" || arg === "off") {
      if (arg === "on") {
        const bin = claudeBin();
        if (!bin) throw new Error("The claude command line isn't installed (npm install -g @anthropic-ai/claude-code).");
        const signed = claudeSignedIn(bin);
        if (!signed.ok) throw new Error(`The claude command line isn't signed in: ${signed.message}\nRun \`claude\` in Terminal, type /login, then try again.`);
      }
      const w = await setWake(ctx.deps.db, { enabled: arg === "on" });
      console.log(w.enabled ? `On: a tripwire on a planning trip starts a trip lead run, at most once per trip every ${w.cooldown_hours} hours.` : "Off: the team runs only on its schedule.");
      return 0;
    }
    const w = await getWake(ctx.deps.db);
    const bin = claudeBin();
    console.log(`Wake: ${w.enabled ? "on" : "off"} · cooldown ${w.cooldown_hours}h · instructions ${w.instructions}`);
    console.log(`Trips folder: ${tripsRoot(ctx.paths.root) ?? "none (set TH_TRIPS_DIR)"}`);
    console.log(`claude: ${bin ?? "not installed"}`);
    if (bin && arg === "test") {
      const signed = claudeSignedIn(bin);
      console.log(`Signed in: ${signed.ok ? "yes" : `no (${signed.message})`}`);
    }
    return 0;
  });
}

async function trip(args: string[]): Promise<number> {
  const [sub, arg] = args;
  return withContext(async (ctx) => {
    const db = ctx.deps.db;
    if (sub === "save") {
      if (!arg) throw new Error("Usage: th trip save <file.json>");
      const input = JSON.parse(readFileSync(arg, "utf8")) as { name?: string; trip?: string; status?: "planning"; notes?: string; spec: unknown };
      let existing: string | undefined = input.trip;
      if (!existing && input.name) existing = (await listTrips(db, { includeArchived: true })).find((t) => t.name === input.name)?.slug;
      const { trip, watches } = await saveTrip(db, { id_or_slug: existing, name: input.name, status: input.status, notes: input.notes, spec: input.spec }, ctx.deps.now());
      console.log(`${existing ? "Updated" : "Created"} trip ${trip.slug} (#${trip.id}) with ${watches.length} watches:`);
      for (const w of watches) console.log(`  #${w.id} ${w.label}${w.active ? "" : w.wanted ? " (paused)" : " (off)"}`);
      return 0;
    }
    if (sub === "list" || !sub) {
      for (const t of await listTrips(db, { includeArchived: true })) {
        console.log(`#${t.id} ${t.slug}  ${t.name}  [${t.status}]  best ${t.best_total_cents === null ? "—" : formatMoney(t.best_total_cents)}`);
      }
      return 0;
    }
    if (sub === "show") {
      const t = await getTrip(db, arg ?? "");
      const r = rankTrip(t.spec, await loadRankInputs(db, t), { limit: 8 });
      console.log(`${t.name}: ${r.combinations} combinations priced`);
      for (const n of r.notes) console.log(`  note: ${n}`);
      for (const [i, o] of r.options.entries()) {
        const parts = Object.entries(o.breakdown).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${formatMoney(v)}`);
        console.log(`${i + 1}. ${formatMoney(o.per_night_cents)}/night, ${formatMoney(o.total_cents)} for ${o.nights} nights  ${parts.join(" ")}`);
        console.log(`   ${describeTrip(o)}`);
      }
      console.log("Date grid:");
      for (const g of r.grid) console.log(`  ${shortDate(g.date)} from ${g.from}: ${g.total_cents === null ? "—" : formatMoney(g.total_cents)}`);
      return 0;
    }
    throw new Error(`Unknown: th trip ${sub}`);
  });
}

async function guide(args: string[]): Promise<number> {
  const [sub, arg] = args;
  const flag = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  return withContext(async (ctx) => {
    if (!sub) throw new Error("Usage: th guide <id|slug> [--out <file>], or th guide sync on|off|status");
    if (sub === "sync") {
      if (arg === "on") {
        const dir = flag("dir");
        await setGuideSyncDir(ctx.deps.db, dir ? resolve(dir) : DEFAULT_GUIDE_DIR);
        for (const p of await syncGuides(ctx.deps)) console.log(`Wrote ${p}`);
      } else if (arg === "off") await setGuideSyncDir(ctx.deps.db, null);
      const dir = await guideSyncDir(ctx.deps.db);
      console.log(dir ? `On: booked trips' guides are kept in ${dir}, updated by the scheduled check.` : "Off: no guide leaves the private data folder.");
      return 0;
    }
    const t = await getTrip(ctx.deps.db, sub);
    const out = flag("out");
    const path = out ? resolve(out) : guideFile(join(ctx.paths.root, "guides"), t);
    console.log(`${writeGuide(path, await tripGuide(ctx.deps, t)) ? "Wrote" : "Already up to date:"} ${path}`);
    return 0;
  });
}

async function notify(args: string[]): Promise<number> {
  const sub = args[0] ?? "show";
  return withContext(async (ctx) => {
    if (sub === "setup") {
      let topic = await ctx.secrets.get(NTFY_TOPIC_KEY);
      if (!topic || args.includes("--new")) {
        topic = newTopic();
        await ctx.secrets.set(NTFY_TOPIC_KEY, topic);
      }
      console.log(`Phone alerts go to the ntfy topic ${topic}

1. Install the free ntfy app (App Store: "ntfy").
2. Tap +, and subscribe to: ${topic}
   (server ntfy.sh; or open ${subscribeUrl(topic)} on the phone)
3. Then run: npm run th -- notify test

Keep the topic private: anyone who knows it can read these alerts.`);
      return 0;
    }
    if (sub === "test") {
      const topic = await ctx.secrets.get(NTFY_TOPIC_KEY);
      if (!topic) throw new Error("Not set up yet. Run: npm run th -- notify setup");
      await ntfyNotifier(topic).send({ title: "Travel Hub test", message: "Price alerts will arrive here.", tags: ["airplane"], priority: 3 });
      console.log("Sent. It should be on your phone within a few seconds.");
      return 0;
    }
    if (sub === "send") {
      const flag = (name: string) => {
        const i = args.indexOf(`--${name}`);
        return i >= 0 ? args[i + 1] : undefined;
      };
      const title = flag("title");
      const message = flag("message");
      if (!title || !message) throw new Error("Usage: th notify send --title T --message M [--click URL] [--priority 1-5]");
      const priority = flag("priority");
      const a = await sendAgentPush(ctx.deps, { title, message, click: flag("click"), priority: priority === undefined ? undefined : Number(priority) }, "cli");
      console.log(`Sent (alert #${a.id}).`);
      return 0;
    }
    if (sub === "show") {
      const topic = await ctx.secrets.get(NTFY_TOPIC_KEY);
      console.log(topic ? `ntfy topic: ${topic}\nsubscribe: ${subscribeUrl(topic)}` : "Not set up. Run: npm run th -- notify setup");
      return 0;
    }
    throw new Error(`Unknown: th notify ${sub}`);
  });
}

async function schedule(args: string[]): Promise<number> {
  const sub = args[0] ?? "status";
  if (sub === "install") {
    const log = (await withContext(async (ctx) => ctx.paths.checkLog));
    await installSchedule(defaultPlistOptions(log));
    console.log(`Installed: launchd runs \`th check\` every 30 minutes (log: ${log}).`);
    return 0;
  }
  if (sub === "uninstall") {
    console.log((await uninstallSchedule()) ? "Removed the schedule." : "No schedule was installed.");
    return 0;
  }
  console.log((await scheduleLoaded()) ? "Schedule is installed and loaded." : "No schedule. Run: npm run th -- schedule install");
  return 0;
}

async function mcpRegister(): Promise<number> {
  const o = defaultPlistOptions("");
  const why = await registerWithClaudeCode(o);
  if (why) {
    console.log(`Couldn't register automatically (${why}). Run:\n  claude ${claudeAddArgs(o).map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(" ")}`);
    return 1;
  }
  console.log("Registered the travel-hub MCP server with Claude Code (user scope). New sessions see its tools.");
  return 0;
}

async function app(): Promise<number> {
  const blocker = await appBuildBlocker();
  if (blocker) throw new Error(`Can't build the app: ${blocker}`);
  const o = defaultPlistOptions("");
  const log = await withContext(async (ctx) => `${ctx.paths.logs}/server.log`);
  console.log("Building the dashboard…");
  await buildDashboard(o);
  console.log("Building Travel Hub.app…");
  await buildMacApp({ ...o, port: DEFAULT_PORT, log });
  console.log(`Built ${APP_PATH}`);
  return 0;
}

export async function main(args: string[]): Promise<number> {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case "setup":
      await installPyTools(console.log);
      console.log(JSON.stringify(await pyToolVersions()));
      return 0;
    case "install": {
      await installPyTools(console.log);
      await schedule(["install"]);
      await mcpRegister();
      await app().catch((err) => console.log(`Skipped the Mac app: ${err instanceof Error ? err.message : err}`));
      console.log("\nNext: npm run th -- notify setup");
      return 0;
    }
    case "check":
      return check(rest);
    case "serve": {
      const i = rest.indexOf("--port");
      const port = i >= 0 ? Number(rest[i + 1]) : DEFAULT_PORT;
      const ctx = await openContext({ log: (s) => console.log(`${ts()} ${s}`) });
      await startServer(ctx, port);
      console.log(`Travel Hub on http://127.0.0.1:${port}`);
      await new Promise(() => {});
      return 0;
    }
    case "mcp":
      return runMcpServer();
    case "trip":
      return trip(rest);
    case "guide":
      return guide(rest);
    case "watches":
      return withContext(async (ctx) => {
        for (const w of await listWatches(ctx.deps.db, { namespace: NAMESPACE })) {
          console.log(`#${w.id} ${w.active ? "" : w.wanted ? "(paused) " : "(off) "}${w.label}  every ${w.interval_minutes}m  last ${w.last_checked_at ?? "never"}  next ${w.next_check_at ?? "—"}${w.last_error ? `  ERROR ${w.last_error}` : ""}`);
        }
        return 0;
      });
    case "alerts":
      return withContext(async (ctx) => {
        for (const a of await listAlerts(ctx.deps.db, { namespace: NAMESPACE, limit: 30 })) console.log(`${a.created_at.slice(0, 16)} [${a.kind}] ${a.title}: ${a.message}`);
        return 0;
      });
    case "notify":
      return notify(rest);
    case "changes":
      return withContext(async (ctx) => {
        const at = (name: string) => {
          const i = rest.indexOf(`--${name}`);
          return i >= 0 ? rest[i + 1] : undefined;
        };
        const since = at("since");
        if (!since) throw new Error("Usage: th changes --since <ISO time|YYYY-MM-DD> [--trip <id|slug>]");
        console.log(JSON.stringify(await changesSince(ctx.deps.db, { since, trip: at("trip") }, ctx.deps.now()), null, 1));
        return 0;
      });
    case "agency":
      return agency(rest);
    case "schedule":
      return schedule(rest);
    case "mcp-register":
      return mcpRegister();
    case "app":
      return app();
    case "status":
      return withContext(async (ctx) => {
        console.log(JSON.stringify(await hubStatus(ctx), null, 2));
        return 0;
      });
    default:
      console.log(HELP);
      return cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0;
  }
}
