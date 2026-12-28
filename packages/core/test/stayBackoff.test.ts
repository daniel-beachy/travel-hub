import { describe, expect, it } from "vitest";
import { stayProvider } from "../src/index.ts";

const pairs = Array.from({ length: 8 }, (_, i) => ({ check_in: `2030-05-0${i + 1}`, check_out: `2030-05-1${i}` }));
const hotel = { success: true, hotels: [{ name: "Test Inn", entity_key: "K1", display_price: 100 }] };

/** `refuse` says which calls (0-based) Google answers with "slow down". */
function setup(refuse: (call: number) => boolean, params: { adults?: number; shortlist?: string[] } = {}) {
  const pauses: number[] = [];
  const said: string[] = [];
  let calls = 0;
  const provider = stayProvider({
    tools: {
      json: async () => {
        if (refuse(calls++)) throw new Error("stays: HTTP 429 from endpoint");
        return hotel;
      },
      text: async () => "",
    },
    sleep: async (ms: number) => void pauses.push(ms),
    log: (line) => void said.push(line),
    now: () => new Date("2029-12-01T12:00:00Z"),
  });
  return { run: () => provider({ query: "Testville", pairs, adults: 2, ...params }, {}), said, pauses, calls: () => calls };
}

describe("hotel checks when Google says to slow down", () => {
  it("leaves longer pauses for the rest of the check", async () => {
    const t = setup((n) => n === 1 || n === 2);
    expect((await t.run()).quotes).toHaveLength(6);
    expect(t.pauses).toEqual([1000, 2000, 4000, 4000, 4000, 4000, 4000]);
  });

  it("stops after four refusals in a row and keeps what it found", async () => {
    const t = setup((n) => n >= 2);
    expect((await t.run()).quotes).toHaveLength(2);
    expect(t.calls()).toBe(6);
  });
});

describe("a shortlisted hotel the search misses", () => {
  it("is looked up on its own for two adults only, as the lookup can't be told of more", async () => {
    const two = setup(() => false, { shortlist: ["K1", "K2"] });
    await two.run();
    expect(two.calls()).toBe(pairs.length * 2);
    const four = setup(() => false, { adults: 4, shortlist: ["K1", "K2"] });
    const run = await four.run();
    expect(four.calls()).toBe(pairs.length);
    expect(run.quotes.map((q) => q.series.split("|")[0])).toEqual(pairs.map(() => "K1"));
    expect(run.failed).toEqual([]);
    expect(four.said.join()).toMatch(/K2.*4 adults/);
  });
});
