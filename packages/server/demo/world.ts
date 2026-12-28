import { type BookingInput, checkAndNotify, type Deps, getTrip, saveBooking, saveTrip, setHotelFeedback, setHotelProfile, setPeople, setPick, type Trip } from "@travel-hub/core";
import { type SqlDriver, setSeriesTarget, listWatches } from "@travel-hub/watch";
import type { NotebookFiles } from "../../web/src/demo/notebook.ts";
import { type Hotel, hotelKey as key, type MadeUpWorld, madeUpGoogle } from "./google.ts";

/**
 * The demo's three trips, played through the hub's own code: trips are saved, prices checked twice a day,
 * hotels researched and bookings made, each on its day. Only the inputs are made up here; every ranking,
 * rating and alert is the hub's. The people, airlines and hotels don't exist.
 */
export const START = "2030-12-18T14:20:00.000Z";
/** The demo's last moment, 40 minutes after its last check: its clock starts here. */
export const AS_OF = "2031-02-12T15:00:00.000Z";
const LAST_CHECK = Date.parse("2031-02-12T14:20:00.000Z");
const HALF_DAY = 12 * 3600_000;

const hotel = (name: string, nightly: number, stars: number, rating: number, reviews: number, amenities: string[], shy = false): Hotel => ({ name, nightly, stars, rating, reviews, amenities, shy });

const WORLD: MadeUpWorld = {
  seed: "travel-hub-demo-1",
  start: START,
  airlines: { L7: "Lakeshore Air", Q8: "Quillwing", N4: "Nimbus Four", K9: "Kestrel Regional" },
  utc: { ORD: -5, MKE: -5, YYZ: -4, YQY: -3, AMS: 2, FRA: 2, LHR: 1, OSL: 1, TOS: 1, ATH: 3, CHQ: 3, HER: 3 },
  routes: {
    "ORD-ATH": {
      fare: 1480,
      dates: { "2031-05-09": 1.06, "2031-05-11": 0.97 },
      ways: [
        { factor: 1, segs: [["ORD", "FRA", "17:05", "08:20+1", "L7"], ["FRA", "ATH", "10:10+1", "13:55+1", "Q8"]] },
        { factor: 1.08, segs: [["ORD", "AMS", "18:40", "09:50+1", "Q8"], ["AMS", "ATH", "12:05+1", "16:30+1", "Q8"]] },
        { factor: 0.9, segs: [["ORD", "LHR", "20:15", "10:05+1", "N4"], ["LHR", "ATH", "19:50+1", "01:30+2", "N4"]] },
        { factor: 1.36, segs: [["ORD", "ATH", "16:30", "10:40+1", "L7"]] },
      ],
    },
    "MKE-ATH": {
      fare: 1420,
      dates: { "2031-05-09": 1.05 },
      ways: [
        { factor: 1, segs: [["MKE", "YYZ", "14:10", "16:45", "K9"], ["YYZ", "ATH", "18:55", "12:20+1", "Q8"]] },
        { factor: 1.12, segs: [["MKE", "ORD", "13:30", "14:25", "L7"], ["ORD", "FRA", "17:05", "08:20+1", "L7"], ["FRA", "ATH", "10:10+1", "13:55+1", "Q8"]] },
      ],
    },
    "ATH-CHQ": {
      fare: 168,
      ways: [
        { factor: 1, segs: [["ATH", "CHQ", "09:15", "10:05", "K9"]] },
        { factor: 1.14, segs: [["ATH", "CHQ", "15:40", "16:30", "Q8"]] },
        { factor: 0.86, segs: [["ATH", "CHQ", "05:50", "06:40", "K9"]] },
      ],
    },
    "ATH-HER": {
      fare: 142,
      ways: [
        { factor: 1, segs: [["ATH", "HER", "10:30", "11:25", "K9"]] },
        { factor: 1.2, segs: [["ATH", "HER", "17:05", "18:00", "Q8"]] },
      ],
    },
    "CHQ-ORD": {
      fare: 1390,
      dates: { "2031-05-22": 0.94, "2031-05-24": 1.07 },
      ways: [
        { factor: 1, segs: [["CHQ", "FRA", "08:05", "10:25", "Q8"], ["FRA", "ORD", "13:15", "15:35", "L7"]] },
        { factor: 1.07, segs: [["CHQ", "ATH", "07:20", "08:10", "K9"], ["ATH", "AMS", "10:05", "12:40", "Q8"], ["AMS", "ORD", "15:10", "17:05", "Q8"]] },
      ],
    },
    "CHQ-MKE": {
      fare: 1440,
      ways: [{ factor: 1, segs: [["CHQ", "FRA", "08:05", "10:25", "Q8"], ["FRA", "ORD", "13:15", "15:35", "L7"], ["ORD", "MKE", "18:20", "19:15", "L7"]] }],
    },
    "HER-ORD": {
      fare: 1330,
      dates: { "2031-05-22": 0.95, "2031-05-24": 1.06 },
      ways: [
        { factor: 1, segs: [["HER", "ATH", "06:30", "07:25", "K9"], ["ATH", "ORD", "11:55", "15:50", "L7"]] },
        { factor: 0.92, segs: [["HER", "LHR", "09:20", "11:40", "N4"], ["LHR", "ORD", "14:30", "17:25", "N4"]] },
      ],
    },
    "HER-MKE": {
      fare: 1405,
      ways: [{ factor: 1, segs: [["HER", "FRA", "08:40", "11:10", "Q8"], ["FRA", "YYZ", "13:20", "15:55", "Q8"], ["YYZ", "MKE", "18:10", "18:50", "K9"]] }],
    },
    "ORD-TOS": {
      fare: 1240,
      ways: [
        { factor: 1, segs: [["ORD", "OSL", "18:15", "09:35+1", "Q8"], ["OSL", "TOS", "18:50+1", "20:45+1", "K9"]] },
        { factor: 1.04, segs: [["ORD", "OSL", "18:15", "09:35+1", "Q8"], ["OSL", "TOS", "12:10+1", "14:05+1", "K9"]] },
      ],
    },
    "TOS-ORD": {
      fare: 1190,
      ways: [{ factor: 1, segs: [["TOS", "OSL", "07:30", "09:25", "K9"], ["OSL", "ORD", "12:40", "15:05", "Q8"]] }],
    },
    "ORD-YQY": { fare: 520, ways: [{ factor: 1, segs: [["ORD", "YYZ", "08:20", "10:50", "L7"], ["YYZ", "YQY", "12:35", "15:55", "K9"]] }] },
    "YQY-ORD": { fare: 540, ways: [{ factor: 1, segs: [["YQY", "YYZ", "12:10", "13:40", "K9"], ["YYZ", "ORD", "16:00", "16:45", "L7"]] }] },
  },
  towns: {
    "Athens old town": {
      taxPct: 13,
      hotels: [
        hotel("Hotel Quince & Kite", 182, 4, 4.6, 1240, ["Rooftop bar", "Breakfast", "Air conditioning"]),
        hotel("The Marble Fig", 236, 4, 4.7, 890, ["Rooftop pool", "Breakfast", "Spa"]),
        hotel("Ninth Lantern Rooms", 128, 3, 4.4, 610, ["Kitchenette", "Air conditioning"]),
        hotel("Owl & Olive House", 154, 3, 4.5, 1505, ["Terrace", "Air conditioning"]),
        hotel("Pillar Street Suites", 211, 4, 4.3, 402, ["Kitchen", "Laundry"], true),
        hotel("Tin Drachma Hostel", 61, 2, 3.9, 2210, ["Bar", "Shared kitchen"]),
      ],
    },
    "Chania Crete": {
      taxPct: 13,
      hotels: [
        hotel("Olive Comet Resort", 338, 5, 4.6, 2140, ["All-inclusive", "3 pools", "Private beach", "Tennis"]),
        hotel("Sparrow Windmill Bay", 286, 4, 4.4, 1720, ["All-inclusive", "Pool", "Beach", "Kids' club"]),
        hotel("Harbour Thimble House", 194, 4, 4.8, 760, ["Breakfast", "Sea view", "Terrace"]),
        hotel("Salt Button Hotel", 162, 3, 4.5, 980, ["Breakfast", "Pool", "Bikes"]),
        hotel("Tortoise Moon Apartments", 118, 3, 4.6, 540, ["Kitchen", "Pool", "Parking"]),
        hotel("The Lemon Astronomer", 247, 4, 4.7, 415, ["Rooftop pool", "Breakfast", "Spa"]),
        hotel("Casa Paper Boat", 141, 3, 4.2, 320, ["Kitchen", "Beach 200 m"], true),
        hotel("Kri-Kri Garden Rooms", 97, 2, 4.1, 860, ["Garden", "Parking"]),
        hotel("Blue Ladder Beach Club", 312, 5, 4.3, 1330, ["All-inclusive", "Beach", "Water sports"]),
        hotel("Fourteen Steps Pension", 84, 2, 3.8, 290, ["Breakfast"], true),
      ],
    },
    Tromsø: {
      taxPct: 12,
      hotels: [
        hotel("Hotel Polar Teacup", 188, 4, 4.5, 1310, ["Breakfast", "Sauna", "Harbour view"]),
        hotel("The Woollen Compass", 231, 4, 4.7, 720, ["Breakfast", "Hot tub", "Bar"]),
        hotel("Seven Mittens Lodge", 149, 3, 4.4, 560, ["Kitchen", "Sauna"]),
        hotel("Aurora Pantry Rooms", 118, 3, 4.1, 830, ["Kitchenette"]),
      ],
    },
    "Baddeck Cape Breton": {
      taxPct: 15,
      hotels: [
        hotel("The Fiddle & Heron Inn", 146, 3, 4.7, 480, ["Breakfast", "Lake view"]),
        hotel("Kettle Cove Cabins", 119, 3, 4.5, 260, ["Kitchen", "Fire pit"]),
        hotel("Maple Lantern Motel", 92, 2, 4.0, 390, ["Parking"]),
      ],
    },
  },
  sales: [
    // A week of cheap flights that came and went, one that's on now, and a hotel cutting its price this week.
    { on: "ORD-ATH", from: "2031-01-20", to: "2031-01-25", factor: 0.84 },
    { on: "MKE-ATH", from: "2031-01-21", to: "2031-01-24", factor: 0.9 },
    { on: "CHQ-ORD", from: "2031-01-05", to: "2031-01-08", factor: 1.18 },
    { on: "HER-ORD-2031-05-22", from: "2031-02-10", to: "2031-02-28", factor: 0.8 },
    { on: "Olive Comet Resort", from: "2031-02-09", to: "2031-02-28", factor: 0.7 },
    { on: "Harbour Thimble House", from: "2031-01-28", to: "2031-02-03", factor: 0.82 },
    { on: "The Marble Fig", from: "2031-02-11", to: "2031-02-20", factor: 0.78 },
    { on: "Hotel Polar Teacup", from: "2031-01-06", to: "2031-01-12", factor: 0.85 },
  ],
};

const CRETE = {
  travelers: 2,
  legs: [
    { id: "out", label: "To Athens", from: ["ORD", "MKE"], to: ["ATH"], dates: { from: "2031-05-09", to: "2031-05-11" }, max_stops: "ANY" },
    { id: "island", label: "To Crete", from: ["ATH"], to: ["CHQ", "HER"], dates: { from: "2031-05-13", to: "2031-05-14" }, depart_after: { ATH: "08:00" } },
    { id: "home", label: "Home", from: ["CHQ", "HER"], to: ["ORD", "MKE"], dates: { from: "2031-05-22", to: "2031-05-24" } },
  ],
  stays: [
    {
      id: "athens",
      label: "Athens",
      query: "Athens old town",
      after_leg: "out",
      before_leg: "island",
      min_nights: 2,
      max_nights: 4,
      min_rating: 4.2,
      shortlist: ["Hotel Quince & Kite", "The Marble Fig", "Owl & Olive House"].map(key),
      ground: { ATH: 4400 },
      ground_notes: { ATH: "metro, about 45 minutes" },
      tax_pct: 13,
      food_per_day_cents: 11000,
      food_note: "Lunch and dinner at small tavernas",
      hotels: { [key("Hotel Quince & Kite")]: { meals: "breakfast" }, [key("The Marble Fig")]: { meals: "breakfast" }, [key("Owl & Olive House")]: { meals: "none" } },
    },
    {
      id: "crete",
      label: "Chania",
      query: "Chania Crete",
      after_leg: "island",
      before_leg: "home",
      min_nights: 8,
      max_nights: 11,
      min_rating: 4.2,
      min_stars: 3,
      shortlist: ["Olive Comet Resort", "Sparrow Windmill Bay", "Harbour Thimble House", "Salt Button Hotel", "Tortoise Moon Apartments", "The Lemon Astronomer"].map(key),
      ground: { CHQ: 3200, HER: 15500 },
      ground_notes: { CHQ: "taxi, 25 minutes", HER: "bus along the coast, 2 hours 45" },
      tax_pct: 13,
      food_per_day_cents: 12500,
      hotels: {
        [key("Olive Comet Resort")]: { meals: "all_inclusive", note: "All meals and local drinks; the grill needs a booking" },
        [key("Sparrow Windmill Bay")]: { meals: "all_inclusive" },
        [key("Harbour Thimble House")]: { meals: "breakfast", refundable_pct: 11, refundable_note: "Its own site, free to cancel until a week before" },
        [key("Salt Button Hotel")]: { meals: "breakfast" },
        [key("The Lemon Astronomer")]: { meals: "breakfast" },
        [key("Tortoise Moon Apartments")]: { meals: "none", note: "Kitchen, and a bakery next door" },
      },
    },
  ],
  bag_fees: { N4: 4500, K9: 2500 },
  bag_note: "One checked bag each where the fare leaves it out",
  home_ground: { MKE: { cents: 7000, note: "Train and a taxi home" } },
  alerts: { min_drop_cents: 3000, min_drop_pct: 4, push: "important", deal_pct: 25 },
  intervals: { flights: 720, stays: 1440 },
};

const NORTH = {
  travelers: 2,
  legs: [
    { id: "out", label: "To Tromsø", from: ["ORD"], to: ["TOS"], dates: { from: "2031-03-07", to: "2031-03-08" }, max_layover_hours: 10 },
    { id: "home", label: "Home", from: ["TOS"], to: ["ORD"], dates: { from: "2031-03-14", to: "2031-03-15" } },
  ],
  stays: [
    {
      id: "north",
      label: "Tromsø",
      query: "Tromsø",
      after_leg: "out",
      before_leg: "home",
      min_nights: 5,
      max_nights: 7,
      min_rating: 4,
      shortlist: ["Hotel Polar Teacup", "The Woollen Compass", "Seven Mittens Lodge"].map(key),
      ground: { TOS: 2600 },
      ground_notes: { TOS: "airport bus, 15 minutes" },
      tax_pct: 12,
      food_per_day_cents: 14000,
      hotels: { [key("Hotel Polar Teacup")]: { meals: "breakfast" }, [key("The Woollen Compass")]: { meals: "breakfast" }, [key("Seven Mittens Lodge")]: { meals: "none" } },
    },
  ],
  bag_fees: { K9: 2500 },
  alerts: { push: "important" },
  intervals: { flights: 720, stays: 1440 },
};

const BRETON = {
  travelers: 2,
  legs: [
    { id: "out", label: "To Cape Breton", from: ["ORD"], to: ["YQY"], dates: { from: "2030-10-04", to: "2030-10-05" } },
    { id: "home", label: "Home", from: ["YQY"], to: ["ORD"], dates: { from: "2030-10-10", to: "2030-10-11" } },
  ],
  stays: [
    {
      id: "lake",
      label: "Baddeck",
      query: "Baddeck Cape Breton",
      after_leg: "out",
      before_leg: "home",
      min_nights: 5,
      max_nights: 7,
      shortlist: ["The Fiddle & Heron Inn", "Kettle Cove Cabins"].map(key),
      ground: { YQY: 0 },
      ground_notes: { YQY: "rental car, 1 hour" },
      tax_pct: 15,
      food_per_day_cents: 9000,
      hotels: { [key("The Fiddle & Heron Inn")]: { meals: "breakfast" }, [key("Kettle Cove Cabins")]: { meals: "none" } },
    },
  ],
  intervals: { flights: 720, stays: 1440 },
};

const PROFILES: Record<string, Parameters<typeof setHotelProfile>[2]> = {
  "Olive Comet Resort": { name: "Olive Comet Resort", offerings: ["3 pools, one for adults", "Private beach", "Tennis", "Shuttle to the old town"], pros: ["Everything included, drinks too", "Quiet cove"], cons: ["20 minutes from the old town", "Dinner is a buffet most nights"], bed: "King or two doubles; king on request", location: "On a cove 9 km west of Chania", notes: null },
  "Sparrow Windmill Bay": { name: "Sparrow Windmill Bay", offerings: ["Large pool", "Kids' club", "Beach across the road"], pros: ["Good value for all-inclusive"], cons: ["Busy with families", "Thin walls, say several reviews"], bed: "Two doubles", location: "12 km west of Chania, on the bus line", notes: null },
  "Harbour Thimble House": { name: "Harbour Thimble House", offerings: ["Roof terrace over the harbor", "Breakfast cooked to order"], pros: ["In the middle of the old town", "Best breakfast of the lot"], cons: ["No pool", "Four flights of stairs"], bed: "King", location: "Old harbor, two minutes from the lighthouse walk", notes: "Room 5 has the balcony." },
  "Salt Button Hotel": { name: "Salt Button Hotel", offerings: ["Small pool", "Free bikes"], pros: ["Ten minutes' walk to a sandy beach"], cons: ["Street noise on the front side"], bed: "Queen", location: "Between the old town and the beach", notes: null },
  "Tortoise Moon Apartments": { name: "Tortoise Moon Apartments", offerings: ["Kitchen", "Shared pool", "Free parking"], pros: ["Cheapest that still scores well", "Bakery next door"], cons: ["Needs a car or the bus"], bed: "Queen and a sofa bed", location: "Village 5 km south of Chania", notes: null },
  "The Marble Fig": { name: "The Marble Fig", offerings: ["Rooftop pool", "Spa"], pros: ["View of the hill from the roof"], cons: ["Rooms are small for the price"], bed: "King", location: "Old town, five minutes from the metro", notes: null },
  "Hotel Polar Teacup": { name: "Hotel Polar Teacup", offerings: ["Sauna", "Harbor view", "Hot drinks all day"], pros: ["Tour buses stop outside"], cons: ["Dark rooms on the lower floors"], bed: "King", location: "On the harbor, in the center", notes: null },
};

const GUIDE = `# Tromsø

Tap a day for the plan. The tour's number is under Phone numbers.

## 2031-03-08 · Arrive

- The airport bus stops outside the doors; pay by card
- Late check-in: the desk is open all night

## 2031-03-10 · Northern lights

- Pick-up outside the hotel at **18:30**
- Wear every layer. They lend boots and suits
- [ ] Charge the camera, and bring the spare battery

## 2031-03-12 · Dog sledding

- Bus leaves the harbor at **9:15**, back by 14:00
- Lunch by the fire is included

## What to eat

| Place | Good for |
|---|---|
| Fish counter on the quay | A quick lunch |
| The bakery by the library | Cinnamon buns, early |

## If it's cloudy

The library café, the cable car if the wind drops, or the polar museum.
`;

export interface DemoWorld {
  notebook: NotebookFiles;
  trips: { crete: Trip; north: Trip; breton: Trip };
}

/** Play eight weeks (and one earlier trip) into an empty, migrated database. */
export async function buildWorld(db: SqlDriver): Promise<DemoWorld> {
  let t = Date.parse("2030-09-08T14:20:00.000Z");
  const now = () => new Date(t);
  const deps: Deps = { db, now, tools: madeUpGoogle(WORLD, now), notifier: { send: async () => {} }, sleep: async () => {} };
  const at = (iso: string) => {
    t = Date.parse(iso);
  };
  /** Check twice a day until a moment, doing each day's events once the clock passes them. */
  const run = async (until: number, events: [string, () => Promise<unknown>][] = []) => {
    const todo = [...events].sort(([a], [b]) => a.localeCompare(b));
    for (;;) {
      while (todo[0] && Date.parse(todo[0][0]) <= t) {
        const back = t;
        const [when, act] = todo.shift()!;
        at(when);
        await act();
        t = back;
      }
      await checkAndNotify(deps);
      if (t + HALF_DAY > until) break;
      t += HALF_DAY;
    }
    if (todo.length) throw new Error(`Events left over: ${todo.map(([w]) => w).join(", ")}`);
  };
  const book = (trip: Trip, b: BookingInput) => saveBooking(db, trip, b, now());

  await setPeople(db, ["Maya", "Theo"]);

  // ---- finished: a week of autumn leaves ----
  const breton = (await saveTrip(db, { name: "Cape Breton in the fall", spec: BRETON }, now())).trip;
  await run(Date.parse("2030-09-14T14:20:00.000Z"), []);
  at("2030-09-14T18:05:00.000Z");
  await book(breton, { kind: "flight", title: "L7 214 / K9 660", leg_id: "out", from: "ORD", to: "YQY", airline: "L7", flight_numbers: "L7 214, K9 660", starts: "2030-10-04T08:20", ends: "2030-10-04T15:55", price_cents: 104800, provider: "Lakeshore Air", confirmation: "DEMO4F" });
  await book(breton, { kind: "flight", title: "K9 661 / L7 215", leg_id: "home", from: "YQY", to: "ORD", airline: "K9", flight_numbers: "K9 661, L7 215", starts: "2030-10-11T12:10", ends: "2030-10-11T16:45", price_cents: 0, provider: "Lakeshore Air", confirmation: "DEMO4F" });
  await book(breton, { kind: "stay", title: "The Fiddle & Heron Inn", stay_id: "lake", hotel_key: key("The Fiddle & Heron Inn"), meals: "breakfast", room: "Lake view, king", starts: "2030-10-04T16:00", ends: "2030-10-11T10:00", price_cents: 116400, provider: "Booked direct", confirmation: "DEMO-771" });
  await book(breton, { kind: "car", title: "Small car", starts: "2030-10-04T16:15", ends: "2030-10-11T11:00", price_cents: 41200, provider: "Made-up Rentals", confirmation: "DEMO-CAR" });
  await book(breton, { kind: "activity", title: "Whale boat", starts: "2030-10-07T10:00", ends: "2030-10-07T13:00", price_cents: 15600, notes: "Dress for wind. Two pilot whales and a lot of gannets." });
  await saveTrip(db, { id_or_slug: breton.id, status: "booked" }, now());
  at("2030-10-13T15:00:00.000Z");
  await setHotelFeedback(db, key("The Fiddle & Heron Inn"), { who: "Maya", verdict: "love", note: "Would go back for the porch alone.", trip: breton.slug }, now());
  await setHotelFeedback(db, key("The Fiddle & Heron Inn"), { who: "Theo", verdict: "like", note: null, trip: breton.slug }, now());
  await saveTrip(db, { id_or_slug: breton.id, status: "done", notes: "A week of leaves, lobster and one very good porch." }, now());

  // ---- eight weeks: one trip being planned, one that gets booked ----
  at(START);
  const crete = (await saveTrip(db, { name: "Athens and Crete", spec: CRETE, notes: "Two weeks in May, before the crowds. Old towns, swimming, one day of doing nothing at all." }, now())).trip;
  const north = (await saveTrip(db, { name: "Northern lights", spec: NORTH }, now())).trip;
  const out = (await listWatches(db)).find((w) => w.owner_ref === `trip:${crete.id}/leg:out`)!;
  const verdict = (name: string, who: string, v: "love" | "like" | "maybe" | "no", note: string | null, slug: string) => () => setHotelFeedback(db, key(name), { who, verdict: v, note, trip: slug, name }, now());

  await run(LAST_CHECK, [
    ...Object.entries(PROFILES).map(([name, p], i): [string, () => Promise<unknown>] => [`2030-12-${20 + i}T16:00:00.000Z`, () => setHotelProfile(db, key(name), p, now())]),
    ["2030-12-28T19:00:00.000Z", verdict("Harbour Thimble House", "Maya", "love", "The terrace!", "athens-and-crete")],
    ["2030-12-28T19:05:00.000Z", verdict("Harbour Thimble House", "Theo", "like", "Lovely, but no pool.", "athens-and-crete")],
    ["2030-12-29T18:00:00.000Z", verdict("Sparrow Windmill Bay", "Theo", "no", "Thin walls. I need sleep.", "athens-and-crete")],
    ["2031-01-02T18:00:00.000Z", verdict("Olive Comet Resort", "Theo", "like", "Tennis.", "athens-and-crete")],
    ["2031-01-04T18:00:00.000Z", () => setSeriesTarget(db, out.id, "ORD-ATH-*", 130000, "two seats, one stop at most", now())],
    // The northern trip is booked in the second week of January, while the hotel is on sale.
    ["2031-01-09T20:10:00.000Z", () => book(north, { kind: "stay", title: "Hotel Polar Teacup", stay_id: "north", hotel_key: key("Hotel Polar Teacup"), meals: "breakfast", room: "Harbor view, king", starts: "2031-03-08T15:00", ends: "2031-03-15T11:00", price_cents: 1_309_000, currency: "NOK", trip_price_cents: 123_800, refundable_until: "2031-02-22", provider: "Booked direct", confirmation: "DEMO-88", contact: "Front desk: ask for the late check-in" })],
    [
      "2031-01-10T21:30:00.000Z",
      async () => {
        await book(north, { kind: "flight", title: "Q8 418 / K9 902", leg_id: "out", from: "ORD", to: "TOS", airline: "Q8", flight_numbers: "Q8 418, K9 902", starts: "2031-03-07T18:15", ends: "2031-03-08T20:45", price_cents: 241_600, provider: "Quillwing", confirmation: "DEMO7Q" });
        await book(north, { kind: "flight", title: "K9 903 / Q8 417", leg_id: "home", from: "TOS", to: "ORD", airline: "K9", flight_numbers: "K9 903, Q8 417", starts: "2031-03-15T07:30", ends: "2031-03-15T15:05", price_cents: 0, provider: "Quillwing", confirmation: "DEMO7Q" });
        await saveTrip(db, { id_or_slug: north.id, status: "booked" }, now());
      },
    ],
    ["2031-01-18T17:00:00.000Z", () => book(north, { kind: "activity", title: "Northern lights by minibus", starts: "2031-03-10T18:30", ends: "2031-03-11T00:30", price_cents: 32_400, refundable_until: "2031-03-08", provider: "Made-up Night Tours", confirmation: "DEMO-AUR", notes: "They drive to wherever the sky is clear." })],
    ["2031-01-18T17:10:00.000Z", () => book(north, { kind: "activity", title: "Dog sledding", starts: "2031-03-12T09:15", ends: "2031-03-12T14:00", price_cents: 39_000, provider: "Made-up Sled Co.", confirmation: "DEMO-DOG", notes: "Lunch included." })],
    ["2031-01-30T18:00:00.000Z", verdict("The Lemon Astronomer", "Maya", "like", null, "athens-and-crete")],
    [
      "2031-02-10T15:30:00.000Z",
      async () => {
        await setPick(db, crete, { stay_id: "crete", hotel_key: key("Olive Comet Resort"), headline: "Everything included on a quiet cove, a third under its usual price", reasoning: "With meals and drinks in the rate it costs about what the old-town hotels do once dinners are added, and it has the pool Theo wants. It gives up the old town: 20 minutes by shuttle.", score: 8.6, ranking: [{ key: key("Olive Comet Resort"), score: 8.6 }, { key: key("Harbour Thimble House"), score: 8.3, note: "Maya's favorite; no pool" }, { key: key("Tortoise Moon Apartments"), score: 7.4, note: "Cheapest, needs a car" }] }, now());
        await setPick(db, crete, { stay_id: "athens", hotel_key: key("Hotel Quince & Kite"), headline: "Breakfast on the roof, a short walk from everything", reasoning: "Nothing nearer the hill has breakfast and reviews this good for the price.", score: 8.1, ranking: [] }, now());
      },
    ],
  ]);

  // Only the latest price of each series needs its flight or hotel facts; the rest is history, and most of the file.
  await db.run("UPDATE observations SET detail = NULL, url = NULL");

  const notebook: NotebookFiles = { [north.slug]: { "guide.md": { text: GUIDE, modified: "2031-02-08T18:00:00.000Z" } } };
  return { notebook, trips: { crete: await getTrip(db, crete.id), north: await getTrip(db, north.id), breton: await getTrip(db, breton.id) } };
}
