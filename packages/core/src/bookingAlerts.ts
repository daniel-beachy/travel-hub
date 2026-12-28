import { type Alert, addAlert, alertsSince, formatMoney, listSeries, type SqlDriver, skipPush, type Watch } from "@travel-hub/watch";
import { type Booking, bookedParts, DEFAULT_BEAT_CENTS, dateOf, listBookings, paidCents } from "./bookings.ts";
import { dateSpan, dayAt, daysBetween, shortDate } from "./dates.ts";
import { NAMESPACE } from "./deps.ts";
import { hotelProfiles, ruledOut } from "./hotels.ts";
import { parseStaySeries, type StayOption } from "./providers/stays.ts";
import { mealsFor, stayCosts } from "./ranking.ts";
import type { Meals, Trip } from "./trips.ts";

export const BOOKED_QUIET_REASON = "stay is booked: only hotels that beat the booking push";
export const FLIGHT_BOOKED_QUIET_REASON = "flight is booked: its prices no longer push";
/** Kept off the phone because that part of the trip is booked: no reason to wake the team or start a run either. */
export const quietBecauseBooked = (reason: string | null | undefined): boolean => reason === BOOKED_QUIET_REASON || reason === FLIGHT_BOOKED_QUIET_REASON;
/** At most this many `beats_booking` alerts per stay per check, biggest saving first. */
export const BEATS_PER_CHECK = 3;
/** A hotel's `beats_booking` alert repeats only if its price falls at least this much further. */
const REPEAT_DROP = { cents: 1500, pct: 3 };

export interface Beat {
  key: string;
  name: string;
  series: string;
  /** Google's price plus estimated taxes, plus the refundable premium for a refundable booking where known. */
  est_cents: number;
  saving_cents: number;
  meals: Meals | "unknown";
  /** For a refundable booking: whether this hotel's refundable premium is known. */
  refundable: "known" | "unknown" | null;
  same_hotel: boolean;
  url: string | null;
}

/** Which meal plans count as like for like for a booked stay; null: any. */
export function beatMeals(b: Booking): Meals[] | null {
  return b.beat?.meals ?? (b.meals ? [b.meals] : null);
}

/**
 * Hotels on the booked stay's dates, on a like-for-like meal plan and not ruled out by
 * the owners, that would cost less than what was paid by the booking's margin. Only while
 * the booking can still be cancelled for free.
 */
export async function beatsFor(db: SqlDriver, trip: Trip, watch: Watch, booking: Booking, now: Date, timeZone?: string): Promise<Beat[]> {
  const stayId = /\/stay:([^/]+)$/.exec(watch.owner_ref ?? "")?.[1];
  const stay = trip.spec.stays.find((s) => s.id === stayId);
  // What was paid in another currency can't be compared until it's recorded in the trip's.
  const paid = paidCents(trip.spec, booking);
  if (!stay || !booking.ends || paid === null || !booking.refundable_until) return [];
  if (booking.refundable_until < dayAt(now, timeZone)) return [];
  const ci = dateOf(booking.starts);
  const co = dateOf(booking.ends);
  const meals = beatMeals(booking);
  const margin = booking.beat?.min_saving_cents ?? DEFAULT_BEAT_CENTS;
  const profiles = await hotelProfiles(db);
  const beats: Beat[] = [];
  for (const r of await listSeries(db, watch.id)) {
    if (r.last_seen_at !== watch.last_checked_at || r.last_price_cents === null) continue;
    const s = parseStaySeries(r.series);
    const o = r.last_detail as StayOption | null;
    if (!s || !o || s.check_in !== ci || s.check_out !== co) continue;
    if (ruledOut(profiles.get(s.key))) continue;
    const shortlisted = (stay.shortlist ?? []).includes(s.key);
    if (!shortlisted && ((stay.min_rating !== undefined && (o.rating ?? 0) < stay.min_rating) || (stay.min_stars !== undefined && (o.stars ?? 0) < stay.min_stars))) continue;
    const m = mealsFor(stay, o);
    if (meals && (m === "unknown" || !meals.includes(m))) continue;
    const c = stayCosts(stay, { ...o, total_cents: r.last_price_cents });
    const pct = stay.hotels?.[s.key]?.refundable_pct;
    const premium = pct === undefined ? 0 : Math.round((r.last_price_cents * pct) / 100);
    const est = r.last_price_cents + c.taxes + premium;
    const saving = paid - est;
    if (saving < margin) continue;
    beats.push({ key: s.key, name: o.name, series: r.series, est_cents: est, saving_cents: saving, meals: m, refundable: pct === undefined ? "unknown" : "known", same_hotel: s.key === booking.hotel_key, url: r.last_url });
  }
  return beats.sort((a, b) => b.saving_cents - a.saving_cents);
}

/**
 * After a flight or stay watch's check: when that part is booked, keep the watch's own alerts
 * (new lows, deals, targets) off the phone, and for a stay raise `beats_booking` for hotels
 * that beat the booking like for like. Returns the alerts raised.
 */
export async function bookingAlerts(db: SqlDriver, trip: Trip, watch: Watch, watchAlerts: Alert[], now: Date, timeZone?: string): Promise<Alert[]> {
  const part = /\/(leg|stay):([^/]+)$/.exec(watch.owner_ref ?? "");
  if (!part) return [];
  const booking = bookedParts(await listBookings(db, trip.id))[part[1] === "leg" ? "legs" : "stays"].get(part[2]!);
  if (!booking) return [];
  const quiet = watchAlerts.filter((a) => a.watch_id === watch.id && (a.kind === "new_low" || a.kind === "below_target" || a.kind === "deal")).map((a) => a.id);
  if (quiet.length) await skipPush(db, quiet, part[1] === "leg" ? FLIGHT_BOOKED_QUIET_REASON : BOOKED_QUIET_REASON);
  if (part[1] === "leg") return [];

  const beats = await beatsFor(db, trip, watch, booking, now, timeZone);
  if (!beats.length) return [];
  const since = new Date(now.getTime() - 60 * 86400_000).toISOString();
  const earlier = (await alertsSince(db, since, { namespace: NAMESPACE })).filter((a) => a.kind === "beats_booking" && a.watch_id === watch.id);
  const raised: Alert[] = [];
  const cur = trip.spec.currency;
  const paid = paidCents(trip.spec, booking)!;
  const left = daysBetween(dayAt(now, timeZone), booking.refundable_until!);
  for (const b of beats) {
    if (raised.length >= BEATS_PER_CHECK) break;
    const prev = earlier.filter((a) => {
      const d = a.data as { booking_id?: number; hotel_key?: string; paid_cents?: number } | null;
      return d?.booking_id === booking.id && d.hotel_key === b.key && d.paid_cents === paid;
    }).at(-1);
    const prevEst = (prev?.data as { est_cents?: number } | null)?.est_cents;
    if (typeof prevEst === "number" && !(prevEst - b.est_cents >= Math.max(REPEAT_DROP.cents, (prevEst * REPEAT_DROP.pct) / 100))) continue;
    const how = b.same_hotel
      ? "Same hotel: rebook at this price, then cancel the first booking."
      : b.refundable === "unknown"
        ? "Google's price may be non-refundable: check the refundable rate before switching."
        : "Includes its refundable rate's premium.";
    raised.push(
      await addAlert(
        db,
        {
          namespace: NAMESPACE,
          watch_id: watch.id,
          series: b.series,
          owner_ref: watch.owner_ref,
          kind: "beats_booking",
          title: `Beats your booking: ${b.name}, ${dateSpan(dateOf(booking.starts), dateOf(booking.ends!))}`,
          message: `About ${formatMoney(b.est_cents, cur)} with taxes vs ${formatMoney(paid, cur)} paid for ${booking.title}: saves about ${formatMoney(b.saving_cents, cur)}. ${how} Free cancellation on your booking ends ${shortDate(booking.refundable_until!)}${left >= 0 ? ` (${left} day${left === 1 ? "" : "s"} left)` : ""}.`,
          data: { booking_id: booking.id, hotel_key: b.key, est_cents: b.est_cents, paid_cents: paid, saving_cents: b.saving_cents, same_hotel: b.same_hotel, refundable: b.refundable, url: b.url, price_cents: b.est_cents },
        },
        now,
      ),
    );
  }
  return raised;
}
