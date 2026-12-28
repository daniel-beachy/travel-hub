import type { RankedTrip, Tier, TripOverview } from "@travel-hub/core";
import { useState } from "react";
import { docLink, type TripTeam } from "../api.ts";
import { ago, dayShort, plural } from "../lib/format.ts";
import { useMoney } from "../lib/money.ts";
import { useGet } from "../lib/hooks.ts";
import { Markdown } from "./Markdown.tsx";
import { Card, Empty, ErrorNote, Loading } from "./Shell.tsx";
import { FindingCard, QuestionCard, RunList, TellTeam } from "./Team.tsx";

type HotelRow = TripOverview["stays"][number]["hotels"][number];
const MEALS: Record<string, string> = { all_inclusive: "All-inclusive", breakfast: "Breakfast", none: "Room only", unknown: "Meals not checked" };

function tripDates(r: RankedTrip): string {
  return `${dayShort(r.legs[0]!.date)}–${dayShort(r.legs.at(-1)!.date)}`;
}

/** Every flight and stay in this combination is booked. */
const allBooked = (r: RankedTrip | null) => !!r && [...r.legs, ...r.stays].every((x) => x.booked_id !== undefined);

/** The best whole trip per meal plan, plus the team's best-value pick. */
export function TierCards({ tiers, sort, hotels }: { tiers: Tier[]; sort: "per_night" | "total"; hotels: Map<string, HotelRow> }) {
  const money = useMoney();
  const [why, setWhy] = useState(false);
  if (!tiers.length) return null;
  const pick = tiers.find((t) => t.id === "pick");
  const standing = pick?.picks?.filter((p) => !p.turned_down_by.length) ?? [];
  const turnedDown = (pick?.picks ?? []).flatMap((p) => (p.turned_down_by.length ? [`${p.turned_down_by.join(" and ")} said no to ${hotels.get(p.hotel_key)?.name ?? "the hotel the team picked"}.`] : []));
  const value = (r: RankedTrip) => (sort === "per_night" ? r.per_night_cents : r.total_cents);
  const priced = tiers.filter((t) => t.best).map((t) => value(t.best!));
  const cheapest = priced.length ? Math.min(...priced) : null;
  return (
    <Card title="Ways to do this trip" action={sort === "per_night" ? "Best per night in each tier, door to door" : "Cheapest total in each tier, door to door"}>
      <div className={`grid gap-3 p-4 pt-3 sm:grid-cols-2 ${tiers.length === 4 ? "xl:grid-cols-4" : tiers.length > 4 ? "lg:grid-cols-3 xl:grid-cols-4" : "lg:grid-cols-3"}`}>
        {tiers.map((t) => {
          const r = t.best;
          const settled = t.id === "booked" && allBooked(r);
          return (
            <div key={t.id} className={`rounded-lg border px-3 py-2.5 ${t.id === "pick" ? "border-accent bg-accent-wash" : t.id === "booked" ? "border-good bg-good-wash" : "border-line-soft"}`}>
              <div className="eyebrow">{settled ? "As booked" : t.label}</div>
              {!r ? (
                <p className="mt-1.5 text-[12.5px] text-muted">
                  {t.id === "pick" && turnedDown.length ? `${turnedDown.join(" ")} The team chooses another on its next run.` : t.hotels === 0 ? (t.id === "room_only" ? "No room-only hotels priced." : `No hotel in the running is known to be ${t.id === "breakfast" ? "breakfast-included" : t.label.toLowerCase()}. The team records meal plans as it researches.`) : "Nothing fits the filters at this tier."}
                </p>
              ) : (
                <>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="num text-[22px] font-semibold tracking-tight">{money(sort === "per_night" ? r.per_night_cents : r.total_cents)}</span>
                    <span className="text-[12px] text-muted">{sort === "per_night" ? `a night · ${money(r.total_cents)} total` : `total · ${money(r.per_night_cents)}/night`}</span>
                  </div>
                  <div className="text-[12px] text-muted">
                    {tripDates(r)} · {plural(r.nights, "night")} · from {r.legs[0]!.from}
                  </div>
                  <div className={`text-[12px] ${cheapest !== null && value(r) === cheapest ? "font-medium text-good" : "text-muted"}`}>
                    {settled ? "Flights and stays at what you paid" : t.id === "booked" ? "With what you've booked; open parts at today's prices" : cheapest === null || value(r) === cheapest ? "Cheapest way" : `+${money(value(r) - cheapest)}${sort === "per_night" ? " a night" : ""} vs the cheapest`}
                  </div>
                  {r.stays.map((s) => {
                    const h = hotels.get(s.hotel.key);
                    const pros = h?.profile?.pros.slice(0, 2) ?? [];
                    const con = h?.profile?.cons[0];
                    return (
                      <div key={s.stay_id} className="mt-2 border-t border-line-soft pt-2 text-[12.5px]">
                        <div className="font-medium leading-snug">{s.hotel.name}</div>
                        <div className="text-muted">
                          {MEALS[s.meals]} · {s.booked_id !== undefined ? "booked, what you paid" : s.hotel.rating ? `${s.hotel.rating.toFixed(1)}★ rating` : "no rating"}
                          {s.hotel.stars ? ` · ${s.hotel.stars}-star` : ""} · {money(s.hotel.nightly_cents)}/night
                        </div>
                        {h?.profile?.location && <div className="text-muted">{h.profile.location}</div>}
                        {pros.length > 0 || con ? (
                          <ul className="mt-1 text-[12px]">
                            {pros.map((p) => (
                              <li key={p}>
                                <span className="text-good">+</span> {p}
                              </li>
                            ))}
                            {con && (
                              <li className="text-muted">
                                <span className="text-alert">−</span> {con}
                              </li>
                            )}
                          </ul>
                        ) : (
                          <div className="mt-1 text-[12px] text-faint">Not researched yet</div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
              <div className="mt-2 text-[11.5px] text-faint">{t.id === "pick" ? (r ? "Picked by the team" : null) : `${plural(t.hotels, "hotel")} at this tier`}</div>
            </div>
          );
        })}
      </div>
      {standing.length ? (
        <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px]">
          {standing.map((p) => (
            <div key={p.stay_id}>
              <span className="font-medium">Why the best value: </span>
              {p.headline}
              {p.score !== null && <span className="text-muted"> · {p.score}/10</span>}
              <span className="text-faint"> · {ago(p.set_at)}</span>
              {why ? <Markdown text={p.reasoning} className="mt-1.5" /> : null}
            </div>
          ))}
          <button type="button" className="tap mt-1 text-accent hover:underline" onClick={() => setWhy(!why)}>
            {why ? "Hide the reasoning" : "Show the reasoning"}
          </button>
        </div>
      ) : (
        <p className="border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
          {tiers.some((t) => t.id === "booked" && allBooked(t.best))
            ? "Your flights and stays at what you paid. Rides and food that aren't booked are estimates."
            : tiers.some((t) => t.id === "booked")
            ? "Your booked stays at what you paid, with the parts still open (flights, other stays) at today's cheapest prices that fit them; the list below ranks every combination."
            : "Each tier is the best whole trip with a hotel on that meal plan, door to door; the list below ranks every combination. When the team picks a best-value hotel (weighing reviews, location and your feedback), it appears as the first tier."}
        </p>
      )}
    </Card>
  );
}

function FileView({ slug, path, onClose }: { slug: string; path: string; onClose: () => void }) {
  const { data, error } = useGet<{ text: string }>(`/api/trips/${encodeURIComponent(slug)}/file?path=${encodeURIComponent(path)}`);
  return (
    <div className="rounded-md border border-line-soft px-3 py-2.5">
      <div className="mb-1 flex justify-end">
        <button type="button" className="tap text-[12.5px] text-accent hover:underline" onClick={onClose}>
          Close
        </button>
      </div>
      {error ? <p className="text-[12.5px] text-alert">{error.message}</p> : data ? <Markdown text={data.text} /> : <p className="text-[12.5px] text-muted">Loading…</p>}
    </div>
  );
}

function Doc({ title, text, empty }: { title: string; text: string | null; empty: string }) {
  const [all, setAll] = useState(false);
  const long = (text?.length ?? 0) > 2500;
  return (
    <Card title={title}>
      {text ? (
        <div className="px-4 py-3">
          <div className={!all && long ? "relative max-h-[420px] overflow-hidden" : ""}>
            <Markdown text={text} />
            {!all && long && <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[var(--panel)]" />}
          </div>
          {long && (
            <button type="button" className="tap mt-2 text-[12.5px] text-accent hover:underline" onClick={() => setAll(!all)}>
              {all ? "Show less" : "Show all"}
            </button>
          )}
        </div>
      ) : (
        <Empty>{empty}</Empty>
      )}
    </Card>
  );
}

/** The trip's notebook: brief, journal, bookings, research and presentations from its folder. */
export function PlanTab({ slug }: { slug: string }) {
  const { data, error, isLoading } = useGet<TripTeam>(`/api/trips/${encodeURIComponent(slug)}/notebook`);
  const [open, setOpen] = useState<string | null>(null);
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  const nb = data.notebook;
  if (!nb.folder)
    return (
      <Card>
        <Empty>No notebook folder found for this trip. Planning sessions keep the brief, journal and research in the trip's folder in your travel notes; set the trip's folder with save_trip if its name differs from the trip's slug.</Empty>
      </Card>
    );
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Doc title="Brief" text={nb.brief} empty="No brief yet. Open a Claude session in your travel folder and ask it to interview you for this trip. It asks a few questions at a time and writes the brief here." />
        <Doc title="Journal" text={nb.journal} empty="No journal yet. The team logs decisions, what you skipped and why, and after the trip what actually happened." />
      </div>
      {nb.bookings && <Doc title="Bookings" text={nb.bookings} empty="" />}
      {nb.presentations.length > 0 && (
        <Card title="Presentations">
          <ul className="divide-y divide-line-soft">
            {nb.presentations.map((p) => (
              <li key={p.folder} className="px-4 py-3">
                <div className="font-medium">{p.title}</div>
                {p.summary && <p className="mt-0.5 text-[12.5px] text-muted">{p.summary}</p>}
                <div className="mt-1.5 flex flex-wrap gap-x-4 text-[12.5px]">
                  <a className="tap text-accent hover:underline" {...docLink(`/api/trips/${encodeURIComponent(slug)}/presentation/${encodeURIComponent(p.folder)}/`)}>
                    Open the saved copy
                  </a>
                  {p.artifact_url && (
                    <a className="tap text-accent hover:underline" href={p.artifact_url} target="_blank" rel="noreferrer">
                      Open on Claude (with your votes)
                    </a>
                  )}
                  <span className="text-faint">updated {ago(p.modified)}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {nb.research.length > 0 && (
        <Card title="Research" action={plural(nb.research.length, "note")}>
          <ul className="divide-y divide-line-soft">
            {nb.research.map((f) => (
              <li key={f.path} className="px-4 py-2.5">
                <button type="button" className="tap w-full text-left" onClick={() => setOpen(open === f.path ? null : f.path)} aria-expanded={open === f.path}>
                  <span className="mr-1.5 inline-block w-3 text-faint" aria-hidden="true">
                    {open === f.path ? "▾" : "▸"}
                  </span>
                  <span className="font-medium hover:underline">{f.title}</span>
                  <span className="ml-2 text-[12px] text-faint">updated {ago(f.modified)}</span>
                  {f.summary && open !== f.path && <span className="mt-0.5 block pl-[18px] text-[12.5px] text-muted">{f.summary}</span>}
                </button>
                {open === f.path && (
                  <div className="mt-2">
                    <FileView slug={slug} path={f.path} onClose={() => setOpen(null)} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {nb.readme && <Doc title="Trip notes" text={nb.readme} empty="" />}
      {nb.other.length > 0 && (
        <Card title="Other notes">
          <ul className="divide-y divide-line-soft">
            {nb.other.map((f) => (
              <li key={f.path} className="px-4 py-2.5">
                <button type="button" className="tap w-full text-left" onClick={() => setOpen(open === f.path ? null : f.path)} aria-expanded={open === f.path}>
                  <span className="mr-1.5 inline-block w-3 text-faint" aria-hidden="true">
                    {open === f.path ? "▾" : "▸"}
                  </span>
                  <span className="font-medium hover:underline">{f.title}</span>
                  {f.summary && open !== f.path && <span className="mt-0.5 block pl-[18px] text-[12.5px] text-muted">{f.summary}</span>}
                </button>
                {open === f.path && (
                  <div className="mt-2">
                    <FileView slug={slug} path={f.path} onClose={() => setOpen(null)} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <p className="text-[12px] text-faint">Folder: {nb.path}</p>
    </div>
  );
}

/** What the team is doing on this trip: findings, questions, notes and runs. */
export function TeamTab({ slug }: { slug: string }) {
  const { data, error, isLoading } = useGet<TripTeam>(`/api/trips/${encodeURIComponent(slug)}/notebook`);
  const [closed, setClosed] = useState(false);
  if (error) return <ErrorNote error={error} />;
  if (isLoading || !data) return <Loading />;
  const open = data.questions.filter((q) => q.status === "open");
  const answered = data.questions.filter((q) => q.status !== "open").slice(0, 8);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="grid content-start gap-4">
        <Card title="Findings" action={data.findings.length ? `${data.findings.length} open` : undefined}>
          {data.findings.length === 0 ? (
            <Empty>No open findings. The team's deals, ideas and problems for this trip show up here.</Empty>
          ) : (
            <ul className="divide-y divide-line-soft">
              {data.findings.map((f) => (
                <FindingCard key={f.id} f={f} />
              ))}
            </ul>
          )}
          {data.closed_findings.length > 0 && (
            <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px]">
              <button type="button" className="tap text-accent hover:underline" onClick={() => setClosed(!closed)}>
                {closed ? "Hide" : "Show"} {plural(data.closed_findings.length, "closed finding")}
              </button>
              {closed && (
                <ul className="mt-1.5 grid gap-0.5 text-muted">
                  {data.closed_findings.map((f) => (
                    <li key={f.id}>
                      {f.title} <span className="text-faint">· {f.status}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Card>
        <Card title="Questions for you" action={open.length ? `${open.length} open` : undefined}>
          {open.length === 0 && answered.length === 0 ? (
            <Empty>No questions yet. Questions from the team show up here and on the desk.</Empty>
          ) : (
            <ul className="divide-y divide-line-soft">
              {open.map((q) => (
                <QuestionCard key={q.id} q={q} />
              ))}
              {answered.map((q) => (
                <QuestionCard key={q.id} q={q} />
              ))}
            </ul>
          )}
        </Card>
      </div>
      <div className="grid content-start gap-4">
        <Card title="Tell the team">
          <TellTeam trip={slug} notes={data.notes} />
        </Card>
        <Card title="Runs on this trip">{data.runs.length === 0 ? <Empty>No runs yet.</Empty> : <RunList runs={data.runs} />}</Card>
      </div>
    </div>
  );
}

export function useTeamCount(slug: string): number {
  const { data } = useGet<TripTeam>(`/api/trips/${encodeURIComponent(slug)}/notebook`);
  return (data?.questions.filter((q) => q.status === "open").length ?? 0) + (data?.findings.filter((f) => f.action && f.status !== "accepted").length ?? 0);
}

