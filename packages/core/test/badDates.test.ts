import { listAlerts, listWatches, watchHealth } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { checkAndNotify, getTrip, isDate, listBookings, loadRankInputs, rankTrip, saveBooking, saveTrip, tripOverview, tripPlan } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

/** The sample trip, last checked the day before it starts, then moved to a given day. */
async function on(day: string) {
  const s = await setup();
  const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec }, s.deps.now(), "UTC");
  const goto = (iso: string) => s.advance((Date.parse(iso) - s.deps.now().getTime()) / 3600_000);
  goto("2030-03-01T12:00:00Z");
  await checkAndNotify(s.deps);
  goto(`${day}T12:00:00Z`);
  s.tools.calls.length = 0;
  const searched = () => s.tools.calls.filter((c) => c[0] === "fli").map((c) => `${c[2]}-${c[3]}-${c[4]}`);
  const watch = async (part: string) => (await listWatches(s.deps.db)).find((w) => w.owner_ref === `trip:${trip.id}/${part}`)!;
  return { ...s, trip, goto, searched, watch };
}

describe("a planning trip whose dates pass", () => {
  it("doesn't search or count the days that are over", async () => {
    const { deps, trip, searched, watch, tools } = await on("2030-03-03");
    await checkAndNotify(deps);
    expect(searched().filter((x) => x.includes("BCH-2030-03-0"))).toEqual(["HMA-BCH-2030-03-03", "HMB-BCH-2030-03-03"]);
    expect(tools.calls.filter((c) => c[0] === "stays").map((c) => c[c.indexOf("--check-in") + 1])).toEqual(["2030-03-03", "2030-03-04"]);
    expect((await watch("leg:out")).active).toBe(true);
    // Yesterday's $500 fare was the cheapest way to go. It isn't an option any more, or missing either.
    const inputs = await loadRankInputs(deps.db, await getTrip(deps.db, trip.id));
    expect(inputs.fares.get("out")!.map((f) => f.series)).toEqual(["HMA-BCH-2030-03-03", "HMB-BCH-2030-03-03"]);
    expect(inputs.missing.get("out")).toBeUndefined();
    expect(rankTrip(trip.spec, inputs, { limit: 50 }).options.every((o) => o.legs[0]!.date === "2030-03-03")).toBe(true);
    const cell = (await tripOverview(deps, trip.id)).legs[0]!.fares.find((f) => f.series === "HMB-BCH-2030-03-02")!;
    expect(cell.price_cents).toBeNull();
  });

  it("turns a watch off, with the reason, once every day is over", async () => {
    const { deps, trip, searched, goto, watch, pushes } = await on("2030-03-20");
    for (const day of ["2030-03-20", "2030-03-21", "2030-03-22", "2030-03-23"]) {
      goto(`${day}T12:00:00Z`);
      expect((await checkAndNotify(deps)).outcomes).toEqual([]);
    }
    expect(searched()).toEqual([]);
    expect(pushes).toEqual([]);
    expect((await listAlerts(deps.db)).filter((a) => a.kind === "watch_error" || a.kind === "results_drop")).toEqual([]);
    for (const part of ["leg:out", "leg:mid", "leg:home", "stay:beach"]) expect(await watch(part)).toMatchObject({ active: false, wanted: false, off_reason: "Every date it watches has passed" });
    expect((await watchHealth(deps.db, { now: deps.now() })).map((h) => [h.level, h.reasons])).toEqual(Array(4).fill(["paused", ["Every date it watches has passed"]]));
    // Asked for by hand, it says so instead of failing.
    const out = await watch("leg:out");
    expect((await checkAndNotify(deps, { ids: [out.id] })).outcomes).toMatchObject([{ status: "skipped", error: "Every date it watches has passed" }]);
    expect((await watch("leg:out")).consecutive_errors).toBe(0);
    // Saving the trip doesn't bring it back; new dates do.
    await saveTrip(deps.db, { id_or_slug: trip.id, notes: "We never went" }, deps.now(), "UTC");
    expect((await watch("leg:out")).active).toBe(false);
    const later = { ...spec, legs: spec.legs.map((l) => ({ ...l, dates: { from: l.dates.from.replace("2030", "2031"), to: l.dates.to.replace("2030", "2031") } })) };
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: later }, deps.now(), "UTC");
    expect(await watch("leg:out")).toMatchObject({ active: true, off_reason: null });
  });

  it("doesn't take fewer days left for a breaking price source", async () => {
    const { deps, goto } = await on("2030-03-01");
    for (const at of ["2030-03-01T18:00:00Z", "2030-03-02T00:30:00Z", "2030-03-02T07:00:00Z", "2030-03-02T13:30:00Z", "2030-03-03T01:00:00Z", "2030-03-03T14:00:00Z", "2030-03-04T03:00:00Z"]) {
      goto(at);
      await checkAndNotify(deps);
    }
    expect((await listAlerts(deps.db)).filter((a) => a.kind === "results_drop").map((a) => a.title)).toEqual([]);
    expect((await watchHealth(deps.db, { now: deps.now() })).filter((h) => h.level === "warn" || h.level === "bad").map((h) => h.reasons)).toEqual([]);
  });
});

describe("dates that don't exist", () => {
  it("are refused", async () => {
    for (const d of ["2030-02-30", "2030-02-29", "2030-04-31", "2030-13-01", "2030-00-10", "2030-01-00", "2030-01-32"]) expect(isDate(d), d).toBe(false);
    for (const d of ["2030-02-28", "2028-02-29", "2030-12-31"]) expect(isDate(d), d).toBe(true);
    const { deps } = await setup();
    const bad = { ...spec, legs: [{ ...spec.legs[0]!, dates: { from: "2030-02-20", to: "2030-02-30" } }, ...spec.legs.slice(1)] };
    await expect(saveTrip(deps.db, { name: "Bad", spec: bad }, deps.now())).rejects.toThrow(/legs\[0\]\.dates/);
  });
});

describe("a flight across the date line", () => {
  const across = {
    travelers: 2,
    legs: [
      { id: "out", label: "Out", from: ["SEA"], to: ["NRT"], dates: { from: "2030-03-01", to: "2030-03-01" } },
      { id: "back", label: "Back", from: ["HND"], to: ["LAX"], dates: { from: "2030-03-05", to: "2030-03-05" } },
      { id: "home", label: "Home", from: ["LAX"], to: ["SEA"], dates: { from: "2030-03-08", to: "2030-03-08" } },
    ],
    stays: [
      { id: "tokyo", label: "Tokyo", query: "Tokyo", after_leg: "out", before_leg: "back", ground: {} },
      { id: "la", label: "LA", query: "Los Angeles", after_leg: "back", before_leg: "home", ground: {} },
    ],
  };
  const back = { kind: "flight", title: "XA 7", leg_id: "back", from: "HND", to: "LAX", starts: "2030-03-05T00:30", ends: "2030-03-04T17:30" } as const;

  it("can land the calendar day before it leaves, and the plan copes", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Across", spec: across }, deps.now());
    await saveBooking(deps.db, trip, { kind: "flight", title: "XA 1", leg_id: "out", from: "SEA", to: "NRT", starts: "2030-03-01T13:00", ends: "2030-03-02T16:00" }, deps.now());
    await saveBooking(deps.db, trip, { kind: "stay", title: "Paper Lantern Inn", stay_id: "tokyo", starts: "2030-03-02", ends: "2030-03-05" }, deps.now());
    await saveBooking(deps.db, trip, back, deps.now());
    await saveBooking(deps.db, trip, { kind: "stay", title: "Sea Glass Motel", stay_id: "la", starts: "2030-03-04", ends: "2030-03-08" }, deps.now());
    await saveBooking(deps.db, trip, { kind: "activity", title: "Noodle class", starts: "2030-03-04T18:00", ends: "2030-03-04T20:00" }, deps.now());
    await saveBooking(deps.db, trip, { kind: "flight", title: "XA 3", leg_id: "home", from: "LAX", to: "SEA", starts: "2030-03-08T10:00", ends: "2030-03-08T13:00" }, deps.now());
    const plan = tripPlan(trip, await listBookings(deps.db, trip.id), "2029-12-01");
    expect(plan.checks).toEqual([]);
    const fourth = plan.days.find((d) => d.date === "2030-03-04")!;
    // Mar 4 happens twice: once in Tokyo, and again in Los Angeles.
    expect(fourth.night!.label).toBe("Paper Lantern Inn, then Sea Glass Motel");
    expect(fourth.items.find((i) => i.text === "Land at LAX")!.detail).toMatch(/date line/);
    // Two stays on a night that isn't lived twice are still a problem.
    await saveBooking(deps.db, trip, { kind: "stay", title: "Spare Room", starts: "2030-03-06", ends: "2030-03-07" }, deps.now());
    expect(tripPlan(trip, await listBookings(deps.db, trip.id), "2029-12-01").checks.map((c) => c.text)).toEqual(["Two stays booked for the night of Wed Mar 6."]);
  });

  it("still refuses more than a day back, and anything but a flight", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Across", spec: across }, deps.now());
    await expect(saveBooking(deps.db, trip, { ...back, ends: "2030-03-03T17:30" }, deps.now())).rejects.toThrow(/ends is/);
    await expect(saveBooking(deps.db, trip, { kind: "activity", title: "Noodle class", starts: "2030-03-05T18:00", ends: "2030-03-04T20:00" }, deps.now())).rejects.toThrow("ends is before starts");
  });
});
