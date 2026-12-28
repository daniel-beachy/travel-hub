import type { HotelRow, StayDates } from "@travel-hub/core";
import { dayShort, money, plural } from "./format.ts";

export type StayPrice = HotelRow["prices"][string];

/** A hotel's prices for one check-in day: the one its column is about, and the other lengths of stay. */
export function stayPrices(h: Pick<HotelRow, "prices">, d: StayDates): { shown: StayPrice | null; others: { check_out: string; price: StayPrice }[] } {
  const priced = Object.entries(h.prices)
    .map(([dates, price]) => ({ check_in: dates.split("|")[0]!, check_out: dates.split("|")[1]!, price }))
    .filter((p) => p.check_in === d.check_in && p.price.nightly_cents !== null)
    // The column's own nights first; a hotel without them shows its closest length instead.
    .sort((a, b) => Math.abs(a.price.nights - d.nights) - Math.abs(b.price.nights - d.nights) || a.price.nights - b.price.nights);
  return { shown: priced[0]?.price ?? null, others: priced.slice(1).map(({ check_out, price }) => ({ check_out, price })) };
}

/** What a tapped price says: its rating, what it comes to with taxes, and the same check-in for other nights. */
export function stayPriceNote({ shown, others }: ReturnType<typeof stayPrices>, currency: string): string {
  if (!shown) return "";
  return [
    shown.deal?.summary,
    shown.nightly_with_taxes_cents ? `${money(shown.nightly_with_taxes_cents, currency)}/night with taxes and fees` : null,
    others.length ? `this price is for ${plural(shown.nights, "night")}` : null,
    ...others.map((o) => `${plural(o.price.nights, "night")} (out ${dayShort(o.check_out)}): ${money(o.price.nightly_cents, currency)}/night`),
  ]
    .filter(Boolean)
    .join(" · ");
}
