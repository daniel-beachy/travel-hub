import { listAlerts, listWatches } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { checkAndNotify, createApp, getTrip, hubHealth, loadRankInputs, rankTrip, saveTrip, tripOverview } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

async function watched(trip: object = spec) {
  const s = await setup();
  const failPairs = new Set<string>();
  const failRoutes = new Set<string>();
  Object.assign(s.state, { failPairs, failRoutes });
  const saved = await saveTrip(s.deps.db, { name: "Test trip", spec: trip }, s.deps.now());
  const check = async (times = 1, hours = 13) => {
    for (let k = 0; k < times; k++) {
      s.advance(hours);
      await checkAndNotify(s.deps);
    }
  };
  await checkAndNotify(s.deps);
  await check(3);
  s.pushes.length = 0;
  const id = saved.trip.id;
  const best = async () => rankTrip(saved.trip.spec, await loadRankInputs(s.deps.db, saved.trip), { sort: "total" }).options[0]!;
  const tripAlerts = async () => (await listAlerts(s.deps.db)).filter((a) => a.kind === "trip_best");
  return { ...s, id, check, best, tripAlerts, failPairs, failRoutes };
}

const PAIR = "2030-03-03|2030-03-10"; // the best trip's nights
const pairsOf = async (s: Awaited<ReturnType<typeof watched>>) => (await loadRankInputs(s.deps.db, await getTrip(s.deps.db, s.id))).stays.get("beach")!;

describe("one failed hotel search", () => {
  it("keeps those dates' prices, so nothing seems to get dearer or cheaper", async () => {
    const s = await watched();
    const total = (await s.best()).total_cents;
    s.failPairs.add(PAIR);
    await s.check();
    expect((await s.best()).total_cents).toBe(total);
    expect((await getTrip(s.deps.db, s.id)).alerted_total_cents).toBe(total);
    // The kept price says how old it is, and the ranking says why.
    const o = await tripOverview(s.deps, s.id);
    const nice = o.stays[0]!.hotels.find((h) => h.name === "Nice Resort")!;
    expect(nice.prices["2030-03-03|2030-03-10"]).toMatchObject({ nightly_cents: 15000 });
    expect(Date.parse(s.deps.now().toISOString()) - Date.parse(nice.prices["2030-03-03|2030-03-10"]!.older_seen_at!)).toBe(13 * 3600_000);
    expect(nice.prices["2030-03-02|2030-03-10"]!.older_seen_at).toBeNull();
    expect(o.ranking.notes.join(" ")).toMatch(/Beach: 3 hotel prices kept from an earlier check \(up to 13 hours before/);
    s.failPairs.clear();
    await s.check();
    expect(await s.tripAlerts()).toHaveLength(0);
    expect(s.pushes).toEqual([]);
  });

  it("still drops a hotel that a working search no longer lists", async () => {
    const s = await watched();
    delete s.state.nightly["Nice Resort"];
    s.failPairs.add(PAIR);
    await s.check();
    const pairs = await pairsOf(s);
    expect(pairs.get("2030-03-02|2030-03-10")!.map((h) => h.name)).not.toContain("Nice Resort");
    expect(pairs.get(PAIR)!.map((h) => h.name)).toContain("Nice Resort");
    // Once its own dates are searched again without it, it's gone there too.
    s.failPairs.clear();
    await s.check();
    expect((await pairsOf(s)).get(PAIR)!.map((h) => h.name)).not.toContain("Nice Resort");
    // A later failure doesn't bring it back.
    s.failPairs.add(PAIR);
    await s.check();
    expect((await pairsOf(s)).get(PAIR)!.map((h) => h.name)).not.toContain("Nice Resort");
  });

  it("lets go of the old prices after two days", async () => {
    const s = await watched();
    s.failPairs.add(PAIR);
    await s.check(3); // 39 hours
    expect((await pairsOf(s)).get(PAIR)).toHaveLength(3);
    await s.check(1); // 52 hours
    expect((await pairsOf(s)).get(PAIR)).toBeUndefined();
  });

  it("covers the dates left out when Google says to slow down", async () => {
    const s = await watched({ ...spec, stays: [{ ...spec.stays[0], shortlist: ["key-Nice Resort"] }] });
    const total = (await s.best()).total_cents;
    const tools = s.deps.tools;
    s.deps.tools = { ...tools, json: async (tool, args) => (tool === "stays" && !args.includes("2030-03-02") ? Promise.reject(new Error("HTTP 429")) : tools.json(tool, args)) };
    await s.check();
    const stay = (await listWatches(s.deps.db)).find((w) => w.kind === "stay")!;
    const [last] = await s.deps.db.all<{ failed: string }>("SELECT failed FROM checks WHERE watch_id = ? ORDER BY id DESC LIMIT 1", [stay.id]);
    expect(JSON.parse(last!.failed)).toEqual([PAIR, `key-Nice Resort|${PAIR}`, "2030-03-04|2030-03-10", "key-Nice Resort|2030-03-04|2030-03-10"]);
    expect((await s.best()).total_cents).toBe(total);
  });
});

describe("the whole-trip baseline while searches fail", () => {
  it("doesn't follow a rise it may only see because the cheap search failed", async () => {
    const s = await watched();
    const base = (await getTrip(s.deps.db, s.id)).alerted_total_cents!;
    s.state.nightly["Nice Resort"] = 220;
    s.failPairs.add("2030-03-02|2030-03-10");
    await s.check();
    expect((await getTrip(s.deps.db, s.id)).best_total_cents).toBeGreaterThan(base);
    expect((await getTrip(s.deps.db, s.id)).alerted_total_cents).toBe(base);
    // With every search working, the rise is real and the next drop counts from it.
    s.failPairs.clear();
    await s.check();
    const risen = (await getTrip(s.deps.db, s.id)).alerted_total_cents!;
    expect(risen).toBeGreaterThan(base);
    s.state.nightly["Nice Resort"] = 150;
    await s.check();
    expect(await s.tripAlerts()).toHaveLength(1);
  });

  it("isn't blocked for good by a search that never works", async () => {
    const s = await watched();
    s.failRoutes.add("HMA-BCH-2030-03-03");
    s.state.nightly["Nice Resort"] = 220;
    await s.check(6);
    const t = await getTrip(s.deps.db, s.id);
    expect(t.alerted_total_cents).toBe(t.best_total_cents);
  });

  it("isn't set by a first check that missed the cheapest fare", async () => {
    const s = await setup();
    const failRoutes = new Set(["HMB-BCH-2030-03-02"]);
    Object.assign(s.state, { failRoutes });
    const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec }, s.deps.now());
    await checkAndNotify(s.deps);
    expect(await getTrip(s.deps.db, trip.id)).toMatchObject({ alerted_total_cents: null });
    failRoutes.clear();
    s.advance(13);
    await checkAndNotify(s.deps);
    expect(s.pushes).toEqual([]);
    expect((await getTrip(s.deps.db, trip.id)).alerted_total_cents).not.toBeNull();
  });
});

describe("a fare whose search keeps failing", () => {
  const FARE = "HMB-BCH-2030-03-02"; // the best trip's $500 flight out
  const outLeg = async (s: Awaited<ReturnType<typeof watched>>) => (await tripOverview(s.deps, s.id)).legs[0]!;

  it("stands for one failed check, with its age", async () => {
    const s = await watched();
    const total = (await s.best()).total_cents;
    s.state.fares[FARE] = 1500;
    s.failRoutes.add(FARE);
    await s.check(1, 6);
    expect((await s.best()).total_cents).toBe(total);
    const o = await tripOverview(s.deps, s.id);
    const fare = o.legs[0]!.fares.find((f) => f.series === FARE)!;
    expect(fare).toMatchObject({ price_cents: 50000 });
    expect(Date.parse(o.legs[0]!.watch!.last_checked_at!) - Date.parse(fare.older_seen_at!)).toBe(6 * 3600_000);
    expect(o.legs[0]!.fares.filter((f) => f.older_seen_at)).toHaveLength(1);
    expect(o.ranking.missing).toEqual({});
    expect(o.ranking.notes.join(" ")).toMatch(/Out: 1 fare kept from an earlier check \(up to 6 hours before/);
    const w = (await hubHealth(s.deps)).watches.find((x) => x.watch.id === o.legs[0]!.watch!.id)!;
    expect(w).toMatchObject({ level: "ok", reasons: ["1 search failed in the last check; older prices stand in for now"] });
  });

  it("leaves the totals, the ratings and the lists after two days", async () => {
    const s = await watched();
    s.failRoutes.add(FARE);
    s.state.fares[FARE] = 1500;
    await s.check(8, 6); // 48 hours
    expect((await s.best()).legs[0]).toMatchObject({ from: "HMB", date: "2030-03-02" });
    await s.check(1, 6);
    const best = await s.best();
    // The next best: $200 more to fly, but it lands a day later, so one hotel night less.
    expect(`${best.legs[0]!.from}-BCH-${best.legs[0]!.date}`).toBe("HMB-BCH-2030-03-03");
    const o = await tripOverview(s.deps, s.id);
    expect(o.ranking.missing).toEqual({ out: [FARE] });
    const leg = await outLeg(s);
    expect(leg.fares.find((f) => f.series === FARE)).toMatchObject({ price_cents: null, best: null, deal: null });
    // Not "the cheapest nearby date" for the others either.
    expect(leg.fares.find((f) => f.series === "HMB-BCH-2030-03-03")!.deal!.nearby).toBeNull();
    const { watches } = (await (await createApp(s.deps).request("/api/watches")).json()) as { watches: { id: number; cheapest: { price_cents: number } }[] };
    expect(watches.find((w) => w.id === leg.watch!.id)!.cheapest.price_cents).toBe(60000);
    const w = (await hubHealth(s.deps)).watches.find((x) => x.watch.id === leg.watch!.id)!;
    expect(w.level).toBe("warn");
    expect(w.reasons.join(" ")).toMatch(/1 search failed in the last check, and some have in each of the last 9/);
    // When the search works again the real fare is back, and none of it was news.
    s.failRoutes.clear();
    await s.check(1, 6);
    expect((await outLeg(s)).fares.find((f) => f.series === FARE)!.price_cents).toBe(150000);
    expect(await s.tripAlerts()).toHaveLength(0);
  });

  it("gets three checks when the trip is checked less often than daily", async () => {
    const s = await watched({ ...spec, intervals: { flights: 1440 * 2, stays: 1440 * 2 } });
    await s.check(2, 48);
    s.failRoutes.add(FARE);
    await s.check(3, 48);
    expect((await outLeg(s)).fares.find((f) => f.series === FARE)!.price_cents).toBe(50000);
    await s.check(1, 48);
    expect((await outLeg(s)).fares.find((f) => f.series === FARE)!.price_cents).toBeNull();
  });
});
