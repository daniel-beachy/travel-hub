import { listAlerts, migrate, type Notifier } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { memDb } from "../../watch/test/memdb.ts";
import { ALL_MIGRATIONS, checkAndNotify, cleanName, type Deps, getTrip, loadRankInputs, rankTrip, saveTrip, stayPairs, validateSpec } from "../src/index.ts";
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

    const result = rankTrip(trip.spec, await loadRankInputs(deps.db, trip));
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
      home: 0,
    });
    expect(best.total_cents).toBe(110000 + 5000 + 10000 + 105000);
    // The grid has a total per first-leg date × origin.
    expect(result.grid).toHaveLength(4);
    expect(result.grid.every((g) => g.total_cents !== null)).toBe(true);
  });

  it("alerts when the cheapest whole trip drops, once, after a baseline", async () => {
    const { deps, state, pushes, advance } = await setup();
    await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    let run = await checkAndNotify(deps);
    expect(run.trip_alerts).toHaveLength(0);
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
