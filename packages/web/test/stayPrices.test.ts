import { describe, expect, it } from "vitest";
import { type StayPrice, stayPriceNote, stayPrices } from "../src/lib/stayPrices.ts";

const price = (nights: number, nightly: number | null): StayPrice => ({
  nights,
  nightly_cents: nightly,
  total_cents: nightly === null ? null : nightly * nights,
  nightly_with_taxes_cents: null,
  low_cents: null,
  series: "",
  deal: null,
  older_seen_at: null,
});
const week = { check_in: "2030-03-03", check_out: "2030-03-10", nights: 7 };

describe("a hotel's prices for one check-in", () => {
  it("shows the column's nights and names the others", () => {
    const p = stayPrices({ prices: { "2030-03-03|2030-03-11": price(8, 14000), "2030-03-03|2030-03-10": price(7, 15000), "2030-03-04|2030-03-11": price(7, 9900) } }, week);
    expect(p.shown).toMatchObject({ nights: 7, nightly_cents: 15000 });
    expect(stayPriceNote(p, "USD")).toBe("this price is for 7 nights · 8 nights (out Mar 11): $140/night");
  });

  it("falls back to the closest length with a price, and has nothing to add for a single one", () => {
    const p = stayPrices({ prices: { "2030-03-03|2030-03-10": price(7, null), "2030-03-03|2030-03-11": price(8, 14000) } }, week);
    expect(p.shown).toMatchObject({ nights: 8 });
    expect(p.others).toEqual([]);
    expect(stayPriceNote(p, "USD")).toBe("");
    expect(stayPrices({ prices: {} }, week).shown).toBeNull();
  });
});
