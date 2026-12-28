import { getWatch, listAlerts, listSeries, listWatches, seriesHistory, setTarget } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { changesSince, checkAndNotify, createApp, getTrip, loadRankInputs, rankTrip, rateWatch, saveBooking, saveTrip, setHotelFeedback } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

const scale = (rec: Record<string, number>, by: number) => {
  for (const k of Object.keys(rec)) rec[k] = rec[k]! * by;
};

/** A trip priced four times, 13 hours apart: past the baseline, so real drops alert. */
async function watched(travelers = 2) {
  const s = await setup();
  if (travelers !== 2) scale(s.state.fares, travelers / 2);
  const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec: { ...spec, travelers } }, s.deps.now());
  for (let k = 0; k < 4; k++) {
    await checkAndNotify(s.deps);
    s.advance(13);
  }
  s.pushes.length = 0;
  const check = async (times = 1) => {
    for (let k = 0; k < times; k++) {
      await checkAndNotify(s.deps);
      s.advance(13);
    }
  };
  const out = async () => (await listWatches(s.deps.db)).find((w) => w.owner_ref === `trip:${trip.id}/leg:out`)!;
  return { ...s, trip, check, out };
}

const FARE = "HMA-BCH-2030-03-02";

describe("changing a trip", () => {
  it("doesn't call it a price drop when fewer people travel", async () => {
    const { deps, state, pushes, trip, check, advance, out } = await watched(4);
    const before = (await listAlerts(deps.db)).length;
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...spec, travelers: 2 } }, deps.now());
    // Until the next check there is no price for this party, rather than the old party's.
    expect(rankTrip((await getTrip(deps.db, trip.id)).spec, await loadRankInputs(deps.db, trip)).options).toHaveLength(0);
    expect(await getTrip(deps.db, trip.id)).toMatchObject({ best_total_cents: null, alerted_total_cents: null });

    scale(state.fares, 0.5); // the same price per person
    const at = deps.now().toISOString();
    advance(1);
    await check(5);
    expect(pushes).toEqual([]);
    expect(await listAlerts(deps.db)).toHaveLength(before);
    const row = (await listSeries(deps.db, (await out()).id)).find((r) => r.series === FARE)!;
    expect(row).toMatchObject({ last_price_cents: 60000, low_cents: 60000, high_cents: 60000, observations: 5 });
    // The new prices aren't compared with the old party's: not in ratings, not in what changed.
    const rated = await rateWatch(deps.db, await out(), 2, deps.now());
    expect(rated.histories.get(FARE)!.map((p) => p.price_cents)).toEqual(Array(5).fill(60000));
    expect(rated.ratings.get(FARE)!.under_usual_pct).toBe(0);
    const [changes] = (await changesSince(deps.db, { since: at, trip: trip.id }, deps.now())).trips;
    expect(changes!.counts).toMatchObject({ new_lows: 0, moves: 0, new: 0, gone: 0 });
    // The dashboard's chart leaves the old party's prices out too; they stay on record.
    const id = (await out()).id;
    const shown = (await (await createApp(deps).request(`/api/watches/${id}/history?series=${FARE}`)).json()) as { history: unknown[] };
    expect(shown.history).toHaveLength(5);
    expect(await seriesHistory(deps.db, id, FARE)).toHaveLength(9);
  });

  it("still alerts on a real drop after more people join", async () => {
    const { deps, state, pushes, trip, check, advance } = await watched(2);
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...spec, travelers: 4 } }, deps.now());
    scale(state.fares, 2);
    advance(1);
    await check(4);
    expect(pushes).toEqual([]);
    state.fares["HMB-BCH-2030-03-02"] = 700; // $1,000 for four until now; still above the $500 two people paid
    await check();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.message).toMatch(/\$700 \(was \$1,000\)/);
    const kinds = (await listAlerts(deps.db)).map((a) => a.kind);
    expect(kinds).toContain("new_low");
    expect(kinds).toContain("trip_best");
  });

  it("doesn't alert when nights, a transfer or a hotel's costs change the total", async () => {
    const { deps, pushes, trip, check } = await watched();
    const base = trip.spec;
    const stay = base.stays[0]!;
    const total = async () => (await getTrip(deps.db, trip.id)).best_total_cents!;
    const start = await total();
    // Cheaper by shortening the stay, then by a cheaper transfer.
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...base, stays: [{ ...stay, min_nights: 6, max_nights: 6 }] } }, deps.now());
    await check();
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...base, stays: [{ ...stay, ground: { BCH: 0, BCX: 0 } }] } }, deps.now());
    expect(await total()).toBeLessThan(start);
    await check();
    expect(pushes).toEqual([]);
    expect((await listAlerts(deps.db)).filter((a) => a.kind === "trip_best")).toHaveLength(0);
  });

  it("doesn't alert when a booking or a changed verdict lowers the total", async () => {
    const { deps, pushes, trip, check } = await watched();
    await setHotelFeedback(deps.db, "key-Nice Resort", { who: "Ann", verdict: "no" }, deps.now());
    await check();
    await setHotelFeedback(deps.db, "key-Nice Resort", { who: "Ann", verdict: "like" }, deps.now());
    await check();
    await saveBooking(deps.db, trip, { kind: "flight", title: "XA 100", leg_id: "home", from: "WED", to: "HMA", starts: "2030-03-13T08:00", ends: "2030-03-13T12:00", price_cents: 10000 }, deps.now());
    await check();
    expect(pushes).toEqual([]);
  });

  it("keeps the history when a date, an airport or a shortlisted hotel is added", async () => {
    const { deps, trip, out } = await watched();
    const legs = trip.spec.legs.map((l) => (l.id === "out" ? { ...l, from: [...l.from, "HMC"], dates: { from: "2030-03-01", to: l.dates.to } } : l));
    const stays = trip.spec.stays.map((s) => ({ ...s, shortlist: ["key-Nice Resort"] }));
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, legs, stays } }, deps.now());
    expect((await out()).prices_from).toBeNull();
    expect((await listSeries(deps.db, (await out()).id)).find((r) => r.series === FARE)).toMatchObject({ last_price_cents: 60000, low_cents: 60000, observations: 4 });
    const stay = (await listWatches(deps.db)).find((w) => w.kind === "stay")!;
    expect(stay.prices_from).toBeNull();
    expect((await getTrip(deps.db, trip.id)).best_total_cents).not.toBeNull();
  });

  it("starts over when a leg's stops, layovers or times change, for that leg only", async () => {
    const { deps, trip, out } = await watched();
    const change = async (patch: object) => {
      const cur = await getTrip(deps.db, trip.id);
      await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...cur.spec, legs: cur.spec.legs.map((l) => (l.id === "out" ? { ...l, ...patch } : l)) } }, deps.now());
      return (await out()).prices_from;
    };
    let last = await change({ label: "Going" });
    expect(last).toBeNull();
    for (const patch of [{ max_stops: "1" }, { max_layover_hours: 5 }, { arrive_by: { BCH: "20:00" } }]) {
      const at = await change(patch);
      expect(at).not.toBeNull();
      last = at;
    }
    const others = (await listWatches(deps.db)).filter((w) => w.owner_ref !== `trip:${trip.id}/leg:out`);
    expect(others.every((w) => w.prices_from === null)).toBe(true);
  });

  it("drops what a check found when the trip changed while it was running", async () => {
    const { deps, trip, out, pushes } = await watched();
    const tools = deps.tools;
    let changed = false;
    deps.tools = {
      ...tools,
      json: async (tool, args) => {
        if (!changed) {
          changed = true;
          await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, travelers: 1 } }, deps.now());
        }
        return tools.json(tool, args);
      },
    };
    const run = await checkAndNotify(deps, { ids: [(await out()).id] });
    expect(run.outcomes[0]).toMatchObject({ status: "skipped" });
    expect((await listSeries(deps.db, (await out()).id)).every((r) => r.last_price_cents === null)).toBe(true);
    const w = await getWatch(deps.db, (await out()).id);
    expect(w.next_check_at! <= deps.now().toISOString()).toBe(true);
    expect(w.last_error).toBeNull();
    expect(pushes).toEqual([]);
  });

  it("keeps a watch's own target", async () => {
    const { deps, trip, out } = await watched();
    await setTarget(deps.db, (await out()).id, 30000, deps.now());
    await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, travelers: 4 } }, deps.now());
    expect((await out()).target_cents).toBe(30000);
  });
});

describe("a watch's chart", () => {
  it("still shows its last prices long after the watch stopped", async () => {
    const { deps, advance, out } = await watched();
    const id = (await out()).id;
    advance(24 * 150);
    const shown = (await (await createApp(deps).request(`/api/watches/${id}/history?series=${FARE}`)).json()) as { history: unknown[] };
    expect(shown.history).toHaveLength(4);
  });
});
