import { bookedParts, listBookings } from "./bookings.ts";
import { dayAt } from "./dates.ts";
import { hotelProfiles } from "./hotels.ts";
import { first, InvalidInput, NotFound, type SqlDriver, type SqlValue } from "@travel-hub/watch";
import type { HotelPick } from "./ranking.ts";
import { getTrip, type Trip } from "./trips.ts";
import { preferredNow, WORK_LEVELS, type WorkLevel } from "./work.ts";

/**
 * The agency: Claude runs that work trips on a schedule (a trip lead, specialists,
 * a weekly review) record what they did, what they found and what they need from
 * the owner here. Instructions and trip notes live outside this repo; this holds
 * only the generic records the dashboard and the next run read.
 */

export const ROLES = ["trip_lead", "deals", "lodging", "activities", "logistics", "itinerary", "weekly_review", "interview", "debrief", "other"] as const;
export type Role = (typeof ROLES)[number];
export const RUN_STATUSES = ["running", "ok", "quiet", "failed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface AgentRun {
  id: number;
  role: Role;
  trip_id: number | null;
  started_at: string;
  finished_at: string | null;
  status: RunStatus;
  /** What woke it: "schedule", "urgent" (a price move), "owner", or another run's id. */
  trigger: string | null;
  model: string | null;
  /** A link that opens the run's Claude session. */
  session_link: string | null;
  /** The weekly plan limit used, in percent, at the start and end of the run (from the app's usage tool). */
  usage_start_pct: number | null;
  usage_end_pct: number | null;
  summary: string | null;
  counts: Record<string, number>;
  /** How much there was to do (see work.ts): what the next run's "since the last full run" counts from. */
  work: WorkLevel | null;
}

export const FINDING_KINDS = ["deal", "lodging", "activity", "logistics", "itinerary", "deadline", "risk", "idea"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const FINDING_STATUSES = ["new", "seen", "accepted", "done", "dismissed", "snoozed"] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export interface Finding {
  id: number;
  /** Stable key so a finding is raised once, e.g. "deal:lisbon:hotel-x:2030-03-02". */
  key: string;
  trip_id: number | null;
  kind: FindingKind;
  title: string;
  /** Markdown: the reasoning, the numbers and the sources. */
  detail: string | null;
  /** What the owner should do, if anything ("Book by Friday", "Pick one"). Findings with an action show under Needs you. */
  action: string | null;
  priority: Priority;
  due_on: string | null;
  value_cents: number | null;
  links: Record<string, string>;
  status: FindingStatus;
  snoozed_until: string | null;
  run_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface Question {
  id: number;
  trip_id: number | null;
  question: string;
  why: string | null;
  choices: string[];
  status: "open" | "answered" | "dropped";
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  /** When a run folded the answer into the trip's brief. */
  used_at: string | null;
  run_id: number | null;
  created_at: string;
}

/** Something the owner told the team from the dashboard ("Tell the team"). */
export interface TeamNote {
  id: number;
  trip_id: number | null;
  text: string;
  author: string | null;
  created_at: string;
  handled_at: string | null;
  handled_by_run: number | null;
  reply: string | null;
}

export const AGENCY_MIGRATIONS = [
  {
    id: "travel:0003_agency",
    sql: `
CREATE TABLE agent_runs (
  id INTEGER PRIMARY KEY,
  role TEXT NOT NULL,
  trip_id INTEGER REFERENCES trips(id) ON DELETE SET NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  trigger TEXT,
  model TEXT,
  session_link TEXT,
  usage_start_pct REAL,
  usage_end_pct REAL,
  summary TEXT,
  counts TEXT
);
CREATE INDEX agent_runs_started ON agent_runs(started_at);
CREATE TABLE findings (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  trip_id INTEGER REFERENCES trips(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  action TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  due_on TEXT,
  value_cents INTEGER,
  links TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  snoozed_until TEXT,
  run_id INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE questions (
  id INTEGER PRIMARY KEY,
  trip_id INTEGER REFERENCES trips(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  why TEXT,
  choices TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  answered_by TEXT,
  answered_at TEXT,
  used_at TEXT,
  run_id INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE team_notes (
  id INTEGER PRIMARY KEY,
  trip_id INTEGER REFERENCES trips(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author TEXT,
  created_at TEXT NOT NULL,
  handled_at TEXT,
  handled_by_run INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
  reply TEXT
);
CREATE TABLE hotel_picks (
  trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  stay_id TEXT NOT NULL,
  hotel_key TEXT NOT NULL,
  headline TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  score REAL,
  ranking TEXT,
  run_id INTEGER REFERENCES agent_runs(id) ON DELETE SET NULL,
  set_at TEXT NOT NULL,
  PRIMARY KEY (trip_id, stay_id)
);
`,
  },
];

const json = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};

const text = (v: unknown, what: string, max = 4000): string => {
  if (typeof v !== "string" || !v.trim()) throw new InvalidInput(`${what} is required`);
  return v.trim().slice(0, max);
};
const optText = (v: unknown, max = 20000): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const day = (v: unknown, what: string): string | null => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new InvalidInput(`${what} must be YYYY-MM-DD`);
  return v;
};
const pct = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !(v >= 0 && v <= 100)) throw new InvalidInput(`${what} must be a percent from 0 to 100`);
  return v;
};
function oneOf<T extends string>(v: unknown, list: readonly T[], what: string, fallback?: T): T {
  if ((v === undefined || v === null) && fallback !== undefined) return fallback;
  if (typeof v !== "string" || !list.includes(v as T)) throw new InvalidInput(`${what} must be one of ${list.join(", ")}`);
  return v as T;
}

async function tripId(db: SqlDriver, trip: unknown): Promise<number | null> {
  if (trip === undefined || trip === null || trip === "") return null;
  return (await getTrip(db, trip as string | number)).id;
}

// ---- runs ----

const toRun = ({ preferred: _p, ...r }: Record<string, unknown>): AgentRun => ({ ...(r as unknown as AgentRun), counts: json(r.counts, {}) });

/** Note how much there was to do; a full run also keeps which fares and stays were the best options, to compare with later. */
async function recordWork(db: SqlDriver, id: number, trip_id: number | null, input: unknown): Promise<void> {
  if (input === undefined || input === null) return;
  const work = oneOf(input, WORK_LEVELS, "work");
  const preferred = work === "full" ? JSON.stringify(await preferredNow(db, trip_id === null ? null : await getTrip(db, trip_id))) : null;
  await db.run("UPDATE agent_runs SET work = ?, preferred = COALESCE(preferred, ?) WHERE id = ?", [work, preferred, id]);
}

export async function startRun(
  db: SqlDriver,
  input: { role?: unknown; trip?: unknown; trigger?: unknown; model?: unknown; session_link?: unknown; usage_pct?: unknown; work?: unknown },
  now: Date,
): Promise<AgentRun> {
  const role = oneOf(input.role, ROLES, "role");
  const trip_id = await tripId(db, input.trip);
  const link = optText(input.session_link, 500);
  if (link && !/^(https?|claude):\/\//.test(link)) throw new InvalidInput("session_link must be a claude:// or https:// link");
  await db.run("INSERT INTO agent_runs (role, trip_id, started_at, trigger, model, session_link, usage_start_pct) VALUES (?, ?, ?, ?, ?, ?, ?)", [
    role,
    trip_id,
    now.toISOString(),
    optText(input.trigger, 200),
    optText(input.model, 100),
    link,
    pct(input.usage_pct, "usage_pct"),
  ]);
  const id = (await first<{ id: number }>(db, "SELECT last_insert_rowid() AS id"))!.id;
  await recordWork(db, id, trip_id, input.work);
  return toRun((await first<Record<string, unknown>>(db, "SELECT * FROM agent_runs WHERE id = ?", [id]))!);
}

export async function finishRun(
  db: SqlDriver,
  input: { run_id?: unknown; status?: unknown; summary?: unknown; usage_pct?: unknown; counts?: unknown; session_link?: unknown; work?: unknown },
  now: Date,
): Promise<AgentRun> {
  const id = Number(input.run_id);
  const cur = await first<Record<string, unknown>>(db, "SELECT * FROM agent_runs WHERE id = ?", [id]);
  if (!cur) throw new NotFound(`No run ${input.run_id}`);
  const status = oneOf(input.status, RUN_STATUSES.filter((s) => s !== "running"), "status", "ok");
  const counts = input.counts && typeof input.counts === "object" ? Object.fromEntries(Object.entries(input.counts).filter(([, v]) => typeof v === "number")) : json(cur.counts, {});
  const link = optText(input.session_link, 500) ?? (cur.session_link as string | null);
  await db.run("UPDATE agent_runs SET finished_at = ?, status = ?, summary = ?, usage_end_pct = ?, counts = ?, session_link = ? WHERE id = ?", [
    now.toISOString(),
    status,
    optText(input.summary, 4000),
    pct(input.usage_pct, "usage_pct"),
    JSON.stringify(counts),
    link,
    id,
  ]);
  await recordWork(db, id, cur.trip_id as number | null, input.work);
  return toRun((await first<Record<string, unknown>>(db, "SELECT * FROM agent_runs WHERE id = ?", [id]))!);
}

export async function listRuns(db: SqlDriver, opts: { trip_id?: number; since?: string; limit?: number } = {}): Promise<AgentRun[]> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (opts.trip_id !== undefined) {
    where.push("trip_id = ?");
    params.push(opts.trip_id);
  }
  if (opts.since) {
    where.push("started_at >= ?");
    params.push(opts.since);
  }
  const rows = await db.all(`SELECT * FROM agent_runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY started_at DESC LIMIT ?`, [...params, opts.limit ?? 50]);
  return rows.map(toRun);
}

/** When each role's latest finished run started, for a trip or the whole agency. */
export async function lastRunByRole(db: SqlDriver, trip_id?: number): Promise<Record<string, string>> {
  const rows = await db.all<{ role: string; at: string }>(`SELECT role, MAX(started_at) AS at FROM agent_runs WHERE status != 'running' ${trip_id === undefined ? "" : "AND trip_id = ?"} GROUP BY role ORDER BY at DESC`, trip_id === undefined ? [] : [trip_id]);
  return Object.fromEntries(rows.map((r) => [r.role, r.at]));
}

/**
 * What one run used of the weekly limit. The start and end readings are the whole
 * account's, so a run that overlapped other Claude work reads high; null when a
 * reading is missing or the week reset during the run.
 */
export function runUsage(r: Pick<AgentRun, "usage_start_pct" | "usage_end_pct">): number | null {
  if (r.usage_start_pct === null || r.usage_end_pct === null || r.usage_end_pct < r.usage_start_pct) return null;
  return Math.round((r.usage_end_pct - r.usage_start_pct) * 10) / 10;
}

/** Runs and usage over the last 7 days, by role. */
export async function usageSummary(db: SqlDriver, now: Date) {
  const since = new Date(now.getTime() - 7 * 86400_000).toISOString();
  const runs = await listRuns(db, { since, limit: 1000 });
  const byRole = new Map<string, { role: string; runs: number; pct: number; unmeasured: number }>();
  for (const r of runs) {
    const u = runUsage(r);
    const row = byRole.get(r.role) ?? { role: r.role, runs: 0, pct: 0, unmeasured: 0 };
    row.runs++;
    if (u === null) row.unmeasured++;
    else row.pct = Math.round((row.pct + u) * 10) / 10;
    byRole.set(r.role, row);
  }
  const roles = [...byRole.values()].sort((a, b) => b.pct - a.pct);
  return { since, runs: runs.length, pct: Math.round(roles.reduce((s, r) => s + r.pct, 0) * 10) / 10, roles };
}

// ---- findings ----

const toFinding = (r: Record<string, unknown>): Finding => ({ ...(r as unknown as Finding), links: json(r.links, {}) });

export interface FindingInput {
  key?: unknown;
  trip?: unknown;
  kind?: unknown;
  title?: unknown;
  detail?: unknown;
  action?: unknown;
  priority?: unknown;
  due_on?: unknown;
  value_cents?: unknown;
  links?: unknown;
  run_id?: unknown;
}

function linksOf(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) throw new InvalidInput("links must be an object of label → URL");
  const out: Record<string, string> = {};
  for (const [k, url] of Object.entries(v)) {
    if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new InvalidInput(`links.${k} must be an http(s) URL`);
    out[k] = url;
  }
  return out;
}

/**
 * Raise or refresh a finding by its key. A finding the owner dismissed or finished
 * stays that way; one that was snoozed stays snoozed until its date.
 */
export async function saveFinding(db: SqlDriver, input: FindingInput, now: Date): Promise<{ finding: Finding; created: boolean }> {
  const key = text(input.key, "key", 200);
  const kind = oneOf(input.kind, FINDING_KINDS, "kind");
  const priority = oneOf(input.priority, PRIORITIES, "priority", "normal");
  const title = text(input.title, "title", 300);
  const value = input.value_cents === undefined || input.value_cents === null ? null : Number(input.value_cents);
  if (value !== null && !Number.isInteger(value)) throw new InvalidInput("value_cents must be whole cents");
  const trip_id = await tripId(db, input.trip);
  const run_id = input.run_id === undefined || input.run_id === null ? null : Number(input.run_id);
  const iso = now.toISOString();
  const cur = await first<Record<string, unknown>>(db, "SELECT * FROM findings WHERE key = ?", [key]);
  const vals: SqlValue[] = [trip_id, kind, title, optText(input.detail), optText(input.action, 300), priority, day(input.due_on, "due_on"), value, JSON.stringify(linksOf(input.links)), run_id];
  if (cur) {
    await db.run("UPDATE findings SET trip_id = ?, kind = ?, title = ?, detail = ?, action = ?, priority = ?, due_on = ?, value_cents = ?, links = ?, run_id = COALESCE(?, run_id), updated_at = ? WHERE key = ?", [...vals, iso, key]);
  } else {
    await db.run("INSERT INTO findings (trip_id, kind, title, detail, action, priority, due_on, value_cents, links, run_id, key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [...vals, key, iso, iso]);
  }
  return { finding: toFinding((await first<Record<string, unknown>>(db, "SELECT * FROM findings WHERE key = ?", [key]))!), created: !cur };
}

export async function updateFinding(db: SqlDriver, id: number, input: { status?: unknown; snoozed_until?: unknown }, now: Date): Promise<Finding> {
  const cur = await first<Record<string, unknown>>(db, "SELECT * FROM findings WHERE id = ?", [id]);
  if (!cur) throw new NotFound(`No finding ${id}`);
  const status = oneOf(input.status, FINDING_STATUSES, "status");
  const until = status === "snoozed" ? day(input.snoozed_until, "snoozed_until") : null;
  if (status === "snoozed" && !until) throw new InvalidInput("snoozed_until is required to snooze");
  await db.run("UPDATE findings SET status = ?, snoozed_until = ?, updated_at = ? WHERE id = ?", [status, until, now.toISOString(), id]);
  return toFinding((await first<Record<string, unknown>>(db, "SELECT * FROM findings WHERE id = ?", [id]))!);
}

/** Open findings: new, seen or accepted, plus snoozed ones whose date has come. */
/** Findings, questions and notes take `general`: with a trip, also those about no trip in particular. */
export async function listFindings(db: SqlDriver, now: Date, opts: { trip_id?: number; general?: boolean; all?: boolean; limit?: number; time_zone?: string } = {}): Promise<Finding[]> {
  const today = dayAt(now, opts.time_zone);
  const where = opts.all ? ["1 = 1"] : ["(status IN ('new', 'seen', 'accepted') OR (status = 'snoozed' AND snoozed_until <= ?))"];
  const params: SqlValue[] = opts.all ? [] : [today];
  if (opts.trip_id !== undefined) {
    where.push(opts.general ? "(trip_id = ? OR trip_id IS NULL)" : "trip_id = ?");
    params.push(opts.trip_id);
  }
  const rows = await db.all(
    `SELECT * FROM findings WHERE ${where.join(" AND ")} ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, COALESCE(due_on, '9999') , updated_at DESC LIMIT ?`,
    [...params, opts.limit ?? 100],
  );
  return rows.map(toFinding);
}

// ---- questions ----

const toQuestion = (r: Record<string, unknown>): Question => ({ ...(r as unknown as Question), choices: json(r.choices, []) });

export async function askQuestion(db: SqlDriver, input: { trip?: unknown; question?: unknown; why?: unknown; choices?: unknown; run_id?: unknown }, now: Date): Promise<Question> {
  const question = text(input.question, "question", 500);
  const trip_id = await tripId(db, input.trip);
  const dup = await first<Record<string, unknown>>(db, "SELECT * FROM questions WHERE status = 'open' AND question = ? AND COALESCE(trip_id, 0) = COALESCE(?, 0)", [question, trip_id]);
  if (dup) return toQuestion(dup);
  const choices = Array.isArray(input.choices) ? input.choices.filter((c): c is string => typeof c === "string" && !!c.trim()).map((c) => c.trim().slice(0, 200)).slice(0, 8) : [];
  await db.run("INSERT INTO questions (trip_id, question, why, choices, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
    trip_id,
    question,
    optText(input.why, 1000),
    JSON.stringify(choices),
    input.run_id === undefined || input.run_id === null ? null : Number(input.run_id),
    now.toISOString(),
  ]);
  return toQuestion((await first<Record<string, unknown>>(db, "SELECT * FROM questions WHERE id = last_insert_rowid()"))!);
}

/** Answer a question (from the dashboard or a session), drop it, or mark an answer as folded into the brief. */
export async function answerQuestion(db: SqlDriver, id: number, input: { answer?: unknown; by?: unknown; drop?: unknown; used?: unknown }, now: Date): Promise<Question> {
  const cur = await first<Record<string, unknown>>(db, "SELECT * FROM questions WHERE id = ?", [id]);
  if (!cur) throw new NotFound(`No question ${id}`);
  const iso = now.toISOString();
  if (input.drop === true) await db.run("UPDATE questions SET status = 'dropped' WHERE id = ?", [id]);
  else if (input.used === true) await db.run("UPDATE questions SET used_at = ? WHERE id = ?", [iso, id]);
  else await db.run("UPDATE questions SET status = 'answered', answer = ?, answered_by = ?, answered_at = ?, used_at = NULL WHERE id = ?", [text(input.answer, "answer", 4000), optText(input.by, 50), iso, id]);
  return toQuestion((await first<Record<string, unknown>>(db, "SELECT * FROM questions WHERE id = ?", [id]))!);
}

export async function listQuestions(db: SqlDriver, opts: { trip_id?: number; general?: boolean; status?: "open" | "answered" | "unused" | "all" } = {}): Promise<Question[]> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  const st = opts.status ?? "open";
  if (st === "open") where.push("status = 'open'");
  if (st === "answered") where.push("status = 'answered'");
  if (st === "unused") where.push("status = 'answered' AND used_at IS NULL");
  if (opts.trip_id !== undefined) {
    where.push(opts.general ? "(trip_id = ? OR trip_id IS NULL)" : "trip_id = ?");
    params.push(opts.trip_id);
  }
  const rows = await db.all(`SELECT * FROM questions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT 200`, params);
  return rows.map(toQuestion);
}

// ---- notes from the owner ----

export async function addNote(db: SqlDriver, input: { trip?: unknown; text?: unknown; author?: unknown }, now: Date): Promise<TeamNote> {
  await db.run("INSERT INTO team_notes (trip_id, text, author, created_at) VALUES (?, ?, ?, ?)", [await tripId(db, input.trip), text(input.text, "text", 4000), optText(input.author, 50), now.toISOString()]);
  return (await first<TeamNote>(db, "SELECT * FROM team_notes WHERE id = last_insert_rowid()"))!;
}

export async function handleNote(db: SqlDriver, id: number, input: { run_id?: unknown; reply?: unknown }, now: Date): Promise<TeamNote> {
  const res = await db.run("UPDATE team_notes SET handled_at = ?, handled_by_run = ?, reply = ? WHERE id = ?", [
    now.toISOString(),
    input.run_id === undefined || input.run_id === null ? null : Number(input.run_id),
    optText(input.reply, 2000),
    id,
  ]);
  if (!res.changes) throw new NotFound(`No note ${id}`);
  return (await first<TeamNote>(db, "SELECT * FROM team_notes WHERE id = ?", [id]))!;
}

export async function listNotes(db: SqlDriver, opts: { trip_id?: number; general?: boolean; unhandled?: boolean; limit?: number } = {}): Promise<TeamNote[]> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (opts.unhandled) where.push("handled_at IS NULL");
  if (opts.trip_id !== undefined) {
    where.push(opts.general ? "(trip_id = ? OR trip_id IS NULL)" : "trip_id = ?");
    params.push(opts.trip_id);
  }
  return db.all<TeamNote>(`SELECT * FROM team_notes ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`, [...params, opts.limit ?? 50]);
}

// ---- best-value picks ----

export async function setPick(
  db: SqlDriver,
  trip: Trip,
  input: { stay_id?: unknown; hotel_key?: unknown; headline?: unknown; reasoning?: unknown; score?: unknown; ranking?: unknown; run_id?: unknown; clear?: unknown },
  now: Date,
): Promise<HotelPick | null> {
  const stay_id = text(input.stay_id, "stay_id", 100);
  if (!trip.spec.stays.some((s) => s.id === stay_id)) throw new InvalidInput(`Trip ${trip.slug} has no stay "${stay_id}" (stays: ${trip.spec.stays.map((s) => s.id).join(", ")})`);
  if (input.clear === true) {
    await db.run("DELETE FROM hotel_picks WHERE trip_id = ? AND stay_id = ?", [trip.id, stay_id]);
    return null;
  }
  const score = input.score === undefined || input.score === null ? null : Number(input.score);
  if (score !== null && !(score >= 0 && score <= 10)) throw new InvalidInput("score must be 0 to 10");
  const ranking = Array.isArray(input.ranking)
    ? input.ranking
        .filter((r): r is { key: string; score?: number; note?: string } => !!r && typeof r === "object" && typeof (r as { key?: unknown }).key === "string")
        .slice(0, 30)
        .map((r) => ({ key: r.key, ...(typeof r.score === "number" ? { score: r.score } : {}), ...(typeof r.note === "string" ? { note: r.note.slice(0, 300) } : {}) }))
    : [];
  await db.run(
    `INSERT INTO hotel_picks (trip_id, stay_id, hotel_key, headline, reasoning, score, ranking, run_id, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(trip_id, stay_id) DO UPDATE SET hotel_key = excluded.hotel_key, headline = excluded.headline, reasoning = excluded.reasoning, score = excluded.score, ranking = excluded.ranking, run_id = excluded.run_id, set_at = excluded.set_at`,
    [
      trip.id,
      stay_id,
      text(input.hotel_key, "hotel_key", 200),
      text(input.headline, "headline", 200),
      text(input.reasoning, "reasoning", 4000),
      score,
      JSON.stringify(ranking),
      input.run_id === undefined || input.run_id === null ? null : Number(input.run_id),
      now.toISOString(),
    ],
  );
  return (await tripPicks(db, trip.id)).find((p) => p.stay_id === stay_id) ?? null;
}

export async function tripPicks(db: SqlDriver, trip_id: number): Promise<HotelPick[]> {
  const rows = await db.all<Record<string, unknown>>("SELECT * FROM hotel_picks WHERE trip_id = ? ORDER BY stay_id", [trip_id]);
  if (!rows.length) return [];
  const profiles = await hotelProfiles(db);
  const booked = bookedParts(await listBookings(db, trip_id)).stays;
  return rows.map((r) => ({
    stay_id: r.stay_id as string,
    hotel_key: r.hotel_key as string,
    turned_down_by: booked.has(r.stay_id as string) ? [] : (profiles.get(r.hotel_key as string)?.feedback ?? []).filter((f) => f.verdict === "no").map((f) => f.who),
    headline: r.headline as string,
    reasoning: r.reasoning as string,
    score: (r.score as number | null) ?? null,
    ranking: json(r.ranking, []),
    set_at: r.set_at as string,
    run_id: (r.run_id as number | null) ?? null,
  }));
}

// ---- who's traveling (names stay in the private database, not in code) ----

const PEOPLE_KEY = "agency.people";

/** The people the team plans for, by first name, e.g. for "who answered". */
export async function getPeople(db: SqlDriver): Promise<string[]> {
  const r = await first<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", [PEOPLE_KEY]);
  return json<string[]>(r?.value, []).filter((p) => typeof p === "string");
}

export async function setPeople(db: SqlDriver, people: unknown): Promise<string[]> {
  if (!Array.isArray(people) || !people.every((p) => typeof p === "string")) throw new InvalidInput("people must be a list of names");
  const clean = [...new Set(people.map((p) => p.trim().slice(0, 40)).filter(Boolean))].slice(0, 8);
  await db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [PEOPLE_KEY, JSON.stringify(clean)]);
  return clean;
}
