import {
  dismissAlert,
  getWatch,
  InvalidInput,
  listAlerts,
  listSeries,
  listWatches,
  seriesHistory,
  setActive,
  setTarget,
} from "@travel-hub/watch";
import { type CheckRun, checkAndNotify } from "../check.ts";
import { isDate, shortDate } from "../dates.ts";
import { type Deps, NAMESPACE } from "../deps.ts";
import { tripOverview } from "../overview.ts";
import { DEFAULT_MAX_LAYOVER_HOURS, type FlightOption, flightDates, layoverOk, layovers, type MaxStops, searchFlights } from "../providers/flights.ts";
import { type StayOption, searchStays, stayDetails } from "../providers/stays.ts";
import type { RankedTrip, RankOptions } from "../ranking.ts";
import { getTrip, listTrips, MEALS, type Meals, saveTrip, type TripStatus, tripOwner } from "../trips.ts";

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

function brief(o: FlightOption, passengers: number) {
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

function briefStay(o: StayOption) {
  return {
    key: o.key,
    name: o.name,
    nightly_cents: o.nightly_cents,
    total_cents: o.total_cents,
    nights: o.nights,
    stars: o.stars,
    rating: o.rating,
    reviews: o.reviews,
    amenities: o.amenities,
    deal_pct: o.deal_pct,
    /** Google doesn't say what a rate includes; only some names do. Confirm before setting meals with set_hotel_info. */
    name_says_all_inclusive: /all[\s-]*inclusive/i.test(o.name),
  };
}

function briefRanked(r: RankedTrip, travelers: number) {
  return {
    total_cents: r.total_cents,
    nights: r.nights,
    per_night_cents: r.per_night_cents,
    places: r.places,
    breakdown: r.breakdown,
    legs: r.legs.map((l) => ({ leg: l.label, route: `${l.from}→${l.to}`, date: l.date, fare_cents: l.fare_cents, bag_cents: l.bag_cents, ...brief(l.option, travelers) })),
    stays: r.stays.map((s) => ({
      stay: s.label,
      check_in: s.check_in,
      check_out: s.check_out,
      nights: s.nights,
      hotel: briefStay(s.hotel),
      meals: s.meals,
      taxes_cents: s.taxes_cents,
      food_cents: s.food_cents,
      ground_cents: s.ground_cents,
      transfers: s.transfers,
      alternatives: s.alternatives,
    })),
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
    new_alerts: [...run.alerts, ...run.trip_alerts].map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message })),
    push: run.push,
  };
}

// ---------- tools ----------

export const TOOLS: Tool[] = [
  {
    name: "search_flights",
    description:
      "Live Google Flights search for one-way fares on one date. Accepts several origins and destinations (searched pair by pair, up to 6 pairs). Prices are the total for all passengers, cheapest first. " +
      `Fares with a layover over ${DEFAULT_MAX_LAYOVER_HOURS} hours are left out unless max_layover_hours says otherwise.`,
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
          const all = await searchFlights(deps, { from: f, to: t, date: d, passengers, max_stops: stops(args), airlines: list(args, "airlines"), depart_window: str(args, "depart_window") });
          const options = all.filter((o) => layoverOk(o, maxLayover));
          routes.push({ route: `${f}→${t}`, date: d, options_found: options.length, skipped_for_layovers: all.length - options.length, options: options.slice(0, limit).map((o) => brief(o, passengers)) });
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
      "Live Google Hotels search: hotels, resorts and vacation rentals for a place and dates (up to 25). nightly_cents is Google's nightly price, usually before taxes; total_cents = nightly × nights. Use the key with stay_details or a trip's stay shortlist.",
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
    description: "Rooms and rates (by booking site, with cancellation terms) for one hotel from search_stays, for given dates.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string", description: "Hotel key from search_stays" }, check_in: { type: "string" }, check_out: { type: "string" } },
      required: ["key", "check_in", "check_out"],
    },
    readOnly: true,
    openWorld: true,
    async run({ deps }, args) {
      const json = (await stayDetails(deps, { key: str(args, "key", true), check_in: date(args, "check_in", true), check_out: date(args, "check_out", true) })) as {
        hotel?: Record<string, unknown> & { rooms?: { name: string; rates?: Record<string, unknown>[] }[] };
      };
      const h = json.hotel ?? {};
      return {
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
        nearby: h.nearby,
        rooms: (h.rooms ?? []).slice(0, 12).map((r) => ({
          name: r.name,
          rates: (r.rates ?? []).slice(0, 4).map(({ deeplink_url: _drop, ...rest }) => rest),
        })),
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
      "One saved trip: its spec, the best door-to-door combinations with full breakdowns (flights, bags, transfers, hotel, taxes, food), sorted by cost per night away (or by total), the cheapest option for each trip length, the date grid (cheapest total per first-leg date and origin), each leg's current fare per route and day, and recent alerts. Ranking options narrow the result.",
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
      return {
        trip: { id: t.id, slug: t.slug, name: t.name, status: t.status, notes: t.notes, spec: t.spec },
        cheapest: o.ranking.options.map((r) => briefRanked(r, t.spec.travelers)),
        combinations_priced: o.ranking.combinations,
        by_length: o.ranking.by_length,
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
                airlines: f.best?.airlines,
                stops: f.best?.stops,
                nonstop_cents: f.best_nonstop?.price_cents ?? null,
              })),
            }))
          : undefined,
        stays: o.stays.map((s) => ({
          stay: s.label,
          watch_id: s.watch?.id ?? null,
          last_checked_at: s.watch?.last_checked_at ?? null,
          hotels_seen: s.hotels.length,
          shortlisted: s.hotels.filter((h) => h.shortlisted).map((h) => ({ key: h.key, name: h.name, prices: h.prices })),
        })),
        alerts: o.alerts.slice(0, 10).map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message, created_at: a.created_at })),
      };
    },
  },
  {
    name: "save_trip",
    description: `Create a trip, or update one (pass trip). Saving creates or updates its watches, which run on a schedule; call check_now to price it right away.
spec: { travelers, currency?, legs: [{ id, label, from: [airports], to: [airports], dates: { from, to }, max_stops?, max_layover_hours? }],
  stays: [{ id, label, query, after_leg, before_leg, min_nights?, max_nights?, min_rating?, min_stars?, shortlist?: [hotel keys],
    ground: { AIRPORT: cents for the party each way between that airport and the stay }, ground_notes?: { AIRPORT: how, e.g. "train + taxi, about 1 hour" }, ground_note?,
    tax_pct?: taxes and fees as % of the hotel price, tax_note?, food_per_day_cents?: food for the party per day where meals aren't included (breakfast-only counts 75%),
    hotels?: { HOTEL_KEY: { meals: "all_inclusive" | "breakfast" | "none", note? } } (or use set_hotel_info) }],
  max_layover_hours?: longest layover on any leg in hours (default 8; null for none; legs can override with their own max_layover_hours),
  home_ground?: { AIRPORT: { cents, note } }, bag_fees?: { AIRLINE: cents per traveler per flight }, bag_note?,
  gap_notes?: { LEG_ID: why nothing is priced between that leg and the next, e.g. "staying with family" }, gap_places?: { LEG_ID: place name for those nights, e.g. "Porto" },
  alerts?: { min_drop_cents, min_drop_pct }, intervals?: { flights, stays } (minutes) }.
Legs are one-way and in order; a stay sits between two consecutive legs. Pass the whole spec when changing it.`,
    inputSchema: {
      type: "object",
      properties: {
        trip: { ...tripArg, description: "Omit to create a new trip" },
        name: { type: "string" },
        status: { type: "string", enum: ["planning", "booked", "done", "archived"], description: "Only planning trips are watched" },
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
      "Record what a hotel's rate includes (meals) and a short research note, for one stay of a trip, without resending the whole spec. Ranking uses meals to add the trip's food budget for hotels that don't include them. Research it first (the hotel's site, stay_details, reviews); Google's data doesn't say.",
    inputSchema: {
      type: "object",
      properties: {
        trip: tripArg,
        stay: { type: "string", description: "Stay id from the spec" },
        key: { type: "string", description: "Hotel key from search_stays or the shortlist" },
        meals: { type: "string", enum: MEALS, description: "What the rate Google shows includes" },
        note: { type: "string", description: "Short, e.g. 'All-inclusive rates only; $25 resort fee per night'" },
      },
      required: ["trip", "stay", "key"],
    },
    readOnly: false,
    async run({ deps }, args) {
      const trip = await getTrip(deps.db, str(args, "trip", true));
      const stayId = str(args, "stay", true);
      const key = str(args, "key", true);
      const meals = str(args, "meals") as Meals | undefined;
      if (meals !== undefined && !MEALS.includes(meals)) throw new InvalidInput(`meals must be one of ${MEALS.join(", ")}`);
      const stays = trip.spec.stays.map((s) => (s.id === stayId ? { ...s, hotels: { ...(s.hotels ?? {}), [key]: { meals: meals ?? s.hotels?.[key]?.meals, note: str(args, "note") ?? s.hotels?.[key]?.note } } } : s));
      if (!trip.spec.stays.some((s) => s.id === stayId)) throw new InvalidInput(`No stay ${stayId} in this trip`);
      const saved = await saveTrip(deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, stays } }, deps.now());
      return { stay: stayId, hotels: saved.trip.spec.stays.find((s) => s.id === stayId)?.hotels };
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
        const priced = series.filter((s) => s.last_price_cents !== null);
        const cheapest = priced.reduce<(typeof priced)[number] | null>((m, s) => (!m || s.last_price_cents! < m.last_price_cents! ? s : m), null);
        out.push({
          id: w.id,
          label: w.label,
          kind: w.kind,
          active: w.active,
          target_cents: w.target_cents,
          every_minutes: w.interval_minutes,
          last_checked_at: w.last_checked_at,
          next_check_at: w.next_check_at,
          last_error: w.last_error,
          series: series.length,
          cheapest_now: cheapest ? { series: cheapest.series, label: cheapest.label, price_cents: cheapest.last_price_cents, low_cents: cheapest.low_cents } : null,
        });
      }
      return { watches: out };
    },
  },
  {
    name: "price_history",
    description: "A watch's series (one per route and day, or hotel and dates) with latest, low and high; pass series for its full history.",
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
        return { watch: w.label, series, history: await seriesHistory(deps.db, id, series, since) };
      }
      const rows = await listSeries(deps.db, id);
      return {
        watch: w.label,
        series: rows
          .filter((r) => w.kind !== "stay" || (w.params.shortlist as string[] | undefined)?.some((k) => r.series.startsWith(`${k}|`)) || rows.length <= 60)
          .map((r) => ({ series: r.series, label: r.label, last_cents: r.last_price_cents, low_cents: r.low_cents, high_cents: r.high_cents, low_at: r.low_at, observations: r.observations })),
      };
    },
  },
  {
    name: "set_target",
    description: "Set (or clear with null) a watch's target price in cents; an alert fires when any of its series drops to or below it.",
    inputSchema: { type: "object", properties: { watch_id: { type: "integer" }, target_cents: { type: ["integer", "null"] } }, required: ["watch_id", "target_cents"] },
    readOnly: false,
    async run({ deps }, args) {
      const v = args.target_cents;
      const target = v === null ? null : int(args, "target_cents", 0, 1, 1e9);
      const w = await setTarget(deps.db, int(args, "watch_id", 0, 1, 1e9), target, deps.now());
      return { id: w.id, label: w.label, target_cents: w.target_cents };
    },
  },
  {
    name: "pause_watch",
    description: "Pause or resume a watch.",
    inputSchema: { type: "object", properties: { watch_id: { type: "integer" }, paused: { type: "boolean" } }, required: ["watch_id", "paused"] },
    readOnly: false,
    async run({ deps }, args) {
      const w = await setActive(deps.db, int(args, "watch_id", 0, 1, 1e9), !bool(args, "paused", true), deps.now());
      return { id: w.id, label: w.label, active: w.active };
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
    description: "Recent alerts, newest first: new lows, targets hit, cheaper whole trips, failing checks.",
    inputSchema: { type: "object", properties: { include_dismissed: { type: "boolean" }, limit: { type: "integer" } } },
    readOnly: true,
    async run({ deps }, args) {
      const alerts = await listAlerts(deps.db, { namespace: NAMESPACE, includeDismissed: bool(args, "include_dismissed", false), limit: int(args, "limit", 30, 1, 200) });
      return { alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, title: a.title, message: a.message, created_at: a.created_at, pushed: !!a.notified_at, dismissed: !!a.dismissed_at })) };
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
