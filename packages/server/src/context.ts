import { ALL_MIGRATIONS, type Deps } from "@travel-hub/core";
import { migrate } from "@travel-hub/watch";
import { fetchPage } from "./fetchPage.ts";
import { createKeychainStore } from "./keychain.ts";
import { acquireCheckLock } from "./lock.ts";
import { openNodeDatabase } from "./nodeDriver.ts";
import { fsNotebookStore, tripsRoot } from "./notebookStore.ts";
import { loadNotifier, ntfyServer } from "./ntfy.ts";
import { type DataPaths, dataPaths, ensureDataDirs } from "./paths.ts";
import { createPyTools } from "./pyTools.ts";
import type { SecretStore } from "./secrets.ts";

export interface AppContext {
  deps: Deps;
  paths: DataPaths;
  secrets: SecretStore;
  topic: string | null;
  close(): void;
}

/** Open the real data directory and wire core to SQLite, the Python tools, the Keychain and ntfy. */
export async function openContext(opts: { log?: (line: string) => void } = {}): Promise<AppContext> {
  const paths = dataPaths();
  ensureDataDirs(paths);
  const db = openNodeDatabase(paths.db);
  await migrate(db.driver, ALL_MIGRATIONS);
  const secrets = createKeychainStore();
  const { notifier, topic } = await loadNotifier(secrets);
  const deps: Deps = {
    db: db.driver,
    now: () => new Date(),
    tools: createPyTools(),
    notifier,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: opts.log,
    fetchPage,
    lock: () => acquireCheckLock(paths.lock),
  };
  const trips = tripsRoot(paths.root);
  if (trips) deps.notebook = fsNotebookStore(trips);
  return { deps, paths, secrets, topic, close: db.close };
}

export const subscribeUrl = (topic: string) => `${ntfyServer()}/${topic}`;
