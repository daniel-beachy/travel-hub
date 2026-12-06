import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface DataPaths {
  root: string;
  db: string;
  logs: string;
  checkLog: string;
  lock: string;
}

/** Real data lives outside the repo. On the owner's Mac this folder links into a private repo. */
export function dataPaths(root = process.env.TH_DATA_DIR ?? join(homedir(), "Library", "Application Support", "travel-hub")): DataPaths {
  return {
    root,
    db: join(root, "travel.db"),
    logs: join(root, "logs"),
    checkLog: join(root, "logs", "check.log"),
    lock: join(root, "check.lock"),
  };
}

export function ensureDataDirs(p: DataPaths): void {
  for (const dir of [p.root, p.logs]) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** The repo root, from this file's location. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
export const VENV = join(REPO_ROOT, ".venv");
