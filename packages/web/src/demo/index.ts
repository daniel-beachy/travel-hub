import { type AppDeps, createApp, NAMESPACE } from "@travel-hub/core";
import { getSetting, InvalidInput, listWatches } from "@travel-hub/watch";
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { setClock } from "../lib/clock.ts";
import { createWasmDriver } from "./driver.ts";
import { memoryNotebook, type NotebookFiles } from "./notebook.ts";

/**
 * The public demo: the hub's own API running in the page, on made-up trips. Edits live in memory
 * and are gone on reload. After the page and its data have loaded, nothing is sent anywhere.
 */
export const DEMO_AS_OF = "demo.as_of";
/** Everyone sees the same day, wherever they are; the data was written with it too (packages/server/demo/world.ts). */
const DEMO_ZONE = "UTC";
const OFF = "Live searches are off in the demo: its prices are made up.";

const file = async (name: string) => {
  const r = await fetch(`${import.meta.env.BASE_URL}${name}`);
  if (!r.ok) throw new Error("The demo's data could not be loaded. Reload the page to try again.");
  return r;
};

async function boot() {
  const [SQL, bytes, notebook] = await Promise.all([
    initSqlJs({ locateFile: () => wasmUrl }),
    file("demo.sqlite").then((r) => r.arrayBuffer()),
    file("demo-notebook.json").then((r) => r.json() as Promise<NotebookFiles>),
  ]);
  const db = createWasmDriver(new SQL.Database(new Uint8Array(bytes)));
  // The clock starts at the data's last moment, so prices are fresh and deadlines are still ahead.
  const asOf = await getSetting<string>(db, DEMO_AS_OF);
  const loaded = Date.now();
  if (asOf) setClock(() => Date.parse(asOf) + (Date.now() - loaded), DEMO_ZONE);
  const now = () => new Date(asOf ? Date.parse(asOf) + (Date.now() - loaded) : Date.now());
  const off = async (): Promise<never> => {
    throw new InvalidInput(OFF);
  };
  const deps: AppDeps = {
    db,
    now,
    timeZone: DEMO_ZONE,
    tools: { json: off, text: off },
    notifier: null,
    sleep: async () => {},
    notebook: memoryNotebook(notebook),
    status: async () => {
      const watches = await listWatches(db, { namespace: NAMESPACE });
      const active = watches.filter((w) => w.active);
      const times = (list: (string | null)[]) => list.filter((t): t is string => !!t).sort();
      return {
        data_dir: "",
        schedule: { installed: true, every_minutes: 30 },
        notifications: { configured: false },
        price_tools: {},
        watches: { total: watches.length, active: active.length, failing: active.filter((w) => w.last_error).map((w) => ({ id: w.id, label: w.label, error: w.last_error })) },
        last_check_at: times(watches.map((w) => w.last_checked_at)).at(-1) ?? null,
        next_check_at: times(active.map((w) => w.next_check_at))[0] ?? null,
      };
    },
  };
  return createApp(deps);
}

let app: ReturnType<typeof boot> | null = null;

export async function demoFetch(path: string, init?: RequestInit): Promise<Response> {
  app ??= boot();
  try {
    return await (await app).fetch(new Request(`http://demo.invalid${path}`, init));
  } catch (err) {
    app = null; // a failed load can be tried again
    throw err;
  }
}

// For scripts/check-demo.mjs, and for anyone curious in the console.
Object.assign(globalThis, { __demo: demoFetch });
