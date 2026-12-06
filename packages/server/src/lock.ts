import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const STALE_MS = 45 * 60_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** One check run at a time across the scheduler, the dashboard and Claude. Returns a release function, or null if another run holds it. */
export function acquireCheckLock(path: string): (() => void) | null {
  if (existsSync(path)) {
    try {
      const { pid, at } = JSON.parse(readFileSync(path, "utf8")) as { pid: number; at: number };
      if (alive(pid) && Date.now() - at < STALE_MS) return null;
    } catch {
      // unreadable: treat as stale
    }
  }
  writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now() }), { mode: 0o600 });
  return () => {
    try {
      const { pid } = JSON.parse(readFileSync(path, "utf8")) as { pid: number };
      if (pid === process.pid) rmSync(path, { force: true });
    } catch {
      // already gone
    }
  };
}
