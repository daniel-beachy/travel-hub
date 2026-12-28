import { formatMoney, InvalidInput, NotFound } from "@travel-hub/watch";
import { type Finding, getPeople, saveFinding, updateFinding } from "./agency.ts";
import { type Booking, bookedParts, dateOf, listBookings } from "./bookings.ts";
import { addDays, addMonths, dayAt, dayMonth, daysBetween, shortDate, today } from "./dates.ts";
import type { Deps } from "./deps.ts";
import { areaOf, type EntryRule, entryRules, getPassportCountry, isFresh } from "./entryRules.ts";
import { airportPlace, clockChanges, countryName, utcOffset } from "./places.ts";
import { loadRankInputs, rankTrip } from "./ranking.ts";
import { getTrip, type Trip } from "./trips.ts";

/**
 * What ruins trips besides prices: an expired passport, an entry form nobody knew about, a missed
 * insurance window. Code works the list out from the trip's facts; the owners' answers are kept with what
 * they answered, so an answer stops counting when the trip changes under it. Whether bookings fit together
 * is `tripPlan`'s job and isn't repeated here. Passports: only "valid past this date", never a number.
 */
export type ReadinessKind = "passport" | "entry" | "name" | "insurance" | "transfer" | "bags" | "clock";
export type ReadinessStatus = "open" | "ok" | "not_needed";

export interface ReadinessItem {
  /** Stable within the trip, e.g. "passport:Ana" or "entry:SCHENGEN". */
  key: string;
  kind: ReadinessKind;
  title: string;
  detail: string;
  /** Who it's for: a traveler's name, or "Everyone". */
  who: string;
  status: ReadinessStatus;
  /** Open, but there's nothing to do until something is booked or priced. */
  waits: boolean;
  /** Why it can't be called ok yet even if it looks fine: its rule is missing or was read too long ago. "Check this" on screen. */
  check: string | null;
  /** What to do about it, while it's open. */
  action: string | null;
  due_on: string | null;
  days_left: number | null;
  /** Open and due within two weeks, or overdue. */
  soon: boolean;
  sources: { label: string; url: string; checked_on: string | null }[];
  /** Who settled it and when; null when it's open or the trip's own facts settled it. */
  answer: { by: string | null; at: string; note: string | null } | null;
}

export interface FlightReady {
  leg_id: string;
  label: string;
  ready_to_book: boolean;
  why: string | null;
}

export interface Readiness {
  items: ReadinessItem[];
  /** Flights not booked yet. One that leaves the country waits until every passport is confirmed. */
  flights: FlightReady[];
  open: number;
}

/** What someone answered, and what it was an answer to. */
export interface ReadinessAnswer {
  status: "ok" | "not_needed";
  /** What the item asked at the time. If the trip changes so that it asks something else, the answer no longer counts. */
  basis: string;
  /** Passports: known to be valid past this day. Still counts if the day needed moves earlier. */
  valid_past: string | null;
  /** The day the person read the country's rule themselves, when the hub's was missing or old. */
  rule_checked_on: string | null;
  note: string | null;
  by: string | null;
  at: string;
}

export const READINESS_MIGRATIONS = [
  {
    id: "travel:0008_readiness",
    sql: `
CREATE TABLE readiness_answers (
  trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  answer TEXT NOT NULL,
  answered_at TEXT NOT NULL,
  PRIMARY KEY (trip_id, item)
);
`,
  },
];

/** An item due this close, in days, becomes a finding. */
export const READY_SOON_DAYS = 14;
/** The hub's own margins, in days before the trip: time to renew a passport, to get a visa, to read a rule again or fill in a form. */
const LEAD = { passport: 70, visa: 60, entry: 30, transfer: 7, bags: 7 };
/** "within 14-21 days of your initial trip deposit": the earlier end, so that no insurer's window is missed. Read 2026-12-28. */
const INSURANCE = { days: 14, source: { label: "Squaremouth: cover for existing conditions", url: "https://www.squaremouth.com/travel-insurance-benefits/pre-existing-condition", checked_on: "2026-12-28" } };
const RENEWAL = { label: "USAGov: renew a passport", url: "https://www.usa.gov/renew-adult-passport", checked_on: null };

export interface ReadinessFacts {
  today: string;
  timeZone?: string;
  people: string[];
  passport: string;
  rules: Map<string, EntryRule>;
  answers: Map<string, ReadinessAnswer>;
  /** Per leg not booked yet: the airlines of the fare that's cheapest now. */
  airlines: Record<string, string[]>;
}

const list = (words: string[]): string => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
/** "Mar 4, 2031": these dates are often in another year. */
const longDay = (d: string) => `${dayMonth(d)}, ${d.slice(0, 4)}`;
const names = (countries: Iterable<string>): string => list([...countries].map(countryName).sort());

/** The airline codes on a booked flight: "Q8 418, K9 902" is Q8 and K9. */
function airlinesOf(b: Booking): string[] {
  const codes = [...(b.flight_numbers ?? "").toUpperCase().matchAll(/\b([A-Z][A-Z0-9]|\d[A-Z])\s?\d{1,4}\b/g)].map((m) => m[1]!);
  return [...new Set(codes.length ? codes : b.airline ? [b.airline] : [])];
}

interface Draft extends Pick<ReadinessItem, "key" | "kind" | "title" | "detail" | "who" | "due_on"> {
  /** Settled by the trip's own facts. */
  facts?: "ok" | "not_needed";
  /** The title once it's ok, when that reads differently from the question. */
  done_title?: string;
  check?: string | null;
  waits?: boolean;
  action: string;
  basis: string;
  needed?: string;
  sources?: ReadinessItem["sources"];
}

interface Visit {
  countries: Set<string>;
  days: Set<string>;
  last_in: string;
  out: string;
}

/** Everything one trip needs, worked out as questions; no answers applied yet. */
function drafts(trip: Trip, all: Booking[], f: ReadinessFacts): { items: Draft[]; abroad: Set<string>; first: string } {
  const { spec } = trip;
  const bookings = all.filter((b) => b.status === "booked");
  const booked = bookedParts(bookings);
  const items: Draft[] = [];
  const group = spec.travelers === 1 ? "The traveler" : "Everyone";

  // Each leg's days and airports: as booked, or as wide as the trip still leaves them.
  const legs = spec.legs.map((leg) => {
    const b = booked.legs.get(leg.id);
    return b
      ? { leg, b, from: [b.from!], to: [b.to!], leaves: dateOf(b.starts), leaves_by: dateOf(b.starts), lands: dateOf(b.ends ?? b.starts), lands_by: dateOf(b.ends ?? b.starts) }
      : { leg, b, from: leg.from, to: leg.to, leaves: leg.dates.from, leaves_by: leg.dates.to, lands: leg.dates.from, lands_by: addDays(leg.dates.to, 1) };
  });
  const start = legs[0]!.leaves;
  const end = legs.at(-1)!.leaves_by;

  // ---- countries ----
  const unknown = new Set<string>();
  const countryOf = (code: string): string | null => {
    const c = airportPlace(code)?.country ?? null;
    if (!c) unknown.add(code);
    return c;
  };
  /** Legs that touch another country, or an airport the table doesn't know. */
  const abroad = new Set<string>();
  const visits = new Map<string, Visit>();
  legs.forEach((l, i) => {
    if ([...l.from, ...l.to].some((c) => countryOf(c) !== f.passport)) abroad.add(l.leg.id);
    const next = legs[i + 1];
    for (const code of [...l.to, ...(next?.from ?? [])]) {
      const c = countryOf(code);
      if (!c || c === f.passport) continue;
      const out = next?.leaves_by ?? l.lands_by;
      const v = visits.get(areaOf(c)) ?? { countries: new Set(), days: new Set(), last_in: l.lands_by, out };
      v.countries.add(c);
      for (let d = l.lands; d <= out; d = addDays(d, 1)) v.days.add(d);
      if (l.lands_by > v.last_in) v.last_in = l.lands_by;
      if (out > v.out) v.out = out;
      visits.set(areaOf(c), v);
    }
  });
  const unsure = [...unknown].sort();
  const unsureText = unsure.length ? `The hub doesn't know which country ${list(unsure)} is in.` : null;
  /** Why the rule for an area can't be relied on today. */
  const doubt = (area: string, v: Visit): string | null => {
    const r = f.rules.get(area);
    if (!r) return `The hub has no rule for ${names(v.countries)} yet.`;
    return isFresh(r.checked_on, f.today) ? null : `The rule for ${names(v.countries)} was last read on ${longDay(r.checked_on)}, over six months ago.`;
  };
  const sourcesOf = (area: string) => (f.rules.get(area)?.sources ?? []).map((s) => ({ ...s, checked_on: f.rules.get(area)!.checked_on }));

  // ---- passports ----
  if (!abroad.size) {
    items.push({ key: "passport", kind: "passport", title: "No passport needed", detail: `Every flight stays in ${names([f.passport])}. That changes if you connect through another country.`, who: group, due_on: null, facts: "not_needed", action: "", basis: "" });
  } else {
    let needed = end;
    const why: string[] = [];
    for (const [area, v] of visits) {
      const r = f.rules.get(area);
      if (!r) continue;
      const until = r.passport_months === 0 ? v.out : addMonths(r.counted_from === "arrival" ? v.last_in : v.out, r.passport_months);
      why.push(`${names(v.countries)}: valid ${r.passport_months === 0 ? "for the whole stay" : `at least ${r.passport_months} month${r.passport_months === 1 ? "" : "s"} after you ${r.counted_from === "arrival" ? "arrive" : "leave"}`}.`);
      if (until > needed) needed = until;
    }
    const doubts = [...visits].map(([a, v]) => doubt(a, v)).concat(unsureText).filter((x): x is string => !!x);
    const missing = [...visits].some(([a]) => !f.rules.has(a)) || unsure.length > 0;
    for (const who of f.people.length === spec.travelers ? f.people : [null]) {
      const many = spec.travelers === 2 ? "both passports" : `all ${spec.travelers} passports`;
      const owner = who ? `${who}'s passport is` : spec.travelers === 1 ? "The passport is" : `${many[0]!.toUpperCase()}${many.slice(1)} are`;
      items.push({
        key: `passport:${who ?? "all"}`,
        kind: "passport",
        title: `${who ? `Is ${who}'s passport` : spec.travelers === 1 ? "Is the passport" : `Are ${many}`} valid past ${longDay(needed)}?`,
        done_title: `${owner} valid past ${longDay(needed)}`,
        detail: [why.join(" ") || "That's the end of the trip.", missing ? "Some countries ask for months more than the stay." : ""].filter(Boolean).join(" "),
        who: who ?? group,
        due_on: addDays(start, -LEAD.passport),
        check: doubts.join(" ") || null,
        action: "Look at the expiry date. If it's too soon, renew before booking a flight abroad",
        basis: "passport",
        needed,
        sources: [...[...visits.keys()].flatMap((a) => sourcesOf(a).slice(0, 1)), ...(f.passport === "US" ? [RENEWAL] : [])],
      });
    }
  }

  // ---- entry forms and visas ----
  for (const [area, v] of visits) {
    const r = f.rules.get(area);
    const where = names(v.countries);
    const over = !!r?.max_days && v.days.size > r.max_days;
    const check = doubt(area, v);
    const base = { key: `entry:${area}`, kind: "entry" as const, who: group, check, sources: sourcesOf(area) };
    if (!r) items.push({ ...base, title: `Does ${where} want a visa or a form?`, done_title: `Visa and forms for ${where}`, detail: "Look on its government's own travel page.", due_on: addDays(start, -LEAD.entry), action: "Read the country's official entry page", basis: "none on file" });
    else if (over) items.push({ ...base, title: `A visa for ${where}: you'd be there ${days(v.days.size)}`, done_title: `Visa for ${where}`, detail: `The rule covers up to ${days(r.max_days!)}. ${r.detail}`, due_on: addDays(start, -LEAD.visa), action: "Shorten the stay, or ask the embassy which visa you need", basis: "too long" });
    else if (r.entry === "none") items.push({ ...base, title: check ? `Does ${where} still need no visa or form?` : `No visa or form for ${where}`, done_title: `No visa or form for ${where}`, detail: r.detail, due_on: check ? addDays(start, -LEAD.entry) : null, facts: check ? undefined : "not_needed", action: "Read the official page again", basis: "none" });
    else items.push({ ...base, title: `Get ${r.entry_name} for ${where}`, done_title: `${r.entry_name!.replace(/^(an?|the) /, "").replace(/^./, (c) => c.toUpperCase())} for ${where}`, detail: r.detail, due_on: addDays(start, -(r.entry === "visa" ? LEAD.visa : LEAD.entry)), action: r.entry === "visa" ? "Apply for the visa" : "Fill it in on the official site", basis: `${r.entry}: ${r.entry_name}` });
  }
  if (unsureText) items.push({ key: "entry:unknown", kind: "entry", who: group, title: `Entry rules for ${list(unsure)}`, detail: "Look up the country, then its official entry page.", due_on: addDays(start, -LEAD.entry), check: unsureText, action: "Read the country's official entry page", basis: unsure.join() });

  // ---- names on tickets ----
  const flights = legs.flatMap((l) => (l.b ? [l.b] : []));
  const id = abroad.size ? "passport" : "ID";
  items.push({
    key: "name",
    kind: "name",
    title: `Does the name on each ticket match the ${id}?`,
    done_title: `The name on each ticket matches the ${id}`,
    detail: flights.length ? `Compare every letter, middle names too: ${list([...new Set(flights.map((b) => b.title))])}.` : `Waits for the first flight booking. Type names exactly as the ${id} has them.`,
    who: group,
    due_on: flights.length ? addDays(flights.map((b) => dayAt(new Date(b.created_at), f.timeZone)).sort().at(-1)!, 1) : null,
    action: `Compare the confirmation with the ${id}`,
    waits: !flights.length,
    basis: flights.map((b) => `${b.id}`).sort().join(),
  });

  // ---- insurance ----
  const paid = bookings.filter((b) => (b.price_cents ?? 0) > 0).map((b) => dayAt(new Date(b.created_at), f.timeZone)).sort()[0];
  const closes = paid ? addDays(paid, INSURANCE.days) : null;
  items.push({
    key: "insurance",
    kind: "insurance",
    title: "Have you looked at travel insurance?",
    done_title: "Travel insurance looked at",
    detail: [
      "To cover existing medical conditions, insurers usually want it bought within 14 to 21 days of the first payment.",
      closes ? (closes >= f.today ? `The first booking was recorded on ${shortDate(paid!)}, so decide by ${shortDate(closes)}.` : `14 days from the first booking was ${shortDate(closes)}. Other cover can still be bought.`) : "That starts with the first booking.",
      isFresh(INSURANCE.source.checked_on, f.today) ? "" : "This advice was read over six months ago, so check the insurer's own terms.",
    ].filter(Boolean).join(" "),
    who: group,
    due_on: closes,
    action: "Decide whether you want it",
    basis: "insurance",
    sources: [INSURANCE.source],
  });

  // ---- rides between airport and stay ----
  for (const stay of spec.stays) {
    const i = legs.findIndex((l) => l.leg.id === stay.after_leg);
    const into = legs[i]!;
    const out = legs[i + 1]!;
    const ride = (day: string) => bookings.find((b) => (b.kind === "car" ? dateOf(b.starts) <= day && day <= dateOf(b.ends ?? b.starts) : b.kind === "transfer" && (dateOf(b.starts) === day || (b.ends !== null && dateOf(b.ends) === day))));
    const there = into.b ? ride(into.lands) : undefined;
    const back = out.b ? ride(out.leaves) : undefined;
    // One transfer on a day trip in and out isn't both ways, but one car is.
    const both = there && back && (there.id !== back.id || there.kind === "car");
    const airports = [...new Set([...into.to, ...out.from])];
    const how = airports.map((a) => (stay.ground_notes?.[a] ? `${a}: ${stay.ground_notes[a]}.` : `${a}: no way recorded yet.`)).join(" ");
    items.push({
      key: `transfer:${stay.id}`,
      kind: "transfer",
      title: both ? `Rides to and from ${stay.label}` : `Know how you'll get to and from ${stay.label}`,
      done_title: `Rides to and from ${stay.label}`,
      detail: both ? `Booked: ${list([...new Set([there.title, back.title])])}.` : [there ? `The ride there is booked (${there.title}).` : back ? `The ride back is booked (${back.title}).` : "", how].filter(Boolean).join(" "),
      who: group,
      due_on: addDays(into.lands, -LEAD.transfer),
      facts: both ? "ok" : undefined,
      action: "Book it, or note the times of the last bus or train",
      basis: [...airports, into.lands, out.leaves_by].join(),
    });
  }

  // ---- bags ----
  const byLeg = legs.map((l) => (l.b ? airlinesOf(l.b) : (f.airlines[l.leg.id] ?? [])));
  const airlines = [...new Set(byLeg.flat())].sort();
  const fees = spec.bag_fees ?? {};
  const unpriced = airlines.filter((a) => fees[a] === undefined);
  const known = byLeg.every((x) => x.length > 0);
  const charged = airlines.filter((a) => (fees[a] ?? 0) > 0);
  const counted = charged.length ? `Counted, per person and flight: ${list(charged.map((a) => `${a} ${formatMoney(fees[a]!, spec.currency)}`))}.` : "";
  const bagsOk = known && !unpriced.length;
  items.push({
    key: "bags",
    kind: "bags",
    title: bagsOk ? "Checked bags are in the price" : "Are checked bags in the price?",
    done_title: "Checked bags are in the price",
    detail: [
      unpriced.length ? `Nothing recorded for ${list(unpriced)}, so the total assumes ${unpriced.length === 1 ? "it includes" : "they include"} bags.` : bagsOk && !counted ? "The fares on these flights include them." : known ? "" : "Waits for a price or a booking on every flight.",
      counted,
      spec.bag_note ?? "",
    ].filter(Boolean).join(" "),
    who: group,
    due_on: flights.length === legs.length ? addDays(start, -LEAD.bags) : null,
    facts: bagsOk ? "ok" : undefined,
    action: "Look up what each fare includes, and add bags before the airport",
    waits: !airlines.length,
    basis: [...airlines, known ? "" : "?"].join(),
  });

  // ---- clocks ----
  const home = airportPlace(legs[0]!.from[0]!)?.zone;
  if (home) {
    /** What to say about the time difference, and the places it's true of. */
    const facts = new Map<string, string[]>();
    const changes: { date: string; text: string }[] = [];
    let same = true;
    const turn = (m: number) => `${m > 0 ? "forward" : "back"} ${Math.abs(m) === 60 ? "an hour" : `${Math.abs(m)} minutes`}`;
    const ahead = (m: number) => {
      const h = Math.abs(m) / 60;
      return m === 0 ? "on the same time as home" : `${Number.isInteger(h) ? h : h.toFixed(2).replace(/0$/, "")} hour${h === 1 ? "" : "s"} ${m > 0 ? "ahead of" : "behind"} home`;
    };
    // The night before leaving counts: a flight on the morning after is an hour off.
    for (const c of clockChanges(home, addDays(legs[0]!.leaves, -1), legs[0]!.leaves_by)) changes.push({ date: c.date, text: `At home, clocks go ${turn(c.minutes)} on ${shortDate(c.date)}, when you may be flying out.` });
    legs.slice(0, legs.at(-1)!.to.some((a) => airportPlace(a)?.zone === home) ? -1 : undefined).forEach((l, i) => {
      const next = legs[i + 1];
      const zone = airportPlace(l.to[0]!)?.zone;
      if (!zone) return;
      const label = spec.stays.find((s) => s.after_leg === l.leg.id)?.label ?? spec.gap_places?.[l.leg.id] ?? l.to.join("/");
      const until = next?.leaves_by ?? l.lands_by;
      const gap = (d: string) => utcOffset(zone, d) - utcOffset(home, d);
      if (gap(l.lands) !== 0 || gap(until) !== 0) same = false;
      const said = `${ahead(gap(l.lands))}${gap(until) === gap(l.lands) ? "" : `, and ${ahead(gap(until))} by ${shortDate(until)}`}.`;
      facts.set(said, [...(facts.get(said) ?? []), label]);
      for (const c of clockChanges(zone, l.lands, until)) changes.push({ date: c.date, text: `In ${label}, clocks go ${turn(c.minutes)} on ${shortDate(c.date)}.` });
    });
    const away = clockChanges(home, legs[0]!.leaves_by, legs.at(-1)!.leaves_by).map((c) => `Clocks at home go ${turn(c.minutes)} on ${shortDate(c.date)}, while you're away.`);
    changes.sort((a, b) => a.date.localeCompare(b.date));
    items.push({
      key: "clock",
      kind: "clock",
      title: changes.length ? `Clocks change on ${list([...new Set(changes.map((c) => shortDate(c.date)))])}` : same ? "Same time as home" : "Time zones",
      detail: [...changes.map((c) => c.text), ...[...facts].map(([said, where]) => `${list([...new Set(where)])} ${new Set(where).size > 1 ? "are" : "is"} ${said}`), ...away].join(" "),
      who: group,
      due_on: changes[0] ? addDays(changes[0].date, -1) : null,
      facts: changes.length ? undefined : same && !away.length ? "not_needed" : "ok",
      action: "Check that day's pick-ups and flights against the new time",
      basis: changes.map((c) => c.text).join(),
    });
  }
  return { items, abroad, first: start };
}

function settled(d: Draft, a: ReadinessAnswer | undefined, day: string): "ok" | "not_needed" | null {
  if (d.facts && !d.check) return d.facts;
  if (!a || a.basis !== d.basis) return null;
  if (d.needed && (!a.valid_past || a.valid_past < d.needed)) return null;
  // The rule is missing or old: an answer counts only if whoever gave it read the rule, and not too long ago either.
  if (d.check && !isFresh(a.rule_checked_on, day)) return null;
  return a.status;
}

/** The trip's readiness list. Pure. Empty once the trip is done or archived. */
export function tripReadiness(trip: Trip, bookings: Booking[], f: ReadinessFacts): Readiness {
  if (trip.status !== "planning" && trip.status !== "booked") return { items: [], flights: [], open: 0 };
  const { items: found, abroad } = drafts(trip, bookings, f);
  // A trip saved at short notice isn't overdue on its first day.
  const born = dayAt(new Date(trip.created_at), f.timeZone);
  const items = found.map((d): ReadinessItem => {
    const a = f.answers.get(d.key);
    const status = settled(d, a, f.today) ?? "open";
    const due = d.due_on && d.due_on < born ? born : d.due_on;
    const left = due ? daysBetween(f.today, due) : null;
    return {
      key: d.key,
      kind: d.kind,
      title: status === "open" ? d.title : (d.done_title ?? d.title),
      detail: d.detail,
      who: d.who,
      status,
      waits: status === "open" && !!d.waits,
      check: status === "open" ? (d.check ?? null) : null,
      action: status === "open" && !d.waits ? d.action : null,
      due_on: due,
      days_left: left,
      soon: status === "open" && left !== null && left <= READY_SOON_DAYS,
      sources: (d.sources ?? []).filter((s) => status === "open" || s !== RENEWAL),
      answer: status !== "open" && !(d.facts && !d.check) && a ? { by: a.by, at: a.at, note: a.note } : null,
    };
  });
  const rank = { open: 0, ok: 1, not_needed: 2 };
  items.sort((a, b) => rank[a.status] - rank[b.status] || (a.status === "open" ? (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999") : 0));
  const passports = items.filter((i) => i.kind === "passport" && i.status === "open");
  const waiting = passports.length ? `${passports.some((p) => p.who === "Everyone" || p.who === "The traveler") ? "The passports aren't" : `${list(passports.map((p) => `${p.who}'s`))} passport${passports.length > 1 ? "s aren't" : " isn't"}`} confirmed yet` : null;
  const legs = bookedParts(bookings).legs;
  const flights = trip.spec.legs
    .filter((l) => !legs.has(l.id))
    .map((l) => {
      const why = abroad.has(l.id) ? waiting : null;
      return { leg_id: l.id, label: l.label, ready_to_book: !why, why };
    });
  return { items, flights, open: items.filter((i) => i.status === "open").length };
}

type ReadyDeps = Pick<Deps, "db" | "now" | "timeZone">;

async function facts(deps: ReadyDeps, trip: Trip, bookings: Booking[]): Promise<ReadinessFacts> {
  const { db } = deps;
  const passport = await getPassportCountry(db);
  const airlines: Record<string, string[]> = {};
  const booked = bookedParts(bookings).legs;
  if (trip.spec.legs.some((l) => !booked.has(l.id))) {
    const inputs = await loadRankInputs(db, trip);
    const best = rankTrip(trip.spec, inputs, { limit: 1, sort: "total" }).options[0];
    for (const l of trip.spec.legs) {
      const fares = inputs.fares.get(l.id) ?? [];
      const option = best?.legs.find((x) => x.leg_id === l.id)?.option ?? fares.reduce<(typeof fares)[number] | null>((m, x) => (!m || x.option.price_cents < m.option.price_cents ? x : m), null)?.option;
      airlines[l.id] = [...new Set((option?.segments ?? []).map((s) => s.airline))];
    }
  }
  const rows = await db.all<{ item: string; answer: string }>("SELECT item, answer FROM readiness_answers WHERE trip_id = ?", [trip.id]);
  return {
    today: today(deps),
    timeZone: deps.timeZone,
    people: await getPeople(db),
    passport,
    rules: await entryRules(db, passport),
    answers: new Map(rows.map((r) => [r.item, JSON.parse(r.answer) as ReadinessAnswer])),
    airlines,
  };
}

export async function loadReadiness(deps: ReadyDeps, trip: Trip): Promise<Readiness> {
  if (trip.status !== "planning" && trip.status !== "booked") return { items: [], flights: [], open: 0 };
  const bookings = await listBookings(deps.db, trip.id);
  return tripReadiness(trip, bookings, await facts(deps, trip, bookings));
}

/**
 * Settle an item, or open it again. The hub writes down what was asked, so nobody has to type a date.
 * An item marked "check this" needs `rule_checked`: whoever answers has read the rule.
 */
export async function answerReadiness(deps: ReadyDeps, trip: Trip, key: string, input: { status?: unknown; rule_checked?: unknown; note?: unknown; by?: unknown }): Promise<Readiness> {
  const { db } = deps;
  const status = input.status;
  if (status !== "ok" && status !== "not_needed" && status !== "open") throw new InvalidInput("status must be ok, not_needed or open");
  const bookings = await listBookings(db, trip.id);
  const f = await facts(deps, trip, bookings);
  const now = tripReadiness(trip, bookings, f);
  const item = now.items.find((i) => i.key === key);
  if (!item) throw new NotFound(`No readiness item "${key}" on this trip (items: ${now.items.map((i) => i.key).join(", ") || "none"})`);
  if (status === "open") await db.run("DELETE FROM readiness_answers WHERE trip_id = ? AND item = ?", [trip.id, key]);
  else {
    const d = drafts(trip, bookings, f).items.find((x) => x.key === key)!;
    if (d.facts && !d.check) throw new InvalidInput("The trip's own facts already settle this one");
    if (d.waits) throw new InvalidInput("Nothing to answer yet: it waits for a booking or a price");
    if (status === "not_needed" && d.kind === "passport") throw new InvalidInput("A passport is needed on this trip: answer ok once it's valid past that date");
    if (item.check && input.rule_checked !== true) throw new InvalidInput(`${item.check} Read the rule first, then answer with rule_checked: true`);
    const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, 300) : null;
    if (note && /\b[A-Z]{0,2}\d{6,}\b/i.test(note)) throw new InvalidInput("That note looks like it holds a passport or document number. The hub never keeps those");
    const answer: ReadinessAnswer = {
      status,
      basis: d.basis,
      valid_past: d.needed ?? null,
      rule_checked_on: d.check ? f.today : null,
      note,
      by: typeof input.by === "string" && input.by.trim() ? input.by.trim().slice(0, 50) : null,
      at: deps.now().toISOString(),
    };
    await db.run("INSERT INTO readiness_answers (trip_id, item, answer, answered_at) VALUES (?, ?, ?, ?) ON CONFLICT(trip_id, item) DO UPDATE SET answer = excluded.answer, answered_at = excluded.answered_at", [trip.id, key, JSON.stringify(answer), answer.at]);
  }
  await syncReadinessFindings(deps, trip);
  return loadReadiness(deps, trip);
}

// ---------- items due soon become findings ----------

const PREFIX = "readiness:";
const findingKey = (trip: Trip, item: string) => `${PREFIX}${trip.id}:${item}`;

/** Raise a finding for every open item that's due soon, and close those that no longer are. Dismissed and snoozed ones stay that way. */
export async function syncReadinessFindings(deps: ReadyDeps, trip: Trip): Promise<void> {
  const { db } = deps;
  const now = deps.now();
  const { items } = await loadReadiness(deps, trip);
  const booked = bookedParts(await listBookings(db, trip.id)).legs.get(trip.spec.legs[0]!.id);
  const gone = today(deps) > (booked ? dateOf(booked.starts) : trip.spec.legs[0]!.dates.to);
  const due = new Map(items.filter((i) => i.soon && !gone).map((i) => [findingKey(trip, i.key), i]));
  const rows = await db.all<Finding>("SELECT * FROM findings WHERE trip_id = ? AND key LIKE ?", [trip.id, `${PREFIX}%`]);
  for (const [key, i] of due) {
    const cur = rows.find((r) => r.key === key);
    const title = i.title;
    const action = i.check ? `${i.check} Read the official page first${i.kind === "passport" ? `. ${i.action}` : ""}` : i.action;
    const priority = i.kind === "passport" || i.days_left! <= 3 ? "high" : "normal";
    // Nothing new to say: leave it as it is, whatever the owner did with it.
    if (cur && cur.status !== "done" && cur.title === title && cur.action === action && cur.due_on === i.due_on && cur.detail === i.detail && cur.priority === priority) continue;
    const { finding } = await saveFinding(db, { key, trip: trip.id, kind: "deadline", title, detail: i.detail, action, priority, due_on: i.due_on, links: Object.fromEntries(i.sources.map((s) => [s.label, s.url])) }, now);
    // It was settled, and the trip or the rule has changed since.
    if (finding.status === "done") await updateFinding(db, finding.id, { status: "new" }, now);
  }
  for (const r of rows) if (!due.has(r.key) && r.status !== "done" && r.status !== "dismissed") await updateFinding(db, r.id, { status: "done" }, now);
}

/** A finding's new status. "Done" on one that came from the readiness list settles its item too. */
export async function settleFinding(deps: ReadyDeps, id: number, input: { status?: unknown; snoozed_until?: unknown }): Promise<Finding> {
  const finding = await updateFinding(deps.db, id, input, deps.now());
  if (!finding.key.startsWith(PREFIX) || finding.status !== "done" || finding.trip_id === null) return finding;
  const trip = await getTrip(deps.db, finding.trip_id);
  const item = finding.key.slice(findingKey(trip, "").length);
  if ((await loadReadiness(deps, trip)).items.some((i) => i.key === item && i.status === "open" && !i.waits)) await answerReadiness(deps, trip, item, { status: "ok", rule_checked: true });
  return finding;
}
