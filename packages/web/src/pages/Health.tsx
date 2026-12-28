import { Link } from "react-router";
import type { HubHealth } from "../api.ts";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { RunList } from "../components/Team.tsx";
import { ago, plural } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

type WatchRow = HubHealth["watches"][number];

const LEVEL: Record<string, { dot: string; label: string }> = {
  ok: { dot: "bg-good", label: "Working" },
  warn: { dot: "bg-accent", label: "Look at this" },
  bad: { dot: "bg-alert", label: "Broken" },
  paused: { dot: "bg-faint", label: "Off or paused" },
};

const WORK = { full: "Full run", light: "Quick look", none: "Nothing to do" } as const;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Results per check, oldest first; failed or far-below-usual checks in warning colours. */
function Bars({ w }: { w: WatchRow }) {
  const max = Math.max(1, ...w.history.map((c) => c.results));
  const low = (n: number) => w.usual_results !== null && n <= w.usual_results * 0.6;
  const label = w.history.map((c) => (c.status === "ok" ? `${c.results}` : "failed")).join(", ");
  return (
    <div className="flex h-7 items-end gap-[2px]" role="img" aria-label={`Results in the last ${w.history.length} checks: ${label}`}>
      {w.history.map((c) => (
        <span
          key={c.id}
          title={`${when(c.started_at)} · ${c.status === "ok" ? `${c.results} results, ${c.priced} priced` : `failed: ${c.error ?? ""}`}`}
          className={`w-[5px] rounded-sm ${c.status !== "ok" || c.results === 0 ? "bg-alert" : low(c.results) ? "bg-alert opacity-60" : "bg-accent opacity-70"}`}
          style={{ height: `${c.status === "ok" ? Math.max(8, (c.results / max) * 100) : 100}%` }}
        />
      ))}
    </div>
  );
}

export function Health() {
  const { data, error, isLoading } = useGet<HubHealth>("/api/hub-health");
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  const { summary, watches, agents, work } = data;
  const problems = summary.bad + summary.warn;
  return (
    <>
      <PageHeader title="Health" sub="Every watch and the team's runs: failures, late checks, and sudden drops in how many results come back." />
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(["ok", "warn", "bad", "paused"] as const).map((k) => (
            <div key={k} className="card px-4 py-3">
              <div className="eyebrow flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${LEVEL[k]!.dot}`} aria-hidden="true" />
                {LEVEL[k]!.label}
              </div>
              <div className="num mt-1 text-[22px] font-semibold">{summary[k]}</div>
            </div>
          ))}
        </div>

        <Card title="Price watches" action={problems ? plural(problems, "problem") : "All working"}>
          {watches.length === 0 ? (
            <Empty>No watches yet.</Empty>
          ) : (
            <ul className="divide-y divide-line-soft">
              {watches.map((w) => (
                <li key={w.watch.id} className="grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-2">
                      <span className={`h-2 w-2 shrink-0 translate-y-[-1px] rounded-full ${LEVEL[w.level]!.dot}`} aria-hidden="true" />
                      <span className="sr-only">{LEVEL[w.level]!.label}:</span>
                      <Link to={`/watches/${w.watch.id}`} className="tap font-medium hover:underline">
                        {w.watch.label}
                      </Link>
                    </div>
                    <div className="mt-0.5 pl-4 text-[12.5px] text-muted">
                      {w.watch.kind === "flight" ? "Flights" : w.watch.kind === "page" ? "Web page" : "Hotels"} · checked {ago(w.watch.last_checked_at)} · every {Math.round(w.watch.interval_minutes / 60)} hours
                      {w.results !== null && w.watch.kind !== "page" && (
                        <>
                          {" · "}
                          <span className="num">{w.results}</span> results{w.usual_results !== null ? ` (usually ${w.usual_results})` : ""}, <span className="num">{w.priced}</span> priced
                        </>
                      )}
                    </div>
                    {w.reasons.length > 0 && (
                      <ul className="mt-1 pl-4 text-[12.5px]">
                        {w.reasons.map((r) => (
                          <li key={r} className={w.level === "bad" ? "text-alert" : ""}>
                            {r}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="pl-4 sm:pl-0">
                    <Bars w={w} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
            A watch is flagged when a check fails, when it's late (more than twice its interval), when some of its searches fail three checks in a row, or when a check returns 40% fewer results or prices than usual. Two low checks in a row also send an alert. Bars show each check's results, newest on the right.
          </p>
        </Card>

        <Card title="Anything for the team to do?">
          {work.length === 0 ? (
            <Empty>No trips yet.</Empty>
          ) : (
            <ul className="divide-y divide-line-soft">
              {work.map((w) => (
                <li key={w.trip.id} className="grid gap-x-4 gap-y-1 px-4 py-3 text-[13px] sm:grid-cols-[7.5rem_minmax(0,1fr)]">
                  <span className={w.work === "full" ? "font-medium text-accent" : "text-muted"}>{WORK[w.work]}</span>
                  <div className="min-w-0">
                    <Link to={`/trips/${w.trip.slug}`} className="tap font-medium hover:underline">
                      {w.trip.name}
                    </Link>
                    <ul className="mt-0.5 text-[12.5px] text-muted">
                      {w.reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">What a scheduled run is told right now, before it reads anything else. With nothing to do it stops at once.</p>
        </Card>

        <Card title="The team's runs">
          {!agents.team_started ? (
            <Empty>The team hasn't run yet. Once its scheduled runs start, late, failed or stuck runs show here.</Empty>
          ) : (
            <>
              {agents.issues.length > 0 ? (
                <ul className="grid gap-1 px-4 pt-3 text-[13px]">
                  {agents.issues.map((i) => (
                    <li key={i.text} className="flex gap-2">
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${LEVEL[i.level]!.dot}`} aria-hidden="true" />
                      {i.text}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-4 pt-3 text-[13px] text-muted">Every scheduled run is on time.</p>
              )}
              <RunList runs={agents.runs.slice(0, 10)} />
            </>
          )}
        </Card>
      </div>
    </>
  );
}
