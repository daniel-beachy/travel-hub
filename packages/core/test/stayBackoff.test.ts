import { describe, expect, it } from "vitest";
import { stayProvider } from "../src/index.ts";

const pairs = Array.from({ length: 8 }, (_, i) => ({ check_in: `2030-05-0${i + 1}`, check_out: `2030-05-1${i}` }));
const hotel = { success: true, hotels: [{ name: "Test Inn", entity_key: "K1", display_price: 100 }] };

/** `refuse` says which calls (0-based) Google answers with "slow down". */
function setup(refuse: (call: number) => boolean) {
  const pauses: number[] = [];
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
    now: () => new Date("2029-12-01T12:00:00Z"),
  });
  return { run: () => provider({ query: "Testville", pairs, adults: 2 }, {}), pauses, calls: () => calls };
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
