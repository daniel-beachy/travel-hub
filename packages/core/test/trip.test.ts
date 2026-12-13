import { listAlerts, migrate, type Notifier } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { memDb } from "../../watch/test/memdb.ts";
import { ALL_MIGRATIONS, checkAndNotify, cleanName, type Deps, getTrip, layoverOk, layovers, legLayoverLimit, loadRankInputs, pickWithin, rankTrip, saveTrip, stayPairs, validateSpec } from "../src/index.ts";
import { fakeTools } from "./fakeTools.ts";

// A synthetic three-leg trip: home → beach (window), a beach stay, beach → wedding, wedding → home.
const spec = {
  travelers: 2,
  legs: [
    { id: "out", label: "Out", from: ["HMA", "HMB"], to: ["BCH"], dates: { from: "2030-03-02", to: "2030-03-03" } },
    { id: "mid", label: "To the wedding", from: ["BCH", "BCX"], to: ["WED"], dates: { from: "2030-03-10", to: "2030-03-10" } },
    { id: "home", label: "Home", from: ["WED"], to: ["HMA", "HMB"], dates: { from: "2030-03-13", to: "2030-03-13" } },
  ],
  stays: [{ id: "beach", label: "Beach", query: "Beach Town", after_leg: "out", before_leg: "mid", min_nights: 6, max_nights: 9, min_rating: 4, ground: { BCH: 5000, BCX: 1000 } }],
  bag_fees: { LC: 2500 },
  home_ground: { HMB: { cents: 8000, note: "Longer drive" } },
};

async function setup() {
  const db = memDb();
  await migrate(db, ALL_MIGRATIONS);
  let t = Date.parse("2029-12-01T12:00:00Z");
  const state = {
    fares: {
      "HMA-BCH-2030-03-02": 600,
      "HMA-BCH-2030-03-03": 640,
      "HMB-BCH-2030-03-02": 500,
      "HMB-BCH-2030-03-03": 700,
      "BCH-WED-2030-03-10": 200,
      "BCX-WED-2030-03-10": 260,
      "WED-HMA-2030-03-13": 400,
      "WED-HMB-2030-03-13": 380,
    } as Record<string, number>,
    nightly: { "Cheap Inn": 50, "Nice Resort": 150, "Fancy Resort": 300 } as Record<string, number>,
  };
  const tools = fakeTools(state);
  const pushes: { title: string; message: string }[] = [];
  const notifier: Notifier = { send: async (p) => void pushes.push(p) };
  const deps: Deps = { db, now: () => new Date(t), tools, notifier, sleep: async () => {} };
  return { deps, state, tools, pushes, advance: (h: number) => (t += h * 3600_000) };
}

describe("trip spec", () => {
  it("rejects a stay that isn't between consecutive legs", () => {
    expect(() => validateSpec({ ...spec, stays: [{ ...spec.stays[0], before_leg: "home" }] })).toThrow(/consecutive legs/);
  });

  it("works out the stay's check-in/check-out pairs, red-eyes included", () => {
    const s = validateSpec(spec);
    expect(stayPairs(s, s.stays[0]!)).toEqual([
      { check_in: "2030-03-02", check_out: "2030-03-10" },
      { check_in: "2030-03-03", check_out: "2030-03-10" },
      { check_in: "2030-03-04", check_out: "2030-03-10" },
    ]);
  });
});

describe("whole-trip ranking", () => {
  it("prices every combination door to door", async () => {
    const { deps } = await setup();
    const { trip, watches } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    expect(watches.map((w) => w.kind)).toEqual(["flight", "flight", "flight", "stay"]);
    const run = await checkAndNotify(deps);
    expect(run.outcomes.every((o) => o.status === "ok")).toBe(true);

    const result = rankTrip(trip.spec, await loadRankInputs(deps.db, trip), { sort: "total" });
    const best = result.options[0]!;
    // HMB→BCH Mar 2 is overnight: arrives Mar 3, so 7 nights. Cheap Inn is filtered out (rating 3.2).
    expect(best.legs.map((l) => `${l.from}-${l.to}-${l.date}`)).toEqual(["HMB-BCH-2030-03-02", "BCH-WED-2030-03-10", "WED-HMA-2030-03-13"]);
    // WED→HMB is $20 cheaper but its $80 drive home makes HMA the better landing.
    expect(best.stays[0]).toMatchObject({ check_in: "2030-03-03", nights: 7 });
    expect(best.stays[0]!.hotel.name).toBe("Nice Resort");
    expect(result.notes).toContain("Nights between the “To the wedding” and “Home” flights aren't priced.");
    const noted = rankTrip({ ...trip.spec, gap_notes: { mid: "staying with family" } }, await loadRankInputs(deps.db, trip));
    expect(noted.notes).toContain("No lodging between the “To the wedding” and “Home” flights: staying with family.");
    expect(best.breakdown).toEqual({
      fares: (500 + 200 + 400) * 100,
      bags: 2 * 2500, // one LC flight, two travelers
      ground: 5000 + 5000,
      stays: 7 * 150 * 100,
      taxes: 0,
      food: 0,
      home: 0,
    });
    expect(best.total_cents).toBe(110000 + 5000 + 10000 + 105000);
    // The grid has a total per first-leg date × origin.
    expect(result.grid).toHaveLength(4);
    expect(result.grid.every((g) => g.total_cents !== null)).toBe(true);
    // Nights away and where they're spent.
    expect(best.nights).toBe(11);
    expect(best.places).toEqual([
      { after_leg: "out", label: "Beach", nights: 7, paid: true },
      { after_leg: "mid", label: "WED", nights: 3, paid: false, note: undefined },
    ]);
    expect(best.stays[0]!.transfers).toEqual([
      { way: "in", airport: "BCH", cents: 5000, note: undefined },
      { way: "out", airport: "BCH", cents: 5000, note: undefined },
    ]);
  });

  it("sorts by cost per night away, filters by leave and home days, and shows each length", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    await checkAndNotify(deps);
    const inputs = await loadRankInputs(deps.db, trip);
    const all = rankTrip(trip.spec, inputs, { limit: 50, sort: "total" });
    const perNight = rankTrip(trip.spec, inputs, { limit: 50 });
    expect(perNight.options[0]!.per_night_cents).toBe(Math.min(...all.options.map((o) => o.per_night_cents)));
    expect(perNight.options.map((o) => o.per_night_cents)).toEqual([...perNight.options.map((o) => o.per_night_cents)].sort((a, b) => a - b));
    // One row per length, cheapest total each.
    expect(perNight.by_length.map((l) => l.nights)).toEqual([...new Set(all.options.map((o) => o.nights))].sort((a, b) => a - b));
    for (const l of perNight.by_length) expect(l.total_cents).toBe(Math.min(...all.options.filter((o) => o.nights === l.nights).map((o) => o.total_cents)));

    const late = rankTrip(trip.spec, inputs, { limit: 50, leave_from: "2030-03-03" });
    expect(late.options.length).toBeGreaterThan(0);
    expect(late.options.every((o) => o.legs[0]!.date >= "2030-03-03")).toBe(true);
    expect(rankTrip(trip.spec, inputs, { home_by: "2030-03-12" }).options).toHaveLength(0);

    const named = rankTrip({ ...trip.spec, gap_places: { mid: "Wedding town" }, gap_notes: { mid: "with family" } }, inputs);
    expect(named.options[0]!.places[1]).toMatchObject({ label: "Wedding town", paid: false, note: "with family" });
  });

  it("adds taxes and food, and picks the hotel that's cheapest once meals count", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    await checkAndNotify(deps);
    const inputs = await loadRankInputs(deps.db, trip);
    const base = validateSpec(spec);
    const keyOf = (name: string) => [...inputs.stays.get("beach")!.values()].flat().find((h) => h.name === name)!.key;
    const withFood = (meals: Record<string, "all_inclusive" | "breakfast" | "none">, food: number) =>
      validateSpec({ ...spec, stays: [{ ...spec.stays[0], tax_pct: 10, food_per_day_cents: food, hotels: Object.fromEntries(Object.entries(meals).map(([n, m]) => [keyOf(n), { meals: m }])) }] });

    // Nice Resort ($150) room only + $100/day food vs Fancy Resort ($300) all-inclusive: Nice wins (150+15+100 < 300+30).
    let r = rankTrip(withFood({ "Nice Resort": "none", "Fancy Resort": "all_inclusive" }, 10000), inputs, { sort: "total" }).options[0]!;
    expect(r.stays[0]!.hotel.name).toBe("Nice Resort");
    let n = r.stays[0]!.nights;
    expect(r.stays[0]!).toMatchObject({ meals: "none", taxes_cents: n * 1500, food_cents: n * 10000 });
    expect(r.breakdown).toMatchObject({ taxes: n * 1500, food: n * 10000 });

    // At $200/day food the all-inclusive is cheaper (150+15+200 > 300+30).
    r = rankTrip(withFood({ "Nice Resort": "none", "Fancy Resort": "all_inclusive" }, 20000), inputs, { sort: "total" }).options[0]!;
    n = r.stays[0]!.nights;
    expect(r.stays[0]!).toMatchObject({ meals: "all_inclusive", food_cents: 0, taxes_cents: n * 3000 });
    expect(r.stays[0]!.hotel.name).toBe("Fancy Resort");

    // Breakfast counts 75% of the food budget; no settings, no taxes or food.
    r = rankTrip(withFood({ "Nice Resort": "breakfast" }, 10000), inputs, { sort: "total" }).options[0]!;
    expect(r.stays[0]!).toMatchObject({ meals: "breakfast", food_cents: r.stays[0]!.nights * 7500 });
    expect(rankTrip(base, inputs).notes.some((n) => n.includes("other hotels have no estimate"))).toBe(true);
  });

  it("alerts when the cheapest whole trip drops, once, after a baseline", async () => {
    const { deps, state, pushes, advance } = await setup();
    await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    let run = await checkAndNotify(deps);
    expect(run.trip_alerts).toHaveLength(0);
    expect(pushes).toHaveLength(0);
    // Two more checks at the same prices: a series' first three prices are its baseline.
    for (let k = 0; k < 2; k++) {
      advance(13);
      await checkAndNotify(deps);
    }
    expect(pushes).toHaveLength(0);

    advance(7);
    state.fares["HMA-BCH-2030-03-02"] = 200; // $300 cheaper, though it lands a day earlier (one more night)
    run = await checkAndNotify(deps);
    expect(run.alerts.map((a) => a.kind)).toContain("new_low");
    expect(run.trip_alerts).toHaveLength(1);
    expect(run.trip_alerts[0]!.message).toMatch(/new combination/);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.title).toMatch(/^Test trip: whole trip \$/);

    advance(7);
    run = await checkAndNotify(deps); // nothing changed
    expect(run.trip_alerts).toHaveLength(0);
    expect(pushes).toHaveLength(1);
    const trip = await getTrip(deps.db, "test-trip");
    expect(trip.best_key).toContain("out:HMA-BCH-2030-03-02");
    expect((await listAlerts(deps.db)).length).toBeGreaterThan(0);
  });

  it("keeps going when one route fails", async () => {
    const { deps, tools } = await setup();
    (tools as unknown as { calls: string[][] }).calls.length = 0;
    const failing = fakeTools({ fares: { "HMA-BCH-2030-03-02": 600 }, nightly: {}, failRoutes: new Set(["HMB-BCH-2030-03-02"]) });
    deps.tools = failing;
    await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const run = await checkAndNotify(deps);
    expect(run.outcomes[0]).toMatchObject({ status: "ok" });
  });
});

describe("stay names", () => {
  it("drops a scraped price at the start of a listing title", () => {
    expect(cleanName("110Night Sep/Oct Beautiful Oceanfront Villa")).toBe("Sep/Oct Beautiful Oceanfront Villa");
    expect(cleanName("$95/night Beach Condo")).toBe("Beach Condo");
    expect(cleanName("Nice Resort")).toBe("Nice Resort");
    expect(cleanName("1 Night Wonder")).toBe("1 Night Wonder");
  });
});

describe("layover limit", () => {
  const seg = (from: string, to: string, depart: string, arrive: string) => ({ from, to, depart, arrive, airline: "XA", airline_name: "Airline", flight: "XA1" });
  const option = (price: number, segments: ReturnType<typeof seg>[]) => ({
    price_cents: price,
    currency: "USD",
    stops: segments.length - 1,
    duration_minutes: 600,
    airlines: ["XA"],
    segments,
    depart: segments[0]!.depart,
    arrive: segments.at(-1)!.arrive,
    booking_url: null,
  });
  // A cheap fare with a 15h 48m overnight connection, and a dearer one with a 2h connection.
  const long = option(50000, [seg("HMA", "MID", "2030-03-02T08:00:00", "2030-03-02T10:12:00"), seg("MID", "BCH", "2030-03-03T02:00:00", "2030-03-03T06:00:00")]);
  const short = option(62000, [seg("HMA", "MID", "2030-03-02T08:00:00", "2030-03-02T10:00:00"), seg("MID", "BCH", "2030-03-02T12:00:00", "2030-03-02T16:00:00")]);

  it("measures each connection and keeps fares within the limit", () => {
    expect(layovers(long)).toEqual([15 * 60 + 48]);
    expect(layoverOk(long, 8)).toBe(false);
    expect(layoverOk(long, null)).toBe(true);
    expect(pickWithin([long, short], 8).best).toBe(short);
    expect(pickWithin([long, short], 16).best).toBe(long);
  });

  it("defaults to 8 hours, with trip and leg overrides", () => {
    const s = validateSpec({ ...spec, max_layover_hours: 12, legs: spec.legs.map((l, i) => (i === 0 ? { ...l, max_layover_hours: null } : l)) });
    expect(legLayoverLimit(validateSpec(spec), validateSpec(spec).legs[0]!)).toBe(8);
    expect(legLayoverLimit(s, s.legs[0]!)).toBe(null);
    expect(legLayoverLimit(s, s.legs[1]!)).toBe(12);
    expect(() => validateSpec({ ...spec, max_layover_hours: 0 })).toThrow(/1 to 48/);
  });
});
