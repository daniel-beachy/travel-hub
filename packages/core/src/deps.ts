import type { Notifier, SqlDriver } from "@travel-hub/watch";

/** Runs one of the Python price tools and returns its parsed JSON output. */
export interface ToolRunner {
  json(tool: "fli" | "stays", args: string[]): Promise<unknown>;
  text(tool: "fli" | "stays", args: string[]): Promise<string>;
}

/** Everything core touches comes in here, so tests and a future demo can swap it. */
export interface Deps {
  db: SqlDriver;
  now: () => Date;
  tools: ToolRunner;
  notifier: Notifier | null;
  /** Pause between calls to Google. Tests pass a no-op. */
  sleep: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** Take the one-check-at-a-time lock; null when another run holds it. */
  lock?: () => (() => void) | null;
}

export const NAMESPACE = "travel";
