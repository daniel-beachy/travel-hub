import type { FareCell, RankedTrip, TripOverview } from "@travel-hub/core";
import { type ReactNode, useId, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { AlertList } from "../components/AlertList.tsx";
import { BookingsTab, HotelFeedback, planAttention } from "../components/Bookings.tsx";
import { CheckNowButton } from "../components/CheckNow.tsx";
import { DealMark, dealWorthShowing, HotelLinks, HotelProfileView } from "../components/Deal.tsx";
import { ExternalIcon } from "../components/icons.tsx";
import { PackingTab } from "../components/Packing.tsx";
import { Card, Empty, ErrorNote, Loading, PageHeader } from "../components/Shell.tsx";
import { readinessAttention } from "../components/Readiness.tsx";
import { PlanTab, TeamTab, TierCards, useTeamCount } from "../components/TripTabs.tsx";
import { todayPlus } from "../lib/clock.ts";
import { ago, clock, day, dayShort, daysIn, duration, fareTitle, plural, stopsLabel, tripRange } from "../lib/format.ts";
import { api } from "../api.ts";
import { useGet, useSend } from "../lib/hooks.ts";
import { Currency, useCurrency, useMoney } from "../lib/money.ts";
import { stayPriceNote, stayPrices } from "../lib/stayPrices.ts";

type Overview = TripOverview;
type Push = NonNullable<NonNullable<Overview["trip"]["spec"]["alerts"]>["push"]>;

const PUSH: Record<Push, { label: string; what: string }> = {
  all: { label: "Everything", what: "Every new low, deal, target, cheaper trip and failing check." },
  important: { label: "Only what matters", what: "Targets, a cheaper whole trip and failing checks. New lows and deals stay here." },
  urgent: { label: "Only what's urgent", what: "Only what can't wait until tomorrow morning: a push from Claude, an urgent finding, or a check that has failed for a day. All the rest stays here." },
};

/** What this trip may send to the phone. */
function PushMode({ slug, mode }: { slug: string; mode: Push }) {
  const send = useSend((push: string) => api(`/api/trips/${encodeURIComponent(slug)}/push`, { push }, "PUT"));
  return (
    <div className="border-b border-line-soft px-4 pt-2 pb-3 text-[13px]">
      <label className="flex flex-wrap items-center gap-2">
        <span className="font-medium">To your phone</span>
        <select className="field" value={send.isPending ? send.variables : mode} onChange={(e) => send.mutate(e.target.value)}>
          {Object.entries(PUSH).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      <p className="mt-1 text-[12.5px] text-muted">{PUSH[mode].what}</p>
      {send.error && <p className="mt-1 text-alert">{send.error.message}</p>}
    </div>
  );
}
type Spec = Overview["trip"]["spec"];
type Meals = RankedTrip["stays"][number]["meals"];
type HotelRow = TripOverview["stays"][number]["hotels"][number];
type HotelLookup = Map<string, HotelRow>;

const MEALS_LABEL: Record<Meals, string> = { all_inclusive: "All-inclusive", breakfast: "Breakfast included", none: "Room only", unknown: "Meals not checked" };

export function Trip() {
  const { id = "" } = useParams();
  // Filters live in the URL so a reload or a shared link keeps them.
  const [params, setParams] = useSearchParams();
  const leaveFrom = params.get("leave_from") ?? "";
  const leaveTo = params.get("leave_to") ?? "";
  const homeBy = params.get("home_by") ?? "";
  const from = params.get("from") ?? "";
  const nonstop = params.get("nonstop") === "1";
  const sort = params.get("sort") === "total" ? "total" : "per_night";
  const tabParam = params.get("tab");
  const tab = tabParam === "plan" || tabParam === "team" || tabParam === "bookings" || tabParam === "packing" ? tabParam : "prices";
  const teamCount = useTeamCount(id);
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
  for (const [k, v] of [
    ["leave_from", leaveFrom],
    ["leave_to", leaveTo],
    ["home_by", homeBy],
    ["from", from],
  ])
    if (v) q.set(k!, v!);
  if (nonstop) q.set("nonstop", "1");
  if (sort === "total") q.set("sort", "total");
  const { data, error, isLoading } = useGet<Overview>(`/api/trips/${encodeURIComponent(id)}?${q}`);

  if (error) return <ErrorNote error={error} back={{ to: "/trips", label: "Back to trips" }} />;
  if (isLoading || !data) return <Loading />;
  const { trip, ranking, tiers, legs, stays, alerts, plan, readiness } = data;
  const attention = planAttention(plan) + readinessAttention(readiness);
  const firstLeg = trip.spec.legs[0]!;
  const lastLeg = trip.spec.legs.at(-1)!;
  const lastChecked = [...legs.map((l) => l.watch?.last_checked_at), ...stays.map((s) => s.watch?.last_checked_at)].filter(Boolean).sort().at(-1) ?? null;
  const errors = [...legs.map((l) => l.watch), ...stays.map((s) => s.watch)].filter((w) => w?.last_error);
  const options = groupByOrigin(ranking.options).slice(0, 5);
  const leaveDays = daysIn(firstLeg.dates.from, firstLeg.dates.to);
  // The last flight can land the day after it leaves.
  const homeDays = daysIn(lastLeg.dates.from, addDay(lastLeg.dates.to));
  const filtered = !!(leaveFrom || leaveTo || homeBy || from || nonstop);
  const hotels: HotelLookup = new Map(stays.flatMap((s) => s.hotels.map((h) => [h.key, h] as const)));

  return (
    <Currency value={trip.spec.currency}>
      <PageHeader
        title={trip.name}
        sub={
          <>
            {tripRange(firstLeg.dates.from, lastLeg.dates.to)} · {plural(trip.spec.travelers, "traveler")} · prices checked {ago(lastChecked)}
            {trip.status !== "planning" && <span className="chip ml-2">{trip.status}</span>}
          </>
        }
      >
        <CheckNowButton trip={trip.slug} />
      </PageHeader>

      <div className="mb-4 flex gap-1 border-b border-line max-sm:gap-0" role="tablist" aria-label="Trip sections">
        {(
          [
            ["prices", "Prices"],
            ["bookings", "Bookings"],
            ["packing", "Packing"],
            ["plan", "Plan & research"],
            ["team", "Team"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-[13.5px] whitespace-nowrap max-sm:min-h-11 max-sm:px-2 ${tab === k ? "border-accent font-medium text-ink" : "border-transparent text-muted hover:text-ink"}`}
            onClick={() => setParam("tab", k === "prices" ? "" : k)}
          >
            {k === "plan" ? (
              <span>
                Plan<span className="max-sm:hidden"> & research</span>
              </span>
            ) : (
              label
            )}
            {k === "bookings" && attention > 0 && (
              <span className="num rounded-full bg-alert px-1.5 text-[11px] font-semibold leading-[18px] text-panel" title="Things that need a look">
                {attention}
              </span>
            )}
            {k === "team" && teamCount > 0 && <span className="num rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-[18px] text-accent-ink">{teamCount}</span>}
          </button>
        ))}
      </div>

      {tab === "bookings" && <BookingsTab slug={trip.slug} plan={plan} readiness={readiness} />}
      {tab === "packing" && <PackingTab slug={trip.slug} />}
      {tab === "plan" && <PlanTab slug={trip.slug} />}
      {tab === "team" && <TeamTab slug={trip.slug} />}
      {tab === "prices" && (
        <>

      {errors.length > 0 && (
        <p role="alert" className="mb-4 rounded-md border border-alert bg-alert-wash px-3 py-2 text-[13px]">
          {errors.map((w) => `${w!.label}: ${w!.last_error}`).join(" · ")}
        </p>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        {leaveDays.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
            <span>Leave between</span>
            <DaySelect label="Leave on or after" days={leaveDays} value={leaveFrom} onChange={(v) => setParam("leave_from", v)} any="Earliest day" />
            <span>and</span>
            <DaySelect label="Leave on or before" days={leaveDays} value={leaveTo} onChange={(v) => setParam("leave_to", v)} any="Latest day" />
          </div>
        )}
        {homeDays.length > 1 && (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <span>Home by</span>
            <DaySelect label="Home by" days={homeDays} value={homeBy} onChange={(v) => setParam("home_by", v)} any="Any day" />
          </div>
        )}
        {firstLeg.from.length > 1 && (
          <label className="flex items-center gap-2 text-[13px] text-muted">
            <span>From</span>
            <select className="field" value={from} onChange={(e) => setParam("from", e.target.value)}>
              <option value="">{firstLeg.from.join(" or ")}</option>
              {firstLeg.from.map((a) => (
                <option key={a} value={a}>
                  {a} only
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field flex cursor-pointer items-center gap-2 text-[13px]" title="On days with a nonstop, price that flight as the nonstop. Days without one keep their cheapest connection.">
          <input type="checkbox" checked={nonstop} onChange={(e) => setParam("nonstop", e.target.checked ? "1" : "")} className="h-4 w-4 accent-[var(--accent)]" />
          Nonstop where offered
        </label>
        {filtered && (
          <button type="button" className="tap text-[13px] text-accent hover:underline" onClick={() => setParams(tab === "prices" ? {} : { tab }, { replace: true })}>
            Clear filters
          </button>
        )}
      </div>
      {nonstop && <p className="-mt-2 mb-4 text-[12px] text-muted">Each day that has a nonstop is priced as the nonstop; days without one keep their cheapest connection, so some options still have stops.</p>}

      <div className="grid gap-4">
        <TierCards tiers={tiers} sort={sort} hotels={hotels} />

        <Card
          title="Best whole trips"
          action={
            <fieldset className="flex items-center gap-1">
              <legend className="sr-only">Sort by</legend>
              <span className="mr-1">Sort by</span>
              {(
                [
                  ["per_night", "Per night"],
                  ["total", "Total"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={sort === k}
                  className={`btn px-2 py-0.5 text-[12px] max-sm:min-w-11 max-sm:justify-center max-sm:px-3 sm:!min-h-0 ${sort === k ? "!border-accent bg-accent-wash text-ink" : ""}`}
                  onClick={() => setParam("sort", k === "total" ? "total" : "")}
                >
                  {label}
                </button>
              ))}
            </fieldset>
          }
        >
          <p className="px-4 pt-1 text-[12px] text-muted">
            Door to door: flights, bags, transfers, hotel, taxes and food. {sort === "per_night" ? "Per night is the total divided by nights away, so longer trips look cheaper; the table below shows what each extra night costs." : "Cheapest total first, so shorter trips come first."}
          </p>
          {options.length === 0 ? (
            <Empty>{ranking.combinations === 0 && !lastChecked ? "No prices yet. Check now to price this trip." : "Nothing fits these filters."}</Empty>
          ) : (
            <ol className="divide-y divide-line-soft">
              {options.map((g, i) => (
                <RankedRow key={g.r.key} r={g.r} origins={g.origins} rank={i + 1} spec={trip.spec} sort={sort} hotels={hotels} />
              ))}
            </ol>
          )}
          {ranking.notes.length > 0 && (
            <ul className="border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
              {ranking.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
              {trip.spec.bag_note && <li>{trip.spec.bag_note}</li>}
              <li>
                {trip.spec.max_layover_hours === null
                  ? "No layover limit on flights."
                  : `Fares with a layover over ${trip.spec.max_layover_hours ?? 8} hours are left out${trip.spec.legs.some((l) => l.max_layover_hours !== undefined) ? " (some legs set their own limit)" : ""}.`}
              </li>
            </ul>
          )}
        </Card>

        <LengthTable data={data} />

        {legs.map((l) => (
          <LegFares key={l.id} label={l.label} travelers={trip.spec.travelers} fares={l.fares} watchId={l.watch?.id ?? null} checked={l.watch?.last_checked_at ?? null} />
        ))}

        {stays.map((s) => (
          <StayTable key={s.id} stay={s} spec={trip.spec.stays.find((x) => x.id === s.id)} trip={trip.slug} />
        ))}

        <Card
          title="Recent alerts for this trip"
          action={
            <Link className="tap text-accent hover:underline" to="/alerts">
              All alerts
            </Link>
          }
        >
          {(trip.status === "planning" || trip.status === "booked") && <PushMode slug={trip.slug} mode={trip.spec.alerts?.push ?? "all"} />}
          <AlertList alerts={alerts.slice(0, 8)} empty="No alerts yet. The first check sets the baseline; drops after that alert." />
        </Card>
      </div>
        </>
      )}
    </Currency>
  );
}

/** Minutes waiting at the connection after segment i (local times at the same airport). */
function layoverMinutes(o: RankedTrip["legs"][number]["option"], i: number): number {
  const t = (x: string) => Date.parse(`${x.slice(0, 16)}Z`);
  return Math.round((t(o.segments[i + 1]!.depart) - t(o.segments[i]!.arrive)) / 60_000);
}

/** Calendar days between two local date-times ("+1" for an overnight flight). */
function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 86400_000);
}

function addDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(y!, m! - 1, d! + 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-${String(next.getDate()).padStart(2, "0")}`;
}

function DaySelect({ label, days, value, onChange, any }: { label: string; days: string[]; value: string; onChange: (v: string) => void; any: string }) {
  return (
    <select className="field" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{any}</option>
      {days.map((d) => (
        <option key={d} value={d}>
          {day(d)}
        </option>
      ))}
    </select>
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

/** "5 Lisbon · 3 Porto · 1 on overnight flights": nights not spent in a place are overnight flights. */
function placesText(nights: number, places: RankedTrip["places"]): string {
  const flying = nights - places.reduce((n, p) => n + p.nights, 0);
  return [...places.map((p) => `${p.nights} ${p.label}`), ...(flying > 0 ? [`${flying} on overnight flights`] : [])].join(" · ");
}

const ROW = "grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 text-[13px] sm:grid-cols-[7.5rem_minmax(0,1fr)_auto] lg:grid-cols-[10.5rem_minmax(0,1fr)_auto]";

function RankedRow({ r, origins, rank, spec, sort, hotels }: { r: RankedTrip; origins: string[]; rank: number; spec: Spec; sort: "per_night" | "total"; hotels: HotelLookup }) {
  const money = useMoney();
  const b = r.breakdown;
  const parts = [
    ["Flights", b.fares],
    ["Bags", b.bags],
    ["Transfers", b.ground],
    ["Hotel", b.stays],
    ["Taxes & fees", b.taxes],
    ["Food", b.food],
    ["Home", b.home],
  ].filter(([, v]) => (v as number) > 0) as [string, number][];
  const big = sort === "per_night" && r.nights > 0;
  return (
    <li className="px-4 py-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <span className={`num text-[12px] font-semibold ${rank === 1 ? "text-good" : "text-faint"}`}>#{rank}</span>
          <span className="num text-[20px] font-semibold tracking-tight">
            {big ? money(r.per_night_cents) : money(r.total_cents)}
            {big && <span className="text-[13px] font-normal text-muted">/night</span>}
          </span>
          <span className="num text-[12.5px] text-muted">
            {big ? `${money(r.total_cents)} total` : r.nights > 0 ? `${money(r.per_night_cents)}/night` : ""}{spec.travelers > 1 && ` · ${money(r.total_cents / spec.travelers)} each`}
          </span>
        </div>
        <div className="num text-[12px] text-muted">{parts.map(([k, v]) => `${k} ${money(v)}`).join(" · ")}</div>
      </div>
      {r.nights > 0 && (
        <div className="mt-1 text-[12.5px]">
          <span className="font-medium">{plural(r.nights, "night")} away</span>
          {r.places.length > 0 && <span className="text-muted">: {placesText(r.nights, r.places)}</span>}
        </div>
      )}
      <div className="mt-2 grid gap-1.5">
        {r.legs.map((l, li) => {
          const stay = r.stays.find((s) => s.after_leg === l.leg_id);
          const place = r.places.find((p) => p.after_leg === l.leg_id && !p.paid);
          return (
            <div key={l.leg_id} className="grid gap-1.5">
              <div className={ROW}>
                <div className="text-muted max-sm:col-span-2">
                  {day(l.date)} <span className="text-faint">· {l.label}</span>
                </div>
                <div className="min-w-0">
                  <span className="font-medium">
                    {li === 0 && origins.length > 1 ? origins.join(" or ") : l.from} → {l.to}
                  </span>{" "}
                  {l.booked_id !== undefined ? (
                    <span className="text-muted">
                      <span className="chip mr-1 border-good align-middle text-[11px] text-good">Booked</span>
                      {clock(l.option.depart)} – {clock(l.option.arrive)}
                      {l.option.airlines.length > 0 && ` · ${l.option.airlines.join(", ")}`}
                    </span>
                  ) : (
                  <span className="text-muted">
                    {clock(l.option.depart)} – {clock(l.option.arrive)}
                    {dayDiff(l.option.depart, l.option.arrive) > 0 && <sup className="ml-0.5 text-[10px]">+{dayDiff(l.option.depart, l.option.arrive)}</sup>} · {duration(l.option.duration_minutes)} ·{" "}
                    {stopsLabel(l.option.stops)}
                    {l.option.stops > 0 && ` (${l.option.segments.slice(0, -1).map((s, i) => `${s.to} ${duration(layoverMinutes(l.option, i))}`).join(", ")})`} · {[...new Set(l.option.segments.map((s) => s.airline_name))].join(", ")}
                  </span>
                  )}
                </div>
                <div className="num text-right text-[13px]">
                  {money(l.fare_cents)}
                  {l.bag_cents > 0 && <span className="text-muted"> +{money(l.bag_cents)} bags</span>}
                  {l.option.booking_url && l.booked_id === undefined && (
                    <a className="tap ml-2 inline-flex items-center gap-0.5 text-accent hover:underline" href={l.option.booking_url} target="_blank" rel="noreferrer">
                      Book <ExternalIcon />
                    </a>
                  )}
                </div>
              </div>
              {stay && <StayLines s={stay} spec={spec.stays.find((x) => x.id === stay.stay_id)} row={hotels.get(stay.hotel.key)} />}
              {place && (
                <div className={ROW}>
                  <div className="text-muted max-sm:col-span-2">
                    {plural(place.nights, "night")} <span className="text-faint">· {place.label}</span>
                  </div>
                  <div className="min-w-0 text-muted">{place.note ? "No lodging priced; see the notes below" : "Not priced"}</div>
                  <div className="num text-right text-faint">{money(0)}</div>
                </div>
              )}
            </div>
          );
        })}
        {r.home?.note && (
          <div className="text-[12px] text-faint">
            Landing at {r.home.airport}: {lowerFirst(r.home.note)}
          </div>
        )}
      </div>
    </li>
  );
}

function StayLines({ s, spec, row }: { s: RankedTrip["stays"][number]; spec?: Spec["stays"][number]; row?: HotelRow }) {
  const money = useMoney();
  const deal = row?.prices[`${s.check_in}|${s.check_out}`]?.deal;
  const [why, setWhy] = useState(false);
  const whyId = useId();
  const tin = s.transfers.find((t) => t.way === "in");
  const tout = s.transfers.find((t) => t.way === "out");
  const sub = (label: string, text: ReactNode, cents: number, key: string) => (
    <div key={key} className={`${ROW} text-[12.5px]`}>
      <div className="text-faint max-sm:hidden">{label}</div>
      <div className="min-w-0 text-muted">
        <span className="sm:hidden">{label}: </span>
        {text}
      </div>
      <div className="num text-right text-muted">{money(cents)}</div>
    </div>
  );
  return (
    <div className="grid gap-1 rounded-md border border-line-soft px-2 py-1.5 sm:-mx-2">
      {tin && sub("Getting there", <>{tin.airport} → {s.label}{tin.note ? `: ${tin.note}` : ""}</>, tin.cents, "in")}
      <div className={ROW}>
        <div className="text-muted max-sm:col-span-2">
          {dayShort(s.check_in)}–{dayShort(s.check_out)} <span className="text-faint">· {s.label}</span>
        </div>
        <div className="min-w-0">
          <span className="font-medium">
            {plural(s.nights, "night")} at {s.hotel.name}
          </span>{" "}
          {s.booked_id !== undefined && <span className="chip mr-1 border-good align-middle text-[11px] text-good">Booked</span>}
          <span className="text-muted">
            {s.booked_id !== undefined ? "what you paid, taxes included" : `${money(s.hotel.nightly_cents)}/night${s.hotel.rating ? ` · ${s.hotel.rating.toFixed(1)}★ rating` : ""}`}
          </span>
          <span className={`chip ml-1.5 align-middle text-[11px] ${s.meals === "unknown" ? "text-faint" : ""}`} title={s.meals_note ?? (s.meals === "unknown" ? "Not researched yet; counted as room only" : undefined)}>
            {MEALS_LABEL[s.meals]}
          </span>
          {(dealWorthShowing(deal) || row) && (
            <span className="ml-2 inline-flex flex-wrap items-baseline gap-x-2.5 align-middle text-[12px] max-sm:ml-0 max-sm:flex max-sm:gap-x-4">
              <DealMark deal={deal} open={why} onToggle={() => setWhy(!why)} controls={whyId} />
              {row && <HotelLinks links={row.links} only={["google_photos", "google_maps"]} />}
            </span>
          )}
          {why && dealWorthShowing(deal) && (
            <div id={whyId} className="text-[12px] text-muted">
              {deal.summary}
            </div>
          )}
        </div>
        <div className="num text-right">{money(s.hotel.total_cents)}</div>
      </div>
      {s.taxes_cents > 0 &&
        sub(
          "Taxes & fees",
          s.taxes_source === "google" ? "From Google's price with taxes" : `Estimated at ${spec?.tax_pct ?? "?"}% of the hotel price${spec?.tax_note ? ` (${spec.tax_note})` : ""}`,
          s.taxes_cents,
          "tax",
        )}
      {s.refundable === "known" && sub("Refundable rate", `About ${spec?.hotels?.[s.hotel.key]?.refundable_pct ?? "?"}% more than Google's lowest${spec?.hotels?.[s.hotel.key]?.refundable_note ? ` (${spec.hotels[s.hotel.key]!.refundable_note})` : ""}`, s.refundable_cents, "refund")}
      {s.refundable === "unknown" && <div className="text-[12px] text-faint sm:pl-[8.25rem] lg:pl-[11.25rem]">Refundable rate not checked for this hotel: Google's lowest is often non-refundable.</div>}
      {s.food_cents > 0 && sub("Food", `Estimated ${money(spec?.food_per_day_cents ?? 0)} a day${s.meals === "breakfast" ? " less breakfast" : ""}; ${s.meals === "unknown" ? "meals not checked yet" : "not included in the rate"}`, s.food_cents, "food")}
      {tout && sub("Getting back", <>{s.label} → {tout.airport}{tout.note ? `: ${tout.note}` : ""}</>, tout.cents, "out")}
    </div>
  );
}

function LengthTable({ data }: { data: Overview }) {
  const money = useMoney();
  // Out and back the same day isn't a trip length worth comparing.
  const rows = data.ranking.by_length.filter((r) => r.nights > 0);
  if (rows.length <= 1) return null;
  const minPer = Math.min(...rows.map((r) => r.per_night_cents));
  const extraOf = (i: number) => (i > 0 && rows[i - 1]!.nights === rows[i]!.nights - 1 ? rows[i]!.total_cents - rows[i - 1]!.total_cents : null);
  const flying = rows.some((r) => r.places.reduce((n, p) => n + p.nights, 0) < r.nights);
  const cheaperLonger = rows.some((_, i) => (extraOf(i) ?? 1) <= 0);
  return (
    <Card title="Cost by trip length" action="Cheapest option of each length, with your filters">
      <div className="relative overflow-x-auto px-4 pt-2 pb-2">
        <table className="w-full min-w-[420px] text-[13px]">
          <thead>
            <tr className="text-left text-[11.5px] text-muted">
              <th className="py-1.5 pr-3 font-medium">Nights away</th>
              <th className="py-1.5 pr-3 text-right font-medium">Total</th>
              <th className="py-1.5 pr-3 text-right font-medium">Per night</th>
              <th className="py-1.5 text-right font-medium">One more night</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const extra = extraOf(i);
              return (
                <tr key={r.nights} className="border-t border-line-soft align-top">
                  <td className="py-1.5 pr-3">
                    <div className="font-medium">{plural(r.nights, "night")}</div>
                    <div className="text-[11.5px] text-muted">{r.places.length === 0 ? (r.nights === 1 ? "On an overnight flight, none there" : "On overnight flights, none there") : placesText(r.nights, r.places)}</div>
                  </td>
                  <td className="num py-1.5 pr-3 text-right">{money(r.total_cents)}</td>
                  <td className="num py-1.5 pr-3 text-right">
                    <span className={r.per_night_cents === minPer ? "rounded bg-good-wash px-1.5 py-0.5 font-semibold text-good" : ""}>{money(r.per_night_cents)}</span>
                  </td>
                  <td className="num py-1.5 text-right text-muted">{extra === null ? "—" : extra > 0 ? `+${money(extra)}` : extra === 0 ? "Same price" : `${money(-extra)} less`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="px-4 pb-3.5 text-[12px] text-muted">
        “One more night” is what this length costs over one night shorter: the price of an extra day.
        {cheaperLonger && " Where it's the same price or less, the longer trip can use a day with cheaper flights."}
        {flying && " Nights away run from the day you leave to the day you land home, so an overnight flight counts as a night away but not as a night there."}
      </p>
    </Card>
  );
}

function LegFares({ label, travelers, fares, watchId, checked }: { label: string; travelers: number; fares: FareCell[]; watchId: number | null; checked: string | null }) {
  const money = useMoney();
  const routes = [...new Set(fares.map((f) => `${f.from}→${f.to}`))].sort();
  const dates = [...new Set(fares.map((f) => f.date))].sort();
  const priced = fares.map((f) => f.price_cents).filter((v): v is number => v !== null);
  const min = priced.length ? Math.min(...priced) : null;
  // The fare whose deal reason is showing, as "date route".
  const [why, setWhy] = useState<string | null>(null);
  const whyId = useId();
  return (
    <Card
      title={fareTitle(label, travelers)}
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
        <>
        <div className="relative overflow-x-auto px-4 pt-2 pb-2">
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
              {dates.flatMap((d) => {
                const whyFare = fares.find((f) => why === `${f.date} ${f.from}→${f.to}` && f.date === d);
                return [
                  <tr key={d} className="border-t border-line-soft align-top">
                    <td className="sticky left-0 z-10 bg-panel py-1.5 pr-3 whitespace-nowrap">
                      <span className="sm:hidden">{dayShort(d)}</span>
                      <span className="max-sm:hidden">{day(d)}</span>
                    </td>
                    {routes.map((r) => {
                      const f = fares.find((x) => x.date === d && `${x.from}→${x.to}` === r);
                      if (!f || f.price_cents === null) return <td key={r} className="py-1.5 pr-3 text-right text-faint">{f && !f.older_seen_at ? "None" : "—"}{f?.older_seen_at && <Older at={f.older_seen_at} gone />}</td>;
                      const best = f.price_cents === min;
                      return (
                        <td key={r} className="py-1.5 pr-3 text-right">
                          <a href={f.url ?? undefined} target="_blank" rel="noreferrer" className={`block max-sm:min-h-11 ${f.url ? "group" : ""}`} title={f.url ? "Open in Google Flights" : undefined}>
                            <span className={`num group-hover:underline ${best ? "rounded bg-good-wash px-1.5 py-0.5 font-semibold text-good" : ""}`}>{money(f.price_cents)}</span>
                            <div className="text-[11px] whitespace-nowrap text-muted">
                              {f.best ? `${f.best.airlines.join("/")} · ${stopsLabel(f.best.stops).toLowerCase()}` : ""}
                              {f.low_cents !== null && f.low_cents < f.price_cents && <span className="text-faint"> · low {money(f.low_cents)}</span>}
                            </div>
                            {f.best_nonstop && f.best_nonstop.price_cents !== f.price_cents && (
                              <div className="num text-[11px] whitespace-nowrap text-faint">nonstop {money(f.best_nonstop.price_cents)}</div>
                            )}
                          </a>
                          {f.older_seen_at && <Older at={f.older_seen_at} />}
                          {dealWorthShowing(f.deal) && (
                            <div>
                              <DealMark deal={f.deal} short open={why === `${d} ${r}`} onToggle={() => setWhy((w) => (w === `${d} ${r}` ? null : `${d} ${r}`))} controls={whyId} />
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>,
                  whyFare && dealWorthShowing(whyFare.deal) ? (
                    <tr key={`${d}-why`} id={whyId}>
                      <td colSpan={routes.length + 1} className="bg-accent-wash/40 px-3 py-2">
                        <WhyNote>
                          {day(d)}, {whyFare.from} → {whyFare.to}: {whyFare.deal.summary}
                        </WhyNote>
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
          {fares.some((f) => dealWorthShowing(f.deal)) && <p className="px-4 pb-3.5 text-[12px] text-muted">Great, good and high compare each fare with Google's usual range for that route and time of year, or with its own price history; tap one for the reason.</p>}
        </>
      )}
    </Card>
  );
}

/** A reason under a table row: stays in view while the table scrolls sideways, and wraps to the phone's width. */
function WhyNote({ children }: { children: ReactNode }) {
  return <div className="sticky left-3 text-[12px] break-words whitespace-normal text-muted max-sm:w-[calc(100vw-5.75rem)] sm:max-w-[46rem]">{children}</div>;
}

/** Under a price the latest check couldn't refresh: how old it is. */
function Older({ at, gone }: { at: string; gone?: boolean }) {
  return (
    <div className="text-[11px] text-faint" title={gone ? "The searches for this keep failing" : "The latest search for this failed, so this is the last price seen"}>
      {gone && "last seen "}
      {ago(at)}
    </div>
  );
}

const isDeal = (d: { verdict: string } | null | undefined) => d?.verdict === "great" || d?.verdict === "good";

function StayTable({ stay, spec, trip }: { stay: TripOverview["stays"][number]; spec?: Spec["stays"][number]; trip: string }) {
  const money = useMoney();
  const currency = useCurrency();
  const meals = (h: { key: string; name: string }): Meals => spec?.hotels?.[h.key]?.meals ?? (/all[\s-]*inclusive/i.test(h.name) ? "all_inclusive" : "unknown");
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // The price whose reason is showing.
  const [why, setWhy] = useState<{ hotel: string; date: string } | null>(null);
  const whyId = useId();
  const whyNote = (h: HotelRow) => {
    const d = why?.hotel === h.key ? stay.dates.find((x) => x.check_in === why.date) : undefined;
    return d ? stayPriceNote(stayPrices(h, d), currency) : "";
  };
  const dealsOf = (h: HotelRow) => Object.entries(h.prices).filter(([, p]) => isDeal(p.deal)).sort(([a], [b]) => a.localeCompare(b));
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
          <div className="relative overflow-x-auto px-4 pt-2 pb-2">
            <table className="w-full text-[13px]" style={{ minWidth: `${200 + stay.dates.length * 72}px` }}>
              <thead>
                <tr className="text-left text-[11.5px] text-muted">
                  <th className="sticky left-0 z-10 bg-panel py-1.5 pr-3 font-medium">Check in →</th>
                  {stay.dates.map((d) => (
                    <th key={d.check_in} className="py-1.5 pr-2 text-right font-medium whitespace-nowrap">
                      {dayShort(d.check_in)}
                      <div className="text-[11px] font-normal text-faint">{plural(d.nights, "night")}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.flatMap((h) => [
                  <tr key={h.key} className="border-t border-line-soft">
                    <td className="sticky left-0 z-10 w-[45vw] max-w-[260px] bg-panel py-1.5 pr-3 sm:w-auto">
                      <div className="line-clamp-2" title={h.name}>
                        {h.shortlisted && (
                          <span className="mr-1 text-accent" title="On the shortlist">
                            ★
                          </span>
                        )}
                        <span className={h.ruled_out ? "text-muted line-through" : ""}>{h.name}</span>
                        </div>
                      {(h.booked || h.loved || h.ruled_out) && <div className="my-1">{h.booked && <span className="chip mr-1.5 border-good align-middle text-[11px] text-good">Booked</span>}
                        {h.loved && !h.ruled_out && <span className="chip mr-1.5 border-good align-middle text-[11px] text-good">Loved</span>}
                        {h.ruled_out && (
                          <span className="chip mr-1.5 border-alert align-middle text-[11px] text-alert" title="One of you said no: left out of rankings and alerts">
                            Ruled out
                          </span>
                        )}</div>}
                      <div className="text-[11px] text-muted">
                        {[h.stars ? `${h.stars}-star` : null, h.rating ? `${h.rating.toFixed(1)} rating` : null, h.reviews ? `${h.reviews.toLocaleString()} reviews` : null, meals(h) !== "unknown" ? MEALS_LABEL[meals(h)].toLowerCase() : null].filter(Boolean).join(" · ")}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 text-[11.5px] sm:gap-x-2.5">
                        <HotelLinks links={h.links} only={["google_photos"]} />
                        <button type="button" className="tap text-accent hover:underline" aria-expanded={open === h.key} aria-controls={`hotel-${h.key}`} onClick={() => setOpen((o) => (o === h.key ? null : h.key))}>
                          {open === h.key ? "Hide details" : h.profile ? "Details & notes" : "Details"}
                        </button>
                      </div>
                    </td>
                    {stay.dates.map((d) => {
                      const prices = stayPrices(h, d);
                      const p = prices.shown;
                      const deal = dealWorthShowing(p?.deal) ? p!.deal! : null;
                      const tone = !deal ? "" : deal.verdict === "great" ? "rounded bg-good-wash px-1 font-semibold text-good" : deal.verdict === "good" ? "text-good" : "text-alert";
                      const note = stayPriceNote(prices, currency);
                      const showing = why?.hotel === h.key && why.date === d.check_in;
                      return (
                        <td key={d.check_in} className="num py-1.5 pr-2 text-right" title={note || undefined}>
                          {!p?.nightly_cents ? (
                            <span className="text-faint">—</span>
                          ) : note ? (
                            <button
                              type="button"
                              className={`cursor-pointer hover:underline max-sm:min-h-11 max-sm:min-w-11 max-sm:text-right ${showing ? "underline" : ""}`}
                              aria-expanded={showing}
                              aria-controls={whyId}
                              onClick={() => setWhy(showing ? null : { hotel: h.key, date: d.check_in })}
                            >
                              <span className={tone}>{money(p.nightly_cents)}</span>
                              {deal && <span className="sr-only"> ({deal.verdict})</span>}
                            </button>
                          ) : (
                            <span className={tone}>{money(p.nightly_cents)}</span>
                          )}
                          {p && p.nights !== d.nights && <div className="text-[11px] whitespace-nowrap text-muted">{plural(p.nights, "night")}</div>}
                          {p?.older_seen_at && <Older at={p.older_seen_at} />}
                        </td>
                      );
                    })}
                  </tr>,
                  why && whyNote(h) ? (
                    <tr key={`${h.key}-why`} id={whyId}>
                      <td colSpan={stay.dates.length + 1} className="bg-accent-wash/40 px-3 py-2">
                        <WhyNote>
                          Check in {day(why.date)}: {whyNote(h)}
                        </WhyNote>
                      </td>
                    </tr>
                  ) : null,
                  open === h.key ? (
                    <tr key={`${h.key}-details`} id={`hotel-${h.key}`}>
                      <td colSpan={stay.dates.length + 1} className="bg-accent-wash/40 px-3 py-2.5">
                        <div className="sticky left-3 grid gap-2 break-words whitespace-normal max-sm:w-[calc(100vw-4.5rem)] sm:max-w-[46rem]">
                          <HotelLinks links={h.links} />
                          <HotelFeedback hotelKey={h.key} name={h.name} profile={h.profile} trip={trip} />
                          <HotelProfileView profile={h.profile} note={spec?.hotels?.[h.key]?.note} />
                          {dealsOf(h).length > 0 && (
                            <ul className="text-[12px] text-muted">
                              <li className="font-medium text-good">Deals</li>
                              {dealsOf(h).map(([dates, p]) => (
                                <li key={dates}>
                                  {dates.split("|").map(dayShort).join("–")}: {p.deal!.summary}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : null,
                ])}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft px-4 py-2.5 text-[12px] text-muted">
            <span>
              {stay.booking && (
                <span className="mb-1 block text-ink">
                  Booked: {stay.booking.title}, {dayShort(stay.booking.starts)}–{dayShort(stay.booking.ends ?? stay.booking.starts)}
                  {stay.booking.price_cents !== null ? ` for ${money(stay.booking.price_cents, stay.booking.currency)}` : ""}.{" "}
                  {stay.booking.refundable_until && stay.booking.refundable_until >= todayPlus()
                    ? `Until free cancellation ends ${dayShort(stay.booking.refundable_until)}, only a hotel that beats it on the same dates and meal plan sends an alert; the rest are tracked here.`
                    : "Prices are tracked here; no alerts."}
                </span>
              )}
              Per night before taxes, by check-in day, for the nights shown under each date unless a price says otherwise. <span className="text-good">Green</span> is under the hotel's usual price (<span className="rounded bg-good-wash px-1 text-good">highlighted</span>: a great deal), <span className="text-alert">red</span> is high; tap a price, or open Details, for why. ★ shortlisted hotels set the whole-trip price; any hotel meeting the stay's filters can raise a deal alert.
            </span>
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
