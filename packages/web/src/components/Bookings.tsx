import type { Booking, HotelProfile, Readiness, TripPlan, Verdict } from "@travel-hub/core";
import { useState } from "react";
import { api, docLink } from "../api.ts";
import { clock, day, dayShort, plural } from "../lib/format.ts";
import { useMoney } from "../lib/money.ts";
import { verdictNames } from "../lib/verdicts.ts";
import { useGet, useSend } from "../lib/hooks.ts";
import { ExternalIcon } from "./icons.tsx";
import { ReadinessCard } from "./Readiness.tsx";
import { Card, Empty } from "./Shell.tsx";

const LEVEL: Record<TripPlan["checks"][number]["level"], { label: string; tone: string }> = {
  problem: { label: "Problem", tone: "border-alert bg-alert-wash text-alert" },
  warn: { label: "Check", tone: "border-alert text-alert" },
  todo: { label: "To do", tone: "border-accent text-accent" },
  info: { label: "Note", tone: "text-muted" },
};

const KIND: Record<Booking["kind"], string> = { flight: "Flight", stay: "Stay", car: "Car", transfer: "Transfer", activity: "Activity", other: "Other" };

/** How many checks need a look: problems and warnings. */
export const planAttention = (plan: TripPlan) => plan.checks.filter((c) => c.level === "problem" || c.level === "warn").length;

const when = (s: string) => (s.length > 10 ? `${day(s)}, ${clock(s)}` : day(s));

/** The trip's bookings: does it fit, each booking, and the trip day by day. */
export function BookingsTab({ plan, readiness, slug }: { plan: TripPlan; readiness: Readiness; slug: string }) {
  const money = useMoney();
  const [showCancelled, setShowCancelled] = useState(false);
  const serious = plan.checks.filter((c) => c.level === "problem" || c.level === "warn");
  return (
    <div className="grid gap-4">
      <Card title="Does it fit?" action={plan.bookings.length ? `${plural(plan.bookings.length, "booking")} · ${money(plan.paid_cents)} paid${plan.uncounted ? `, not counting ${plan.uncounted} in another currency` : ""}` : undefined}>
        {plan.checks.length === 0 ? (
          <Empty>Everything is booked and fits together.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {serious.length === 0 && plan.bookings.length > 0 && <li className="px-4 py-2.5 text-[13px] text-good">No problems with what's booked so far.</li>}
            {plan.checks.map((c) => (
              <li key={c.text} className="flex items-start gap-3 px-4 py-2.5 text-[13px]">
                <span className={`chip mt-0.5 min-w-[4.75rem] shrink-0 justify-center ${LEVEL[c.level].tone}`}>{LEVEL[c.level].label}</span>
                <span className="min-w-0">{c.text}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ReadinessCard readiness={readiness} slug={slug} />

      <Card title="Bookings" action={undefined}>
        {plan.bookings.length === 0 ? (
          <Empty>Nothing booked yet. When a confirmation comes in, ask Claude to record it here; it checks everything fits.</Empty>
        ) : (
          <ul className="divide-y divide-line-soft">
            {plan.bookings.map((b) => (
              <BookingRow key={b.id} b={b} deadline={plan.deadlines.find((d) => d.booking_id === b.id)} />
            ))}
          </ul>
        )}
        {plan.cancelled.length > 0 && (
          <div className="border-t border-line-soft px-4 py-2.5 text-[12.5px] text-muted">
            <button type="button" className="tap text-accent hover:underline" aria-expanded={showCancelled} onClick={() => setShowCancelled((v) => !v)}>
              {showCancelled ? "Hide" : "Show"} {plural(plan.cancelled.length, "cancelled booking")}
            </button>
            {showCancelled && (
              <ul className="mt-2 grid gap-1">
                {plan.cancelled.map((b) => (
                  <li key={b.id} className="line-through">
                    {KIND[b.kind]}: {b.title}, {when(b.starts)}
                    {b.confirmation ? ` · ${b.confirmation}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      {plan.bookings.length > 0 && (
        <Card title="Offline guide">
          <p className="px-4 pt-3 pb-1 text-[13px] text-muted">One private page with every booking, the days and the trip's notes. It opens on a phone with no signal.</p>
          <p className="px-4 pb-3 text-[13px]">
            <a className="btn inline-flex items-center gap-1" {...docLink(`/api/trips/${encodeURIComponent(slug)}/guide`)}>
              Open the guide <ExternalIcon />
            </a>
          </p>
        </Card>
      )}

      {plan.days.length > 0 && (
        <Card title="Day by day">
          <ol className="divide-y divide-line-soft">
            {foldQuietDays(plan.days).map(({ d, until }) => (
              <li key={d.date} className="grid gap-1 px-4 py-2.5 text-[13px] sm:grid-cols-[11.5rem_1fr]">
                <div className="font-medium">
                  {day(d.date)}
                  {until && <span className="font-normal text-muted"> – {day(until)}</span>}
                </div>
                <div className="grid gap-1">
                  {d.items.map((it) => (
                    <div key={`${it.booking_id}-${it.text}`} className={it.booked ? "" : "text-muted"}>
                      {it.time && <span className="num mr-2 text-muted">{clock(`2000-01-01T${it.time}`)}</span>}
                      {it.text}
                      {!it.booked && <span className="chip ml-2 border-accent text-[11px] text-accent">not booked</span>}
                      {it.detail && <div className="text-[12px] text-muted">{it.detail}</div>}
                    </div>
                  ))}
                  {d.night && (
                    <div className="text-[12px] text-muted">
                      {until ? "Nights" : "Night"}: {d.night.label}
                      {!d.night.booked && " (not a booking)"}
                    </div>
                  )}
                  {d.items.length === 0 && !d.night && <div className="text-[12px] text-faint">Nothing planned</div>}
                </div>
              </li>
            ))}
          </ol>
        </Card>
      )}
    </div>
  );
}

/** Runs of days with nothing on them and the same night fold into one row. */
function foldQuietDays(days: TripPlan["days"]): { d: TripPlan["days"][number]; until: string | null }[] {
  const out: { d: TripPlan["days"][number]; until: string | null }[] = [];
  for (const d of days) {
    const last = out.at(-1);
    const quiet = d.items.length === 0;
    if (quiet && last && last.d.items.length === 0 && last.d.night?.label === d.night?.label) last.until = d.date;
    else out.push({ d, until: null });
  }
  return out;
}

function BookingRow({ b, deadline }: { b: Booking; deadline?: TripPlan["deadlines"][number] }) {
  const money = useMoney();
  const facts = [
    b.provider,
    b.room,
    b.meals === "all_inclusive" ? "All-inclusive" : b.meals === "breakfast" ? "Breakfast included" : null,
    b.flight_numbers,
    b.from && b.to ? `${b.from} → ${b.to}` : null,
  ].filter(Boolean);
  return (
    <li className="grid gap-1 px-4 py-3 text-[13px]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="chip text-[11px]">{KIND[b.kind]}</span>
          <span className="font-medium">{b.title}</span>
        </div>
        <div className="num">{b.price_cents !== null ? money(b.price_cents, b.currency) : <span className="text-faint">no price recorded</span>}</div>
      </div>
      <div className="text-muted">
        {when(b.starts)}
        {b.ends ? ` → ${when(b.ends)}` : ""}
        {facts.length > 0 && ` · ${facts.join(" · ")}`}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
        {b.confirmation && (
          <span>
            <span className="text-muted">Confirmation </span>
            <span className="num select-all font-medium">{b.confirmation}</span>
          </span>
        )}
        {deadline ? (
          <span className={deadline.days_left >= 0 && deadline.days_left <= 21 ? "font-medium text-alert" : deadline.days_left < 0 ? "text-muted" : "text-good"}>
            {deadline.days_left >= 0 ? `Free cancellation through ${dayShort(deadline.date)} (${plural(deadline.days_left, "day")} left)` : `Free cancellation ended ${dayShort(deadline.date)}`}
          </span>
        ) : (
          <span className="text-muted">Not refundable, or no deadline recorded</span>
        )}
        {b.contact && <span className="text-muted">{b.contact}</span>}
        {b.link && (
          <a className="tap inline-flex items-center gap-0.5 text-accent hover:underline" href={b.link} target="_blank" rel="noreferrer">
            Manage <ExternalIcon />
          </a>
        )}
      </div>
      {b.notes && <p className="whitespace-pre-line text-[12.5px] text-muted">{b.notes}</p>}
    </li>
  );
}

const VERDICTS: { id: Verdict; label: string }[] = [
  { id: "love", label: "Love" },
  { id: "like", label: "Like" },
  { id: "maybe", label: "Maybe" },
  { id: "no", label: "No" },
];

/** Each owner's verdict on a hotel, kept across trips. A "no" takes it out of rankings and alerts. */
export function HotelFeedback({ hotelKey, name, profile, trip }: { hotelKey: string; name: string; profile: HotelProfile | null; trip: string }) {
  const people = useGet<{ people: string[] }>("/api/people").data?.people ?? [];
  const names = verdictNames(people, profile?.feedback);
  const send = useSend((body: { who: string; verdict: Verdict | null; note?: string | null }) => api(`/api/hotels/${encodeURIComponent(hotelKey)}/feedback`, { ...body, trip, name }, "PUT"));
  if (!names.length) return <p className="text-[12.5px] text-muted">Add your names on the Setup page to leave your own verdicts on hotels.</p>;
  return (
    <div className="grid gap-1.5 text-[12.5px]">
      <div className="text-[11.5px] font-medium text-muted">Your verdicts (a “No” takes the hotel out of rankings and alerts)</div>
      {names.map((who) => {
        const mine = profile?.feedback?.find((f) => f.who.toLowerCase() === who.toLowerCase());
        return <FeedbackRow key={who} who={who} verdict={mine?.verdict ?? null} note={mine?.note ?? null} busy={send.isPending} onSave={(verdict, note) => send.mutate({ who: mine?.who ?? who, verdict, note })} />;
      })}
      {send.error && <p className="text-alert">{send.error.message}</p>}
    </div>
  );
}

function FeedbackRow({ who, verdict, note, busy, onSave }: { who: string; verdict: Verdict | null; note: string | null; busy: boolean; onSave: (v: Verdict | null, note: string | null) => void }) {
  const [text, setText] = useState(note ?? "");
  const changed = (text.trim() || null) !== note;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="w-16 shrink-0 font-medium">{who}</span>
      <fieldset className="m-0 flex flex-wrap gap-1 border-0 p-0" aria-label={`${who}'s verdict`}>
        {VERDICTS.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={verdict === v.id}
            disabled={busy}
            className={`btn !min-h-0 px-2 py-0.5 text-[12px] max-sm:!min-h-11 max-sm:min-w-11 ${verdict === v.id ? (v.id === "no" ? "!border-alert !bg-alert-wash !text-alert" : "!border-good !bg-good-wash !text-good") : ""}`}
            onClick={() => onSave(verdict === v.id ? null : v.id, text.trim() || null)}
          >
            {v.label}
          </button>
        ))}
      </fieldset>
      <input
        className="field min-w-0 flex-1 !py-0.5 text-[12.5px] max-sm:basis-full"
        placeholder="Why? (optional)"
        aria-label={`${who}'s note`}
        value={text}
        maxLength={1000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && changed && verdict) onSave(verdict, text.trim() || null);
        }}
      />
      {changed && verdict && (
        <button type="button" className="btn !min-h-0 px-2 py-0.5 text-[12px]" disabled={busy} onClick={() => onSave(verdict, text.trim() || null)}>
          Save note
        </button>
      )}
    </div>
  );
}
