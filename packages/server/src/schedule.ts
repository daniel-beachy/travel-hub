import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

export const LABEL = "com.travel-hub.check";
export const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
/** launchd wakes `th check` this often; it does nothing unless a watch is due. */
export const CHECK_EVERY_SECONDS = 1800;

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export interface PlistOptions {
  node: string;
  bin: string;
  repo: string;
  log: string;
  dataDir?: string;
}

/**
 * The launchd job: `th check` every 30 minutes and at login. A run missed
 * while the Mac sleeps happens once on wake. Through /bin/bash so PATH and
 * the environment are predictable; the trailing `exit` keeps bash in charge.
 */
export function plistFor(o: PlistOptions): string {
  const command = `${sh(o.node)} ${sh(o.bin)} check --scheduled; exit $?`;
  const env = [`<key>PATH</key><string>${xml(`${dirname(o.node)}:/usr/bin:/bin:/usr/sbin:/sbin`)}</string>`];
  if (o.dataDir) env.push(`<key>TH_DATA_DIR</key><string>${xml(o.dataDir)}</string>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>-c</string><string>${xml(command)}</string></array>
  <key>WorkingDirectory</key><string>${xml(o.repo)}</string>
  <key>EnvironmentVariables</key>
  <dict>${env.join("")}</dict>
  <key>StartInterval</key><integer>${CHECK_EVERY_SECONDS}</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(o.log)}</string>
  <key>StandardErrorPath</key><string>${xml(o.log)}</string>
</dict>
</plist>
`;
}

/** Homebrew's process.execPath is a versioned Cellar path; prefer the stable link to the same binary. */
export function stableNodePath(execPath = process.execPath, candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"]): string {
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return null;
    }
  };
  const target = real(execPath);
  return candidates.find((c) => target !== null && real(c) === target) ?? execPath;
}

export function defaultPlistOptions(log: string): PlistOptions {
  const here = dirname(fileURLToPath(import.meta.url));
  return { node: stableNodePath(), bin: resolve(here, "..", "bin", "th.js"), repo: resolve(here, "..", "..", ".."), log, dataDir: process.env.TH_DATA_DIR };
}

const domain = () => `gui/${process.getuid?.() ?? 501}`;

export async function installSchedule(options: PlistOptions): Promise<void> {
  await mkdir(dirname(PLIST), { recursive: true });
  await mkdir(dirname(options.log), { recursive: true, mode: 0o700 });
  await run("launchctl", ["bootout", `${domain()}/${LABEL}`]).catch(() => {});
  await writeFile(PLIST, plistFor(options), { mode: 0o644 });
  await run("plutil", ["-lint", "-s", PLIST]);
  await run("launchctl", ["bootstrap", domain(), PLIST]);
}

export async function uninstallSchedule(): Promise<boolean> {
  await run("launchctl", ["bootout", `${domain()}/${LABEL}`]).catch(() => {});
  if (!existsSync(PLIST)) return false;
  await rm(PLIST, { force: true });
  return true;
}

export async function scheduleLoaded(): Promise<boolean> {
  return run("launchctl", ["print", `${domain()}/${LABEL}`]).then(
    () => true,
    () => false,
  );
}

// ---------------------------------------------------------------------------
// MCP registration with Claude Code (user scope, so every project sees it)

export const MCP_NAME = "travel-hub";

export function claudeAddArgs(o: Pick<PlistOptions, "node" | "bin" | "dataDir">): string[] {
  const env = o.dataDir ? ["-e", `TH_DATA_DIR=${o.dataDir}`] : [];
  return ["mcp", "add", "--scope", "user", ...env, MCP_NAME, "--", o.node, o.bin, "mcp"];
}

/** Returns null when it worked, else why not. */
export async function registerWithClaudeCode(o: Pick<PlistOptions, "node" | "bin" | "dataDir">): Promise<string | null> {
  try {
    await run("claude", ["--version"]);
  } catch {
    return "the claude command isn't on PATH";
  }
  await run("claude", ["mcp", "remove", "--scope", "user", MCP_NAME]).catch(() => {});
  try {
    await run("claude", claudeAddArgs(o));
    return null;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    return (e.stderr || e.message || String(err)).trim();
  }
}
