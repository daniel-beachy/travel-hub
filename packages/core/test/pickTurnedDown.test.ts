import { describe, expect, it } from "vitest";
import { agencyContext, checkAndNotify, finishRun, saveBooking, saveTrip, setHotelFeedback, setPick, startRun, tripOverview, tripWork, type Verdict } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

const NICE = "key-Nice Resort";

async function picked() {
  const s = await setup();
  const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec: { ...spec, alerts: { deal_pct: null } } }, s.deps.now());
  await checkAndNotify(s.deps);
  await setPick(s.deps.db, trip, { stay_id: "beach", hotel_key: NICE, headline: "Best for the money", reasoning: "Quiet." }, s.deps.now());
  const say = (who: string, verdict: Verdict | null) => setHotelFeedback(s.deps.db, NICE, { who, verdict, trip: trip.slug }, s.deps.now());
  const tier = async () => (await tripOverview(s.deps, trip.id)).tiers.find((t) => t.id === "pick")!;
  const context = async () => (await agencyContext(s.deps, trip)).picks[0]!;
  return { ...s, trip, say, tier, context };
}

describe("a best-value pick someone says no to", () => {
  it("isn't priced any more, and the tier and the next run hear why", async () => {
    const { say, tier, context } = await picked();
    expect((await tier()).best!.stays[0]!.hotel.key).toBe(NICE);
    expect((await tier()).picks![0]!.turned_down_by).toEqual([]);
    await say("Ann", "love");
    await say("Ben", "no");
    expect(await tier()).toMatchObject({ best: null, picks: [{ turned_down_by: ["Ben"] }] });
    expect(await context()).toMatchObject({ hotel_key: NICE, turned_down_by: ["Ben"] });
    await say("Ben", null);
    expect((await tier()).best!.stays[0]!.hotel.key).toBe(NICE);
    expect((await context()).turned_down_by).toEqual([]);
  });

  it("gives the next scheduled run something to do, once", async () => {
    const { deps, trip, say, advance } = await picked();
    const fullRun = async () => {
      const run = await startRun(deps.db, { role: "trip_lead", trip: trip.id, work: "full" }, deps.now());
      await finishRun(deps.db, { run_id: run.id, status: "ok" }, deps.now());
      advance(1);
    };
    await fullRun();
    expect((await tripWork(deps, trip)).work).toBe("light");
    await say("Ben", "no");
    expect(await tripWork(deps, trip)).toMatchObject({ work: "full", reasons: ["Ben said no to the best-value pick for Beach: choose another"] });
    advance(1);
    await fullRun();
    expect((await tripWork(deps, trip)).work).toBe("light");
  });

  it("leaves a booked hotel as it is", async () => {
    const { deps, trip, say, tier, context } = await picked();
    await saveBooking(deps.db, trip, { kind: "stay", title: "Nice Resort", stay_id: "beach", hotel_key: NICE, starts: "2030-03-03", ends: "2030-03-10", price_cents: 100000 }, deps.now());
    await say("Ben", "no");
    const o = await tripOverview(deps, trip.id);
    expect(o.ranking.options[0]!.stays[0]!).toMatchObject({ hotel: { key: NICE, total_cents: 100000 } });
    expect(await tier()).toBeUndefined();
    expect((await context()).turned_down_by).toEqual([]);
  });
});
