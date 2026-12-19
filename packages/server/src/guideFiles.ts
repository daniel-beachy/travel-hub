import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { type Deps, listBookings, listTrips, sameGuide, type Trip, tripGuide } from "@travel-hub/core";
import { first, type SqlDriver } from "@travel-hub/watch";

/**
 * Writing offline guides to disk. They hold confirmation numbers, so they go to the
 * private data folder, and to a synced folder (iCloud Drive, to reach the phone) only
 * once the owner turns that on.
 */
const KEY = "guide_sync";
const ICLOUD = join(homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs");
export const DEFAULT_GUIDE_DIR = join(ICLOUD, "Travel Guides");

/** The synced folder, or null while syncing is off. */
export async function guideSyncDir(db: SqlDriver): Promise<string | null> {
  const r = await first<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", [KEY]);
  return r?.value || null;
}

export async function setGuideSyncDir(db: SqlDriver, dir: string | null): Promise<void> {
  if (dir !== null) {
    if (!isAbsolute(dir)) throw new Error("The guide folder must be a full path");
    if (!existsSync(dirname(dir))) throw new Error(`No folder ${dirname(dir)}${dir === DEFAULT_GUIDE_DIR ? " (is iCloud Drive on?)" : ""}`);
  }
  await db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [KEY, dir ?? ""]);
}

/** Write a guide unless the file already says the same. Returns whether it wrote. */
export function writeGuide(path: string, html: string): boolean {
  if (existsSync(path) && sameGuide(readFileSync(path, "utf8"), html)) return false;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Written beside it and swapped in, so a sync never picks up half a file.
  const part = join(dirname(path), `.${Date.now()}.part`);
  writeFileSync(part, html, { mode: 0o600 });
  renameSync(part, path);
  return true;
}

export const guideFile = (dir: string, trip: Trip) => join(dir, `${trip.slug}.html`);

/** Trips whose guide is kept up to date: something booked, and not over more than two days ago. */
export async function guideTrips(deps: Pick<Deps, "db" | "now">): Promise<Trip[]> {
  const cutoff = new Date(deps.now().getTime() - 2 * 86400_000).toISOString().slice(0, 10);
  const out: Trip[] = [];
  for (const t of await listTrips(deps.db)) {
    if (t.status === "done" || t.spec.legs.at(-1)!.dates.to < cutoff) continue;
    if ((await listBookings(deps.db, t.id)).length) out.push(t);
  }
  return out;
}

/** Refresh the synced copies. Does nothing while syncing is off. */
export async function syncGuides(deps: Pick<Deps, "db" | "now" | "notebook">): Promise<string[]> {
  const dir = await guideSyncDir(deps.db);
  if (!dir) return [];
  const written: string[] = [];
  for (const t of await guideTrips(deps)) {
    const path = guideFile(dir, t);
    if (writeGuide(path, await tripGuide(deps, t))) written.push(path);
  }
  return written;
}
