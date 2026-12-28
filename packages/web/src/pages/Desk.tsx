import { Link } from "react-router";
import type { Desk as DeskData } from "../api.ts";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { FindingCard, QuestionCard, ROLE_LABEL, RunList, TellTeam } from "../components/Team.tsx";
import { ago, day, money, plural } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

const LEVEL_DOT: Record<string, string> = { ok: "bg-good", warn: "bg-accent", bad: "bg-alert" };

export function Desk() {
  const { data, error, isLoading } = useGet<DeskData>("/api/desk");
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  const { needs, trips, deadlines, runs, usage, notes, health } = data;
  const tripNames = new Map(trips.map((t) => [t.id, t.name]));
  const teamStarted = runs.length > 0;
  const healthy = health.summary.bad === 0 && health.summary.warn === 0;

  return (
    <>
      <PageHeader title="Agency desk" sub="What your travel team needs from you, what it found, and what's coming up." />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid content-start gap-4">
          <Card title="Needs you" action={needs.length ? plural(needs.length, "item") : undefined}>
            {needs.length === 0 ? (
              <Empty>{teamStarted ? "Nothing needs you right now. The team will raise decisions and questions here." : "Nothing yet. Once the team's scheduled runs start, decisions, bookings and questions show up here."}</Empty>
            ) : (
              <ul className="divide-y divide-line-soft">
                {needs.map((n) => (n.type === "finding" ? <FindingCard key={`f${n.finding.id}`} f={n.finding} trip={n.trip} /> : <QuestionCard key={`q${n.question.id}`} q={n.question} trip={n.trip} />))}
              </ul>
            )}
          </Card>

          <Card title="Trips">
            {trips.length === 0 ? (
              <Empty>No trips being planned.</Empty>
            ) : (
              <ul className="divide-y divide-line-soft">
                {trips.map((t) => (
                  <li key={t.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <Link to={`/trips/${t.slug}`} className="tap font-serif text-[18px] leading-snug tracking-tight hover:underline">
                        {t.name}
                      </Link>
                      <span className="text-[12.5px] text-muted">
                        {t.days_away > 0 ? `in ${plural(t.days_away, "day")}` : t.days_away === 0 ? "starts today" : "under way"} · {day(t.starts)}
                        {t.status !== "planning" && <span className="chip ml-2">{t.status}</span>}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[12.5px] text-muted">
                      <span>
                        {t.status === "planning" ? "Cheapest whole trip" : "Whole trip"} <span className="num text-ink">{money(t.best_total_cents, t.currency)}</span>
                      </span>
                      <span>
                        {t.has_brief ? (
                          "Brief written"
                        ) : (
                          <Link to={`/trips/${t.slug}?tab=plan`} className="tap text-accent hover:underline">
                            No brief yet
                          </Link>
                        )}
                      </span>
                      {t.open_questions > 0 && <span>{plural(t.open_questions, "open question")}</span>}
                      <span>{t.last_lead_run ? `Trip lead ran ${ago(t.last_lead_run.started_at)}` : "Trip lead hasn't run yet"}</span>
                    </div>
                    {t.last_lead_run?.summary && <p className="mt-1 text-[12.5px]">{t.last_lead_run.summary}</p>}
                    {t.findings.length > 0 && (
                      <ul className="mt-1.5 grid gap-0.5 text-[12.5px]">
                        {t.findings.map((f) => (
                          <li key={f.id}>
                            {f.title}
                            <span className="text-faint"> · {ago(f.updated_at)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Tell the team">
            <TellTeam notes={notes} />
          </Card>
        </div>

        <div className="grid content-start gap-4">
          <Card title="Coming up">
            {deadlines.length === 0 ? (
              <Empty>No deadlines in the next six weeks.</Empty>
            ) : (
              <ul className="grid gap-1.5 px-4 py-3 text-[13px]">
                {deadlines.map((d) => (
                  <li key={`${d.date}${d.text}`} className="flex gap-3">
                    <span className="num w-[5.25rem] shrink-0 whitespace-nowrap text-muted">{day(d.date).replace(/, \d{4}$/, "")}</span>
                    <span className="min-w-0">
                      {d.text}
                      {d.trip && <span className="text-faint"> · {d.trip.name}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card
            title="Health"
            action={
              <Link className="tap text-accent hover:underline" to="/health">
                Details
              </Link>
            }
          >
            <div className="px-4 py-3 text-[13px]">
              <div className="flex items-center gap-2">
                <span className={`h-2.5 w-2.5 rounded-full ${health.summary.bad ? LEVEL_DOT.bad : health.summary.warn ? LEVEL_DOT.warn : LEVEL_DOT.ok}`} aria-hidden="true" />
                {healthy ? "Every price watch is working." : `${plural(health.summary.bad + health.summary.warn, "problem")} to look at`}
              </div>
              {health.issues.length > 0 && (
                <ul className="mt-2 grid gap-1 text-[12.5px] text-muted">
                  {health.issues.map((i) => (
                    <li key={i.text} className="flex gap-2">
                      <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${LEVEL_DOT[i.level]}`} aria-hidden="true" />
                      {i.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card title="The team this week" action={usage.runs ? `${usage.pct.toFixed(1)}% of your weekly limit` : undefined}>
            {runs.length === 0 ? (
              <Empty>No runs yet. Each scheduled run will show what it did and how much of your weekly limit it used.</Empty>
            ) : (
              <>
                {usage.roles.length > 0 && (
                  <ul className="grid gap-0.5 px-4 pt-2 text-[12.5px] text-muted">
                    {usage.roles.map((r) => (
                      <li key={r.role} className="flex justify-between gap-3">
                        <span>
                          {ROLE_LABEL[r.role] ?? r.role} · {plural(r.runs, "run")}
                        </span>
                        <span className="num">{r.unmeasured === r.runs ? "not measured" : `${r.pct.toFixed(1)}%`}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <RunList runs={runs.slice(0, 6)} trips={tripNames} />
              </>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
