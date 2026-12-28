import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { assetType, type NotebookStore, sharedPath } from "@travel-hub/core";

/**
 * Where trip folders live. TH_TRIPS_DIR if set; otherwise, when the data folder is a
 * link into a private repo (the owner's setup: …/travel/hub), the folder above its target.
 */
export function tripsRoot(dataRoot: string): string | null {
  if (process.env.TH_TRIPS_DIR) return process.env.TH_TRIPS_DIR;
  try {
    if (!lstatSync(dataRoot).isSymbolicLink()) return null;
    return dirname(realpathSync(dataRoot));
  } catch {
    return null;
  }
}

const SKIP = new Set(["hub", "node_modules", ".git"]);
const WANTED = /\.(md|html|json)$/;
/** The largest presentation file served (a short video at most). */
const MAX_ASSET = 50 * 1024 * 1024;

/** Read-only access to trip folders: Markdown, HTML and JSON files, one subfolder deep. */
export function fsNotebookStore(root: string): NotebookStore {
  const inside = (folder: string, path = "") => {
    if (!/^[\w.-]+$/.test(folder) || folder.startsWith(".")) throw new Error("Bad folder name");
    if (path && (path.startsWith("/") || path.split(/[/\\]/).includes(".."))) throw new Error("Bad path");
    return join(root, folder, path);
  };
  return {
    async folders() {
      try {
        return readdirSync(root, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !SKIP.has(d.name))
          .map((d) => d.name);
      } catch {
        return [];
      }
    },
    async list(folder) {
      const out: { path: string; size: number; modified: string }[] = [];
      const base = inside(folder);
      const add = (rel: string) => {
        const st = statSync(join(base, rel));
        out.push({ path: rel, size: st.size, modified: st.mtime.toISOString() });
      };
      try {
        for (const d of readdirSync(base, { withFileTypes: true })) {
          if (d.name.startsWith(".")) continue;
          if (d.isFile() && WANTED.test(d.name)) add(d.name);
          else if (d.isDirectory() && !SKIP.has(d.name))
            for (const e of readdirSync(join(base, d.name), { withFileTypes: true })) if (e.isFile() && !e.name.startsWith(".") && WANTED.test(e.name)) add(`${d.name}/${e.name}`);
        }
      } catch {
        return [];
      }
      return out;
    },
    async read(folder, path) {
      try {
        return readFileSync(inside(folder, path), "utf8");
      } catch {
        return null;
      }
    },
    where: (folder) => inside(folder),
    shared: {
      async read(path) {
        try {
          return readFileSync(join(root, sharedPath(path)), "utf8");
        } catch {
          return null;
        }
      },
      where: (path) => join(root, sharedPath(path)),
    },
    async asset(folder, path) {
      if (!assetType(path)) return null;
      try {
        const file = realpathSync(inside(folder, path));
        if (!file.startsWith(`${realpathSync(join(root, folder))}/`)) return null;
        const st = statSync(file);
        if (!st.isFile() || st.size > MAX_ASSET) return null;
        return new Uint8Array(readFileSync(file));
      } catch {
        return null;
      }
    },
  };
}
