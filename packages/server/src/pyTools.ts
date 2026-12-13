import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ToolRunner } from "@travel-hub/core";
import { REPO_ROOT, VENV } from "./paths.ts";

const run = promisify(execFile);
const TIMEOUT_MS = 90_000;

export function toolPath(tool: "fli" | "stays"): string {
  return join(VENV, "bin", tool);
}

/** py/th_py.py runs fli/stays like their CLIs and keeps the Google fields they drop (price insights, deals, prices with taxes). */
export const EXTRAS_SCRIPT = join(REPO_ROOT, "py", "th_py.py");

/** The searches that go through th_py.py; everything else runs the library's own CLI. */
export function usesExtras(tool: "fli" | "stays", args: string[]): boolean {
  return (tool === "fli" && args[0] === "flights") || (tool === "stays" && args[0] === "search");
}

/** Runs the Python price CLIs from the repo's .venv (made by `th setup`). */
export function createPyTools(): ToolRunner {
  async function exec(tool: "fli" | "stays", args: string[]): Promise<string> {
    const bin = toolPath(tool);
    if (!existsSync(bin)) throw new Error(`${tool} isn't installed. Run: npm run th -- setup`);
    try {
      const viaExtras = usesExtras(tool, args) && existsSync(EXTRAS_SCRIPT);
      const { stdout } = await run(viaExtras ? join(VENV, "bin", "python") : bin, viaExtras ? ["-I", EXTRAS_SCRIPT, tool, ...args] : args, {
        timeout: TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, COLUMNS: "200", NO_COLOR: "1", PYTHONIOENCODING: "utf-8" },
      });
      return stdout;
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string; killed?: boolean; message?: string };
      if (e.killed) throw new Error(`${tool} timed out after ${TIMEOUT_MS / 1000}s`);
      // fli prints its JSON error to stdout and exits non-zero.
      const out = (e.stdout || "").trim();
      if (out.startsWith("{")) return out;
      const msg = (e.stderr || e.message || String(err)).replace(/\s+/g, " ").trim();
      throw new Error(`${tool}: ${msg.slice(0, 300)}`);
    }
  }
  return {
    async json(tool, args) {
      const out = await exec(tool, args);
      const start = out.indexOf("{");
      try {
        return JSON.parse(start > 0 ? out.slice(start) : out);
      } catch {
        throw new Error(`${tool} returned something that isn't JSON: ${out.slice(0, 200)}`);
      }
    },
    async text(tool, args) {
      return exec(tool, args);
    },
  };
}

/** Create .venv and install the pinned libraries. */
export async function installPyTools(log: (s: string) => void): Promise<void> {
  const python = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].find((p) => existsSync(p)) ?? "python3";
  if (!existsSync(join(VENV, "bin", "python"))) {
    log(`Creating ${VENV} with ${python}`);
    await run(python, ["-m", "venv", VENV]);
  }
  log("Installing the pinned price libraries (fli, stays)");
  await run(join(VENV, "bin", "pip"), ["install", "--quiet", "--disable-pip-version-check", "-r", join(REPO_ROOT, "py", "requirements.txt")], { timeout: 600_000 });
}

export async function pyToolVersions(): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  if (!existsSync(join(VENV, "bin", "pip"))) return { flights: null, stays: null };
  try {
    const { stdout } = await run(join(VENV, "bin", "pip"), ["list", "--format", "json", "--disable-pip-version-check"]);
    const pkgs = JSON.parse(stdout) as { name: string; version: string }[];
    for (const name of ["flights", "stays"]) out[name] = pkgs.find((p) => p.name.toLowerCase() === name)?.version ?? null;
  } catch {
    out.flights = out.stays = null;
  }
  return out;
}
