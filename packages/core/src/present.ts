import type { DealRating } from "./deals.ts";
import { type HotelProfile, hotelLinks } from "./hotels.ts";
import { type FlightOption, layovers } from "./providers/flights.ts";
import type { StayOption } from "./providers/stays.ts";

/** Shapes for Claude: compact, money in cents. Shared by the MCP tools and the changes query. */

export function brief(o: FlightOption, passengers: number) {
  return {
    price_cents: o.price_cents,
    per_person_cents: Math.round(o.price_cents / passengers),
    airlines: o.airlines,
    stops: o.stops,
    depart: o.depart,
    arrive: o.arrive,
    duration_minutes: o.duration_minutes,
    layover_minutes: layovers(o),
    flights: o.segments.map((s) => `${s.flight} ${s.from}→${s.to} ${s.depart.slice(11, 16)}–${s.arrive.slice(11, 16)}${s.arrive.slice(0, 10) !== s.depart.slice(0, 10) ? " (+1)" : ""}`),
    booking_url: o.booking_url,
  };
}

export function briefStay(o: StayOption) {
  return {
    key: o.key,
    name: o.name,
    nightly_cents: o.nightly_cents,
    /** Google's nightly price with taxes and fees, when it gave one. */
    nightly_with_taxes_cents: o.nightly_with_taxes_cents ?? null,
    total_cents: o.total_cents,
    nights: o.nights,
    stars: o.stars,
    rating: o.rating,
    reviews: o.reviews,
    amenities: o.amenities,
    /** Google's "N% less than usual" (negative: more than usual); null when Google shows no badge. */
    deal_pct: o.deal_pct,
    /** Google doesn't say what a rate includes; only some names do. Confirm before setting meals with set_hotel_info. */
    name_says_all_inclusive: /all[\s-]*inclusive/i.test(o.name),
  };
}

/** A rating without its nested signals, for lists. */
export function briefDeal(r: DealRating | undefined | null) {
  return r ? { verdict: r.verdict, basis: r.basis, under_usual_pct: r.under_usual_pct, summary: r.summary } : null;
}

/** A hotel's research profile and browsing links (photos, maps, reviews). */
export function hotelCard(h: { key: string; name: string; fid?: string | null }, query: string | undefined, profile: HotelProfile | undefined | null) {
  return {
    links: { ...hotelLinks({ key: h.key, name: h.name, fid: h.fid, query }), ...(profile?.links ?? {}) },
    profile: profile
      ? { offerings: profile.offerings, pros: profile.pros, cons: profile.cons, bed: profile.bed, location: profile.location, notes: profile.notes, updated_at: profile.updated_at }
      : null,
  };
}
