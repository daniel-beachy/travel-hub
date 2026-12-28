import { describe, expect, it } from "vitest";
import { checkAndNotify, saveTrip, tripOverview } from "../src/index.ts";
import { TOOLS } from "../src/mcp/tools.ts";
import { fakeTools } from "./fakeTools.ts";
import { setup, spec } from "./fixtures.ts";

/** The next flight can leave on Mar 10 or 11, so one check-in has two possible check-outs. */
const twoWays = { ...spec, legs: spec.legs.map((l) => (l.id === "mid" ? { ...l, dates: { from: "2030-03-10", to: "2030-03-11" } } : l)) };

async function overview(midFares: { mar10: number; mar11: number }) {
  const s = await setup();
  delete s.state.fares["BCX-WED-2030-03-10"];
  Object.assign(s.state.fares, { "BCH-WED-2030-03-10": midFares.mar10, "BCH-WED-2030-03-11": midFares.mar11 });
  // Google calls the 7-night stay a deal, and the 8-night one the usual price.
  const tools = fakeTools({ ...s.state, deals: { "Nice Resort|2030-03-03|2030-03-10": 30, "Nice Resort|2030-03-03|2030-03-11": 0 } });
  const deps = { ...s.deps, tools };
  const { trip } = await saveTrip(deps.db, { name: "Two ways out", spec: twoWays }, deps.now());
  await checkAndNotify(deps);
  return { deps, trip, o: await tripOverview(deps, trip.slug, { limit: 50 }) };
}

describe("hotel prices when a stay can end on two days", () => {
  it("keeps both prices for one check-in", async () => {
    const { o } = await overview({ mar10: 200, mar11: 200 });
    const nice = o.stays[0]!.hotels.find((h) => h.name === "Nice Resort")!;
    expect(nice.prices["2030-03-03|2030-03-10"]).toMatchObject({ nights: 7, total_cents: 105000, deal: { verdict: "great" } });
    expect(nice.prices["2030-03-03|2030-03-11"]).toMatchObject({ nights: 8, total_cents: 120000, deal: { verdict: "typical" } });
  });

  it("gives each ranked stay the price and rating of its own nights", async () => {
    const { deps, trip, o } = await overview({ mar10: 200, mar11: 200 });
    const nice = o.stays[0]!.hotels.find((h) => h.name === "Nice Resort")!;
    const ranked = o.ranking.options.flatMap((r) => r.stays);
    expect(new Set(ranked.map((s) => s.nights))).toEqual(new Set([6, 7, 8, 9]));
    for (const s of ranked) expect(nice.prices[`${s.check_in}|${s.check_out}`]!.total_cents).toBe(s.hotel.total_cents);
    const tool = TOOLS.find((t) => t.name === "trip_overview")!;
    const said = (await tool.run({ deps } as never, { trip: trip.slug, limit: 30 })) as { cheapest: { stays: { check_in: string; nights: number; deal: { verdict: string } }[] }[] };
    const from3 = said.cheapest.flatMap((r) => r.stays).filter((s) => s.check_in === "2030-03-03");
    expect(new Set(from3.map((s) => `${s.nights} ${s.deal.verdict}`))).toEqual(new Set(["7 great", "8 typical"]));
  });

  it("shows each check-in with the nights its cheapest trip uses", async () => {
    const shown = async (mar10: number, mar11: number) => (await overview({ mar10, mar11 })).o.stays[0]!.dates;
    expect(await shown(200, 900)).toEqual([
      { check_in: "2030-03-02", check_out: "2030-03-10", nights: 8 },
      { check_in: "2030-03-03", check_out: "2030-03-10", nights: 7 },
      { check_in: "2030-03-04", check_out: "2030-03-10", nights: 6 },
    ]);
    expect((await shown(900, 200)).map((d) => d.nights)).toEqual([9, 8, 7]);
  });
});
