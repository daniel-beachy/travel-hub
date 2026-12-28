/** One price a provider found: a single series of a watch at one moment. */
export interface Quote {
  /** Stable key for what is priced, e.g. "SEA-LIS-2030-05-04". */
  series: string;
  /** Human label for the series, e.g. "SEA → LIS, Sat May 4". */
  label?: string;
  /** Total price in cents, or null when nothing is available. */
  price_cents: number | null;
  currency: string;
  /** The best option's facts, kept as JSON. */
  detail?: unknown;
  url?: string | null;
  /** Record the price but never alert on it (e.g. every hotel in a search, not just the shortlist). */
  quiet?: boolean;
}

export interface ProviderRun {
  /** Which source answered, e.g. "fli". */
  provider: string;
  quotes: Quote[];
  /**
   * Searches that failed though the run went on: the series each would have priced, or, for a search that lists
   * whatever it finds, the part of the series after the listing's own key and "|". See `covers`.
   */
  failed?: string[];
  /** How many searches the run set out to make, so a check of fewer dates isn't taken for a source that's breaking. */
  searches?: number;
}

/** Fetches the current prices for one watch. One provider per watch kind. */
export type Provider = (params: Record<string, unknown>, ctx: { signal?: AbortSignal }) => Promise<ProviderRun>;
export type ProviderRegistry = Record<string, Provider>;

export interface Watch {
  id: number;
  namespace: string;
  kind: string;
  label: string;
  params: Record<string, unknown>;
  owner_ref: string | null;
  interval_minutes: number;
  target_cents: number | null;
  min_drop_cents: number | null;
  min_drop_pct: number | null;
  /** Being checked: wanted, and not paused. */
  active: boolean;
  /** What it belongs to (a trip) wants it checked. */
  wanted: boolean;
  /** Why it isn't wanted, when there's more to say than its trip's status, e.g. its dates have passed. */
  off_reason: string | null;
  /** The owner paused it; only the owner resumes it. */
  paused: boolean;
  created_at: string;
  updated_at: string;
  last_checked_at: string | null;
  next_check_at: string | null;
  last_error: string | null;
  consecutive_errors: number;
  /** When what's being priced last changed (e.g. the party's size): older prices stay on record but don't compare. Null: every price counts. */
  prices_from: string | null;
}

export interface SeriesRow {
  watch_id: number;
  series: string;
  label: string | null;
  currency: string;
  first_seen_at: string;
  last_seen_at: string;
  last_price_cents: number | null;
  last_detail: unknown;
  last_url: string | null;
  low_cents: number | null;
  low_at: string | null;
  high_cents: number | null;
  observations: number;
}

export type AlertKind = "new_low" | "below_target" | "deal" | "trip_best" | "watch_error" | "summary" | "agent_push";

export interface Alert {
  id: number;
  namespace: string;
  watch_id: number | null;
  series: string | null;
  owner_ref: string | null;
  kind: AlertKind | string;
  title: string;
  message: string;
  data: unknown;
  created_at: string;
  notified_at: string | null;
  notify_error: string | null;
  dismissed_at: string | null;
  /** Why this alert was recorded but deliberately not pushed (e.g. the trip pushes only targets). */
  push_skipped: string | null;
}

export interface NewAlert {
  namespace: string;
  watch_id?: number | null;
  series?: string | null;
  owner_ref?: string | null;
  kind: string;
  title: string;
  message: string;
  data?: unknown;
}

/** Sends a push. Implementations: ntfy (server), a no-op in tests. */
export interface Notifier {
  send(push: { title: string; message: string; tags?: string[]; priority?: number; click?: string }): Promise<void>;
}

/** Drop thresholds: a change has to beat both to count. */
export interface DropRule {
  min_drop_cents: number;
  min_drop_pct: number;
  /** A series needs this many earlier prices before a drop counts as a new low (its first prices are a baseline, not news). */
  min_history?: number;
}

/** Prices a series needs before its low means anything (2026-12-12: new series pushed ten "new lows" in one night). */
export const MIN_HISTORY_FOR_LOW = 3;

export const DEFAULT_DROP: DropRule = { min_drop_cents: 1500, min_drop_pct: 3, min_history: MIN_HISTORY_FOR_LOW };

/** A target on one series, or on every series matching a prefix ending in "*". */
export interface SeriesTarget {
  watch_id: number;
  pattern: string;
  target_cents: number;
  note: string | null;
  created_at: string;
}
