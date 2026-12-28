import type { Notifier, SqlDriver } from "@travel-hub/watch";
import type { NotebookStore } from "./notebook.ts";
import type { WeatherSource } from "./weather.ts";

/** Runs one of the Python price tools and returns its parsed JSON output. */
export interface ToolRunner {
  json(tool: "fli" | "stays", args: string[]): Promise<unknown>;
  text(tool: "fli" | "stays", args: string[]): Promise<string>;
}

/** Everything core touches comes in here, so tests and a future demo can swap it. */
export interface Deps {
  db: SqlDriver;
  now: () => Date;
  /** Where the owner is, for "today" (an IANA name). Absent: the computer's own time zone. Tests and the demo set it. */
  timeZone?: string;
  tools: ToolRunner;
  notifier: Notifier | null;
  /** Pause between calls to Google. Tests pass a no-op. */
  sleep: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** Take the one-check-at-a-time lock; null when another run holds it. */
  lock?: () => (() => void) | null;
  /** A public web page's HTML, for page watches; absent in demos. */
  fetchPage?: (url: string) => Promise<string>;
  /** Trip folders (brief, journal, research) outside the repo; absent in tests and demos. */
  notebook?: NotebookStore;
  /** Forecasts and usual weather for packing; absent in tests and in the demo's page. */
  weather?: WeatherSource;
}

export const NAMESPACE = "travel";
