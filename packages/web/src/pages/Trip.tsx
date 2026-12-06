import type { FareCell, RankedTrip, TripOverview } from "@travel-hub/core";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { AlertList } from "../components/AlertList.tsx";
import { CheckNowButton } from "../components/CheckNow.tsx";
import { ExternalIcon } from "../components/icons.tsx";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { ago, clock, day, dayShort, duration, money, stopsLabel, tripRange } from "../lib/format.ts";
import { useGet } from "../lib/hooks.ts";

const NIGHTS = [0, 5, 6, 7, 8] as const;

export function Trip() {
  const { id = "" } = useParams();
  // Filters live in the URL so a reload or a shared link keeps them.
  const [params, setParams] = useSearchParams();
  const minNights = Number(params.get("nights") ?? 0) || 0;
  const from = params.get("from") ?? "";
  const nonstop = params.get("nonstop") === "1";
  const setParam = (key: string, value: string) =>
    setParams(
      (p) => {
        if (value) p.set(key, value);
        else p.delete(key);
        return p;
      },
      { replace: true },
    );
  const q = new URLSearchParams({ limit: "12" });
  if (minNights) q.set("min_nights", String(minNights));
  if (from) q.set("from", from);
  if (nonstop) q.set("nonstop", "1");
  const { data, error, isLoading } = useGet<TripOverview>(`/api/trips/${encodeURIComponent(id)}?${q}`);

  if (error) return <ErrorNote error={error} back={{ to: "/", label: "Back to trips" }} />;
  if (isLoading || !data) return <Loading />;
  const { trip, ranking, legs, stays, alerts } = data;
  const firstLeg = trip.spec.legs[0]!;
  const lastChecked = [...legs.map((l) => l.watch?.last_checked_at), ...stays.map((s) => s.watch?.last_checked_at)].filter(Boolean).sort().at(-1) ?? null;
  const errors = [...legs.map((l) => l.watch), ...stays.map((s) => s.watch)].filter((w) => w?.last_error);
  const options = groupByOrigin(ranking.options).slice(0, 5);

  return (
    <>
      <PageHeader
        title={trip.name}
        sub={
          <>
            {tripRange(firstLeg.dates.from, trip.spec.legs.at(-1)!.dates.to)} · {trip.spec.travelers} travelers · prices checked {ago(lastChecked)}
            {trip.status !== "planning" && <span className="chip ml-2">{trip.status}</span>}
          </>
        }
      >
        <CheckNowButton trip={trip.slug} />
      </PageHeader>

      {errors.length > 0 && (
        <p role="alert" className="mb-4 rounded-md border border-alert bg-alert-wash px-3 py-2 text-[13px]">
          {errors.map((w) => `${w!.label}: ${w!.last_error}`).join(" · ")}
        </p>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[13px] text-muted">
          <span>Stay</span>
          <select className="field" value={minNights} onChange={(e) => setParam("nights", e.target.value === "0" ? "" : e.target.value)}>
            {NIGHTS.map((n) => (
              <option key={n} value={n}>
                {n ? `${n}+ nights` : "Any length"}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-[13px] text-muted">
          <span>From</span>
          <select className="field" value={from} onChange={(e) => setParam("from", e.target.value)}>
            <option value="">{firstLeg.from.join(" or ")}</option>
            {firstLeg.from.length > 1 &&
              firstLeg.from.map((a) => (
                <option key={a} value={a}>
                  {a} only
                </option>
              ))}
          </select>
        </label>
        <label className="field flex cursor-pointer items-center gap-2 text-[13px]" title="On days with a nonstop, price that flight as the nonstop. Days without one keep their cheapest connection.">
          <input type="checkbox" checked={nonstop} onChange={(e) => setParam("nonstop", e.target.checked ? "1" : "")} className="h-4 w-4 accent-[var(--accent)]" />
          Nonstop where offered
        </label>
      </div>
      {nonstop && <p className="-mt-2 mb-4 text-[12px] text-muted">Each day that has a nonstop is priced as the nonstop; days without one keep their cheapest connection, so some options still have stops.</p>}

      <div className="grid gap-4">
        <Card title="Cheapest whole trips" action={`${ranking.combinations} combinations priced, door to door`}>
          {options.length === 0 ? (
            <Empty>{ranking.combinations === 0 && !lastChecked ? "No prices yet. Check now to price this trip." : "Nothing fits these filters."}</Empty>
          ) : (
            <ol className="divide-y divide-line-soft">
              {options.map((g, i) => (
                <RankedRow key={g.r.key} r={g.r} origins={g.origins} rank={i + 1} travelers={trip.spec.travelers} />
              ))}
            </ol>
          )}
          {ranking.notes.length > 0 && (
            <ul className="border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
              {ranking.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              {trip.spec.bag_note && <li>{trip.spec.bag_note}</li>}
            </ul>
          )}
        </Card>

        <DateGrid data={data} />

        {legs.map((l) => (
          <LegFares key={l.id} label={l.label} fares={l.fares} watchId={l.watch?.id ?? null} checked={l.watch?.last_checked_at ?? null} />
        ))}

        {stays.map((s) => (
          <StayTable key={s.id} stay={s} note={trip.spec.stays.find((x) => x.id === s.id)?.ground_note} />
        ))}

        <Card
          title="Recent alerts for this trip"
          action={
            <Link className="tap text-accent hover:underline" to="/alerts">
              All alerts
            </Link>
          }
        >
          <AlertList alerts={alerts.slice(0, 8)} empty="No alerts yet. The first check sets the baseline; drops after that alert." />
        </Card>
      </div>
    </>
  );
}

/** Options that differ only in the first flight's origin, at the same price and times, show as one ("PDX or SEA"). */
function groupByOrigin(options: RankedTrip[]): { r: RankedTrip; origins: string[] }[] {
  const groups = new Map<string, { r: RankedTrip; origins: string[] }>();
  for (const r of options) {
    const [first, ...rest] = r.legs;
    const sig = JSON.stringify([r.total_cents, first?.to, first?.date, first?.option.depart, first?.option.arrive, rest.map((l) => [l.from, l.to, l.date, l.option.depart, l.fare_cents]), r.stays.map((s) => [s.hotel.key, s.check_in, s.check_out]), r.home?.airport]);
    const g = groups.get(sig);
    if (g) g.origins.push(first!.from);
    else groups.set(sig, { r, origins: [first!.from] });
  }
  return [...groups.values()];
}

/** "About 2 hours" → "about 2 hours", but leave names alone. */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) && !/^[A-Z][a-z]+ [A-Z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

function RankedRow({ r, origins, rank, travelers }: { r: RankedTrip; origins: string[]; rank: number; travelers: number }) {
  const b = r.breakdown;
  const parts = [
    ["Flights", b.fares],
    ["Bags", b.bags],
    ["Ground", b.ground],
    ["Stay", b.stays],
    ["Home", b.home],
  ].filter(([, v]) => (v as number) > 0) as [string, number][];
  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex items-baseline gap-2.5">
          <span className={`num text-[12px] font-semibold ${rank === 1 ? "text-good" : "text-faint"}`}>#{rank}</span>
          <span className="num text-[20px] font-semibold tracking-tight">{money(r.total_cents)}</span>
          <span className="num text-[12.5px] text-muted">{money(r.total_cents / travelers)} each</span>
        </div>
        <div className="num text-[12px] text-muted">{parts.map(([k, v]) => `${k} ${money(v)}`).join(" · ")}</div>
      </div>
      <div className="mt-2 grid gap-1.5">
        {r.legs.map((l, li) => (
          <div key={l.leg_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 text-[13px] sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]">
            <div className="text-muted max-sm:col-span-2">
              {day(l.date)} <span className="text-faint">· {l.label}</span>
            </div>
            <div className="min-w-0">
              <span className="font-medium">
                {li === 0 && origins.length > 1 ? origins.join(" or ") : l.from} → {l.to}
              </span>{" "}
              <span className="text-muted">
                {clock(l.option.depart)} – {clock(l.option.arrive)}
                {l.option.arrive.slice(0, 10) !== l.option.depart.slice(0, 10) && <sup className="ml-0.5 text-[10px]">+1</sup>} · {duration(l.option.duration_minutes)} ·{" "}
                {stopsLabel(l.option.stops)}
                {l.option.stops > 0 && ` (${l.option.segments.slice(0, -1).map((s) => s.to).join(", ")})`} · {[...new Set(l.option.segments.map((s) => s.airline_name))].join(", ")}
              </span>
            </div>
            <div className="num text-right text-[13px]">
              {money(l.fare_cents)}
              {l.bag_cents > 0 && <span className="text-muted"> +{money(l.bag_cents)} bags</span>}
              {l.option.booking_url && (
                <a className="tap ml-2 inline-flex items-center gap-0.5 text-accent hover:underline" href={l.option.booking_url} target="_blank" rel="noreferrer">
                  Book <ExternalIcon />
                </a>
              )}
            </div>
          </div>
        ))}
        {r.stays.map((s) => (
          <div key={s.stay_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 text-[13px] sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]">
            <div className="text-muted max-sm:col-span-2">
              {dayShort(s.check_in)}–{dayShort(s.check_out)} <span className="text-faint">· {s.label}</span>
            </div>
            <div className="min-w-0">
              <span className="font-medium">
                {s.nights} nights at {s.hotel.name}
              </span>{" "}
              <span className="text-muted">
                {money(s.hotel.nightly_cents)}/night{s.hotel.rating ? ` · ${s.hotel.rating.toFixed(1)}★ rating` : ""}
                {s.ground_cents > 0 && ` · plus ${money(s.ground_cents)} ferry or transfers, both ways`}
              </span>
            </div>
            <div className="num text-right">{money(s.hotel.total_cents)}</div>
          </div>
        ))}
        {r.home?.note && (
          <div className="text-[12px] text-faint">
            Landing at {r.home.airport}: {lowerFirst(r.home.note)}
          </div>
        )}
      </div>
    </li>
  );
}

function DateGrid({ data }: { data: TripOverview }) {
  const grid = data.ranking.grid;
  const origins = [...new Set(grid.map((g) => g.from))];
  const dates = [...new Set(grid.map((g) => g.date))];
  const totals = grid.map((g) => g.total_cents).filter((v): v is number => v !== null);
  const min = totals.length ? Math.min(...totals) : null;
  if (dates.length <= 1 && origins.length <= 1) return null;
  return (
    <Card title={`Whole trip by day you leave (${data.trip.spec.legs[0]!.label.toLowerCase()})`} action="Cheapest total for each day, with your filters">
      <div className="overflow-x-auto px-4 pt-2 pb-3.5">
        <table className="w-full min-w-[320px] text-[13px]">
          <thead>
            <tr className="text-left text-[11.5px] text-muted">
              <th className="py-1.5 pr-3 font-medium">Leave</th>
              {origins.map((o) => (
                <th key={o} className="py-1.5 pr-3 text-right font-medium">
                  From {o}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dates.map((d) => (
              <tr key={d} className="border-t border-line-soft">
                <td className="py-1.5 pr-3 whitespace-nowrap">{day(d)}</td>
                {origins.map((o) => {
                  const cell = grid.find((g) => g.date === d && g.from === o);
                  const best = cell?.total_cents !== null && cell?.total_cents === min;
                  return (
                    <td key={o} className="num py-1.5 pr-3 text-right">
                      {cell?.total_cents === null || !cell ? (
                        <span className="text-faint">—</span>
                      ) : (
                        <span className={best ? "rounded bg-good-wash px-1.5 py-0.5 font-semibold text-good" : ""}>{money(cell.total_cents)}</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {totals.length < grid.length && <p className="mt-2 text-[12px] text-muted">— means no whole trip leaving that day fits your filters, or a price is missing.</p>}
      </div>
    </Card>
  );
}

function LegFares({ label, fares, watchId, checked }: { label: string; fares: FareCell[]; watchId: number | null; checked: string | null }) {
  const routes = [...new Set(fares.map((f) => `${f.from}→${f.to}`))].sort();
  const dates = [...new Set(fares.map((f) => f.date))].sort();
  const priced = fares.map((f) => f.price_cents).filter((v): v is number => v !== null);
  const min = priced.length ? Math.min(...priced) : null;
  return (
    <Card
      title={`${label}: fares for 2 by day`}
      action={
        <>
          checked {ago(checked)}
          {watchId && (
            <Link className="tap ml-2 text-accent hover:underline" to={`/watches/${watchId}`}>
              History
            </Link>
          )}
        </>
      }
    >
      {fares.length === 0 ? (
        <Empty>No fares yet.</Empty>
      ) : (
        <div className="overflow-x-auto px-4 pt-2 pb-3.5">
          <table className="w-full text-[13px]" style={{ minWidth: `${90 + routes.length * 120}px` }}>
            <thead>
              <tr className="text-left text-[11.5px] text-muted">
                <th className="sticky left-0 z-10 bg-panel py-1.5 pr-3 font-medium">Day</th>
                {routes.map((r) => (
                  <th key={r} className="py-1.5 pr-3 text-right font-medium">
                    {r.replace("→", " → ")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dates.map((d) => (
                <tr key={d} className="border-t border-line-soft align-top">
                  <td className="sticky left-0 z-10 bg-panel py-1.5 pr-3 whitespace-nowrap">
                    <span className="sm:hidden">{dayShort(d)}</span>
                    <span className="max-sm:hidden">{day(d)}</span>
                  </td>
                  {routes.map((r) => {
                    const f = fares.find((x) => x.date === d && `${x.from}→${x.to}` === r);
                    if (!f || f.price_cents === null) return <td key={r} className="py-1.5 pr-3 text-right text-faint">{f ? "None" : "—"}</td>;
                    const best = f.price_cents === min;
                    return (
                      <td key={r} className="py-1.5 pr-3 text-right">
                        <a href={f.url ?? undefined} target="_blank" rel="noreferrer" className="tap num hover:underline" title="Open in Google Flights">
                          <span className={best ? "rounded bg-good-wash px-1.5 py-0.5 font-semibold text-good" : ""}>{money(f.price_cents)}</span>
                        </a>
                        <div className="text-[11px] whitespace-nowrap text-muted">
                          {f.best ? `${f.best.airlines.join("/")} · ${stopsLabel(f.best.stops).toLowerCase()}` : ""}
                          {f.low_cents !== null && f.low_cents < f.price_cents && <span className="text-faint"> · low {money(f.low_cents)}</span>}
                        </div>
                        {f.best_nonstop && f.best_nonstop.price_cents !== f.price_cents && (
                          <div className="num text-[11px] whitespace-nowrap text-faint">nonstop {money(f.best_nonstop.price_cents)}</div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function StayTable({ stay, note }: { stay: TripOverview["stays"][number]; note?: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? stay.hotels : stay.hotels.filter((h, i) => h.shortlisted || i < 8);
  return (
    <Card
      title={`${stay.label} stays: Google's nightly price`}
      action={
        <>
          checked {ago(stay.watch?.last_checked_at)}
          {stay.watch && (
            <Link className="tap ml-2 text-accent hover:underline" to={`/watches/${stay.watch.id}`}>
              History
            </Link>
          )}
        </>
      }
    >
      {stay.hotels.length === 0 ? (
        <Empty>No hotel prices yet.</Empty>
      ) : (
        <>
          <div className="overflow-x-auto px-4 pt-2 pb-2">
            <table className="w-full text-[13px]" style={{ minWidth: `${200 + stay.check_ins.length * 72}px` }}>
              <thead>
                <tr className="text-left text-[11.5px] text-muted">
                  <th className="sticky left-0 z-10 bg-panel py-1.5 pr-3 font-medium">Check in →</th>
                  {stay.check_ins.map((d) => (
                    <th key={d} className="py-1.5 pr-2 text-right font-medium whitespace-nowrap">
                      {dayShort(d)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((h) => (
                  <tr key={h.key} className="border-t border-line-soft">
                    <td className="sticky left-0 z-10 w-[45vw] max-w-[260px] bg-panel py-1.5 pr-3 sm:w-auto">
                      <div className="line-clamp-2" title={h.name}>
                        {h.shortlisted && (
                          <span className="mr-1 text-accent" title="On the shortlist">
                            ★
                          </span>
                        )}
                        {h.name}
                      </div>
                      <div className="text-[11px] text-muted">
                        {[h.stars ? `${h.stars}-star` : null, h.rating ? `${h.rating.toFixed(1)} rating` : null, h.reviews ? `${h.reviews.toLocaleString()} reviews` : null].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    {stay.check_ins.map((d) => {
                      const p = h.prices[d];
                      return (
                        <td key={d} className="num py-1.5 pr-2 text-right">
                          {p?.nightly_cents ? money(p.nightly_cents) : <span className="text-faint">—</span>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
            <span>Per night, usually before taxes and fees. Columns are check-in days; nights follow from the next flight. ★ shortlisted hotels set the whole-trip price and alert on drops.{note ? ` ${note}` : ""}</span>
            {stay.hotels.length > shown.length || all ? (
              <button type="button" className="btn" onClick={() => setAll((a) => !a)}>
                {all ? "Show fewer" : `Show all ${stay.hotels.length}`}
              </button>
            ) : null}
          </div>
        </>
      )}
    </Card>
  );
}
