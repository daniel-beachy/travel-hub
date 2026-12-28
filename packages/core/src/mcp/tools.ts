import {
  dismissAlert,
  getWatch,
  InvalidInput,
  listAlerts,
  listSeries,
  listSeriesTargets,
  listWatches,
  patternCovers,
  pricesSince,
  seriesHistory,
  setPaused,
  setSeriesTarget,
  setTarget,
} from "@travel-hub/watch";
import { answerQuestion, askQuestion, FINDING_KINDS, FINDING_STATUSES, finishRun, getPeople, handleNote, PRIORITIES, ROLES, RUN_STATUSES, setPeople, setPick, startRun } from "../agency.ts";
import { BOOKING_KINDS, type BookingInput, listBookings, paidCents, saveBooking, tripPlan } from "../bookings.ts";
import { changesSince } from "../changes.ts";
import { type CheckRun, checkAndNotify } from "../check.ts";
import { isDate, shortDate, today } from "../dates.ts";
import { type DealRating, rateDeal } from "../deals.ts";
import { type Deps, NAMESPACE } from "../deps.ts";
import { agencyContext, hubHealth } from "../desk.ts";
import { getPassportCountry, saveEntryRule, setPassportCountry } from "../entryRules.ts";
import { getHotelProfile, type HotelProfilePatch, saysAllInclusive, setHotelFeedback, setHotelProfile, VERDICTS, type Verdict } from "../hotels.ts";
import { type TripOverview, tripOverview } from "../overview.ts";
import { savePageWatch } from "../pages.ts";
import { brief, briefDeal, briefStay, hotelCard } from "../present.ts";
import { DEFAULT_MAX_LAYOVER_HOURS, flightDates, layoverOk, type MaxStops, searchFlightsWithInsights } from "../providers/flights.ts";
import { searchStays, stayDetails } from "../providers/stays.ts";
import { sendAgentPush } from "../push.ts";
import { allWork, getWorkRules, tripWork, WORK_LEVELS } from "../work.ts";
import { watchFreshness } from "../ratings.ts";
import type { RankedTrip, RankOptions } from "../ranking.ts";
import { ACTIVITIES, decidePackingProposal, loadPacking, markPacking, savePackingDebrief, setPackingFiles, setPackingOptions } from "../packing.ts";
import { raiseFinding } from "../urgent.ts";
import { answerReadiness, loadReadiness, settleFinding } from "../readiness.ts";
import { DEFAULT_DEAL_PCT, getTrip, type HotelInfo, listTrips, MEALS, type Meals, saveTrip, type TripStatus, tripOwner } from "../trips.ts";

export interface McpContext {
  deps: Deps;
  /** Server status for the dashboard and Claude: schedule, notifier, Python tools. */
  status?: () => Promise<Record<string, unknown>>;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  openWorld?: boolean;
  run(ctx: McpContext, args: Record<string, unknown>): Promise<unknown>;
}

// ---------- argument helpers ----------

function str(args: Record<string, unknown>, name: string, required: true): string;
function str(args: Record<string, unknown>, name: string, required?: false): string | undefined;
function str(args: Record<string, unknown>, name: string, required = false): string | undefined {
  const v = args[name];
  if (v === undefined || v === null || v === "") {
    if (required) throw new InvalidInput(`${name} is required`);
    return undefined;
  }
  if (typeof v !== "string" && typeof v !== "number") throw new InvalidInput(`${name} must be a string`);
  return String(v).trim();
}

function list(args: Record<string, unknown>, name: string, required = false): string[] {
  const v = args[name];
  if (v === undefined || v === null || v === "") {
    if (required) throw new InvalidInput(`${name} is required`);
    return [];
  }
  const items = Array.isArray(v) ? v.map(String) : String(v).split(",");
  return items.map((s) => s.trim()).filter(Boolean);
}

function airports(args: Record<string, unknown>, name: string): string[] {
  const codes = list(args, name, true).map((s) => s.toUpperCase());
  for (const c of codes) if (!/^[A-Z]{3}$/.test(c)) throw new InvalidInput(`${name}: "${c}" is not a 3-letter airport code (find_airports can look one up)`);
  return codes;
}

function int(args: Record<string, unknown>, name: string, fallback: number, min: number, max: number): number {
  const v = args[name];
  if (v === undefined || v === null) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new InvalidInput(`${name} must be a whole number from ${min} to ${max}`);
  return n;
}

function date(args: Record<string, unknown>, name: string, required: true): string;
function date(args: Record<string, unknown>, name: string, required?: false): string | undefined;
function date(args: Record<string, unknown>, name: string, required = false): string | undefined {
  const v = str(args, name, required as true);
  if (v !== undefined && !isDate(v)) throw new InvalidInput(`${name} must be a date YYYY-MM-DD`);
  return v;
}

function stops(args: Record<string, unknown>): MaxStops {
  const v = args.max_stops;
  if (v === undefined || v === null) return "ANY";
  const s = String(v).toUpperCase();
  if (s === "ANY" || s === "0" || s === "1" || s === "2+") return s;
  if (s === "2") return "2+";
  throw new InvalidInput('max_stops must be "ANY", 0, 1 or "2+"');
}

function bool(args: Record<string, unknown>, name: string, fallback: boolean): boolean {
  const v = args[name];
  return v === undefined || v === null ? fallback : v === true || v === "true";
}

const tripArg = { type: ["string", "integer"], description: "Trip id or slug (list_trips)" };

// ---------- result shapes for Claude ----------

/** Look up the deal ratings and hotel cards an overview already computed. */
function overviewLookups(o: TripOverview) {
  const fare = new Map<string, DealRating | null>();
  for (const l of o.legs) for (const f of l.fares) fare.set(f.series, f.deal);
  const hotel = new Map<string, TripOverview["stays"][number]["hotels"][number]>();
  for (const s of o.stays) for (const h of s.hotels) hotel.set(`${s.id}|${h.key}`, h);
  return {
    fareDeal: (series: string) => fare.get(series) ?? null,
    hotel: (stayId: string, key: string) => hotel.get(`${stayId}|${key}`),
  };
}

function briefRanked(r: RankedTrip, travelers: number, look: ReturnType<typeof overviewLookups>) {
  return {
    total_cents: r.total_cents,
    nights: r.nights,
    per_night_cents: r.per_night_cents,
    places: r.places,
    breakdown: r.breakdown,
    legs: r.legs.map((l) => ({
      leg: l.label,
      route: `${l.from}→${l.to}`,
      date: l.date,
      fare_cents: l.fare_cents,
      bag_cents: l.bag_cents,
      booked_id: l.booked_id ?? null,
      ...brief(l.option, travelers),
      deal: briefDeal(look.fareDeal(`${l.from}-${l.to}-${l.date}`)),
    })),
    stays: r.stays.map((s) => {
      const h = look.hotel(s.stay_id, s.hotel.key);
      return {
        stay: s.label,
        check_in: s.check_in,
        check_out: s.check_out,
        nights: s.nights,
        hotel: briefStay(s.hotel),
        deal: briefDeal(h?.prices[`${s.check_in}|${s.check_out}`]?.deal),
        meals: s.meals,
        taxes_cents: s.taxes_cents,
        taxes_source: s.taxes_source,
        food_cents: s.food_cents,
        ground_cents: s.ground_cents,
        transfers: s.transfers,
        links: h?.links,
        profile: h?.profile ? { offerings: h.profile.offerings, pros: h.profile.pros, cons: h.profile.cons, bed: h.profile.bed, location: h.profile.location, notes: h.profile.notes, owners_feedback: h.profile.feedback } : null,
        refundable_cents: s.refundable_cents,
        refundable: s.refundable,
        booked_id: s.booked_id ?? null,
        alternatives: s.alternatives,
      };
    }),
    home: r.home,
    key: r.key,
  };
}

function rankOptions(args: Record<string, unknown>): RankOptions {
  const from = list(args, "from").map((s) => s.toUpperCase());
  return {
    limit: int(args, "limit", 5, 1, 30),
    from: from.length ? from : undefined,
    min_nights: args.min_nights === undefined ? undefined : int(args, "min_nights", 1, 1, 60),
    max_nights: args.max_nights === undefined ? undefined : int(args, "max_nights", 30, 1, 60),
    hotel: str(args, "hotel"),
    nonstop: bool(args, "nonstop", false),
    leave_from: date(args, "leave_from"),
    leave_to: date(args, "leave_to"),
    home_by: date(args, "home_by"),
    sort: str(args, "sort") === "total" ? "total" : "per_night",
  };
}

function summarizeRun(run: CheckRun) {
  return {
    checked: run.outcomes,
    new_alerts: [...run.alerts, ...run.trip_alerts, ...run.deal_alerts, ...run.booking_alerts, ...run.page_alerts].map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message })),
    push: run.push,
  };
}

// ---------- tools ----------

export const TOOLS: Tool[] = [
  {
    name: "search_flights",
    description:
      "Live Google Flights search for one-way fares on one date. Accepts several origins and destinations (searched pair by pair, up to 6 pairs). Prices are the total for all passengers, cheapest first. " +
      `Fares with a layover over ${DEFAULT_MAX_LAYOVER_HOURS} hours are left out unless max_layover_hours says otherwise. ` +
      "Each route also gives Google's typical price range for that route at that time of year (google_typical, whole party) and a deal rating of the cheapest fare against it.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: ["string", "array"], items: { type: "string" }, description: "Origin airport code(s), e.g. SEA or [PDX, SEA]" },
        to: { type: ["string", "array"], items: { type: "string" }, description: "Destination airport code(s)" },
        date: { type: "string", description: "YYYY-MM-DD" },
        passengers: { type: "integer", description: "Adults (default 2)" },
        max_stops: { type: ["string", "integer"], description: 'ANY (default), 0, 1 or "2+"' },
        airlines: { type: "array", items: { type: "string" }, description: "Only these airline codes" },
        depart_window: { type: "string", description: 'Departure hours, e.g. "6-20"' },
        limit: { type: "integer", description: "Options per route (default 5)" },
        max_layover_hours: { type: ["number", "null"], description: `Skip fares with a longer layover (default ${DEFAULT_MAX_LAYOVER_HOURS}); null for no limit` },
      },
      required: ["from", "to", "date"],
    },
    readOnly: true,
    openWorld: true,
    async run({ deps }, args) {
      const from = airports(args, "from");
      const to = airports(args, "to");
      const d = date(args, "date", true);
      const passengers = int(args, "passengers", 2, 1, 9);
      const limit = int(args, "limit", 5, 1, 15);
      const maxLayover = args.max_layover_hours === null ? null : args.max_layover_hours === undefined ? DEFAULT_MAX_LAYOVER_HOURS : Number(args.max_layover_hours);
      const pairs = from.flatMap((f) => to.filter((t) => t !== f).map((t) => [f, t] as const));
      if (pairs.length > 6) throw new InvalidInput("Up to 6 origin × destination pairs per call");
      const routes = [];
      for (const [i, [f, t]] of pairs.entries()) {
        if (i > 0) await deps.sleep(700);
        try {
          const { options: all, insights } = await searchFlightsWithInsights(deps, { from: f, to: t, date: d, passengers, max_stops: stops(args), airlines: list(args, "airlines"), depart_window: str(args, "depart_window") });
          const options = all.filter((o) => layoverOk(o, maxLayover));
          const cheapest = options[0];
          routes.push({
            route: `${f}→${t}`,
            date: d,
            options_found: options.length,
            skipped_for_layovers: all.length - options.length,
            google_typical: insights ? { low_cents: insights.low_cents, high_cents: insights.high_cents, usual_cents: insights.usual_cents } : null,
            cheapest_deal:
              cheapest && insights
                ? briefDeal(rateDeal({ price_cents: cheapest.price_cents, currency: cheapest.currency, unit: passengers > 1 ? ` for ${passengers}` : "", google: { kind: "range", low_cents: insights.low_cents, high_cents: insights.high_cents, usual_cents: insights.usual_cents } }))
                : null,
            options: options.slice(0, limit).map((o) => brief(o, passengers)),
          });
        } catch (err) {
          routes.push({ route: `${f}→${t}`, date: d, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return { passengers, routes };
    },
  },
  {
    name: "flight_dates",
    description:
      "Cheapest one-way fare per day across a date window, from Google Flights' date grid. Use it to compare dates. Up to 4 origin × destination pairs and 62 days. Grid prices can lag live search slightly; confirm a chosen day with search_flights.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: ["string", "array"], items: { type: "string" } },
        to: { type: ["string", "array"], items: { type: "string" } },
        start: { type: "string", description: "First date, YYYY-MM-DD" },
        end: { type: "string", description: "Last date, YYYY-MM-DD" },
        passengers: { type: "integer", description: "Adults (default 2)" },
        max_stops: { type: ["string", "integer"] },
      },
      required: ["from", "to", "start", "end"],
    },
    readOnly: true,
    openWorld: true,
    async run({ deps }, args) {
      const from = airports(args, "from");
      const to = airports(args, "to");
      const start = date(args, "start", true);
      const end = date(args, "end", true);
      const passengers = int(args, "passengers", 2, 1, 9);
      const pairs = from.flatMap((f) => to.filter((t) => t !== f).map((t) => [f, t] as const));
      if (pairs.length > 4) throw new InvalidInput("Up to 4 origin × destination pairs per call");
      const routes = [];
      for (const [i, [f, t]] of pairs.entries()) {
        if (i > 0) await deps.sleep(700);
        try {
          const days = await flightDates(deps, { from: f, to: t, start, end, passengers, max_stops: stops(args) });
          const cheapest = days.reduce<(typeof days)[number] | null>((m, d) => (!m || d.price_cents < m.price_cents ? d : m), null);
          routes.push({ route: `${f}→${t}`, cheapest, days: days.map((d) => ({ date: d.date, day: shortDate(d.date), price_cents: d.price_cents })) });
        } catch (err) {
          routes.push({ route: `${f}→${t}`, error: err instanceof Error ? err.message : String(err) });
        }
      }
      return { passengers, routes };
    },
  },
  {
    name: "compare_destinations",
    description:
      "Where is cheapest to fly? For each destination, the cheapest one-way fare and its day across a window, from one or more origins. Up to 10 destinations. For return fares, call again the other way.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: ["string", "array"], items: { type: "string" } },
        to: { type: "array", items: { type: "string" }, description: "Candidate destination airports" },
        start: { type: "string" },
        end: { type: "string" },
        passengers: { type: "integer", description: "Adults (default 2)" },
        max_stops: { type: ["string", "integer"] },
      },
      required: ["from", "to", "start", "end"],
    },
    readOnly: true,
    openWorld: true,
    async run({ deps }, args) {
      const from = airports(args, "from");
      const to = airports(args, "to");
      if (to.length > 10 || from.length * to.length > 20) throw new InvalidInput("Up to 10 destinations and 20 pairs per call");
      const start = date(args, "start", true);
      const end = date(args, "end", true);
      const passengers = int(args, "passengers", 2, 1, 9);
      const results = [];
      let i = 0;
      for (const t of to) {
        let best: { from: string; date: string; price_cents: number } | null = null;
        const errors: string[] = [];
        for (const f of from) {
          if (f === t) continue;
          if (i++ > 0) await deps.sleep(700);
          try {
            for (const d of await flightDates(deps, { from: f, to: t, start, end, passengers, max_stops: stops(args) })) {
              if (!best || d.price_cents < best.price_cents) best = { from: f, date: d.date, price_cents: d.price_cents };
            }
          } catch (err) {
            errors.push(`${f}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        results.push({ to: t, cheapest: best, ...(errors.length ? { errors } : {}) });
      }
      results.sort((a, b) => (a.cheapest?.price_cents ?? Number.POSITIVE_INFINITY) - (b.cheapest?.price_cents ?? Number.POSITIVE_INFINITY));
      return { passengers, window: { start, end }, destinations: results };
    },
  },
  {
    name: "search_stays",
    description:
      "Live Google Hotels search: hotels, resorts and vacation rentals for a place and dates (up to 25). nightly_cents is Google's nightly price, usually before taxes; nightly_with_taxes_cents includes taxes and fees when Google gives it; total_cents = nightly × nights. " +
      "deal_pct is Google's \"N% less than usual\" for these dates (null: no badge). Use the key with stay_details, set_hotel_info or a trip's stay shortlist.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: 'A place or hotel name, e.g. "Lisbon" or "hotels near Belém Tower"' },
        check_in: { type: "string" },
        check_out: { type: "string" },
        adults: { type: "integer", description: "Default 2" },
        sort: { type: "string", enum: ["RELEVANCE", "LOWEST_PRICE", "HIGHEST_RATING", "MOST_REVIEWED"] },
        property_type: { type: "string", enum: ["HOTELS", "VACATION_RENTALS"], description: "Default: both" },
        min_rating: { type: "number", description: "Drop results rated below this (e.g. 4.3)" },
        min_stars: { type: "integer" },
      },
      required: ["query", "check_in", "check_out"],
    },
    readOnly: true,
    openWorld: true,
    async run({ deps }, args) {
      const sort = str(args, "sort") as "RELEVANCE" | "LOWEST_PRICE" | "HIGHEST_RATING" | "MOST_REVIEWED" | undefined;
      const results = await searchStays(deps, {
        query: str(args, "query", true),
        check_in: date(args, "check_in", true),
        check_out: date(args, "check_out", true),
        adults: int(args, "adults", 2, 1, 12),
        sort,
        property_type: str(args, "property_type") as "HOTELS" | "VACATION_RENTALS" | undefined,
      });
      const minRating = args.min_rating === undefined ? null : Number(args.min_rating);
      const minStars = args.min_stars === undefined ? null : Number(args.min_stars);
      const kept = results.filter((h) => (minRating === null || (h.rating ?? 0) >= minRating) && (minStars === null || (h.stars ?? 0) >= minStars));
      return { count: kept.length, stays: kept.map(briefStay) };
    },
  },
  {
    name: "stay_details",
    description:
      "One hotel from search_stays, for given dates: rooms and rates by booking site (with cancellation terms, breakfast_included and includes_taxes_and_fees where Google says), description, amenities, " +
      "photo/map/review links, and the hub's research profile (set_hotel_info). Google rarely says the bed type (rooms are usually just \"Standard Room\"), so record beds in the profile. " +
      "description_says_all_inclusive is a hint from Google's description; confirm before setting meals.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string", description: "Hotel key from search_stays" }, check_in: { type: "string" }, check_out: { type: "string" } },
      required: ["key", "check_in", "check_out"],
    },
    readOnly: true,
    openWorld: true,
    async run({ deps }, args) {
      type Details = { hotel?: Record<string, unknown> & { rooms?: { name: string; description?: string | null; bed_config?: string | null; max_occupancy?: number | null; rates?: Record<string, unknown>[] }[] } };
      const q = { key: str(args, "key", true), check_in: date(args, "check_in", true), check_out: date(args, "check_out", true) };
      let json = (await stayDetails(deps, q)) as Details;
      let retried = false;
      // Google sometimes answers with an empty shell (no name, no rooms), often when it's rate-limiting. One retry usually fills it.
      if (!json.hotel?.name && !json.hotel?.rooms?.length) {
        retried = true;
        await deps.sleep(3000);
        json = (await stayDetails(deps, q)) as Details;
      }
      const h = json.hotel ?? {};
      const empty = !h.name && !h.rooms?.length;
      return {
        ...(empty ? { note: `Google returned no details for this hotel${retried ? " twice" : ""}. Try again in a few minutes, or other dates; search_stays still prices it.` } : {}),
        name: h.name,
        address: h.address,
        star_class: h.star_class,
        overall_rating: h.overall_rating,
        review_count: h.review_count,
        nightly_from: h.display_price,
        check_in_time: h.check_in_time,
        check_out_time: h.check_out_time,
        amenities: h.amenities,
        description: h.description,
        description_says_all_inclusive: saysAllInclusive(h.description as string | undefined),
        nearby: h.nearby,
        rooms: (h.rooms ?? []).slice(0, 12).map((r) => ({
          name: r.name,
          ...(r.description ? { description: r.description } : {}),
          ...(r.bed_config ? { bed_config: r.bed_config } : {}),
          ...(r.max_occupancy ? { max_occupancy: r.max_occupancy } : {}),
          rates: (r.rates ?? []).slice(0, 4).map(({ deeplink_url: _drop, ...rest }) => rest),
        })),
        ...hotelCard({ key: q.key, name: String(h.name ?? ""), fid: h.fid as string | undefined }, undefined, await getHotelProfile(deps.db, q.key)),
      };
    },
  },
  {
    name: "find_airports",
    description: "Look up airport codes by city or airport name.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    readOnly: true,
    async run({ deps }, args) {
      const text = await deps.tools.text("fli", ["airports", str(args, "query", true)]);
      return { text: text.trim().slice(0, 4000) };
    },
  },
  {
    name: "list_trips",
    description: "Saved trips, with status and the cheapest whole-trip total found so far.",
    inputSchema: { type: "object", properties: { include_archived: { type: "boolean" } } },
    readOnly: true,
    async run({ deps }, args) {
      const trips = await listTrips(deps.db, { includeArchived: bool(args, "include_archived", false) });
      return {
        trips: trips.map((t) => ({
          id: t.id,
          slug: t.slug,
          name: t.name,
          status: t.status,
          legs: t.spec.legs.map((l) => `${l.label}: ${l.from.join("/")}→${l.to.join("/")} ${l.dates.from}${l.dates.to !== l.dates.from ? `..${l.dates.to}` : ""}`),
          best_total_cents: t.best_total_cents,
          best_at: t.best_at,
        })),
      };
    },
  },
  {
    name: "trip_overview",
    description:
      "One saved trip: its spec, the best door-to-door combinations with full breakdowns (flights with stops, layovers and times; bags, transfers, hotel, taxes, food), sorted by cost per night away (or by total), the cheapest option for each trip length, the date grid (cheapest total per first-leg date and origin), each leg's current fare per route and day, the shortlisted hotels' prices per \"check_in|check_out\", hotels off the shortlist that are far under their usual price, and recent alerts. " +
      "Every fare and hotel price carries a deal rating: verdict (great, good, typical, high, unknown), under_usual_pct (vs Google's usual price, else its own median) and a one-line summary (Google's season-aware typical range or \"less than usual\", the hub's own history, nearby dates). " +
      "older_seen_at on a price: the latest search for it failed, so this is the price seen then; after two days it stops counting (price null, listed in missing_prices). " +
      "Hotels carry links for photos and reviews (google_photos, google_maps, tripadvisor) and their research profile (set_hotel_info). Ranking options narrow the result.",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        limit: { type: "integer", description: "Combinations to return (default 5)" },
        from: { type: "array", items: { type: "string" }, description: "Only these first-leg origins" },
        leave_from: { type: "string", description: "First flight on or after this day (YYYY-MM-DD)" },
        leave_to: { type: "string", description: "First flight on or before this day" },
        home_by: { type: "string", description: "Last flight lands on or before this day" },
        sort: { type: "string", enum: ["per_night", "total"], description: "Default per_night: total ÷ nights away" },
        min_nights: { type: "integer", description: "Override every stay's minimum nights" },
        max_nights: { type: "integer" },
        hotel: { type: "string", description: "Price every stay at this hotel key" },
        nonstop: { type: "boolean", description: "Use the cheapest nonstop where one exists" },
        include_fares: { type: "boolean", description: "Include every leg's fare per route and day (default true)" },
      },
      required: ["trip"],
    },
    readOnly: true,
    async run({ deps }, args) {
      const o = await tripOverview(deps, str(args, "trip", true), rankOptions(args));
      const t = o.trip;
      const look = overviewLookups(o);
      const pricesBrief = (prices: TripOverview["stays"][number]["hotels"][number]["prices"]) =>
        Object.fromEntries(
          Object.entries(prices).map(([dates, p]) => [
            dates,
            { total_cents: p.total_cents, nightly_cents: p.nightly_cents, nightly_with_taxes_cents: p.nightly_with_taxes_cents, nights: p.nights, low_cents: p.low_cents, older_seen_at: p.older_seen_at ?? undefined, deal: briefDeal(p.deal) },
          ]),
        );
      return {
        trip: { id: t.id, slug: t.slug, name: t.name, status: t.status, notes: t.notes, spec: t.spec },
        alerts_config: { push: t.spec.alerts?.push ?? "all", deal_pct: t.spec.alerts?.deal_pct === undefined ? DEFAULT_DEAL_PCT : t.spec.alerts.deal_pct },
        cheapest: o.ranking.options.map((r) => briefRanked(r, t.spec.travelers, look)),
        combinations_priced: o.ranking.combinations,
        by_length: o.ranking.by_length,
        tiers: o.tiers.map((tier) => ({
          tier: tier.id,
          label: tier.label,
          hotels: tier.hotels,
          best: tier.best ? briefRanked(tier.best, t.spec.travelers, look) : null,
          picks: tier.picks?.map((p) => ({ stay_id: p.stay_id, hotel_key: p.hotel_key, headline: p.headline, score: p.score, turned_down_by: p.turned_down_by.length ? p.turned_down_by : undefined })),
        })),
        date_grid: o.ranking.grid,
        missing_prices: o.ranking.missing,
        notes: o.ranking.notes,
        checked_at: o.ranking.checked_at,
        fares: bool(args, "include_fares", true)
          ? o.legs.map((l) => ({
              leg: l.label,
              watch_id: l.watch?.id ?? null,
              last_checked_at: l.watch?.last_checked_at ?? null,
              last_error: l.watch?.last_error ?? null,
              by_day: l.fares.map((f) => ({
                route: `${f.from}→${f.to}`,
                date: f.date,
                price_cents: f.price_cents,
                low_cents: f.low_cents,
                older_seen_at: f.older_seen_at ?? undefined,
                airlines: f.best?.airlines,
                stops: f.best?.stops,
                nonstop_cents: f.best_nonstop?.price_cents ?? null,
                deal: briefDeal(f.deal),
              })),
            }))
          : undefined,
        stays: o.stays.map((s) => {
          const spec = t.spec.stays.find((x) => x.id === s.id);
          const bestDeal = (h: (typeof s.hotels)[number]) =>
            Object.entries(h.prices)
              .filter(([, p]) => p.deal?.under_usual_pct !== null && p.deal?.under_usual_pct !== undefined)
              .sort(([, a], [, b]) => b.deal!.under_usual_pct! - a.deal!.under_usual_pct!)[0];
          return {
            stay: s.label,
            id: s.id,
            watch_id: s.watch?.id ?? null,
            last_checked_at: s.watch?.last_checked_at ?? null,
            hotels_seen: s.hotels.length,
            booked: s.booking ? { id: s.booking.id, hotel: s.booking.title, hotel_key: s.booking.hotel_key, check_in: s.booking.starts, check_out: s.booking.ends, paid_cents: paidCents(t.spec, s.booking), price_cents: s.booking.price_cents, currency: s.booking.currency, meals: s.booking.meals, refundable_until: s.booking.refundable_until } : null,
            refundable: spec?.refundable ?? false,
            shortlisted: s.hotels
              .filter((h) => h.shortlisted)
              .map((h) => ({
                key: h.key,
                name: h.name,
                rating: h.rating,
                stars: h.stars,
                meals: spec?.hotels?.[h.key]?.meals ?? null,
                hotel_note: spec?.hotels?.[h.key]?.note ?? null,
                links: h.links,
                profile: h.profile ? { offerings: h.profile.offerings, pros: h.profile.pros, cons: h.profile.cons, bed: h.profile.bed, location: h.profile.location, notes: h.profile.notes, owners_feedback: h.profile.feedback } : null,
                ruled_out: h.ruled_out || undefined,
                booked: h.booked || undefined,
                refundable_pct: spec?.hotels?.[h.key]?.refundable_pct ?? null,
                prices: pricesBrief(h.prices),
              })),
            deals_off_shortlist: s.hotels
              .filter((h) => !h.shortlisted && h.meets_filters)
              .map((h) => ({ h, best: bestDeal(h) }))
              .filter((x) => x.best && x.best[1].deal!.under_usual_pct! >= 10)
              .sort((a, b) => b.best![1].deal!.under_usual_pct! - a.best![1].deal!.under_usual_pct!)
              .slice(0, 6)
              .map(({ h, best }) => ({
                key: h.key,
                name: h.name,
                rating: h.rating,
                stars: h.stars,
                check_in: best![0].split("|")[0],
                check_out: best![0].split("|")[1],
                nights: best![1].nights,
                nightly_cents: best![1].nightly_cents,
                nightly_with_taxes_cents: best![1].nightly_with_taxes_cents,
                deal: briefDeal(best![1].deal),
                links: h.links,
              })),
          };
        }),
        alerts: o.alerts.slice(0, 10).map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message, created_at: a.created_at })),
        plan: {
          bookings: o.plan.bookings.map((b) => ({ id: b.id, kind: b.kind, title: b.title, starts: b.starts, ends: b.ends, price_cents: b.price_cents, currency: b.currency, trip_price_cents: b.trip_price_cents ?? undefined, refundable_until: b.refundable_until, leg_id: b.leg_id, stay_id: b.stay_id })),
          checks: o.plan.checks,
          deadlines: o.plan.deadlines,
        },
      };
    },
  },
  {
    name: "changes_since",
    description:
      "What changed in the watched prices since a time (e.g. the last time you looked): new lows (below everything recorded before then), moves of min_move_pct or more either way, hotels and dates first priced since, prices that disappeared, the deepest current deals, and every alert raised since (pushed or not). " +
      "Covers every fare and every hotel the trip's watches record, not only the shortlist. Each item has its deal rating; fares have stops, layover minutes, times and flight numbers; hotel stays have nightly prices (with taxes where Google gives them); the hotels themselves (rating, shortlist and filter flags, meals, photo/map/review links, research profile) are listed once in `hotels` by key. " +
      "Built for a daily watcher: call it with the time of your previous run, judge, then send_push only what's worth Dan's attention.",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: 'ISO time ("2026-12-11T13:00:00Z") or a date (YYYY-MM-DD, midnight UTC)' },
        trip: { ...tripArg, description: "Trip id or slug; omit for every trip being planned" },
        min_move_pct: { type: "number", description: "Smallest move to list in moves, percent (default 5)" },
        limit: { type: "integer", description: "Items per list (default 10, max 50)" },
        hotels: { type: "string", enum: ["all", "filtered", "shortlist"], description: "all (default): every hotel recorded; filtered: those meeting the stay's rating and star filters; shortlist: shortlisted only" },
      },
      required: ["since"],
    },
    readOnly: true,
    async run({ deps }, args) {
      const hotels = str(args, "hotels");
      if (hotels !== undefined && !["all", "filtered", "shortlist"].includes(hotels)) throw new InvalidInput("hotels must be all, filtered or shortlist");
      return changesSince(
        deps.db,
        {
          since: str(args, "since", true),
          trip: str(args, "trip"),
          min_move_pct: args.min_move_pct === undefined ? undefined : Number(args.min_move_pct),
          limit: int(args, "limit", 10, 1, 50),
          hotels: hotels as "all" | "filtered" | "shortlist" | undefined,
        },
        deps.now(),
      );
    },
  },
  {
    name: "send_push",
    description:
      "Send one notification to Dan's phone through the hub's ntfy topic (the same channel as the hub's price alerts). For an agent that has judged something worth his attention, e.g. the daily deal watcher. " +
      "Keep it short: a title that says what to do or decide, and a message with the price, the date and why it's good. click opens a link when tapped (a booking page, or the claude:// link of your session). " +
      "The hub keeps the topic in the Keychain; you never need it. Each push is recorded as an agent_push alert. At most 12 per 24 hours.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Up to 120 characters" },
        message: { type: "string", description: "Up to 1500 characters" },
        click: { type: "string", description: "Optional http(s) or claude:// link opened on tap" },
        priority: { type: "integer", description: "1 (min) to 5 (urgent); default 4" },
      },
      required: ["title", "message"],
    },
    readOnly: false,
    openWorld: true,
    async run({ deps }, args) {
      const a = await sendAgentPush(deps, { title: str(args, "title", true), message: str(args, "message", true), click: str(args, "click"), priority: args.priority === undefined ? undefined : int(args, "priority", 4, 1, 5) }, "mcp");
      return { sent: true, alert_id: a.id, at: a.notified_at };
    },
  },
  {
    name: "save_trip",
    description: `Create a trip, or update one (pass trip). Saving creates or updates its watches, which run on a schedule; call check_now to price it right away.
spec: { travelers, currency?, legs: [{ id, label, from: [airports], to: [airports], dates: { from, to }, max_stops?, max_layover_hours?, depart_after?: { CODE: "HH:MM" }, arrive_by?: { CODE: "HH:MM" } }],
  stays: [{ id, label, query, after_leg, before_leg, min_nights?, max_nights?, min_rating?, min_stars?, shortlist?: [hotel keys],
    ground: { AIRPORT: cents for the party each way between that airport and the stay }, ground_notes?: { AIRPORT: how, e.g. "train + taxi, about 1 hour" }, ground_note?,
    tax_pct?: taxes and fees as % of the hotel price, used where Google gives no price with taxes; tax_note?, food_per_day_cents?: food for the party per day where meals aren't included (breakfast-only counts 75%), food_note?,
    hotels?: { HOTEL_KEY: { meals: "all_inclusive" | "breakfast" | "none", note?, ground?: { AIRPORT: cents each way, replacing the stay's for this hotel }, daily_local_cents?: a daily cost this hotel adds (e.g. taxis to a dive shop), daily_local_note?, refundable_pct?, refundable_note? } } (or use set_hotel_info),
    refundable?: true when the owners book refundable here: hotels are priced with their refundable premium where known }],
  a leg's depart_after and arrive_by skip flights you can't make from the stay (local time per airport, e.g. noon where the transfer takes 4 hours); airports without one take any time; with an arrive_by, landing between midnight and 05:00 always counts as too late, and a red-eye that lands from 05:00 on is fine,
  max_layover_hours?: longest layover on any leg in hours (default 8; null for none; legs can override with their own max_layover_hours),
  home_ground?: { AIRPORT: { cents, note } }, bag_fees?: { AIRLINE: cents per traveler per flight }, bag_note?,
  gap_notes?: { LEG_ID: why nothing is priced between that leg and the next, e.g. "staying with family" }, gap_places?: { LEG_ID: place name for those nights, e.g. "Porto" },
  alerts?: { min_drop_cents, min_drop_pct (a new low must beat both), push?: "all" (default) | "important" (only targets, whole-trip changes and failing checks reach the phone; new lows and deals are still recorded for changes_since) | "urgent" (only what can't wait until tomorrow morning: your own send_push, a finding with priority urgent, and a check that has failed for a full day; every price alert is still recorded),
    deal_pct?: alert when any hotel meeting the stay's filters (shortlisted or not) or any fare is this % under its usual price (default ${DEFAULT_DEAL_PCT}; null: off) },
  intervals?: { flights, stays } (minutes) }.
Legs are one-way and in order; a stay sits between two consecutive legs. Pass the whole spec when changing it (read it from trip_overview first).`,
    inputSchema: {
      type: "object",
      properties: {
        trip: { ...tripArg, description: "Omit to create a new trip" },
        name: { type: "string" },
        status: { type: "string", enum: ["planning", "booked", "done", "archived"], description: "Planning trips are watched. A booked trip keeps only the watch of a stay whose booking can still be cancelled for free, until that date; done and archived trips have none" },
        notes: { type: "string" },
        spec: { type: "object" },
      },
    },
    readOnly: false,
    async run({ deps }, args) {
      const { trip, watches } = await saveTrip(
        deps.db,
        { id_or_slug: str(args, "trip"), name: str(args, "name"), status: str(args, "status") as TripStatus | undefined, notes: str(args, "notes"), spec: args.spec },
        deps.now(),
        deps.timeZone,
      );
      return {
        trip: { id: trip.id, slug: trip.slug, name: trip.name, status: trip.status },
        watches: watches.map((w) => ({ id: w.id, label: w.label, kind: w.kind, active: w.active, searches_per_check: searchesPerCheck(w.kind, w.params) })),
      };
    },
  },
  {
    name: "set_hotel_info",
    description:
      "Record research on a hotel. Two kinds of fields, any mix in one call:\n" +
      "- The hotel's profile, kept per hotel across trips (needs only key): offerings (pools, hot tubs, beach, dive shop…), pros, cons, bed (the bed types for a couple; Google only says \"Standard Room\"), location, notes, links { label: URL } (null removes one). " +
      "Lists replace the old list; add_pros, add_cons, add_offerings append instead.\n" +
      "- What this trip's rate includes and costs (needs trip and stay): meals (the rate Google shows; ranking adds the food budget where meals aren't included), note, ground { AIRPORT: cents each way } replacing the stay's transfer cost for this hotel, daily_local_cents (+ daily_local_note) for a daily cost like taxis to an off-site dive shop, " +
      "refundable_pct (+ refundable_note): how much more its free-cancellation rate costs than Google's lowest, which is usually non-refundable; stays marked refundable in the spec add it to the hotel's price, and beats_booking alerts use it.\n" +
      "Research first (the hotel's site, stay_details, reviews); Google's data doesn't say what a rate includes. trip_overview, changes_since and the dashboard show the profile with photo, map and TripAdvisor links.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Hotel key from search_stays, trip_overview or the shortlist" },
        name: { type: "string", description: "The hotel's name (helps when it isn't in a trip yet)" },
        offerings: { type: "array", items: { type: "string" } },
        pros: { type: "array", items: { type: "string" } },
        cons: { type: "array", items: { type: "string" } },
        add_offerings: { type: "array", items: { type: "string" } },
        add_pros: { type: "array", items: { type: "string" } },
        add_cons: { type: "array", items: { type: "string" } },
        bed: { type: ["string", "null"], description: 'e.g. "King or 2 doubles; king on request"' },
        location: { type: ["string", "null"], description: 'e.g. "km 16.6 south, 32 min from CZM, taxi to town $25"' },
        notes: { type: ["string", "null"] },
        links: { type: "object", description: "{ label: URL }; null as a value removes that link" },
        trip: { ...tripArg, description: "For meals, note, ground and daily_local: the trip" },
        stay: { type: "string", description: "For meals, note, ground and daily_local: the stay id from the spec" },
        meals: { type: "string", enum: MEALS, description: "What the rate Google shows includes" },
        note: { type: "string", description: "Short, about this trip's rate, e.g. 'All-inclusive rates only; $25 resort fee per night'" },
        ground: { type: "object", description: "{ AIRPORT: cents for the party each way } for this hotel" },
        daily_local_cents: { type: ["integer", "null"], description: "Daily cost this hotel adds for the party; null clears it" },
        daily_local_note: { type: "string" },
        refundable_pct: { type: ["number", "null"], description: "How much more this hotel's free-cancellation rate costs than Google's lowest, percent, from a quote (stay_details, Expedia): (refundable − lowest) ÷ lowest × 100. null clears it" },
        refundable_note: { type: "string", description: "The quote behind it, e.g. 'Expedia $1,200 refundable vs Google $1,000, free cancel to Mar 1'" },
      },
      required: ["key"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const key = str(args, "key", true);
      const patch: HotelProfilePatch = {};
      for (const f of ["offerings", "pros", "cons"] as const) if (args[f] !== undefined) patch[f] = args[f] as string[];
      for (const f of ["bed", "location", "notes", "name"] as const) if (args[f] !== undefined) patch[f] = args[f] === null ? null : String(args[f]);
      if (args.links !== undefined) patch.links = args.links as Record<string, string>;
      const append = { offerings: args.add_offerings as string[] | undefined, pros: args.add_pros as string[] | undefined, cons: args.add_cons as string[] | undefined };
      const touchesProfile = Object.keys(patch).length > 0 || Object.values(append).some((v) => v?.length);
      const tripFields = ["meals", "note", "ground", "daily_local_cents", "daily_local_note", "refundable_pct", "refundable_note"].filter((f) => args[f] !== undefined);
      if (!touchesProfile && tripFields.length === 0) throw new InvalidInput("Nothing to set: pass profile fields (offerings, pros, cons, bed, location, notes, links) and/or trip fields (meals, note, ground, daily_local_cents) with trip and stay");
      const out: Record<string, unknown> = { key };
      if (touchesProfile) out.profile = await setHotelProfile(deps.db, key, patch, deps.now(), append);
      if (tripFields.length) {
        const t = str(args, "trip");
        const stayId = str(args, "stay");
        if (!t || !stayId) throw new InvalidInput(`${tripFields.join(", ")} belong to a trip's stay: pass trip and stay`);
        const trip = await getTrip(deps.db, t);
        if (!trip.spec.stays.some((s) => s.id === stayId)) throw new InvalidInput(`No stay ${stayId} in this trip (stays: ${trip.spec.stays.map((s) => s.id).join(", ")})`);
        const meals = str(args, "meals") as Meals | undefined;
        if (meals !== undefined && !MEALS.includes(meals)) throw new InvalidInput(`meals must be one of ${MEALS.join(", ")}`);
        const stays = trip.spec.stays.map((s) => {
          if (s.id !== stayId) return s;
          const cur: HotelInfo = s.hotels?.[key] ?? {};
          const next: HotelInfo = { ...cur };
          if (meals !== undefined) next.meals = meals;
          if (args.note !== undefined) next.note = str(args, "note");
          if (args.ground !== undefined) next.ground = (args.ground ?? undefined) as Record<string, number> | undefined;
          if (args.daily_local_cents !== undefined) next.daily_local_cents = args.daily_local_cents === null ? undefined : int(args, "daily_local_cents", 0, 0, 1e8);
          if (args.daily_local_note !== undefined) next.daily_local_note = str(args, "daily_local_note");
          if (args.refundable_pct !== undefined) next.refundable_pct = args.refundable_pct === null ? undefined : Number(args.refundable_pct);
          if (args.refundable_note !== undefined) next.refundable_note = str(args, "refundable_note");
          return { ...s, hotels: { ...(s.hotels ?? {}), [key]: next } };
        });
        const saved = await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, stays } }, deps.now(), deps.timeZone);
        out.stay = stayId;
        out.trip_hotel = saved.trip.spec.stays.find((s) => s.id === stayId)?.hotels?.[key];
      }
      return out;
    },
  },
  {
    name: "save_booking",
    description:
      "Record something the owners booked for a trip, or change one (pass id). Record each booking when its confirmation comes in, from the email; the trip's bookings.md keeps the long form. " +
      "Booked parts are then fixed in trip_overview's ranking at what was paid, and trip_plan checks everything fits. " +
      "Fields: kind (flight, stay, car, transfer, activity, other), title (e.g. 'Hotel Las Palmas' or 'Alaska 1234 SEA → LAX'), starts and ends in local time at that place (YYYY-MM-DD or YYYY-MM-DDTHH:MM: departure and arrival, check-in and check-out; a flight across the date line may land the calendar day before it leaves), " +
      "price_cents (everything paid for the whole party, taxes and fees due at the hotel included), currency, trip_price_cents (only when currency isn't the trip's: what it came to in the trip's currency, e.g. from the card statement; without it the booking isn't counted in totals and raises no beats_booking; changing price_cents or currency clears it), refundable_until (last day of free cancellation; null if non-refundable), provider, confirmation, link, contact, notes. " +
      "A flight: leg_id (the spec leg), from, to, airline (2-letter code), flight_numbers ('AS 1234, AS 567'); a ticket covering several legs is one booking per leg with the price on the first and 0 on the rest. " +
      "A stay: stay_id (the spec stay), hotel_key (from trip_overview), meals, room; beat { meals?: plans that count as like for like (default the booked plan), min_saving_cents?: margin to beat (default $50) }. " +
      "While a booked stay can be cancelled for free, its watch keeps recording every hotel but pushes only beats_booking alerts: hotels on the same dates and a like-for-like meal plan that would cost less than what was paid. " +
      "Cancel with status 'cancelled' (it stays on record).",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        id: { type: "integer", description: "A booking's id, to change it" },
        kind: { type: "string", enum: BOOKING_KINDS },
        status: { type: "string", enum: ["booked", "cancelled"] },
        title: { type: "string" },
        starts: { type: "string", description: "Local YYYY-MM-DD or YYYY-MM-DDTHH:MM" },
        ends: { type: ["string", "null"] },
        price_cents: { type: ["integer", "null"] },
        currency: { type: "string" },
        trip_price_cents: { type: ["integer", "null"], description: "What it came to in the trip's currency, when paid in another" },
        refundable_until: { type: ["string", "null"], description: "Last day of free cancellation, YYYY-MM-DD" },
        provider: { type: ["string", "null"] },
        confirmation: { type: ["string", "null"] },
        link: { type: ["string", "null"] },
        contact: { type: ["string", "null"] },
        notes: { type: ["string", "null"] },
        leg_id: { type: ["string", "null"] },
        from: { type: ["string", "null"] },
        to: { type: ["string", "null"] },
        airline: { type: ["string", "null"] },
        flight_numbers: { type: ["string", "null"] },
        stay_id: { type: ["string", "null"] },
        hotel_key: { type: ["string", "null"] },
        meals: { type: ["string", "null"], enum: [...MEALS, null] },
        room: { type: ["string", "null"] },
        beat: { type: ["object", "null"] },
      },
      required: ["trip"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      const fields = ["kind", "status", "title", "starts", "ends", "price_cents", "currency", "trip_price_cents", "refundable_until", "provider", "confirmation", "link", "contact", "notes", "leg_id", "from", "to", "airline", "flight_numbers", "stay_id", "hotel_key", "meals", "room", "beat"] as const;
      const input: BookingInput & { id?: number } = {};
      for (const f of fields) if (args[f] !== undefined) (input as Record<string, unknown>)[f] = args[f];
      if (args.id !== undefined) input.id = int(args, "id", 0, 1, 1e9);
      const booking = await saveBooking(deps.db, trip, input, deps.now(), deps.timeZone);
      const plan = tripPlan(trip, await listBookings(deps.db, trip.id, { includeCancelled: true }), today(deps));
      return { booking, checks: plan.checks };
    },
  },
  {
    name: "trip_plan",
    description:
      "A trip's bookings, day by day (flights, check-ins and check-outs, activities, the fixed-date legs not booked yet) with where each night is spent, the free-cancellation deadlines, and a fit check: " +
      "legs and stays not booked yet (with the dates the bookings imply), a flight landing after check-in day or leaving before check-out (paid nights lost), a late arrival on check-in day, nights with nowhere to stay, overlapping stays, " +
      "back-to-back flights at different airports, timed bookings that overlap, deadlines within 21 days. Levels: problem, warn, todo, info. Cancelled bookings are listed apart. " +
      "Also the readiness list (see trip_readiness): paperwork and practical things no booking shows.",
    inputSchema: { type: "object", properties: { trip: tripArg }, required: ["trip"] },
    readOnly: true,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      return { trip: { id: trip.id, slug: trip.slug, name: trip.name }, ...tripPlan(trip, await listBookings(deps.db, trip.id, { includeCancelled: true }), today(deps)), readiness: await loadReadiness(deps, trip) };
    },
  },
  {
    name: "trip_readiness",
    description:
      "What still has to be settled before a trip, besides bookings that fit: each passport valid long enough for the countries visited, entry forms and visas, names on tickets, travel insurance within the insurers' window, rides between airport and stay, checked bags in the price, time zones and clock changes. " +
      "Worked out in code from the trip's facts; each item has a status (open, ok, not_needed), who it's for, a due date and its sources with the day they were read. check: the country's rule is missing or was read over six months ago, so nothing about it counts as ok yet: open the government's page and record it with save_entry_rule. waits: nothing to do until something is booked or priced. " +
      "flights: legs not booked yet. Never tell the owner to book one with ready_to_book false; ask about the passport first. Open items due within two weeks show as findings by themselves; don't raise your own for them.",
    inputSchema: { type: "object", properties: { trip: tripArg }, required: ["trip"] },
    readOnly: true,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      return { trip: { id: trip.id, slug: trip.slug, name: trip.name }, ...(await loadReadiness(deps, trip)) };
    },
  },
  {
    name: "answer_readiness",
    description:
      "Record what the owner said about one item of the readiness list: ok, not_needed, or open to ask again. Only what they told you or a document showed you, never a guess. A passport is ok when its holder says it's valid past the date in the item's title; the hub keeps that date and nothing else, so never put a passport number, a scan or a document number in a note. " +
      "An answer stops counting when the trip changes under it (later dates, another country, a new ticket).",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        item: { type: "string", description: "The item's key, from trip_readiness" },
        status: { type: "string", enum: ["ok", "not_needed", "open"] },
        rule_checked: { type: "boolean", description: "For an item with check: true when the person answering read the official rule today. Better: read it yourself and use save_entry_rule" },
        by: { type: "string", description: "Who said so, by first name" },
        note: { type: "string", description: "Short, e.g. 'bought with the flights'" },
      },
      required: ["trip", "item", "status"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      return answerReadiness(deps, trip, str(args, "item", true), args);
    },
  },
  {
    name: "save_entry_rule",
    description:
      "Record what a country asks of visitors, right after reading its official page (the government's own, or the EU's for the Schengen area; not a blog, not memory). It applies to every trip there for six months, then the readiness list asks for a fresh reading. A country that shares its rule (Schengen, the UK with Jersey, Guernsey and the Isle of Man) updates all of them.",
    inputSchema: {
      type: "object",
      properties: {
        country: { type: "string", description: "Two-letter code, e.g. GR, or SCHENGEN" },
        passport_months: { type: "integer", description: "Months the passport must stay valid; 0 when it only has to cover the stay" },
        counted_from: { type: "string", enum: ["arrival", "departure"], description: "Months counted from arriving in or leaving the country (default departure)" },
        entry: { type: "string", enum: ["none", "form", "visa"], description: "What a short visit needs before arriving" },
        entry_name: { type: "string", description: "For a form or visa, with its article: 'an ETA', 'the arrival card'" },
        detail: { type: "string", description: "One to three plain sentences: how to get it, cost, how long it takes, anything else the page asks" },
        max_days: { type: ["integer", "null"], description: "Longest stay it covers, if the page says" },
        sources: { type: "array", items: { type: "object" }, description: "[{ label, url }]: the https pages you read" },
        checked_on: { type: "string", description: "The day you read them, YYYY-MM-DD (default today)" },
        passport: { type: "string", description: "Whose passport the rule is about, two-letter code (default: the travelers', see set_people)" },
      },
      required: ["country", "passport_months", "entry", "detail", "sources"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return { rule: await saveEntryRule(deps.db, args, today(deps), deps.now()) };
    },
  },
  {
    name: "trip_packing",
    description:
      "What to pack for a trip, worked out in code from the owner's own packing list and gear list (Markdown files in the trips folder, theirs to edit: never change them), the nights, the countries, what the trip is for, the bags and the weather. weather says whether it's a forecast or what those dates usually bring. sections: the list, each item with a number and a reason when it isn't obvious. optional: \"Want to bring these?\", every optional thing they own, on every trip; always show all of them, the ones that suit the trip first, and never leave one out because it seems unlikely. left_out: what this trip doesn't seem to need, and why. notes: problems beside an item; check: true means nobody has looked it up for this trip, so look it up or say so. ask: it went unused on the last three trips like this one, so ask, don't drop it. proposals: changes to suggest for their file. " +
      "After the trip (phase after) debrief is null until they've been asked: see packing_debrief.",
    inputSchema: { type: "object", properties: { trip: tripArg }, required: ["trip"] },
    readOnly: true,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      return { trip: { id: trip.id, slug: trip.slug, name: trip.name }, ...(await loadPacking(deps, trip)) };
    },
  },
  {
    name: "update_packing",
    description:
      "Change a trip's packing list the way the owner asked: tick what's in the bag (packed), take or decline an item (bring true or false, null to ask again), add something of theirs (a new name with bring: true), or set how the trip is packed for (bags, laundry, activities; null goes back to what the hub works out). Only what they told you. Their files aren't touched.",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        items: { type: "array", items: { type: "object", properties: { item: { type: "string", description: "A key or name from trip_packing, or a new name" }, bring: { type: ["boolean", "null"] }, packed: { type: "boolean" } }, required: ["item"] } },
        bags: { type: ["string", "null"], enum: ["carry_on", "checked", null], description: "carry_on: nobody checks a bag" },
        laundry: { type: ["boolean", "null"], description: "true: they'll wash clothes on the way, so fewer are packed" },
        activities: { type: ["array", "null"], items: { type: "string", enum: [...ACTIVITIES] }, description: "What the trip is for; replaces the hub's guess" },
      },
      required: ["trip"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      const items = args.items ?? [];
      if (!Array.isArray(items)) throw new InvalidInput("items must be a list of { item, bring?, packed? }");
      if (["bags", "laundry", "activities"].some((k) => args[k] !== undefined)) await setPackingOptions(deps, trip, args);
      for (const i of items as { item?: unknown; bring?: unknown; packed?: unknown }[]) await markPacking(deps, trip, i?.item, i ?? {});
      return loadPacking(deps, trip);
    },
  },
  {
    name: "packing_debrief",
    description:
      "Record the two packing answers after a trip; part of every debrief run. Ask both, briefly: what did you bring and not use (unused, out of trip_packing's brought), and what did you wish you had (missed, in their words)? Empty lists mean they said nothing. A missed item goes on the lists of trips like this one; one that goes unused on three such trips is asked about, never dropped. Saving again replaces the answers.",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        unused: { type: "array", items: { type: "string" }, description: "Keys or names from brought" },
        missed: { type: "array", items: { type: "string" }, description: "Short names, e.g. 'Thermos'" },
        by: { type: "string", description: "Who said so, by first name" },
      },
      required: ["trip", "unused", "missed"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return savePackingDebrief(deps, await getTrip(deps.db, str(args, "trip", true)), args);
    },
  },
  {
    name: "packing_setup",
    description:
      "Say which Markdown files in the trips folder are the owner's packing list and gear list (default packing.md and gear.md; docs/PACKING.md in the hub's repo has the format, docs/examples an example), or record their answer to a proposal from trip_packing. An agreed proposal changes the hub's lists at once; the file is theirs to edit, so tell them the edit. Never agree for them.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", description: "e.g. packing.md or lists/packing.md" },
        gear: { type: "string" },
        proposal: { type: "string", description: "A proposal's key, e.g. add:thermos" },
        decision: { type: ["string", "null"], enum: ["agreed", "declined", null], description: "Their answer; null asks again" },
      },
    },
    readOnly: false,
    async run({ deps }, args) {
      const proposal = args.proposal === undefined ? null : await decidePackingProposal(deps.db, args.proposal, args.decision, deps.now());
      const files = await setPackingFiles(deps.db, args);
      const found = async (path: string) => ({ path: deps.notebook?.shared?.where(path) ?? path, found: ((await deps.notebook?.shared?.read(path)) ?? null) !== null });
      return { proposal, list: await found(files.list), gear: await found(files.gear) };
    },
  },
  {
    name: "save_hotel_feedback",
    description:
      "Save one owner's verdict on a hotel (love, like, maybe, no) with an optional note in their words, e.g. from a presentation's votes or something they said. One verdict per person, kept on the hotel across trips, apart from your own pros and cons; a new one replaces their old one, verdict null removes it. " +
      "A \"no\" from either owner rules the hotel out of trip_overview's ranking and tiers, deal alerts and beats_booking alerts. The dashboard's hotel details show and set the same verdicts.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Hotel key" },
        who: { type: "string", description: "The person, as in set_people" },
        verdict: { type: ["string", "null"], enum: [...VERDICTS, null] },
        note: { type: ["string", "null"], description: "Their words, e.g. 'love the pool', 'too far from town'" },
        trip: { ...tripArg, description: "The trip they were looking at, if any" },
        name: { type: "string", description: "The hotel's name, if it has no profile yet" },
      },
      required: ["key", "who", "verdict"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const verdict = args.verdict === null ? null : (str(args, "verdict", true) as Verdict);
      const p = await setHotelFeedback(deps.db, str(args, "key", true), { who: str(args, "who", true), verdict, note: args.note === null ? null : str(args, "note"), trip: str(args, "trip"), name: str(args, "name") }, deps.now());
      return { key: p.key, name: p.name, feedback: p.feedback };
    },
  },
  {
    name: "list_watches",
    description: "Every price watch (all trips and kinds): latest and lowest price, target, last check and errors.",
    inputSchema: { type: "object", properties: { trip: tripArg } },
    readOnly: true,
    async run({ deps }, args) {
      const t = str(args, "trip");
      const trip = t ? await getTrip(deps.db, t) : null;
      const watches = await listWatches(deps.db, { namespace: NAMESPACE, ownerPrefix: trip ? tripOwner(trip.id) : undefined });
      const out = [];
      for (const w of watches) {
        const series = await listSeries(deps.db, w.id);
        const fresh = await watchFreshness(deps.db, w);
        const priced = series.filter((s) => s.last_price_cents !== null && fresh.current(s));
        const cheapest = priced.reduce<(typeof priced)[number] | null>((m, s) => (!m || s.last_price_cents! < m.last_price_cents! ? s : m), null);
        out.push({
          id: w.id,
          label: w.label,
          kind: w.kind,
          active: w.active,
          paused: w.paused,
          off_reason: w.off_reason ?? undefined,
          target_cents: w.target_cents,
          every_minutes: w.interval_minutes,
          last_checked_at: w.last_checked_at,
          next_check_at: w.next_check_at,
          last_error: w.last_error,
          series_targets: (await listSeriesTargets(deps.db, w.id)).map((t) => ({ series: t.pattern, target_cents: t.target_cents, note: t.note })),
          series: series.length,
          cheapest_now: cheapest ? { series: cheapest.series, label: cheapest.label, price_cents: cheapest.last_price_cents, low_cents: cheapest.low_cents } : null,
        });
      }
      return { watches: out };
    },
  },
  {
    name: "price_history",
    description: "A watch's series (one per route and day, or hotel and dates) with latest, low and high; pass series for its full history. prices_from: when the search itself last changed (travelers, stops, layovers, times, currency); earlier prices don't compare and are left out.",
    inputSchema: {
      type: "object",
      properties: { watch_id: { type: "integer" }, series: { type: "string" }, days: { type: "integer", description: "History window (default 60)" } },
      required: ["watch_id"],
    },
    readOnly: true,
    async run({ deps }, args) {
      const id = int(args, "watch_id", 0, 1, 1e9);
      const w = await getWatch(deps.db, id);
      const series = str(args, "series");
      if (series) {
        const since = new Date(deps.now().getTime() - int(args, "days", 60, 1, 3650) * 86400_000).toISOString();
        return { watch: w.label, series, prices_from: w.prices_from, history: await seriesHistory(deps.db, id, series, pricesSince(w, since)) };
      }
      const rows = await listSeries(deps.db, id);
      return {
        watch: w.label,
        prices_from: w.prices_from,
        series: rows
          .filter((r) => w.kind !== "stay" || (w.params.shortlist as string[] | undefined)?.some((k) => r.series.startsWith(`${k}|`)) || rows.length <= 60)
          .map((r) => ({ series: r.series, label: r.label, last_cents: r.last_price_cents, low_cents: r.low_cents, high_cents: r.high_cents, low_at: r.low_at, observations: r.observations })),
      };
    },
  },
  {
    name: "set_target",
    description:
      "A tripwire: an instant phone alert (below_target) when a price is at or below target_cents: once, at the next check if it already is, and again only after the price has been above it. Targets push even when the trip pushes only important alerts. " +
      "With series, it applies to one series (a route and day like \"PDX-CUN-2027-03-03\", whole party; or a hotel stay \"HOTEL_KEY|check-in|check-out\", whole stay before taxes) or to every series matching a prefix ending in * (\"PDX-CUN-*\", \"HOTEL_KEY|*\"); it works on hotels off the shortlist too. " +
      "matches says how many of the watch's prices the target covers; a warning means none, usually a misspelled series. Without series, it sets the watch-wide target for every series. target_cents null clears it. note (optional) is shown in the alert. Series names come from trip_overview, price_history or changes_since; watch ids from list_watches.",
    inputSchema: {
      type: "object",
      properties: {
        watch_id: { type: "integer" },
        target_cents: { type: ["integer", "null"] },
        series: { type: "string", description: "One series, or a prefix ending in *" },
        note: { type: "string", description: 'Why, e.g. "two seats, any airline"' },
      },
      required: ["watch_id", "target_cents"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const v = args.target_cents;
      const target = v === null ? null : int(args, "target_cents", 0, 1, 1e9);
      const id = int(args, "watch_id", 0, 1, 1e9);
      const series = str(args, "series");
      const known = (await listSeries(deps.db, id)).map((s) => s.series);
      /** How many of the watch's prices the target covers, and a warning when that's none. */
      const reach = (matches: number) => ({
        matches,
        ...(matches === 0 && target !== null
          ? { warning: known.length ? `No price on this watch matches, so this target can't alert until one does. Series names are case-sensitive and look like ${known[0]}` : "This watch has no prices yet; the target applies to those the first check finds" }
          : {}),
      });
      if (series) {
        const matches = known.filter((s) => patternCovers(series.trim(), s)).length;
        const targets = await setSeriesTarget(deps.db, id, series, target, str(args, "note") ?? null, deps.now());
        const w = await getWatch(deps.db, id);
        return { id: w.id, label: w.label, watch_target_cents: w.target_cents, series_targets: targets.map((t) => ({ series: t.pattern, target_cents: t.target_cents, note: t.note })), ...reach(matches) };
      }
      const w = await setTarget(deps.db, id, target, deps.now());
      return { id: w.id, label: w.label, target_cents: w.target_cents, ...reach(known.length) };
    },
  },
  {
    name: "watch_page",
    description:
      "Watch a web page that has prices but no price feed (a dive shop, a tour, a course, a park's closures). Each check keeps the lines holding a price, plus any line with the given words, and a change raises a page_change alert: recorded for the team (list_alerts, changes_since), not pushed to the phone. " +
      "Reads the page once now and returns the lines it will track: check they're the ones you want. Pages that draw their prices with scripts can't be watched. Saving the same name again changes that watch; pause_watch stops it.",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        name: { type: "string", description: "What it watches, e.g. 'Reef Divers course price'" },
        url: { type: "string" },
        words: { type: "array", items: { type: "string" }, description: "Also track lines with these words, e.g. ['closed', 'deposit']" },
        interval_hours: { type: "number", description: "Hours between checks, 6 to 168 (default 24)" },
      },
      required: ["trip", "name", "url"],
    },
    readOnly: false,
    openWorld: true,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip") ?? "");
      const { watch, tracking } = await savePageWatch(deps, trip, {
        name: str(args, "name") ?? "",
        url: str(args, "url") ?? "",
        words: Array.isArray(args.words) ? args.words.map(String) : undefined,
        interval_hours: typeof args.interval_hours === "number" ? args.interval_hours : undefined,
      });
      return { watch: { id: watch.id, label: watch.label, every_hours: watch.interval_minutes / 60 }, tracking };
    },
  },
  {
    name: "pause_watch",
    description: "Pause or resume a watch. A pause lasts until it's resumed here or on the dashboard, whatever is saved on the trip. A trip that's booked, done or archived, or whose dates have passed, switches its own watches off; resuming can't switch those on.",
    inputSchema: { type: "object", properties: { watch_id: { type: "integer" }, paused: { type: "boolean" } }, required: ["watch_id", "paused"] },
    readOnly: false,
    async run({ deps }, args) {
      const w = await setPaused(deps.db, int(args, "watch_id", 0, 1, 1e9), bool(args, "paused", true), deps.now());
      return { id: w.id, label: w.label, active: w.active, paused: w.paused, ...(w.wanted ? {} : { note: `Off either way: ${w.off_reason ?? "its trip is booked, done or archived, or no longer has this part"}` }) };
    },
  },
  {
    name: "check_now",
    description: "Check watches now instead of waiting for the schedule: given watch_ids, a trip's watches, or (neither) whatever is due. Takes about 2 seconds per search; a big trip can take a minute or two. Pushes any alerts.",
    inputSchema: { type: "object", properties: { watch_ids: { type: "array", items: { type: "integer" } }, trip: tripArg } },
    readOnly: false,
    openWorld: true,
    async run({ deps }, args) {
      let ids = Array.isArray(args.watch_ids) ? args.watch_ids.map(Number) : undefined;
      const t = str(args, "trip");
      if (t) {
        const trip = await getTrip(deps.db, t);
        ids = (await listWatches(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id), activeOnly: true })).map((w) => w.id);
      }
      return summarizeRun(await checkAndNotify(deps, { ids }));
    },
  },
  {
    name: "list_alerts",
    description:
      "Recent alerts, newest first: new_low, below_target (tripwires), deal (any hotel or fare far under its usual price), trip_best (cheaper whole trip), page_change (a watched page's prices or words changed), watch_error, agent_push (sent with send_push). pushed says whether it reached the phone; push_skipped says why not (e.g. the trip pushes only important alerts).",
    inputSchema: { type: "object", properties: { include_dismissed: { type: "boolean" }, limit: { type: "integer" } } },
    readOnly: true,
    async run({ deps }, args) {
      const alerts = await listAlerts(deps.db, { namespace: NAMESPACE, includeDismissed: bool(args, "include_dismissed", false), limit: int(args, "limit", 30, 1, 200) });
      return {
        alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message, created_at: a.created_at, pushed: !!a.notified_at && !a.notify_error, push_skipped: a.push_skipped, dismissed: !!a.dismissed_at })),
      };
    },
  },
  {
    name: "dismiss_alert",
    description: "Dismiss an alert.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    readOnly: false,
    async run({ deps }, args) {
      const a = await dismissAlert(deps.db, int(args, "id", 0, 1, 1e9), deps.now());
      return { id: a.id, dismissed_at: a.dismissed_at };
    },
  },

  // ---------- the agency: runs, findings, questions, notes, picks ----------
  {
    name: "agency_work",
    description:
      "Ask this first in a scheduled run, before loading anything else: is there anything to do? For every trip (or one), work is worked out from the hub's records, with plain reasons:\n" +
      "- none: nothing happened and there's no flight left to watch. Finish right away: start_run and finish_run with work: none and status: quiet, and load nothing else.\n" +
      "- light: nothing happened, but flights are still being watched. A quick look is enough (changes_since the last run), then finish with work: light; status quiet if it found nothing.\n" +
      "- full: a target or deal that still stands, a price that beats a booking, a fare or stay on the best options' dates that moved, a note, answer or booking, a \"no\" to the best-value pick, a deadline within days, a watch that isn't healthy, or a week without a full run. Do the whole run and record it with work: full, or the same reasons come back next time.\n" +
      "A question waiting for the owner is not work.",
    inputSchema: { type: "object", properties: { trip: tripArg } },
    readOnly: true,
    async run({ deps }, args) {
      const t = str(args, "trip");
      const list = t ? [await tripWork(deps, await getTrip(deps.db, t))] : await allWork(deps);
      return { now: deps.now().toISOString(), trips: list.map((w) => ({ ...w.trip, work: w.work, reasons: w.reasons, last_full_run_at: w.last_full_run_at })), rules: await getWorkRules(deps.db) };
    },
  },
  {
    name: "agency_context",
    description:
      "Start here in every agent run that has something to do (trip lead, specialists, weekly review, debrief); a scheduled run asks agency_work first. The trip carries the same work field (none, light or full) with work_reasons: on none, finish quiet right away. One call returns what the run needs: the trip, its notebook paths (brief.md and journal.md in the trip's folder: read and update them), when each role last ran (pass that time to changes_since), recent runs' summaries, open findings, open questions, answers the owner gave that aren't folded into the brief yet, notes the owner left for the team, the best-value picks (turned_down_by: who has said no to that hotel since; choose another with set_pick), what's open on the readiness list (readiness; not_ready_to_book: flights that wait for a passport to be confirmed), packing (is there a list, what's undecided, whether the debrief was asked), watch health problems, and the team's usage this week. Findings, questions, answers and notes marked general aren't about one trip but hold for this one too. Leave trip out for the whole agency (the weekly review).",
    inputSchema: { type: "object", properties: { trip: tripArg } },
    readOnly: true,
    async run({ deps }, args) {
      const t = str(args, "trip");
      return agencyContext(deps, t ? await getTrip(deps.db, t) : null);
    },
  },
  {
    name: "start_run",
    description:
      "Record that an agent run started; returns run_id for the other agency tools. Pass usage_pct: the weekly plan limit used so far, in percent (read it from the app's usage tool, get_usage, 'Weekly · all models'), so the hub can show what each run used. trigger: schedule, urgent (woken by a price move), owner, or the parent run id.",
    inputSchema: {
      type: "object",
      properties: {
        role: { type: "string", enum: [...ROLES] },
        trip: tripArg,
        trigger: { type: "string" },
        model: { type: "string", description: "e.g. claude-opus-5-5" },
        session_link: { type: "string", description: "claude:// link that opens this run's session (get_session('self'))" },
        usage_pct: { type: "number", description: "Weekly limit used at the start, percent" },
        work: { type: "string", enum: [...WORK_LEVELS], description: "What agency_work said, so the next run knows when the last full one was" },
      },
      required: ["role"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return { run: await startRun(deps.db, args, deps.now()) };
    },
  },
  {
    name: "finish_run",
    description:
      "Record that a run ended. status: ok (did work), quiet (nothing needed doing; say so in the summary), failed. summary: two or three plain sentences on what it did and found. usage_pct: the weekly limit used at the end (get_usage again). counts: e.g. { findings: 2, questions: 1 }.",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "integer" },
        status: { type: "string", enum: RUN_STATUSES.filter((x) => x !== "running") },
        summary: { type: "string" },
        usage_pct: { type: "number" },
        counts: { type: "object" },
        session_link: { type: "string" },
        work: { type: "string", enum: [...WORK_LEVELS], description: "If it turned out differently from what start_run said" },
      },
      required: ["run_id"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return { run: await finishRun(deps.db, args, deps.now()) };
    },
  },
  {
    name: "save_finding",
    description:
      "Raise or refresh something the team found: a deal worth booking, a better hotel, an activity, a logistics problem, a deadline, a risk, an idea. The key makes it raised once (e.g. 'deal:<trip>:<hotel>:<date>'); saving the same key updates it, and one the owner dismissed stays dismissed. Keys starting readiness: belong to the readiness list. Set action only when the owner should do something (book, decide, reply): those show under Needs you on the agency desk. detail is Markdown: the reasoning, numbers and sources. priority urgent only when it can't wait until tomorrow morning: on a trip whose alerts.push is urgent it goes to the phone by itself (pushed: true), so don't send_push it too.",
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string" },
        trip: tripArg,
        kind: { type: "string", enum: [...FINDING_KINDS] },
        title: { type: "string" },
        detail: { type: "string" },
        action: { type: "string", description: "What the owner should do, e.g. 'Book by Fri: refundable rate'" },
        priority: { type: "string", enum: [...PRIORITIES] },
        due_on: { type: "string", description: "YYYY-MM-DD" },
        value_cents: { type: "integer", description: "What's at stake (a saving), when known" },
        links: { type: "object", description: "{ label: URL }" },
        run_id: { type: "integer" },
      },
      required: ["key", "kind", "title"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return raiseFinding(deps, args);
    },
  },
  {
    name: "update_finding",
    description: "Change a finding's status: seen, accepted (the owner will act), done, dismissed, snoozed (with snoozed_until YYYY-MM-DD), or new again.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, status: { type: "string", enum: [...FINDING_STATUSES] }, snoozed_until: { type: "string" } },
      required: ["id", "status"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return { finding: await settleFinding(deps, Number(args.id), args) };
    },
  },
  {
    name: "ask_question",
    description:
      "Ask the owner something the team can't decide alone (a preference, a budget line, a no-go). It shows on the agency desk and the trip page, where the owner answers. Keep it one question; give choices when there are a few clear options, and why when the answer changes the plan. Asking the same open question again returns the existing one.",
    inputSchema: {
      type: "object",
      properties: { trip: tripArg, question: { type: "string" }, why: { type: "string" }, choices: { type: "array", items: { type: "string" } }, run_id: { type: "integer" } },
      required: ["question"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return { question: await askQuestion(deps.db, args, deps.now()) };
    },
  },
  {
    name: "answer_question",
    description:
      "Record an answer the owner gave in a session (answer, by: the person's first name), drop a question that no longer matters (drop: true), or mark an answer as folded into the trip's brief (used: true) so later runs don't redo it.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, answer: { type: "string" }, by: { type: "string" }, drop: { type: "boolean" }, used: { type: "boolean" } },
      required: ["id"],
    },
    readOnly: false,
    async run({ deps }, args) {
      return { question: await answerQuestion(deps.db, Number(args.id), args, deps.now()) };
    },
  },
  {
    name: "handle_note",
    description: "Mark a note the owner left for the team (agency_context's notes_from_owner) as handled, with a one-line reply the dashboard shows under it.",
    inputSchema: { type: "object", properties: { id: { type: "integer" }, reply: { type: "string" }, run_id: { type: "integer" } }, required: ["id"] },
    readOnly: false,
    async run({ deps }, args) {
      return { note: await handleNote(deps.db, Number(args.id), args, deps.now()) };
    },
  },
  {
    name: "set_pick",
    description:
      "Set the team's best-value hotel for one stay of a trip, weighing the whole experience, not only price: reviews, location against the plans (e.g. the dive shop), meal plan, refundability, the owners' feedback and their style. The trip page shows it as the Best value tier, priced door to door, with the headline and reasoning. ranking: the value order for the stay's hotels, best first ([{ key, score 0-10, note }]); score: the pick's 0-10. clear: true removes the pick.",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        stay_id: { type: "string" },
        hotel_key: { type: "string" },
        headline: { type: "string", description: "One line, e.g. 'All-inclusive on the reef, 10 min to the dive shop'" },
        reasoning: { type: "string", description: "Markdown: why this one, what it beats and what it gives up" },
        score: { type: "number" },
        ranking: { type: "array", items: { type: "object" } },
        run_id: { type: "integer" },
        clear: { type: "boolean" },
      },
      required: ["trip", "stay_id"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      return { pick: await setPick(deps.db, trip, args, deps.now()) };
    },
  },
  {
    name: "set_people",
    description: "Set who the team plans for, by first name (the owner and whoever usually travels with them). The dashboard offers these names for answering questions and leaving notes. passport_country: the country whose passports they travel on, for entry rules (default US); never a number. Without either, returns what's set.",
    inputSchema: { type: "object", properties: { people: { type: "array", items: { type: "string" } }, passport_country: { type: "string", description: "Two-letter code, e.g. US" } } },
    readOnly: false,
    async run({ deps }, args) {
      return {
        people: args.people === undefined ? await getPeople(deps.db) : await setPeople(deps.db, args.people),
        passport_country: args.passport_country === undefined ? await getPassportCountry(deps.db) : await setPassportCountry(deps.db, args.passport_country),
      };
    },
  },
  {
    name: "hub_health",
    description:
      "Health of every watch (failures, late checks, checks returning far fewer results or prices than usual) and of the agent runs (late, failed or stuck). Each watch has a level (ok, warn, bad, paused), plain reasons, and its last 20 checks' result counts.",
    inputSchema: { type: "object", properties: { problems_only: { type: "boolean" } } },
    readOnly: true,
    async run({ deps }, args) {
      const h = await hubHealth(deps);
      const watches = (bool(args, "problems_only", false) ? h.watches.filter((w) => w.level === "warn" || w.level === "bad") : h.watches).map((w) => ({
        watch_id: w.watch.id,
        label: w.watch.label,
        trip: w.trip?.slug ?? null,
        level: w.level,
        reasons: w.reasons,
        last_checked_at: w.watch.last_checked_at,
        results: w.results,
        usual_results: w.usual_results,
        priced: w.priced,
        usual_priced: w.usual_priced,
        recent: w.history.slice(-8).map((c) => `${c.started_at.slice(5, 16)} ${c.status} ${c.results}/${c.priced}`),
      }));
      return { summary: h.summary, watches, agents: h.agents.issues };
    },
  },
  {
    name: "hub_status",
    description: "Whether the schedule, phone notifications and price tools are set up and working.",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
    async run(ctx) {
      return ctx.status ? await ctx.status() : { status: "unknown" };
    },
  },
];

export function searchesPerCheck(kind: string, params: Record<string, unknown>): number {
  if (kind === "flight") {
    const p = params as { from: string[]; to: string[]; dates: string[] };
    return p.from.length * p.to.length * p.dates.length;
  }
  if (kind === "stay") return ((params.pairs as unknown[]) ?? []).length + ((params.shortlist as unknown[]) ?? []).length;
  return 1;
}
