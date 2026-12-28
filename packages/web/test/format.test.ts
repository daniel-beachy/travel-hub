import { describe, expect, it } from "vitest";
import { dollarsText, parseDollars } from "../src/lib/format.ts";

describe("a price someone types", () => {
  it("reads dollars and cents", () => {
    for (const [text, cents] of [["450", 45000], ["450.50", 45050], ["450.5", 45050], ["$1,234.50", 123450], [" 1234 ", 123400], ["$ 90", 9000], ["1,234,567", 123456700], ["0.29", 29]] as const) expect(parseDollars(text), text).toBe(cents);
  });

  it("refuses what it can't read instead of guessing", () => {
    for (const text of ["abc", "", "0", "-5", "45,50", "1.234,50", "4.505", "1,23", "450 USD", "4 50", "1e3"]) expect(parseDollars(text), text).toBeNull();
  });

  it("shows a saved price so that saving it again changes nothing", () => {
    for (const cents of [45000, 45050, 45005, 123450]) expect(parseDollars(dollarsText(cents))).toBe(cents);
    expect(dollarsText(45000)).toBe("450");
    expect(dollarsText(45050)).toBe("450.50");
  });
});
