import type { NotebookStore } from "@travel-hub/core";

/** The demo's trip folders: folder → file path → text. Files that belong to no trip are under SHARED. */
export type NotebookFiles = Record<string, Record<string, { text: string; modified: string }>>;

export const SHARED = "";

/** Trip folders held in memory, in place of the real ones on disk. */
export function memoryNotebook(files: NotebookFiles): NotebookStore {
  const file = (folder: string, path: string) => (Object.hasOwn(files, folder) && Object.hasOwn(files[folder]!, path) ? files[folder]![path]! : null);
  return {
    folders: async () => Object.keys(files).filter((f) => f !== SHARED),
    list: async (folder) => (Object.hasOwn(files, folder) ? Object.entries(files[folder]!).map(([path, f]) => ({ path, size: f.text.length, modified: f.modified })) : []),
    read: async (folder, path) => file(folder, path)?.text ?? null,
    where: (folder) => `trips/${folder}`,
    shared: { read: async (path) => file(SHARED, path)?.text ?? null, where: (path) => `trips/${path}` },
    asset: async (folder, path) => {
      const f = file(folder, path);
      return f ? new TextEncoder().encode(f.text) : null;
    },
  };
}
