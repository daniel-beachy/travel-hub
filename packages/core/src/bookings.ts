import { first, formatMoney, InvalidInput, NotFound, type SqlDriver } from "@travel-hub/watch";
import { addDays, dateSpan, daysBetween, isDate, shortDate } from "./dates.ts";
import { rebaseTrip } from "./tripAlerts.ts";
import { gapNote, MEALS, type Meals, settleWatches, type Trip, type TripSpec } from "./trips.ts";

/**
 * What the owners booked for a trip: flights, the stay, a car, a course. One row
 * per booking; a ticket that covers several legs is one row per leg, with the price
 * on the first. Times are local at that place: "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM".
 */
export type BookingKind = "flight" | "stay" | "car" | "transfer" | "activity" | "other";
export const BOOKING_KINDS: BookingKind[] = ["flight", "stay", "car", "transfer", "activity", "other"];
export type BookingStatus = "booked" | "cancelled";
export const BOOKING_STATUSES: BookingStatus[] = ["booked", "cancelled"];

/** Default margin a hotel must beat a booked stay by before `beats_booking` alerts. */
export const DEFAULT_BEAT_CENTS = 5000;

export interface BookingFields {
  kind: BookingKind;
  status: BookingStatus;
  title: string;
  starts: string;
  ends: string | null;
  provider: string | null;
  confirmation: string | null;
  link: string | null;
  contact: string | null;
  notes: string | null;
  /** Everything paid, taxes and fees at the hotel included, for the whole party. */
  price_cents: number | null;
  currency: string;
  /** When it was paid in another currency: what it came to in the trip's, `trip_currency`. Totals use this. */
  trip_price_cents: number | null;
  trip_currency: string | null;
  /** Last day free cancellation is possible; null: non-refundable or unknown. */
  refundable_until: string | null;
  /** Flights: the spec leg it covers, airports, airline code, flight numbers. */
  leg_id: string | null;
  from: string | null;
  to: string | null;
  airline: string | null;
  flight_numbers: string | null;
  /** Stays: the spec stay it covers, Google's hotel key, the meal plan and the room. */
  stay_id: string | null;
  hotel_key: string | null;
  meals: Meals | null;
  room: string | null;
  /** Stays: which other hotels count as like for like (default: the booked meal plan) and the margin to beat. */
  beat: { meals?: Meals[]; min_saving_cents?: number } | null;
}

export interface Booking extends BookingFields {
  id: number;
  trip_id: number;
  created_at: string;
  updated_at: string;
}

export const BOOKING_MIGRATIONS = [
  {
    id: "travel:0004_bookings",
    sql: `
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked',
  starts TEXT NOT NULL,
  ends TEXT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX bookings_trip ON bookings(trip_id, starts);
`,
  },
];

const LOCAL = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
const AIRPORT = /^[A-Z]{3}$/;
export const dateOf = (s: string): string => s.slice(0, 10);
export const timeOf = (s: string | null): string | null => (s && s.length > 10 ? s.slice(11, 16) : null);

function fail(msg: string): never {
  throw new InvalidInput(msg);
}

interface BookingRow {
  id: number;
  trip_id: number;
  kind: BookingKind;
  status: BookingStatus;
  starts: string;
  ends: string | null;
  data: string;
  created_at: string;
  updated_at: string;
}

const EMPTY: Omit<BookingFields, "kind" | "title" | "starts"> = {
  status: "booked",
  ends: null,
  provider: null,
  confirmation: null,
  link: null,
  contact: null,
  notes: null,
  price_cents: null,
  currency: "USD",
  trip_price_cents: null,
  trip_currency: null,
  refundable_until: null,
  leg_id: null,
  from: null,
  to: null,
  airline: null,
  flight_numbers: null,
  stay_id: null,
  hotel_key: null,
  meals: null,
  room: null,
  beat: null,
};

function fromRow(r: BookingRow): Booking {
  const d = JSON.parse(r.data) as Partial<BookingFields>;
  return { ...EMPTY, title: "", ...d, kind: r.kind, status: r.status, starts: r.starts, ends: r.ends, id: r.id, trip_id: r.trip_id, created_at: r.created_at, updated_at: r.updated_at };
}

export type BookingInput = Partial<BookingFields>;

const text = (v: unknown, what: string, max = 2000): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" && typeof v !== "number") fail(`${what} must be text`);
  const s = String(v).trim();
  if (s.length > max) fail(`${what} is too long (at most ${max} characters)`);
  return s || null;
};

/** Merge a patch into a booking and check it against the trip. */
export function validateBooking(trip: Trip, input: BookingInput, cur?: BookingFields): BookingFields {
  const b: BookingFields = cur ? { ...cur } : ({ ...EMPTY, kind: "other", title: "", starts: "" } as BookingFields);
  const set = <K extends keyof BookingFields>(k: K, v: BookingFields[K]) => {
    b[k] = v;
  };
  if (input.kind !== undefined) {
    if (!BOOKING_KINDS.includes(input.kind)) fail(`kind must be one of ${BOOKING_KINDS.join(", ")}`);
    set("kind", input.kind);
  } else if (!cur) fail(`kind is required (${BOOKING_KINDS.join(", ")})`);
  if (input.status !== undefined) {
    if (!BOOKING_STATUSES.includes(input.status)) fail(`status must be booked or cancelled`);
    set("status", input.status);
  }
  for (const f of ["title", "provider", "confirmation", "contact", "notes", "room", "flight_numbers"] as const) if (input[f] !== undefined) set(f, text(input[f], f));
  if (!b.title) fail("title is required, e.g. 'Hotel Las Palmas' or 'Alaska 1234 SEA → LAX'");
  if (input.link !== undefined) {
    const l = text(input.link, "link");
    if (l && !/^https?:\/\//.test(l)) fail("link must be an http(s) URL");
    set("link", l);
  }
  if (input.starts !== undefined) set("starts", String(input.starts ?? "").trim());
  if (!LOCAL.test(b.starts) || !isDate(dateOf(b.starts))) fail("starts must be local YYYY-MM-DD or YYYY-MM-DDTHH:MM (departure, check-in or start)");
  if (input.ends !== undefined) set("ends", input.ends === null ? null : String(input.ends).trim() || null);
  if (b.ends !== null && (!LOCAL.test(b.ends) || !isDate(dateOf(b.ends)))) fail("ends must be local YYYY-MM-DD or YYYY-MM-DDTHH:MM (arrival, check-out or end)");
  // A flight east across the date line can land on the calendar day before it left.
  if (b.ends !== null && dateOf(b.ends) < (b.kind === "flight" ? addDays(dateOf(b.starts), -1) : dateOf(b.starts)))
    fail(b.kind === "flight" ? "ends is before starts (a flight across the date line can land one calendar day earlier, not more)" : "ends is before starts");
  if (input.price_cents !== undefined) {
    const p = input.price_cents;
    if (p !== null && (typeof p !== "number" || !Number.isInteger(p) || p < 0)) fail("price_cents must be whole cents, 0 or more (everything paid, for the whole party)");
    set("price_cents", p);
  }
  if (input.currency !== undefined) set("currency", text(input.currency, "currency", 3)?.toUpperCase() ?? "USD");
  // A new price or currency makes an older conversion wrong.
  if (cur && (b.price_cents !== cur.price_cents || b.currency !== cur.currency)) set("trip_price_cents", null);
  if (input.trip_price_cents !== undefined) {
    const p = input.trip_price_cents;
    if (p !== null && (typeof p !== "number" || !Number.isInteger(p) || p < 0)) fail(`trip_price_cents must be whole cents in ${trip.spec.currency}, 0 or more, or null`);
    set("trip_price_cents", p);
    set("trip_currency", trip.spec.currency);
  }
  if (b.trip_price_cents === null) set("trip_currency", null);
  if (input.refundable_until !== undefined) {
    const r = input.refundable_until;
    if (r !== null && !isDate(r)) fail("refundable_until must be the last day of free cancellation, YYYY-MM-DD, or null");
    set("refundable_until", r);
  }
  if (input.leg_id !== undefined) set("leg_id", text(input.leg_id, "leg_id", 40));
  if (input.stay_id !== undefined) set("stay_id", text(input.stay_id, "stay_id", 40));
  if (input.hotel_key !== undefined) set("hotel_key", text(input.hotel_key, "hotel_key", 200));
  for (const f of ["from", "to"] as const)
    if (input[f] !== undefined) {
      const a = text(input[f], f, 3)?.toUpperCase() ?? null;
      if (a !== null && !AIRPORT.test(a)) fail(`${f} must be a 3-letter airport code`);
      set(f, a);
    }
  if (input.airline !== undefined) {
    const a = text(input.airline, "airline", 2)?.toUpperCase() ?? null;
    if (a !== null && !/^[A-Z0-9]{2}$/.test(a)) fail("airline must be a 2-character airline code, e.g. AS");
    set("airline", a);
  }
  if (input.meals !== undefined) {
    if (input.meals !== null && !MEALS.includes(input.meals)) fail(`meals must be one of ${MEALS.join(", ")}`);
    set("meals", input.meals);
  }
  if (input.beat !== undefined) {
    const x = input.beat;
    if (x === null) set("beat", null);
    else {
      if (typeof x !== "object") fail("beat must be { meals?, min_saving_cents? } or null");
      const out: NonNullable<BookingFields["beat"]> = {};
      if (x.meals !== undefined) {
        if (!Array.isArray(x.meals) || !x.meals.every((m) => MEALS.includes(m))) fail(`beat.meals must be a list of ${MEALS.join(", ")}`);
        out.meals = x.meals;
      }
      if (x.min_saving_cents !== undefined) {
        if (!Number.isInteger(x.min_saving_cents) || x.min_saving_cents < 0) fail("beat.min_saving_cents must be whole cents");
        out.min_saving_cents = x.min_saving_cents;
      }
      set("beat", out);
    }
  }
  if (b.kind === "flight") {
    if (b.leg_id !== null && !trip.spec.legs.some((l) => l.id === b.leg_id)) fail(`No leg ${b.leg_id} in this trip (legs: ${trip.spec.legs.map((l) => l.id).join(", ")})`);
    if (b.leg_id !== null && (!b.from || !b.to)) fail("A flight for a leg needs from and to airports");
  } else if (b.leg_id !== null) fail("leg_id is only for flights");
  if (b.kind === "stay") {
    if (b.stay_id !== null && !trip.spec.stays.some((s) => s.id === b.stay_id)) fail(`No stay ${b.stay_id} in this trip (stays: ${trip.spec.stays.map((s) => s.id).join(", ")})`);
    if (!b.ends) fail("A stay needs ends (check-out)");
    if (daysBetween(dateOf(b.starts), dateOf(b.ends)) < 1) fail("A stay needs at least one night (check-out after check-in)");
  } else if (b.stay_id !== null || b.hotel_key !== null) fail("stay_id and hotel_key are only for stays");
  return b;
}

/**
 * What a booking cost in the trip's currency, or null when that isn't known: no price recorded,
 * or paid in another currency with no `trip_price_cents`. Currencies are never mixed or converted.
 */
export function paidCents(spec: Pick<TripSpec, "currency">, b: BookingFields): number | null {
  if (b.price_cents === 0 || b.currency === spec.currency.toUpperCase()) return b.price_cents;
  return b.trip_currency === spec.currency ? b.trip_price_cents : null;
}

/** Paid, but in a currency the trip's total can't count yet. */
export const needsTripPrice = (spec: Pick<TripSpec, "currency">, b: BookingFields): boolean => b.price_cents !== null && paidCents(spec, b) === null;

export async function getBooking(db: SqlDriver, id: number): Promise<Booking> {
  const r = await first<BookingRow>(db, "SELECT * FROM bookings WHERE id = ?", [id]);
  if (!r) throw new NotFound(`No booking ${id}`);
  return fromRow(r);
}

export async function listBookings(db: SqlDriver, tripId: number, opts: { includeCancelled?: boolean } = {}): Promise<Booking[]> {
  const rows = await db.all<BookingRow>(`SELECT * FROM bookings WHERE trip_id = ? ${opts.includeCancelled ? "" : "AND status = 'booked'"} ORDER BY starts, id`, [tripId]);
  return rows.map(fromRow);
}

/** Record a booking, or change one (pass id). Cancel one with status "cancelled"; it stays on record. */
export async function saveBooking(db: SqlDriver, trip: Trip, input: BookingInput & { id?: number }, now: Date, timeZone?: string): Promise<Booking> {
  const ts = now.toISOString();
  if (input.id !== undefined) {
    const cur = await getBooking(db, input.id);
    if (cur.trip_id !== trip.id) throw new InvalidInput(`Booking ${input.id} belongs to another trip`);
    const b = validateBooking(trip, input, cur);
    const { kind, status, starts, ends, ...data } = b;
    await db.run("UPDATE bookings SET kind = ?, status = ?, starts = ?, ends = ?, data = ?, updated_at = ? WHERE id = ?", [kind, status, starts, ends, JSON.stringify(data), ts, cur.id]);
    await rebaseTrip(db, trip, now);
    await settleWatches(db, trip, now, timeZone);
    return getBooking(db, cur.id);
  }
  const b = validateBooking(trip, input);
  const { kind, status, starts, ends, ...data } = b;
  const saved = await db.transaction(async () => {
    await db.run("INSERT INTO bookings (trip_id, kind, status, starts, ends, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [trip.id, kind, status, starts, ends, JSON.stringify(data), ts, ts]);
    return fromRow((await first<BookingRow>(db, "SELECT * FROM bookings WHERE id = last_insert_rowid()"))!);
  });
  // What was paid replaces the watched price in the trip's total: not a price that moved.
  await rebaseTrip(db, trip, now);
  await settleWatches(db, trip, now, timeZone);
  return saved;
}

/** The booked flight for each leg and the booked stay for each spec stay (the earliest, if two). */
export function bookedParts(bookings: Booking[]): { legs: Map<string, Booking>; stays: Map<string, Booking> } {
  const legs = new Map<string, Booking>();
  const stays = new Map<string, Booking>();
  for (const b of bookings) {
    if (b.status !== "booked") continue;
    if (b.kind === "flight" && b.leg_id && !legs.has(b.leg_id)) legs.set(b.leg_id, b);
    if (b.kind === "stay" && b.stay_id && !stays.has(b.stay_id)) stays.set(b.stay_id, b);
  }
  return { legs, stays };
}

// ---------- the plan and fit check ----------

export type CheckLevel = "problem" | "warn" | "todo" | "info";

export interface PlanCheck {
  level: CheckLevel;
  text: string;
  booking_ids?: number[];
}

export interface PlanItem {
  time: string | null;
  kind: BookingKind;
  text: string;
  detail?: string;
  booking_id: number | null;
  /** False for a leg that isn't booked yet but has a fixed date. */
  booked: boolean;
}

export interface PlanDay {
  date: string;
  items: PlanItem[];
  /** Where the night after this day is spent, when the plan knows. */
  night: { label: string; booked: boolean; booking_id?: number } | null;
}

export interface TripPlan {
  bookings: Booking[];
  cancelled: Booking[];
  days: PlanDay[];
  checks: PlanCheck[];
  deadlines: { booking_id: number; title: string; date: string; days_left: number }[];
  /** Everything paid, in the trip's currency. */
  paid_cents: number;
  /** Bookings paid in another currency that aren't in `paid_cents`, because what they came to isn't recorded. */
  uncounted: number;
}

/** Free cancellation this close or closer shows as a warning. */
export const DEADLINE_WARN_DAYS = 21;

const nightsLabel = (n: number) => `${n} night${n === 1 ? "" : "s"}`;
const span = dateSpan;

/** Runs of consecutive dates, for "nights of Mar 12–13". */
function runs(dates: string[]): [string, string][] {
  const out: [string, string][] = [];
  for (const d of [...dates].sort()) {
    const last = out.at(-1);
    if (last && addDays(last[1], 1) === d) last[1] = d;
    else out.push([d, d]);
  }
  return out;
}

/** The trip's bookings by day, each night's lodging, and whether it all fits. Pure. */
export function tripPlan(trip: Trip, all: Booking[], today: string): TripPlan {
  const spec = trip.spec;
  const bookings = all.filter((b) => b.status === "booked").sort((a, b) => a.starts.localeCompare(b.starts) || a.id - b.id);
  const cancelled = all.filter((b) => b.status === "cancelled");
  const { legs: byLeg, stays: byStay } = bookedParts(bookings);
  const checks: PlanCheck[] = [];
  const arrive = (b: Booking) => dateOf(b.ends ?? b.starts);
  const depart = (b: Booking) => dateOf(b.starts);
  const stayAfter = (legId: string) => spec.stays.find((s) => s.after_leg === legId);
  const stayBefore = (legId: string) => spec.stays.find((s) => s.before_leg === legId);

  // Legs and stays not booked yet, with the dates the bookings imply.
  for (const leg of spec.legs) {
    const b = byLeg.get(leg.id);
    const route = `${leg.from.join("/")} → ${leg.to.join("/")}`;
    if (!b) {
      const after = stayAfter(leg.id);
      const before = stayBefore(leg.id);
      const into = after ? byStay.get(after.id) : undefined;
      const outOf = before ? byStay.get(before.id) : undefined;
      const when = into
        ? `land by ${shortDate(dateOf(into.starts))} (check-in at ${into.title})`
        : outOf
          ? `on ${shortDate(dateOf(outOf.ends!))} (check-out from ${outOf.title})`
          : span(leg.dates.from, leg.dates.to);
      checks.push({ level: "todo", text: `${leg.label} flight (${route}): ${when}.` });
      continue;
    }
    const d = depart(b);
    if (d < leg.dates.from || d > leg.dates.to) checks.push({ level: "info", text: `${b.title} leaves ${shortDate(d)}, outside the dates watched for ${leg.label} (${span(leg.dates.from, leg.dates.to)}).`, booking_ids: [b.id] });
  }
  for (const stay of spec.stays) {
    if (byStay.has(stay.id)) continue;
    const inFlight = byLeg.get(stay.after_leg);
    const outFlight = byLeg.get(stay.before_leg);
    const when = inFlight && outFlight ? `, ${span(arrive(inFlight), addDays(depart(outFlight), -1))} (${nightsLabel(daysBetween(arrive(inFlight), depart(outFlight)))})` : inFlight ? `, from ${shortDate(arrive(inFlight))}` : outFlight ? `, until ${shortDate(depart(outFlight))}` : "";
    checks.push({ level: "todo", text: `${stay.label} stay${when ? `: ${when.replace(/^, /, "")}` : ""}.` });
  }

  // Flights against the stays they lead into and out of.
  for (const stay of spec.stays) {
    const s = byStay.get(stay.id);
    if (!s) continue;
    const ci = dateOf(s.starts);
    const co = dateOf(s.ends!);
    const fin = byLeg.get(stay.after_leg);
    if (fin) {
      const a = arrive(fin);
      if (a > ci) checks.push({ level: "problem", text: `${fin.title} lands ${shortDate(a)}, after check-in at ${s.title} on ${shortDate(ci)}: ${nightsLabel(daysBetween(ci, a))} paid but unused.`, booking_ids: [fin.id, s.id] });
      const t = timeOf(fin.ends);
      if (a === ci && t && t >= "21:00") {
        const how = fin.to ? stay.ground_notes?.[fin.to] : undefined;
        checks.push({ level: "warn", text: `${fin.title} lands at ${t} on check-in day${how ? `, then ${how}` : ""}: tell ${s.title} you'll arrive late.`, booking_ids: [fin.id, s.id] });
      }
    }
    const fout = byLeg.get(stay.before_leg);
    if (fout) {
      const d = depart(fout);
      if (d < co) checks.push({ level: "problem", text: `${fout.title} leaves ${shortDate(d)}, before check-out at ${s.title} on ${shortDate(co)}: ${nightsLabel(daysBetween(d, co))} paid but unused.`, booking_ids: [fout.id, s.id] });
    }
  }

  // Back-to-back flights with no stay between.
  for (let i = 0; i + 1 < spec.legs.length; i++) {
    const a = byLeg.get(spec.legs[i]!.id);
    const b = byLeg.get(spec.legs[i + 1]!.id);
    if (!a || !b) continue;
    if (b.starts < (a.ends ?? a.starts)) checks.push({ level: "problem", text: `${b.title} leaves before ${a.title} lands.`, booking_ids: [a.id, b.id] });
    else if (!stayAfter(spec.legs[i]!.id) && a.to && b.from && a.to !== b.from && dateOf(b.starts) === arrive(a)) checks.push({ level: "problem", text: `${a.title} lands at ${a.to} but ${b.title} leaves from ${b.from} the same day.`, booking_ids: [a.id, b.id] });
  }

  // Every night between the first and last known place to be.
  const anchors: string[] = [];
  for (const b of bookings) {
    if (b.kind === "stay") anchors.push(dateOf(b.starts), dateOf(b.ends!));
    if (b.kind === "flight" && b.leg_id) {
      const idx = spec.legs.findIndex((l) => l.id === b.leg_id);
      if (idx > 0) anchors.push(depart(b));
      if (idx < spec.legs.length - 1) anchors.push(arrive(b));
    }
  }
  const nightOf = new Map<string, { label: string; booked: boolean; booking_id?: number }>();
  const uncovered: string[] = [];
  const doubled: string[] = [];
  if (anchors.length >= 2) {
    anchors.sort();
    const firstNight = anchors[0]!;
    const lastDay = anchors.at(-1)!;
    for (let n = firstNight; n < lastDay; n = addDays(n, 1)) {
      const covering = bookings.filter((b) => b.kind === "stay" && dateOf(b.starts) <= n && n < dateOf(b.ends!));
      // Flying back across the date line lives a day twice: a night on each side of it.
      const twice = bookings.some((b) => b.kind === "flight" && arrive(b) <= n && n < depart(b));
      if (covering.length > (twice ? 2 : 1)) doubled.push(n);
      if (covering[0] && covering[1] && twice) {
        nightOf.set(n, { label: `${covering[0].title}, then ${covering[1].title}`, booked: true, booking_id: covering[0].id });
        continue;
      }
      if (covering[0]) {
        nightOf.set(n, { label: covering[0].title, booked: true, booking_id: covering[0].id });
        continue;
      }
      const flying = bookings.find((b) => b.kind === "flight" && depart(b) <= n && n < arrive(b));
      if (flying) {
        nightOf.set(n, { label: `On ${flying.title}`, booked: true, booking_id: flying.id });
        continue;
      }
      // A gap the spec explains (family, a group booking): between a leg's arrival and the next leg.
      let gap: string | null = null;
      for (let i = 0; i + 1 < spec.legs.length; i++) {
        const leg = spec.legs[i]!;
        const why = gapNote(spec, leg.id);
        if (!why || stayAfter(leg.id)) continue;
        const a = byLeg.get(leg.id);
        const b = byLeg.get(spec.legs[i + 1]!.id);
        const from = a ? arrive(a) : leg.dates.from;
        const to = b ? depart(b) : spec.legs[i + 1]!.dates.to;
        if (n >= from && n < to) gap = `${spec.gap_places?.[leg.id] ?? leg.to.join("/")}: ${why}`;
      }
      if (gap) nightOf.set(n, { label: gap, booked: false });
      else uncovered.push(n);
    }
  }
  for (const [a, b] of runs(uncovered)) checks.push({ level: "warn", text: `${a === b ? `The night of ${shortDate(a)}` : `The nights of ${span(a, b)}`}: nowhere to stay booked.` });
  for (const [a, b] of runs(doubled)) checks.push({ level: "problem", text: `Two stays booked for ${a === b ? `the night of ${shortDate(a)}` : `the nights of ${span(a, b)}`}.` });

  // Timed bookings that overlap. Not stays or cars: those are there while other things happen.
  const timed = bookings.filter((b) => b.kind !== "stay" && b.kind !== "car" && timeOf(b.starts) && b.ends && timeOf(b.ends));
  for (let i = 0; i < timed.length; i++)
    for (let j = i + 1; j < timed.length; j++) {
      const a = timed[i]!;
      const b = timed[j]!;
      if (a.starts < b.ends! && b.starts < a.ends!) checks.push({ level: "warn", text: `${a.title} and ${b.title} overlap.`, booking_ids: [a.id, b.id] });
    }

  for (const b of bookings.filter((b) => needsTripPrice(spec, b)))
    checks.push({ level: "todo", text: `${b.title} was paid in ${b.currency} (${formatMoney(b.price_cents!, b.currency)}): record what it came to in ${spec.currency} so it counts in the trip's total.`, booking_ids: [b.id] });

  // Free-cancellation deadlines.
  const deadlines: TripPlan["deadlines"] = [];
  for (const b of bookings) {
    if (!b.refundable_until) continue;
    const left = daysBetween(today, b.refundable_until);
    deadlines.push({ booking_id: b.id, title: b.title, date: b.refundable_until, days_left: left });
    if (left >= 0 && left <= DEADLINE_WARN_DAYS) checks.push({ level: "warn", text: `Free cancellation on ${b.title} ends ${shortDate(b.refundable_until)} (${left === 0 ? "today" : `in ${left} day${left === 1 ? "" : "s"}`}).`, booking_ids: [b.id] });
  }
  deadlines.sort((a, b) => a.date.localeCompare(b.date));

  // The days: every booking's start and end, the fixed-date legs not booked yet, and each night.
  const items = new Map<string, PlanItem[]>();
  const add = (date: string, item: PlanItem) => {
    if (!items.has(date)) items.set(date, []);
    items.get(date)!.push(item);
  };
  for (const b of bookings) {
    const t0 = timeOf(b.starts);
    const t1 = timeOf(b.ends);
    if (b.kind === "flight") {
      const route = b.from && b.to ? `${b.from} → ${b.to}` : b.title;
      add(depart(b), { time: t0, kind: b.kind, text: `Fly ${route}`, detail: [b.title !== route ? b.title : null, b.flight_numbers].filter(Boolean).join(" · ") || undefined, booking_id: b.id, booked: true });
      if (b.ends) {
        const stay = b.leg_id ? stayAfter(b.leg_id) : undefined;
        const how = stay && b.to ? stay.ground_notes?.[b.to] : undefined;
        add(arrive(b), { time: t1, kind: b.kind, text: `Land at ${b.to ?? "destination"}`, detail: [arrive(b) < depart(b) ? "The day before it leaves: it crosses the date line" : null, how ? `Then ${how}` : null].filter(Boolean).join(". ") || undefined, booking_id: b.id, booked: true });
      }
    } else if (b.kind === "stay") {
      add(dateOf(b.starts), { time: t0, kind: b.kind, text: `Check in: ${b.title}`, detail: [b.room, b.meals === "all_inclusive" ? "all-inclusive" : b.meals === "breakfast" ? "breakfast included" : null].filter(Boolean).join(" · ") || undefined, booking_id: b.id, booked: true });
      add(dateOf(b.ends!), { time: t1, kind: b.kind, text: `Check out: ${b.title}`, booking_id: b.id, booked: true });
    } else {
      add(dateOf(b.starts), { time: t0, kind: b.kind, text: b.title, detail: b.notes ?? undefined, booking_id: b.id, booked: true });
      if (b.ends && dateOf(b.ends) !== dateOf(b.starts)) add(dateOf(b.ends), { time: t1, kind: b.kind, text: `Ends: ${b.title}`, booking_id: b.id, booked: true });
    }
  }
  for (const leg of spec.legs)
    if (!byLeg.has(leg.id) && leg.dates.from === leg.dates.to) add(leg.dates.from, { time: null, kind: "flight", text: `Fly ${leg.from.join("/")} → ${leg.to.join("/")}`, detail: leg.label, booking_id: null, booked: false });
  const dates = [...new Set([...items.keys(), ...nightOf.keys()])].sort();
  const days: PlanDay[] = [];
  if (dates.length) {
    for (let d = dates[0]!; d <= dates.at(-1)!; d = addDays(d, 1)) {
      const list = (items.get(d) ?? []).sort((a, b) => (a.time ?? "99").localeCompare(b.time ?? "99"));
      days.push({ date: d, items: list, night: nightOf.get(d) ?? null });
    }
  }

  const order: CheckLevel[] = ["problem", "warn", "todo", "info"];
  checks.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  return { bookings, cancelled, days, checks, deadlines, paid_cents: bookings.reduce((s, b) => s + (paidCents(spec, b) ?? 0), 0), uncounted: bookings.filter((b) => needsTripPrice(spec, b)).length };
}
