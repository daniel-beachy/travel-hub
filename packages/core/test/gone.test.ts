import { describe, expect, it } from "vitest";
import { changesSince, checkAndNotify, saveTrip } from "../src/index.ts";
import { fakeTools } from "./fakeTools.ts";
import { setup, spec } from "./fixtures.ts";

const NICE = 150;

/** One check a day, and after each a daily run that asks what changed since the run before. */
async function daily() {
  const s = await setup();
  const state: Parameters<typeof fakeTools>[0] = s.state;
  const deps = { ...s.deps, tools: fakeTools(state) };
  const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
  let since = "";
  /** A day passes: what the run finds gone, as hotel names (once each) or fares. */
  const day = async (change: () => void = () => {}) => {
    s.advance(20);
    change();
    await checkAndNotify(deps);
    s.advance(4);
    const until = deps.now().toISOString();
    const [t] = since ? (await changesSince(deps.db, { since, trip: trip.id, limit: 50 }, deps.now())).trips : [];
    since = until;
    return { gone: [...new Set((t?.gone ?? []).map((g) => g.hotel?.name ?? g.series))], counts: t?.counts, all: t };
  };
  const sell = (name: string, price: number | null) => () => {
    if (price === null) delete s.state.nightly[name];
    else s.state.nightly[name] = price;
  };
  return { ...s, deps, state, trip, day, sell };
}

describe("hotels and fares that disappear", () => {
  it("are listed once, by the run whose days cover it", async () => {
    const { day, sell } = await daily();
    await day();
    expect((await day()).gone).toEqual([]);
    const vanished = await day(sell("Nice Resort", null));
    expect(vanished.gone).toEqual(["Nice Resort"]);
    const { series } = vanished.counts!;
    for (let k = 0; k < 10; k++) {
      const next = await day();
      expect(next.gone).toEqual([]);
      expect(next.counts!.series).toBe(series - 3); // its three stays aren't counted as prices any more
    }
  });

  it("are listed again after coming back", async () => {
    const { day, sell } = await daily();
    await day();
    await day(sell("Nice Resort", null));
    await day();
    const back = await day(sell("Nice Resort", NICE + 50));
    expect(back.gone).toEqual([]);
    expect(back.all!.moves.filter((m) => m.hotel?.name === "Nice Resort").map((m) => [m.before_cents, m.price_cents])).toContainEqual([105000, 140000]);
    expect((await day()).gone).toEqual([]);
    expect((await day(sell("Nice Resort", null))).gone).toEqual(["Nice Resort"]);
    expect((await day()).gone).toEqual([]);
  });

  it("aren't hidden or repeated by a check that failed", async () => {
    const { day, sell, state } = await daily();
    const every = new Set(["2030-03-02|2030-03-10", "2030-03-03|2030-03-10", "2030-03-04|2030-03-10"]);
    await day();
    // Gone while the searches fail: nobody knows yet.
    state.failPairs = every;
    expect((await day(sell("Nice Resort", null))).gone).toEqual([]);
    state.failPairs = undefined;
    expect((await day()).gone).toEqual(["Nice Resort"]);
    state.failPairs = every;
    expect((await day()).gone).toEqual([]);
    state.failPairs = undefined;
    expect((await day()).gone).toEqual([]);
  });

  it("don't include a fare whose day has come", async () => {
    const { day, advance, deps } = await daily();
    advance((Date.parse("2030-02-28T12:00:00Z") - deps.now().getTime()) / 3600_000);
    for (let k = 0; k < 4; k++) expect((await day()).gone).toEqual([]);
  });
});
