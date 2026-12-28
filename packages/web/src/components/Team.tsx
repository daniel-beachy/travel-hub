import { daysBetween } from "@travel-hub/core/dates";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { type AgentRun, api, DEMO, type Finding, type Question, type TeamNote } from "../api.ts";
import { todayPlus } from "../lib/clock.ts";
import { ago, day } from "../lib/format.ts";
import { useMoney } from "../lib/money.ts";
import { useGet, useSend } from "../lib/hooks.ts";
import { Markdown } from "./Markdown.tsx";

export const ROLE_LABEL: Record<string, string> = {
  trip_lead: "Trip lead",
  deals: "Deals",
  lodging: "Lodging",
  activities: "Activities",
  logistics: "Logistics",
  itinerary: "Itinerary check",
  weekly_review: "Weekly review",
  interview: "Interview",
  debrief: "Debrief",
  other: "Agent",
};

const KIND_LABEL: Record<string, string> = {
  deal: "Deal",
  lodging: "Lodging",
  activity: "Activity",
  logistics: "Logistics",
  itinerary: "Itinerary",
  deadline: "Deadline",
  risk: "Risk",
  idea: "Idea",
};

const PRIORITY_CLASS: Record<string, string> = { urgent: "border-alert text-alert", high: "border-accent text-accent", normal: "", low: "text-faint" };

function inDays(date: string): number {
  return daysBetween(todayPlus(), date);
}

/** The people the team plans for (set on the Setup page), with "Both"/"Everyone" when there are several. */
function usePeople(withGroup: boolean): string[] {
  const people = useGet<{ people: string[] }>("/api/people").data?.people ?? [];
  if (!withGroup || people.length < 2) return people;
  return [...people, people.length === 2 ? "Both" : "Everyone"];
}

function WhoSelect({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: string[]; label: string }) {
  if (options.length === 0) return null;
  return (
    <select className="field" value={value || options[0]} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {options.map((p) => (
        <option key={p}>{p}</option>
      ))}
    </select>
  );
}

export function dueText(date: string): string {
  const n = inDays(date);
  if (n < -1) return `${-n} days overdue`;
  if (n === -1) return "due yesterday";
  if (n === 0) return "due today";
  if (n === 1) return "due tomorrow";
  return n <= 14 ? `due in ${n} days (${day(date)})` : `due ${day(date)}`;
}

/** One finding: title, why, what to do, and the owner's buttons. */
export function FindingCard({ f, trip }: { f: Finding; trip?: { slug: string; name: string; currency: string } | null }) {
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const send = useSend((body: { status: string; snoozed_until?: string }) => api(`/api/findings/${f.id}`, body, "PATCH"));
  const week = todayPlus(7);
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className={`chip text-[11px] ${PRIORITY_CLASS[f.priority] ?? ""}`}>{f.priority === "urgent" ? "Urgent" : KIND_LABEL[f.kind]}</span>
        <span className="font-medium">{f.title}</span>
        {f.value_cents !== null && <span className="num text-[12.5px] text-good">save about {money(f.value_cents, trip?.currency)}</span>}
      </div>
      <div className="mt-0.5 text-[12.5px] text-muted">
        {trip && (
          <>
            <Link className="tap hover:underline" to={`/trips/${trip.slug}?tab=team`}>
              {trip.name}
            </Link>
            {" · "}
          </>
        )}
        {f.due_on && <span className={inDays(f.due_on) <= 2 ? "text-alert" : ""}>{dueText(f.due_on)} · </span>}
        found {ago(f.updated_at)}
      </div>
      {f.action && (
        <p className="mt-1.5 text-[13px]">
          <span className="text-faint">To do: </span>
          {f.action}
        </p>
      )}
      {f.detail && (
        <div className="mt-1.5">
          {open ? (
            <Markdown text={f.detail} className="rounded-md border border-line-soft px-3 py-2" />
          ) : (
            <button type="button" className="tap text-[12.5px] text-accent hover:underline" onClick={() => setOpen(true)}>
              Why, with the numbers
            </button>
          )}
        </div>
      )}
      {Object.keys(f.links).length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-x-3 text-[12.5px]">
          {Object.entries(f.links).map(([label, url]) => (
            <a key={label} href={url} target="_blank" rel="noreferrer" className="tap text-accent hover:underline">
              {label}
            </a>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {f.action && f.status !== "accepted" && (
          <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px]" disabled={send.isPending} onClick={() => send.mutate({ status: "accepted" })}>
            I'll do it
          </button>
        )}
        <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px]" disabled={send.isPending} onClick={() => send.mutate({ status: "done" })}>
          Done
        </button>
        <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px]" disabled={send.isPending} onClick={() => send.mutate({ status: "snoozed", snoozed_until: week })}>
          Snooze a week
        </button>
        <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px]" disabled={send.isPending} onClick={() => send.mutate({ status: "dismissed" })}>
          Not interested
        </button>
        {f.status === "accepted" && <span className="self-center text-[12px] text-muted">You said you'd do this.</span>}
      </div>
    </li>
  );
}

/** A question from the team, answered in place. */
export function QuestionCard({ q, trip }: { q: Question; trip?: { slug: string; name: string } | null }) {
  const [answer, setAnswer] = useState("");
  const people = usePeople(true);
  const [picked, setBy] = useState("");
  const by = picked || people[0] || "";
  const send = useSend((body: { answer?: string; by?: string; drop?: boolean }) => api(`/api/questions/${q.id}/answer`, body));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (answer.trim()) send.mutate({ answer: answer.trim(), by: by || undefined });
  };
  if (q.status !== "open")
    return (
      <li className="px-4 py-3">
        <div className="text-[13px]">{q.question}</div>
        <div className="mt-0.5 text-[12.5px] text-muted">
          {q.status === "dropped" ? "No longer needed" : `${q.answered_by ?? "Answered"}: ${q.answer}`}
          {q.status === "answered" && <span className="text-faint"> · {q.used_at ? "in the brief" : "waiting for the next run"}</span>}
        </div>
      </li>
    );
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="chip text-[11px]">Question</span>
        <span className="font-medium">{q.question}</span>
      </div>
      <div className="mt-0.5 text-[12.5px] text-muted">
        {trip && (
          <>
            <Link className="tap hover:underline" to={`/trips/${trip.slug}?tab=team`}>
              {trip.name}
            </Link>
            {" · "}
          </>
        )}
        asked {ago(q.created_at)}
        {q.why ? ` · ${q.why}` : ""}
      </div>
      {q.choices.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {q.choices.map((c) => (
            <button key={c} type="button" className="btn !min-h-0 max-w-full !whitespace-normal px-2 py-0.5 text-left text-[12px]" disabled={send.isPending} onClick={() => send.mutate({ answer: c, by: by || undefined })}>
              {c}
            </button>
          ))}
        </div>
      )}
      <form onSubmit={submit} className="mt-2 flex flex-wrap items-center gap-1.5">
        <input className="field min-w-[12rem] flex-1" placeholder={q.choices.length ? "Or say something else" : "Your answer"} value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label={`Answer: ${q.question}`} />
        {people.length > 0 && <span className="text-[12.5px] text-muted">as</span>}
        <WhoSelect value={by} onChange={setBy} options={people} label="Who's answering" />
        <button type="submit" className="btn btn-primary" disabled={!answer.trim() || send.isPending}>
          Answer
        </button>
        <button type="button" className="tap text-[12.5px] text-muted hover:underline" disabled={send.isPending} onClick={() => send.mutate({ drop: true })}>
          Skip
        </button>
      </form>
      {send.error && <p className="mt-1 text-[12px] text-alert">{send.error.message}</p>}
    </li>
  );
}

/** "Tell the team": a note the next run reads and acts on. */
export function TellTeam({ trip, notes }: { trip?: string; notes: TeamNote[] }) {
  const [text, setText] = useState("");
  const people = usePeople(false);
  const [picked, setAuthor] = useState("");
  const author = picked || people[0] || "";
  const send = useSend((body: { trip?: string; text: string; author?: string }) => api("/api/notes", body));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    send.mutate({ trip, text: text.trim(), author: author || undefined }, { onSuccess: () => setText("") });
  };
  return (
    <div className="px-4 py-3">
      <form onSubmit={submit} className="grid gap-1.5">
        <textarea
          className="field min-h-[64px] w-full resize-y"
          placeholder={trip ? "Anything the team should know or look into for this trip" : "Anything the team should know or look into"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Note for the team"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {people.length > 0 && <span className="text-[12.5px] text-muted">From</span>}
          <WhoSelect value={author} onChange={setAuthor} options={people} label="From" />
          <button type="submit" className="btn btn-primary" disabled={!text.trim() || send.isPending}>
            Tell the team
          </button>
          <span className="text-[12px] text-muted">{DEMO ? "In the real hub the next run reads it and replies here." : "The next run reads it and replies here."}</span>
        </div>
      </form>
      {notes.length > 0 && (
        <ul className="mt-3 grid gap-2">
          {notes.slice(0, 6).map((n) => (
            <li key={n.id} className="text-[12.5px]">
              <div>
                <span className="text-faint">{n.author ?? "You"}, {ago(n.created_at)}: </span>
                {n.text}
              </div>
              <div className="text-muted">{n.handled_at ? `↳ ${n.reply ?? "Handled"}` : "↳ Waiting for the next run"}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function runUsageText(r: AgentRun): string {
  if (r.usage_start_pct === null || r.usage_end_pct === null || r.usage_end_pct < r.usage_start_pct) return "";
  return `${(Math.round((r.usage_end_pct - r.usage_start_pct) * 10) / 10).toFixed(1)}% of the week`;
}

export function RunList({ runs, trips }: { runs: AgentRun[]; trips?: Map<number, string> }) {
  return (
    <ul className="divide-y divide-line-soft">
      {runs.map((r) => (
        <li key={r.id} className="px-4 py-2.5 text-[13px]">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span>
              <span className="font-medium">{ROLE_LABEL[r.role] ?? r.role}</span>
              {r.trip_id !== null && trips?.get(r.trip_id) && <span className="text-muted"> · {trips.get(r.trip_id)}</span>}
              {r.status === "failed" && <span className="ml-1.5 text-alert">failed</span>}
              {r.status === "running" && <span className="ml-1.5 text-accent">running</span>}
              {r.status === "quiet" && <span className="ml-1.5 text-faint">nothing to do</span>}
              {r.work && r.status !== "quiet" && <span className="ml-1.5 text-faint">{r.work === "none" ? "nothing to do" : `${r.work} run`}</span>}
            </span>
            <span className="text-[12px] text-muted">
              {ago(r.started_at)}
              {runUsageText(r) && ` · ${runUsageText(r)}`}
              {r.session_link && (
                <>
                  {" · "}
                  <a className="tap text-accent hover:underline" href={r.session_link}>
                    Open session
                  </a>
                </>
              )}
            </span>
          </div>
          {r.summary && <p className="mt-0.5 text-[12.5px] text-muted">{r.summary}</p>}
        </li>
      ))}
    </ul>
  );
}
