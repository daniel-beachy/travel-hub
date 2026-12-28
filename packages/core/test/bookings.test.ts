import { listAlerts, migrate, type Notifier } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { memDb } from "../../watch/test/memdb.ts";
import { ALL_MIGRATIONS, type Booking, bookedFare, checkAndNotify, type Deps, getTrip, loadRankInputs, type McpContext, rankTrip, saveTrip, TOOLS, type Trip, tripPlan } from "../src/index.ts";
import { fakeTools } from "./fakeTools.ts";

// Synthetic: home → beach stay → wedding → home, as in trip.test.ts.
const spec = {
  travelers: 2,
  legs: [
    { id: "out", label: "Out", from: ["HMA", "HMB"], to: ["BCH"], dates: { from: "2030-03-02", to: "2030-03-03" } },
    { id: "mid", label: "To the wedding", from: ["BCH", "BCX"], to: ["WED"], dates: { from: "2030-03-10", to: "2030-03-10" } },
    { id: "home", label: "Home", from: ["WED"], to: ["HMA", "HMB"], dates: { from: "2030-03-13", to: "2030-03-13" } },
  ],
  stays: [
    {
      id: "beach",
      label: "Beach",
      query: "Beach Town",
      after_leg: "out",
      before_leg: "mid",
      min_nights: 6,
      max_nights: 9,
      min_rating: 4,
      shortlist: ["key-Nice Resort", "key-Fancy Resort"],
      ground: { BCH: 5000, BCX: 1000 },
      hotels: { "key-Nice Resort": { meals: "all_inclusive" }, "key-Fancy Resort": { meals: "all_inclusive" }, "key-Cheap Inn": { meals: "none" } },
    },
  ],
  gap_notes: { mid: "with family" },
};

async function setup() {
  const db = memDb();
  await migrate(db, ALL_MIGRATIONS);
  let t = Date.parse("2029-12-01T12:00:00Z");
  const state = {
    fares: { "HMA-BCH-2030-03-02": 600, "HMA-BCH-2030-03-03": 640, "HMB-BCH-2030-03-02": 500, "HMB-BCH-2030-03-03": 700, "BCH-WED-2030-03-10": 200, "BCX-WED-2030-03-10": 260, "WED-HMA-2030-03-13": 400, "WED-HMB-2030-03-13": 380 } as Record<string, number>,
    nightly: { "Cheap Inn": 50, "Nice Resort": 150, "Fancy Resort": 300 } as Record<string, number>,
  };
  const pushes: { title: string; message: string }[] = [];
  const notifier: Notifier = { send: async (p) => void pushes.push(p) };
  const deps: Deps = { db, now: () => new Date(t), tools: fakeTools(state), notifier, sleep: async () => {} };
  const ctx: McpContext = { deps };
  const tool = (name: string, args: Record<string, unknown>) => TOOLS.find((x) => x.name === name)!.run(ctx, args) as Promise<Record<string, unknown>>;
  const { trip } = await saveTrip(db, { name: "Test trip", spec }, deps.now());
  return { deps, state, pushes, tool, trip, advance: (h: number) => (t += h * 3600_000) };
}

const booking = (b: Partial<Booking>): Booking => ({
  id: 1,
  trip_id: 1,
  kind: "other",
  status: "booked",
  title: "x",
  starts: "2030-03-03",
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
  created_at: "",
  updated_at: "",
  ...b,
});

describe("the plan and fit check", () => {
  it("lists what isn't booked yet, with the dates the bookings imply", async () => {
    const { trip } = await setup();
    const empty = tripPlan(trip, [], "2029-12-01");
    expect(empty.checks.map((c) => c.level)).toEqual(["todo", "todo", "todo", "todo"]);
    const stay = booking({ id: 1, kind: "stay", title: "Nice Resort", starts: "2030-03-03T15:00", ends: "2030-03-10T12:00", stay_id: "beach", hotel_key: "key-Nice Resort", meals: "all_inclusive", price_cents: 120000, refundable_until: "2030-02-20" });
    const p = tripPlan(trip, [stay], "2029-12-01");
    expect(p.checks.find((c) => c.text.includes("Out flight"))!.text).toBe("Out flight (HMA/HMB → BCH): land by Sun Mar 3 (check-in at Nice Resort).");
    expect(p.checks.find((c) => c.text.includes("wedding flight"))!.text).toContain("on Sun Mar 10 (check-out from Nice Resort)");
    expect(p.checks.some((c) => c.text.startsWith("Beach stay"))).toBe(false);
    expect(p.days[0]).toMatchObject({ date: "2030-03-03", items: [{ time: "15:00", text: "Check in: Nice Resort", detail: "all-inclusive" }], night: { label: "Nice Resort", booked: true } });
    // The single-day legs show as planned, not booked.
    expect(p.days.find((d) => d.date === "2030-03-13")!.items[0]).toMatchObject({ booked: false, text: "Fly WED → HMA/HMB" });
    expect(p.deadlines).toEqual([{ booking_id: 1, title: "Nice Resort", date: "2030-02-20", days_left: 81 }]);
    // Within three weeks the deadline is a warning.
    expect(tripPlan(trip, [stay], "2030-02-10").checks[0]).toMatchObject({ level: "warn", text: "Free cancellation on Nice Resort ends Wed Feb 20 (in 10 days)." });
  });

  it("flags lost nights, nights with nowhere to stay and bad connections", async () => {
    const { trip } = await setup();
    const stay = booking({ id: 1, kind: "stay", title: "Nice Resort", starts: "2030-03-04", ends: "2030-03-10", stay_id: "beach" });
    const out = booking({ id: 2, kind: "flight", title: "XA 1 HMB → BCH", starts: "2030-03-02T09:00", ends: "2030-03-02T15:00", leg_id: "out", from: "HMB", to: "BCH" });
    const mid = booking({ id: 3, kind: "flight", title: "LC 2 BCH → WED", starts: "2030-03-09T10:00", ends: "2030-03-09T12:00", leg_id: "mid", from: "BCH", to: "WED" });
    const home = booking({ id: 4, kind: "flight", title: "XA 3 WED → HMA", starts: "2030-03-13T08:00", ends: "2030-03-13T14:00", leg_id: "home", from: "WED", to: "HMA" });
    const dive = booking({ id: 5, kind: "activity", title: "Dive", starts: "2030-03-09T09:00", ends: "2030-03-09T11:00" });
    const p = tripPlan(trip, [stay, out, mid, home, dive], "2029-12-01");
    const texts = p.checks.map((c) => `${c.level}: ${c.text}`);
    expect(texts).toContain("problem: LC 2 BCH → WED leaves Sat Mar 9, before check-out at Nice Resort on Sun Mar 10: 1 night paid but unused.");
    expect(texts).toContain("warn: The nights of Mar 2–3: nowhere to stay booked.");
    expect(texts).toContain("warn: Dive and LC 2 BCH → WED overlap.");
    // The family nights after the wedding flight are explained by the spec, not flagged.
    expect(texts.some((t) => t.includes("Mar 11"))).toBe(false);
    expect(p.days.find((d) => d.date === "2030-03-11")!.night).toMatchObject({ booked: false, label: "WED: with family" });
    expect(p.checks.filter((c) => c.level === "todo")).toEqual([]);

    const lateAndDouble = tripPlan(
      trip,
      [
        booking({ id: 1, kind: "stay", title: "Nice Resort", starts: "2030-03-02", ends: "2030-03-10", stay_id: "beach" }),
        booking({ id: 6, kind: "stay", title: "Other", starts: "2030-03-05", ends: "2030-03-06" }),
        booking({ id: 2, kind: "flight", title: "XA 1", starts: "2030-03-02T18:00", ends: "2030-03-03T01:00", leg_id: "out", from: "HMB", to: "BCH" }),
      ],
      "2029-12-01",
    );
    const t2 = lateAndDouble.checks.map((c) => c.text);
    expect(t2).toContain("XA 1 lands Sun Mar 3, after check-in at Nice Resort on Sat Mar 2: 1 night paid but unused.");
    expect(t2).toContain("Two stays booked for the night of Tue Mar 5.");
  });
});

describe("what counts as a clash or a stop", () => {
  it("doesn't call a rental car a clash with everything done during it", async () => {
    const { trip } = await setup();
    const car = booking({ id: 1, kind: "car", title: "Small car", starts: "2030-03-03T09:00", ends: "2030-03-09T09:00" });
    const boat = booking({ id: 2, kind: "activity", title: "Boat", starts: "2030-03-05T10:00", ends: "2030-03-05T13:00" });
    const lunch = booking({ id: 3, kind: "activity", title: "Lunch", starts: "2030-03-05T12:00", ends: "2030-03-05T14:00" });
    expect(tripPlan(trip, [car, boat, lunch], "2029-12-01").checks.filter((c) => c.text.includes("overlap")).map((c) => c.text)).toEqual(["Boat and Lunch overlap."]);
  });

  it("counts flights, not words, in the flight numbers", () => {
    const stops = (flight_numbers: string | null) => bookedFare(booking({ kind: "flight", from: "HMA", to: "BCH", flight_numbers }), { currency: "USD" }).option.stops;
    expect(["XA 1234, XA 567", "Q8 418, K9 902", "Q8418 K9902", "1234, 567", "XA1234/XA567", "XA 1234 + 3K 567", "XA 1234", "XA1234", "3K9", null].map(stops)).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
  });
});

describe("bookings in the hub", () => {
  it("records bookings, fixes booked parts in the ranking and checks the fit", async () => {
    const { deps, tool } = await setup();
    await checkAndNotify(deps);
    const saved = (await tool("save_booking", {
      trip: "test-trip",
      kind: "stay",
      title: "Nice Resort",
      starts: "2030-03-03T15:00",
      ends: "2030-03-10T12:00",
      stay_id: "beach",
      hotel_key: "key-Nice Resort",
      meals: "all_inclusive",
      price_cents: 120000,
      refundable_until: "2030-02-20",
      confirmation: "SYN-123",
    })) as { booking: Booking; checks: { level: string }[] };
    expect(saved.booking).toMatchObject({ id: 1, kind: "stay", confirmation: "SYN-123" });
    expect(saved.checks.filter((c) => c.level === "todo")).toHaveLength(3);
    await expect(tool("save_booking", { trip: "test-trip", kind: "stay", title: "x", starts: "2030-03-03", stay_id: "beach" })).rejects.toThrow(/needs ends/);
    await expect(tool("save_booking", { trip: "test-trip", kind: "flight", title: "x", starts: "2030-03-03", leg_id: "nope", from: "HMA", to: "BCH" })).rejects.toThrow(/No leg nope/);

    const o = (await tool("trip_overview", { trip: "test-trip", sort: "total" })) as {
      cheapest: { legs: { date: string; booked_id: number | null }[]; stays: { check_in: string; hotel: { name: string; total_cents: number }; taxes_source: string; booked_id: number | null }[] }[];
      tiers: { tier: string }[];
      stays: { booked: { hotel: string } | null; shortlisted: { name: string; booked?: boolean }[] }[];
      plan: { bookings: unknown[]; checks: unknown[] };
    };
    const best = o.cheapest[0]!;
    // The stay is fixed at what was paid, and the open flights meet its dates.
    expect(best.stays[0]).toMatchObject({ check_in: "2030-03-03", hotel: { name: "Nice Resort", total_cents: 120000 }, taxes_source: "booked", booked_id: 1 });
    expect(o.tiers.map((t) => t.tier)).toEqual(["booked"]);
    expect(o.stays[0]!.booked).toMatchObject({ hotel: "Nice Resort" });
    expect(o.stays[0]!.shortlisted[0]).toMatchObject({ name: "Nice Resort", booked: true });
    expect(o.plan.bookings).toHaveLength(1);

    // A booked flight is fixed too.
    await tool("save_booking", { trip: "test-trip", kind: "flight", title: "XA 9 HMA → BCH", starts: "2030-03-02T22:00", ends: "2030-03-03T02:00", leg_id: "out", from: "HMA", to: "BCH", airline: "XA", flight_numbers: "XA 9", price_cents: 70000 });
    const o2 = (await tool("trip_overview", { trip: "test-trip", sort: "total" })) as { cheapest: { legs: { route: string; fare_cents: number; booked_id: number | null }[] }[] };
    expect(o2.cheapest[0]!.legs[0]).toMatchObject({ route: "HMA→BCH", fare_cents: 70000, booked_id: 2 });

    // Cancelling the stay puts it back in play.
    await tool("save_booking", { trip: "test-trip", id: 1, status: "cancelled" });
    const plan = (await tool("trip_plan", { trip: "test-trip" })) as { bookings: unknown[]; cancelled: unknown[]; checks: { text: string }[] };
    expect(plan.bookings).toHaveLength(1);
    expect(plan.cancelled).toHaveLength(1);
    expect(plan.checks.some((c) => c.text.startsWith("Beach stay: from Sun Mar 3"))).toBe(true);
  });

  it("pushes only hotels that beat a booked stay like for like, while it can be cancelled", async () => {
    const { deps, state, pushes, tool, advance } = await setup();
    await tool("save_booking", { trip: "test-trip", kind: "stay", title: "Nice Resort", starts: "2030-03-03", ends: "2030-03-10", stay_id: "beach", hotel_key: "key-Nice Resort", meals: "all_inclusive", price_cents: 120000, refundable_until: "2030-02-20" });
    const run = await checkAndNotify(deps);
    // Nice Resort itself is $1,050 for the 7 booked nights, $150 under what was paid; Fancy costs more; Cheap Inn isn't all-inclusive.
    expect(run.booking_alerts).toHaveLength(1);
    expect(run.booking_alerts[0]!).toMatchObject({ kind: "beats_booking", title: "Beats your booking: Nice Resort, Mar 3–10" });
    expect(run.booking_alerts[0]!.message).toBe("About $1,050 with taxes vs $1,200 paid for Nice Resort: saves about $150. Same hotel: rebook at this price, then cancel the first booking. Free cancellation on your booking ends Wed Feb 20 (81 days left).");
    expect(pushes.map((p) => p.title)).toContain("Beats your booking: Nice Resort, Mar 3–10");

    // Same prices: no repeat. A further fall: again. The stay watch's own lows stay off the phone.
    advance(13);
    expect((await checkAndNotify(deps)).booking_alerts).toHaveLength(0);
    state.nightly["Nice Resort"] = 120;
    advance(13);
    const again = await checkAndNotify(deps);
    expect(again.booking_alerts).toHaveLength(1);
    const lows = (await listAlerts(deps.db, { namespace: "travel" })).filter((a) => a.kind === "new_low" && a.owner_ref?.endsWith("stay:beach"));
    for (const a of lows) expect(a.push_skipped).toMatch(/stay is booked/);

    // A "no" from either owner rules a hotel out, even the booked one.
    await tool("save_hotel_feedback", { key: "key-Nice Resort", who: "Alex", verdict: "no", note: "saw the reviews" });
    state.nightly["Nice Resort"] = 90;
    advance(13);
    expect((await checkAndNotify(deps)).booking_alerts).toHaveLength(0);
  });
});

describe("a booking paid in another currency", () => {
  const stay = { trip: "test-trip", kind: "stay", title: "Nice Resort", starts: "2030-03-03", ends: "2030-03-10", stay_id: "beach", hotel_key: "key-Nice Resort", meals: "all_inclusive", price_cents: 2_000_000, currency: "sek", refundable_until: "2030-02-20" };
  const best = async (deps: Deps, trip: Trip) => rankTrip(trip.spec, await loadRankInputs(deps.db, trip), { limit: 1, sort: "total" });

  it("is never added up or compared as the trip's own currency", async () => {
    const { deps, tool, trip, pushes, advance } = await setup();
    await checkAndNotify(deps);
    const saved = (await tool("save_booking", stay)) as { booking: Booking; checks: { level: string; text: string }[] };
    expect(saved.booking).toMatchObject({ currency: "SEK", price_cents: 2_000_000, trip_price_cents: null });
    expect(saved.checks).toContainEqual({ level: "todo", text: "Nice Resort was paid in SEK (SEK 20,000): record what it came to in USD so it counts in the trip's total.", booking_ids: [1] });
    const plan = (await tool("trip_plan", { trip: "test-trip" })) as { paid_cents: number; uncounted: number };
    expect(plan).toMatchObject({ paid_cents: 0, uncounted: 1 });
    const r = await best(deps, trip);
    expect(r.options[0]!.breakdown.stays).toBe(0);
    expect(r.notes.join(" ")).toContain("paid SEK 20,000; what that came to in USD isn't recorded, so it's counted as 0");
    advance(13);
    const run = await checkAndNotify(deps);
    expect(run.outcomes).toHaveLength(4);
    expect(run.booking_alerts).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it("counts at what it came to in the trip's currency", async () => {
    const { deps, tool, trip, advance } = await setup();
    await checkAndNotify(deps);
    await tool("save_booking", { ...stay, trip_price_cents: 190_000 });
    const r = await best(deps, trip);
    expect(r.options[0]!.breakdown.stays).toBe(190_000);
    expect(r.options[0]!.stays[0]!.hotel.currency).toBe("USD");
    expect(await tool("trip_plan", { trip: "test-trip" })).toMatchObject({ paid_cents: 190_000, uncounted: 0 });
    // Nice Resort is $1,050 now against $1,900 paid.
    advance(13);
    const run = await checkAndNotify(deps);
    expect(run.booking_alerts[0]!.message).toMatch(/^About \$1,050 with taxes vs \$1,900 paid for Nice Resort: saves about \$850\./);
    // A corrected price makes the old conversion wrong, so it goes.
    const changed = (await tool("save_booking", { trip: "test-trip", id: 1, price_cents: 2_100_000 })) as { booking: Booking };
    expect(changed.booking).toMatchObject({ trip_price_cents: null, trip_currency: null });
    await expect(tool("save_booking", { trip: "test-trip", id: 1, trip_price_cents: 1.5 })).rejects.toThrow(/whole cents in USD/);
  });

  it("changes nothing for a leg that's free on another leg's ticket", async () => {
    const { tool } = await setup();
    const saved = (await tool("save_booking", { trip: "test-trip", kind: "flight", title: "XA 1", starts: "2030-03-13", leg_id: "home", from: "WED", to: "HMA", price_cents: 0, currency: "EUR" })) as { checks: { text: string }[] };
    expect(saved.checks.some((c) => c.text.includes("was paid in"))).toBe(false);
  });
});

describe("the owners' feedback and refundable prices", () => {
  it("rules out hotels the owners said no to and keeps one verdict per person", async () => {
    const { deps, tool, trip } = await setup();
    await checkAndNotify(deps);
    const cheapestStay = async (t: Trip) => rankTrip(t.spec, await loadRankInputs(deps.db, t), { limit: 1, sort: "total" }).options[0]!.stays[0]!.hotel.name;
    expect(await cheapestStay(trip)).toBe("Nice Resort");
    await tool("save_hotel_feedback", { key: "key-Nice Resort", who: "Dan", verdict: "love", note: "the pool" });
    const r = (await tool("save_hotel_feedback", { key: "key-Nice Resort", who: "Alex", verdict: "no" })) as { feedback: { who: string; verdict: string }[] };
    expect(r.feedback.map((f) => `${f.who}:${f.verdict}`)).toEqual(["Dan:love", "Alex:no"]);
    expect(await cheapestStay(trip)).toBe("Fancy Resort");
    const changed = (await tool("save_hotel_feedback", { key: "key-Nice Resort", who: "alex", verdict: "maybe" })) as { feedback: { who: string; verdict: string }[] };
    expect(changed.feedback.map((f) => `${f.who}:${f.verdict}`)).toEqual(["Dan:love", "alex:maybe"]);
    expect(await cheapestStay(trip)).toBe("Nice Resort");
    await expect(tool("save_hotel_feedback", { key: "key-Nice Resort", who: "Dan", verdict: "meh" })).rejects.toThrow(/verdict must be/);
  });

  it("prices hotels at their refundable premium where the owners book refundable", async () => {
    const { deps, tool, trip } = await setup();
    await checkAndNotify(deps);
    await tool("set_hotel_info", { key: "key-Nice Resort", trip: "test-trip", stay: "beach", refundable_pct: 20, refundable_note: "synthetic quote" });
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...(await getTrip(deps.db, trip.id)).spec, stays: (await getTrip(deps.db, trip.id)).spec.stays.map((s) => ({ ...s, refundable: true })) } }, deps.now());
    const t = await getTrip(deps.db, trip.id);
    const result = rankTrip(t.spec, await loadRankInputs(deps.db, t), { limit: 1, sort: "total", hotel: "key-Nice Resort" });
    const s = result.options[0]!.stays[0]!;
    expect(s).toMatchObject({ refundable: "known", refundable_cents: Math.round(s.hotel.total_cents! * 0.2) });
    expect(result.options[0]!.breakdown.stays).toBe(s.hotel.total_cents! + s.refundable_cents);
    expect(result.notes.some((n) => n.includes("not known for 1 shortlisted hotel"))).toBe(true);
  });
});
