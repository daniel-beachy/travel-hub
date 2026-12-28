import { describe, expect, it } from "vitest";
import { fareTitle, money, moneyCompact, parsePrice, priceText } from "../src/lib/format.ts";

describe("a price someone types", () => {
  it("reads dollars and cents", () => {
    for (const [text, cents] of [["450", 45000], ["450.50", 45050], ["450.5", 45050], ["$1,234.50", 123450], [" 1234 ", 123400], ["$ 90", 9000], ["1,234,567", 123456700], ["0.29", 29]] as const) expect(parsePrice(text, "USD"), text).toBe(cents);
  });

  it("refuses what it can't read instead of guessing", () => {
    for (const text of ["abc", "", "0", "-5", "45,50", "1.234,50", "4.505", "1,23", "450 USD", "4 50", "1e3", "€450"]) expect(parsePrice(text, "USD"), text).toBeNull();
  });

  it("shows a saved price so that saving it again changes nothing", () => {
    for (const cents of [45000, 45050, 45005, 123450]) expect(parsePrice(priceText(cents), "USD")).toBe(cents);
    expect(priceText(45000)).toBe("450");
    expect(priceText(45050)).toBe("450.50");
  });
});

describe("prices in the trip's currency", () => {
  it("shows the currency it is given", () => {
    expect(money(120000, "EUR")).toBe("€1,200");
    expect(money(120000, "USD")).toBe("$1,200");
    expect(money(2000000, "SEK").replace(/\s/g, " ")).toBe("SEK 20,000");
    expect(money(null, "EUR")).toBe("—");
    expect(money(120000, "??")).toBe("1,200");
    expect(moneyCompact(1234500, "EUR")).toBe("€12.3K");
  });

  it("reads a price typed in it", () => {
    expect(parsePrice("€1,234.50", "EUR")).toBe(123450);
    expect(parsePrice("eur 450", "EUR")).toBe(45000);
    expect(parsePrice("SEK 450", "SEK")).toBe(45000);
    expect(parsePrice("$450", "EUR")).toBeNull();
  });
});

describe("a fare table's title", () => {
  it("says how many travelers the prices are for", () => {
    expect([1, 2, 4].map((n) => fareTitle("Out", n))).toEqual(["Out: fares for 1 traveler by day", "Out: fares for 2 travelers by day", "Out: fares for 4 travelers by day"]);
  });
});
