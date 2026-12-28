import { InvalidInput, NothingToCheck, type Provider, type Quote } from "@travel-hub/watch";
import { DATES_PASSED, daysBetween, isDate, shortDate, today } from "../dates.ts";
import type { Deps } from "../deps.ts";

export interface StayOption {
  key: string;
  name: string;
  /** Google's nightly "from" price, usually before taxes and fees. */
  nightly_cents: number | null;
  total_cents: number | null;
  nights: number;
  currency: string;
  stars: number | null;
  rating: number | null;
  reviews: number | null;
  amenities: string[];
  /** Google's "N% less than usual" for these dates (negative: more than usual). Null when Google shows no badge. */
  deal_pct: number | null;
  /** Google's nightly price with taxes and fees, when it sent one. */
  nightly_with_taxes_cents?: number | null;
  /** Google's place ids, for map links. */
  fid?: string | null;
  kgmid?: string | null;
  latitude: number | null;
  longitude: number | null;
  check_in: string;
  check_out: string;
}

export interface StaySearch {
  query: string;
  check_in: string;
  check_out: string;
  adults: number;
  currency?: string;
  sort?: "RELEVANCE" | "LOWEST_PRICE" | "HIGHEST_RATING" | "MOST_REVIEWED";
  /** Hotels only, or vacation rentals only. Default: both. */
  property_type?: "HOTELS" | "VACATION_RENTALS";
  max_results?: number;
}

function validate(s: { check_in: string; check_out: string; adults: number }) {
  if (!isDate(s.check_in) || !isDate(s.check_out) || s.check_out <= s.check_in) throw new InvalidInput("check_out must be after check_in (YYYY-MM-DD)");
  if (!(s.adults >= 1 && s.adults <= 12)) throw new InvalidInput("adults must be 1–12");
}

interface StaysHotel {
  name: string;
  entity_key: string;
  display_price: number | null;
  currency?: string;
  star_class?: number | null;
  overall_rating?: number | null;
  review_count?: number | null;
  amenities?: string[];
  deal_pct?: number | null;
  display_price_with_taxes?: number | null;
  fid?: string | null;
  kgmid?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

function toOption(h: StaysHotel, check_in: string, check_out: string, currency: string): StayOption {
  const nights = daysBetween(check_in, check_out);
  const nightly = typeof h.display_price === "number" ? Math.round(h.display_price * 100) : null;
  return {
    key: h.entity_key,
    name: cleanName(h.name),
    nightly_cents: nightly,
    total_cents: nightly === null ? null : nightly * nights,
    nights,
    currency: h.currency ?? currency,
    stars: h.star_class ?? null,
    rating: h.overall_rating ?? null,
    reviews: h.review_count ?? null,
    amenities: h.amenities ?? [],
    deal_pct: h.deal_pct ?? null,
    nightly_with_taxes_cents: typeof h.display_price_with_taxes === "number" ? Math.round(h.display_price_with_taxes * 100) : null,
    fid: h.fid ?? null,
    kgmid: h.kgmid ?? null,
    latitude: h.latitude ?? null,
    longitude: h.longitude ?? null,
    check_in,
    check_out,
  };
}

export function parseStays(json: unknown, check_in: string, check_out: string, currency = "USD"): StayOption[] {
  const data = json as { success?: boolean; hotels?: StaysHotel[]; hotel?: StaysHotel; error?: string | { type?: string; message?: string } };
  if (!data || data.success === false) {
    const e = data?.error;
    throw new Error(`stays: ${typeof e === "string" ? e : (e?.message ?? e?.type ?? "search failed")}`);
  }
  const hotels = data.hotels ?? (data.hotel ? [data.hotel] : []);
  return hotels.filter((h) => h?.entity_key && h.name).map((h) => toOption(h, check_in, check_out, currency));
}

export async function searchStays(deps: Pick<Deps, "tools">, s: StaySearch): Promise<StayOption[]> {
  validate(s);
  if (!s.query.trim()) throw new InvalidInput("query is required");
  const args = [
    "search",
    s.query,
    "--check-in",
    s.check_in,
    "--check-out",
    s.check_out,
    "--adults",
    String(s.adults),
    "--currency",
    s.currency ?? "USD",
    "--max-results",
    String(Math.min(25, s.max_results ?? 25)),
    "--format",
    "json",
  ];
  if (s.sort) args.push("--sort-by", s.sort);
  if (s.property_type) args.push("--property-type", s.property_type);
  return parseStays(await deps.tools.json("stays", args), s.check_in, s.check_out, s.currency);
}

export async function stayDetails(deps: Pick<Deps, "tools">, s: { key: string; check_in: string; check_out: string; currency?: string }): Promise<unknown> {
  validate({ ...s, adults: 1 });
  return deps.tools.json("stays", ["details", s.key, "--check-in", s.check_in, "--check-out", s.check_out, "--currency", s.currency ?? "USD", "--format", "json"]);
}

export interface StayWatchParams {
  query: string;
  pairs: { check_in: string; check_out: string }[];
  adults: number;
  currency?: string;
  /** Hotel keys to always price (for two adults, looked up one by one if the search misses them) and to alert on. */
  shortlist?: string[];
}

/** Which of those decide what a hotel's price means; more dates or shortlisted hotels don't. */
export const STAY_TERMS = ["adults", "currency"];

export const staySeries = (key: string, check_in: string, check_out: string) => `${key}|${check_in}|${check_out}`;

export function parseStaySeries(series: string): { key: string; check_in: string; check_out: string } | null {
  const [key, check_in, check_out] = series.split("|");
  return key && isDate(check_in) && isDate(check_out) ? { key, check_in, check_out } : null;
}

/** Whom the price of a hotel looked up on its own is for: the tool has no option for the party's size, and Google assumes two. */
const LOOKUP_ADULTS = 2;

/** Pause between hotel searches, and the longest it grows to when Google says to slow down (HTTP 429). */
const GAP_MS = 1000;
const MAX_GAP_MS = 16_000;
/** This many "slow down" answers in a row ends the check; what it found is kept and the rest waits for the next one. */
const GIVE_UP_AFTER = 4;

/**
 * One quote per hotel per (check-in, check-out): the stay's total at Google's
 * nightly price. Only shortlisted hotels can alert; the rest are recorded
 * quietly for the trip ranking. Check-ins that are over aren't searched.
 */
export function stayProvider(deps: Pick<Deps, "tools" | "sleep" | "log" | "now" | "timeZone">): Provider {
  return async (raw) => {
    const p = raw as unknown as StayWatchParams;
    const shortlist = new Set(p.shortlist ?? []);
    const quotes: Quote[] = [];
    const errors: string[] = [];
    const failed: string[] = [];
    const unpriced = new Set<string>();
    let calls = 0;
    let gap = GAP_MS;
    let refused = 0;
    /** Run one search after the pause, noting a failure instead of throwing. */
    const ask = async (what: string, covers: string, search: () => Promise<StayOption[]>): Promise<StayOption[]> => {
      if (refused >= GIVE_UP_AFTER) {
        failed.push(covers);
        return [];
      }
      try {
        if (calls++ > 0) await deps.sleep(gap);
        const found = await search();
        refused = 0;
        return found;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${what}: ${msg}`);
        failed.push(covers);
        if (/\b429\b/.test(msg)) {
          refused++;
          gap = Math.min(MAX_GAP_MS, gap * 2);
        }
        return [];
      }
    };
    const pairs = p.pairs.filter((x) => x.check_in >= today(deps));
    if (p.pairs.length && !pairs.length) throw new NothingToCheck(DATES_PASSED);
    for (const pair of pairs) {
      const seen = new Set<string>();
      const push = (o: StayOption) => {
        if (seen.has(o.key)) return;
        seen.add(o.key);
        quotes.push({
          series: staySeries(o.key, pair.check_in, pair.check_out),
          label: `${o.name}, ${shortDate(pair.check_in)} (${o.nights} nights)`,
          price_cents: o.total_cents,
          currency: o.currency,
          detail: o,
          quiet: !shortlist.has(o.key),
        });
      };
      for (const o of await ask(`${p.query} ${pair.check_in}`, `${pair.check_in}|${pair.check_out}`, () => searchStays(deps, { query: p.query, ...pair, adults: p.adults, currency: p.currency }))) push(o);
      for (const key of shortlist) {
        if (seen.has(key)) continue;
        if (p.adults !== LOOKUP_ADULTS) {
          unpriced.add(key);
          continue;
        }
        for (const o of await ask(`${key} ${pair.check_in}`, staySeries(key, pair.check_in, pair.check_out), async () => parseStays(await stayDetails(deps, { key, ...pair, currency: p.currency }), pair.check_in, pair.check_out, p.currency))) push(o);
      }
    }
    if (unpriced.size)
      deps.log?.(`  not in every search, so left unpriced there: ${[...unpriced].join(", ")}. Looking a hotel up on its own gives the price for ${LOOKUP_ADULTS}, not for ${p.adults} adults`);
    if (quotes.length === 0 && errors.length > 0) throw new Error(errors.slice(0, 3).join("; "));
    if (errors.length) deps.log?.(`  ${errors.length} stay searches failed${refused >= GIVE_UP_AFTER ? "; Google asked to slow down, so the rest waits for the next check" : ""}: ${errors[0]}`);
    return { provider: "stays", quotes, failed, searches: pairs.length };
  };
}

/** Listing titles sometimes start with a scraped price ("110Night Sep/Oct …", "$95/night …"). */
export function cleanName(name: string): string {
  return name.replace(/^(?:\$\d+\s*\/?\s*night|\d+night)\b[\s,:-]*/i, "").trim() || name;
}
