import type { AgentRun, agencyDesk, Finding, HotelPick, hubHealth, LegSpec, Notebook, Presentation, Question, TeamNote, TripOverview, TripPresentations, TripStatus, TripWork } from "@travel-hub/core";
import type { Alert, SeriesRow, Watch } from "@travel-hub/watch";

export type { AgentRun, Alert, Finding, HotelPick, Notebook, Presentation, Question, TeamNote, TripOverview, TripPresentations, Watch };
export type Desk = Awaited<ReturnType<typeof agencyDesk>>;
export type HubHealth = Awaited<ReturnType<typeof hubHealth>> & { work: TripWork[] };

export interface TripTeam {
  notebook: Notebook;
  findings: Finding[];
  closed_findings: Finding[];
  questions: Question[];
  notes: TeamNote[];
  runs: AgentRun[];
  picks: HotelPick[];
}

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** The public demo build. False, and compiled away with everything behind it, in the normal one. */
export const DEMO = import.meta.env.VITE_MODE === "demo";

// The one switch: the demo runs the same API inside the page instead of asking the server.
const send: (path: string, init?: RequestInit) => Promise<Response> = DEMO ? async (path, init) => (await import("./demo/index.ts")).demoFetch(path, init) : (path, init) => fetch(path, init);

/**
 * Props for a link to a page the API serves (a guide, a presentation). There's no server behind the
 * demo's links, so it builds the page and shows it in the new tab itself.
 */
export function docLink(path: string) {
  const link = { href: path, target: "_blank", rel: "noreferrer" };
  if (!DEMO) return link;
  return {
    ...link,
    onClick: (e: { preventDefault(): void }) => {
      e.preventDefault();
      const tab = window.open("", "_blank");
      void send(path)
        .then((r) => r.blob())
        .then((page) => {
          if (tab) tab.location.href = URL.createObjectURL(page);
        });
    },
  };
}

export async function api<T>(path: string, body?: unknown, method?: string): Promise<T> {
  const res = await send(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}

export interface TripSummary {
  id: number;
  slug: string;
  name: string;
  status: TripStatus;
  legs: LegSpec[];
  stays: { id: string; label: string }[];
  travelers: number;
  currency: string;
  best_total_cents: number | null;
  best_at: string | null;
  last_checked_at: string | null;
  errors: number;
}

export interface WatchSummary extends Watch {
  trip: { id: number; slug: string; name: string } | null;
  currency: string;
  series_count: number;
  priced_count: number;
  cheapest: { series: string; label: string | null; price_cents: number | null; low_cents: number | null } | null;
}

export type SeriesView = Omit<SeriesRow, "last_detail"> & { shortlisted?: boolean };

export interface Status {
  data_dir: string;
  schedule: { installed: boolean; every_minutes: number };
  notifications: { configured: boolean; service?: string; subscribe_url?: string; topic?: string };
  price_tools: Record<string, string | null>;
  watches: { total: number; active: number; failing: { id: number; label: string; error: string }[] };
  last_check_at: string | null;
  next_check_at: string | null;
  checking: boolean;
}
