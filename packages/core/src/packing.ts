import { getSetting, InvalidInput, NotFound, setSetting, type SqlDriver } from "@travel-hub/watch";
import { type Booking, bookedParts, dateOf, listBookings } from "./bookings.ts";
import { addDays, dayMonth, daysBetween, today } from "./dates.ts";
import type { Deps } from "./deps.ts";
import { getPassportCountry, isFresh } from "./entryRules.ts";
import { sharedPath } from "./notebook.ts";
import { type Amount, type GearItem, goodFor, itemKey, type ListItem, parseGear, parsePackingList, SPARE, type Tag, whenByName } from "./packingFiles.ts";
import { airportPlace, countryName, utcOffset } from "./places.ts";
import { loadRankInputs, rankTrip } from "./ranking.ts";
import { listTrips, type Trip } from "./trips.ts";
import { loadWeather, type PlaceWeather, tripPlaces, WEATHER_TABLE, type WeatherDay } from "./weather.ts";

/**
 * What to pack for a trip, worked out in code from the owner's own list, the gear they own and the trip's facts.
 * Nothing disappears without a word: what a trip doesn't seem to need is listed with the reason, and every
 * optional thing is offered on every trip. After a trip, two answers (what went unused, what was missed) shape
 * the lists of trips like it. The owner's files are only ever read; changes to them are proposed.
 */
export const PACKING_MIGRATIONS = [
  {
    id: "travel:0009_packing",
    sql: `${WEATHER_TABLE}
CREATE TABLE packing_items (
  trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  name TEXT NOT NULL,
  bring INTEGER,
  packed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (trip_id, item)
);
CREATE TABLE packing_trips (
  trip_id INTEGER PRIMARY KEY REFERENCES trips(id) ON DELETE CASCADE,
  options TEXT,
  debrief TEXT
);
CREATE TABLE packing_proposals (
  key TEXT PRIMARY KEY,
  decision TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
`,
  },
];

// ---------- the owner's files ----------

const FILES_KEY = "travel.packing_files";
export interface PackingFiles {
  /** Both relative to the trips folder. */
  list: string;
  gear: string;
}
const DEFAULT_FILES: PackingFiles = { list: "packing.md", gear: "gear.md" };

export const getPackingFiles = async (db: SqlDriver): Promise<PackingFiles> => ({ ...DEFAULT_FILES, ...(await getSetting<Partial<PackingFiles>>(db, FILES_KEY)) });

export async function setPackingFiles(db: SqlDriver, input: { list?: unknown; gear?: unknown }): Promise<PackingFiles> {
  const next = await getPackingFiles(db);
  if (input.list !== undefined) next.list = sharedPath(input.list);
  if (input.gear !== undefined) next.gear = sharedPath(input.gear);
  if (next.list === next.gear) throw new InvalidInput("The packing list and the gear list must be two files");
  await setSetting(db, FILES_KEY, next);
  return next;
}

// ---------- what's kept per trip ----------

export type Bags = "carry_on" | "checked";
/** What a trip is for. The hub guesses from its name, notes and activities; the owner's choice wins. */
export const ACTIVITIES = ["beach", "hiking", "snow", "sport", "dressy", "camping", "work"] as const satisfies readonly Tag[];
export type Activity = (typeof ACTIVITIES)[number];

interface Options {
  bags?: Bags;
  laundry?: boolean;
  activities?: Activity[];
}

export interface PackingDebrief {
  /** What the trip was like, so the answers count for trips like it. */
  kinds: string[];
  ended: string;
  brought: { key: string; name: string }[];
  /** Keys out of `brought`. */
  unused: string[];
  /** Names, as typed. */
  missed: string[];
  by: string | null;
  at: string;
}

interface PastTrip {
  trip_id: number;
  name: string;
  debrief: PackingDebrief;
}

interface Mark {
  name: string;
  /** Yes, no, or not asked yet. */
  bring: boolean | null;
  packed: boolean;
}

// ---------- the view ----------

export interface PackingNote {
  text: string;
  /** Nobody has checked this for this trip, or the page was read too long ago. */
  check: boolean;
  source: { label: string; url: string; checked_on: string } | null;
  /** How to pack it, once it is coming. Not a reason to decide either way, so offers leave it out. */
  tip?: true;
}

export interface PackingItem {
  key: string;
  name: string;
  qty: number | null;
  /** Why it's here, or how the number came about, when that isn't obvious. */
  why: string | null;
  notes: PackingNote[];
  packed: boolean;
  /** A question about an item that has gone unused on the last three trips like this one. */
  ask: string | null;
}

export interface OptionalItem extends Pick<PackingItem, "key" | "name" | "notes"> {
  /** Why it suits this trip; null when nothing about the trip suggests it. */
  suits: string | null;
  /** What it comes from: the gear list or the "Consider" part of the packing list. */
  from: "gear" | "consider";
  bring: boolean | null;
  /** Set when the hub answered yes for them, and why. */
  because: string | null;
  packed: boolean;
}

export interface LeftOut {
  key: string;
  name: string;
  why: string;
  /** They said no, rather than the trip. */
  declined: boolean;
}

export interface PackingWeather {
  label: string;
  /** "Forecast", "Usual weather", or which days are which. */
  basis: string;
  /** Null when there's nothing to say yet; `missing` then says why. */
  text: string | null;
  missing: string | null;
  source: { label: string; url: string | null } | null;
}

export interface PackingProposal {
  key: string;
  kind: "add" | "move";
  text: string;
  why: string;
  /** What to change in the file by hand. */
  edit: string;
  /** Agreed: the hub's lists already follow it, the file doesn't yet. */
  agreed: boolean;
}

export interface Packing {
  phase: "before" | "after";
  files: { list: { path: string; found: boolean }; gear: { path: string; found: boolean } };
  starts: string;
  ends: string;
  nights: number;
  /** Where the dates come from: bookings, the cheapest trip right now, or the first and last days it allows. */
  dates_from: "booked" | "cheapest" | "window";
  options: { bags: Bags | null; bags_why: string | null; laundry: boolean; activities: { id: Activity; on: boolean }[]; guessed: boolean };
  weather: PackingWeather[];
  sections: { title: string; items: PackingItem[] }[];
  /** "Want to bring these?" */
  optional: OptionalItem[];
  left_out: LeftOut[];
  to_pack: number;
  packed: number;
  /** Optional things nobody has answered yet. */
  to_decide: number;
  proposals: PackingProposal[];
  /** After the trip: what they said, or null when they haven't been asked. */
  debrief: PackingDebrief | null;
  /** After the trip: what they had with them, to pick the unused things from. */
  brought: { key: string; name: string }[];
}

export interface PackingFacts {
  today: string;
  passport: string;
  bookings: Booking[];
  /** The cheapest trip now, per leg: when it leaves and lands. */
  cheapest: Map<string, { leaves: string; lands: string }>;
  files: Packing["files"];
  list: ListItem[];
  gear: GearItem[];
  options: Options;
  marks: Map<string, Mark>;
  weather: Map<string, PlaceWeather>;
  has_weather_source: boolean;
  /** Every other trip with a debrief, latest first. */
  past: PastTrip[];
  debrief: PackingDebrief | null;
  decisions: Map<string, "agreed" | "declined">;
}

const and = (words: string[]): string => (words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

// ---------- the trip's facts ----------

const TEXT: Record<Activity, RegExp> = {
  beach: /\b(beach\w*|swim\w*|snorkel\w*|scuba|diving|surf\w*)\b/i,
  hiking: /\b(hik(e|es|ing)|trek\w*|trails?)\b/i,
  snow: /\b(snow\w*|ski|skiing|sledding|northern lights|aurora)\b/i,
  sport: /\b(tennis|golf|cycling|marathon|gym)\b/i,
  dressy: /\b(wedding|gala|opera|black tie)\b/i,
  camping: /\bcamp(ing|site)\b/i,
  work: /\b(conference|business trip|client)\b/i,
};
const DOING: Record<Activity, string> = { beach: "beach or swimming", hiking: "hiking", snow: "snow", sport: "sport", dressy: "dressing up", camping: "camping", work: "work" };

/** Laundry on a trip: clothes for this many nights, then wash. */
export const LAUNDRY_NIGHTS = 5;
/** Three in a row, on trips like this one, before the hub asks. */
export const UNUSED_BEFORE_ASKING = 3;

interface Setting {
  starts: string;
  ends: string;
  nights: number;
  dates_from: Packing["dates_from"];
  bags: Bags | null;
  bags_why: string | null;
  activities: Set<Activity>;
  /** What's true of this trip, and why. */
  has: Map<Tag, string>;
  /** Some place's weather isn't known, so nothing gets left out for it. */
  weather_unknown: boolean;
  weather: PackingWeather[];
  kinds: string[];
  abroad: string[];
}

function setting(trip: Trip, f: PackingFacts): Setting {
  const { spec } = trip;
  const booked = bookedParts(f.bookings).legs;
  const legs = spec.legs.map((l) => {
    const b = booked.get(l.id);
    if (b) return { from: "booked" as const, leaves: dateOf(b.starts), lands: dateOf(b.ends ?? b.starts), last: null };
    const c = f.cheapest.get(l.id);
    return c ? { from: "cheapest" as const, ...c, last: null } : { from: "window" as const, leaves: l.dates.from, lands: l.dates.from, last: l.dates.to };
  });
  const places = tripPlaces(trip, f.bookings);
  const last = legs.at(-1)!;
  const starts = legs[0]!.leaves;
  const ends = legs.length === 1 && places[0] ? addDays(last.lands, 7) : last.last ?? last.lands;
  const nights = Math.max(1, daysBetween(starts, ends));
  const dates_from = legs.some((l) => l.from === "window") ? "window" : legs.some((l) => l.from === "cheapest") ? "cheapest" : "booked";

  const has = new Map<Tag, string>();
  /** The first reason found stands; a place's own weather is added below, coldest and wettest first. */
  const add = (tag: Tag, why: string) => {
    if (!has.has(tag)) has.set(tag, why);
  };

  // ---- what they'll do ----
  const text = [trip.name, trip.notes ?? "", ...spec.stays.map((s) => s.label), ...f.bookings.filter((b) => b.status === "booked" && b.kind === "activity").map((b) => b.title)].join(" · ");
  const activities = new Set(f.options.activities ?? ACTIVITIES.filter((a) => TEXT[a].test(text)));
  for (const a of activities) add(a, `${DOING[a]} on this trip`);

  // ---- where ----
  const home = airportPlace(spec.legs[0]!.from[0]!);
  const abroad = [...new Set(places.map((p) => p.country).filter((c): c is string => !!c && c !== f.passport))];
  if (abroad.length) add("abroad", `you're going to ${and(abroad.map(countryName))}`);
  else if (places.every((p) => p.country)) add("home", `the trip stays in ${countryName(f.passport)}`);
  const far = places.some((p, i) => {
    const zone = airportPlace(spec.legs[i]!.to[0]!)?.zone;
    return home && zone && Math.abs(utcOffset(zone, p.from) - utcOffset(home.zone, p.from)) >= 240;
  });
  if (far) add("long_flight", "there's a long flight");

  // ---- bags ----
  const said = spec.bag_note ?? "";
  const guess: Bags | null = /carry.?on only|no checked bag|without checked/i.test(said) ? "carry_on" : /checked bags?/i.test(said) ? "checked" : null;
  const bags = f.options.bags ?? guess;
  if (bags) add(bags, bags === "carry_on" ? "carry-on only" : "you're checking a bag");

  // ---- weather ----
  const degrees = (c: number) => (f.passport === "US" ? `${Math.round((c * 9) / 5 + 32)}°F` : `${Math.round(c)}°C`);
  const weather: PackingWeather[] = [];
  let weather_unknown = !places.length;
  let known = false;
  places.forEach((p) => {
    const w = f.weather.get(p.leg_id);
    const i = spec.legs.findIndex((l) => l.id === p.leg_id);
    const from = legs[i]!.lands;
    const next = legs[i + 1];
    const to = next ? (next.last ?? next.leaves) : ends;
    const days = (w?.days ?? []).filter((d) => d.date >= from && d.date <= to);
    if (!days.length) {
      weather_unknown = true;
      const missing = !f.has_weather_source && !w ? "This hub has nowhere to look up the weather." : w?.error ? `${w.source?.label ?? "The weather service"} didn't answer. The hub tries again by itself.` : w && !w.spot ? `${w.source?.label ?? "The weather service"} doesn't know a place called ${p.names[0]}. A plainer name for the stay fixes it.` : !p.names.length ? "The trip doesn't name a town here." : "It comes with the next price check.";
      weather.push({ label: p.label, basis: "Weather not known yet", text: null, missing, source: null });
      return;
    }
    known = true;
    const said = placeWeather(p.label, days, degrees);
    for (const [tag, why] of said.tags) add(tag, why);
    // Say so when it's looked up under another name: that may be another town.
    const under = w!.spot && w!.spot.name.toLowerCase() !== p.label.toLowerCase() ? `, for ${w!.spot.name}` : "";
    weather.push({ label: p.label, basis: said.basis + under, text: said.text, missing: null, source: w!.source });
  });

  const kinds: string[] = [...activities];
  if (has.has("cold")) kinds.push("cold");
  if (has.has("warm")) kinds.push("warm");
  if (known && !has.has("cold") && !has.has("warm")) kinds.push("mild");
  return { starts, ends, nights, dates_from, bags, bags_why: f.options.bags ? null : guess ? `the trip's note says “${said}”` : null, activities, has, weather_unknown, weather, kinds, abroad };
}

/** One place's days in words, and what they mean for a bag. Thresholds in °C: cold nights 5, cool ones 13, warm days 22, hot ones 29. */
function placeWeather(label: string, days: WeatherDay[], degrees: (c: number) => string): { basis: string; text: string; tags: [Tag, string][] } {
  const forecast = days.filter((d) => d.kind === "forecast");
  const usual = days.filter((d) => d.kind === "usual");
  const high = mean(days.map((d) => d.high_c));
  const low = mean(days.map((d) => d.low_c));
  const expect = usual.length ? "usually " : "";
  const wetDays = (snow: boolean) => Math.round(forecast.filter((d) => d.snow === snow && d.wet >= 0.5).length + usual.filter((d) => d.snow === snow).reduce((n, d) => n + d.wet, 0));
  const rain = wetDays(false);
  const snow = wetDays(true);
  const falls = (n: number, what: string) => (usual.length ? `${what} on about ${n} of ${count(days.length, "day")}` : `${what} likely on ${count(n, "day")}`);
  const tags: [Tag, string][] = [];
  if (low <= 5) tags.push(["cold", `lows ${expect}around ${degrees(low)} in ${label}`]);
  if (low <= 13) tags.push(["cool", `lows ${expect}around ${degrees(low)} in ${label}`]);
  if (high >= 22) tags.push(["warm", `highs ${expect}around ${degrees(high)} in ${label}`]);
  if (high >= 29) tags.push(["hot", `highs ${expect}around ${degrees(high)} in ${label}`]);
  if (rain > 0) tags.push(["rain", `${falls(rain, "rain")} in ${label}`]);
  if (snow > 0) tags.push(["snow", `${falls(snow, "snow")} in ${label}`]);
  const falling = [rain > 0 ? falls(rain, "rain") : "", snow > 0 ? falls(snow, "snow") : ""].filter(Boolean);
  const turn = forecast.at(-1)?.date;
  return {
    basis: !usual.length ? "Forecast" : !forecast.length ? "Usual weather for these dates" : `Forecast to ${dayMonth(turn!)}, usual weather after that`,
    text: `Highs around ${degrees(high)}, lows around ${degrees(low)}${falling.length ? `, ${falling.join(", ")}` : ", little rain"}.`,
    tags,
  };
}

/** Why something isn't needed, by what it's for. "abroad" has its own words in `needed`. */
const NOT: Record<Tag, string> = {
  cold: "it won't be cold", cool: "evenings stay warm", warm: "it won't be warm", hot: "it won't be hot", rain: "little rain expected", snow: "no snow expected", beach: "no beach or swimming planned", hiking: "no hiking planned", dressy: "nothing dressy planned",
  sport: "no sport planned", camping: "no camping", work: "not a work trip", abroad: "", home: "the trip goes abroad", long_flight: "no long flight", carry_on: "you're checking a bag", checked: "you're not checking a bag",
};
const BY_WEATHER = new Set<Tag>(["cold", "cool", "warm", "hot", "rain", "snow"]);

type Verdict = { in: true; why: string | null } | { in: false; why: string };

/** Does this trip call for something that's packed only for these? */
function needed(when: Tag[], s: Setting): Verdict {
  if (!when.length) return { in: true, why: null };
  const met = when.find((t) => s.has.has(t));
  if (met) return { in: true, why: cap(s.has.get(met)!) };
  if (s.weather_unknown && when.some((t) => BY_WEATHER.has(t))) return { in: true, why: "Just in case: the weather there isn't known yet" };
  if (s.bags === null && when.some((t) => t === "carry_on" || t === "checked")) return { in: true, why: "Depends on whether you check a bag" };
  // Nothing says which country it is.
  if (when.includes("abroad") && !s.has.has("home")) return { in: true, why: "Just in case: the hub doesn't know which country this is" };
  return { in: false, why: cap(and(when.map((t) => (t === "abroad" ? s.has.get("home")! : NOT[t])))) };
}

// ---------- problems beside an item ----------

const FAA = { label: "FAA: lithium batteries", url: "https://www.faa.gov/hazmat/packsafe/lithium-batteries", checked_on: "2026-12-28" };
const FAA_DEVICES = { label: "FAA: devices with batteries", url: "https://www.faa.gov/hazmat/packsafe/portable-electronic-devices-with-batteries", checked_on: "2026-12-28" };
const TSA_LIQUIDS = { label: "TSA: liquids", url: "https://www.tsa.gov/travel/security-screening/liquids-aerosols-gels-rule", checked_on: "2026-12-28" };
const LIQUID = /\b(sun ?screen|sun ?cream|shampoo|conditioner|lotion|toothpaste|gel|perfume|cologne|after.?sun|insect repellent|bug spray|moisturi[sz]er|mouthwash)\b/i;
const SHARP = /\b(pocket ?knife|penknife|multi.?tool|knife|scissors|corkscrew)\b/i;
/** Things some countries ban or license. Which ones changes, so the hub says to look, not what the answer is. */
const RESTRICTED: [RegExp, string][] = [
  [/\bdrones?\b/i, "drones"],
  [/\b(vapes?|e-?cigarettes?)\b/i, "vapes"],
  [/\bsatellite (phone|messenger|communicator)s?\b/i, "satellite devices"],
  [/\bcbd\b/i, "CBD"],
  [/\bmetal detectors?\b/i, "metal detectors"],
];

function notesFor(name: string, g: GearItem | undefined, s: Setting, day: string): PackingNote[] {
  const out: PackingNote[] = [];
  const read = (text: string, source: typeof FAA, tip?: true) => out.push({ text, check: !isFresh(source.checked_on, day), source, ...(tip && { tip }) });
  const own = (text: string, check = false) => out.push({ text, check, source: null });
  const spare = g?.spare ?? SPARE.test(name.toLowerCase());
  const wh = g?.wh ?? null;
  if (spare) {
    const size = wh === null ? " Up to 100 Wh is fine; the number is printed on it." : wh > 160 ? ` ${wh} Wh is over the 160 that an airline can allow.` : wh > 100 ? ` ${wh} Wh is over 100, so the airline has to agree first.` : "";
    read(`Carry-on only: not allowed in a checked bag.${size}`, FAA);
  } else if (g?.battery && s.bags !== "carry_on") read("A lithium battery inside: better in your carry-on than in a checked bag.", FAA_DEVICES, true);
  if (g?.carry_on && !spare) own("Your gear list says carry-on only.");
  if (g?.bulky && s.bags !== "checked") own(s.bags === "carry_on" ? "Your gear list calls it bulky: it may not fit, with a carry-on only." : "Your gear list calls it bulky: it may need a checked bag.");
  if (s.bags === "carry_on" && LIQUID.test(name)) read("In a carry-on, bottles of 3.4 oz (100 ml) at most.", TSA_LIQUIDS);
  if (s.bags === "carry_on" && SHARP.test(name)) own("Blades are often refused in a carry-on. Look it up before you pack it.", true);
  if (s.abroad.length) for (const [re, what] of RESTRICTED) if (re.test(name)) own(`Some countries ban or license ${what}. Look up ${and(s.abroad.map(countryName))} before you pack it.`, true);
  if (g?.charge) out.push({ text: "Charge it before you leave.", check: false, source: null, tip: true });
  if (g?.note) own(`${cap(g.note)}.`);
  return out;
}

const SUPPLIES = /\b(medicines?|medications?|prescriptions?|pills|vitamins|contact lenses|contacts)\b/i;

function quantity(amount: Amount | null, name: string, s: Setting, laundry: boolean): { qty: number | null; why: string | null } {
  if (!amount) return { qty: null, why: SUPPLIES.test(name) ? `Enough for ${count(s.nights + 1, "day")}` : null };
  const forNights = laundry ? Math.min(s.nights, LAUNDRY_NIGHTS) : s.nights;
  const all = Math.ceil(forNights / amount.per) * amount.n;
  const qty = amount.max === null ? all : Math.min(all, amount.max);
  const washed = forNights < s.nights && qty === all;
  return { qty, why: washed ? "With a wash on the way" : null };
}

// ---------- the list ----------

/** Two trips are alike when they share a climate or something to do. */
const alike = (a: string[], b: string[]) => a.some((k) => b.includes(k));

/** The packing list for one trip. Pure. */
export function buildPacking(trip: Trip, f: PackingFacts): Packing {
  const s = setting(trip, f);
  const laundry = f.options.laundry ?? false;
  const gear = new Map(f.gear.map((g) => [g.key, g]));
  const onList = new Map(f.list.map((i) => [i.key, i]));
  const agreed = (k: string) => f.decisions.get(k) === "agreed";

  // ---- what earlier trips taught ----
  const similar = f.past.filter((p) => alike(p.debrief.kinds, s.kinds));
  const missed = new Map<string, { name: string; trips: string[]; similar: string[] }>();
  for (const p of f.past)
    for (const name of p.debrief.missed) {
      const m = missed.get(itemKey(name)) ?? { name: onList.get(itemKey(name))?.name ?? gear.get(itemKey(name))?.name ?? name, trips: [], similar: [] };
      m.trips.push(p.name);
      if (similar.includes(p)) m.similar.push(p.name);
      missed.set(itemKey(name), m);
    }
  /** The last three trips like this one it went on, if it stayed in the bag on each. */
  const unusedOn = (key: string): string[] | null => {
    const went = similar.filter((p) => p.debrief.brought.some((b) => b.key === key)).slice(0, UNUSED_BEFORE_ASKING);
    return went.length === UNUSED_BEFORE_ASKING && went.every((p) => p.debrief.unused.includes(key)) ? went.map((p) => p.name) : null;
  };

  // ---- the owner's list, with what they agreed to change ----
  const base = f.list.filter((i) => (i.consider ? agreed(`add:${i.key}`) : !agreed(`move:${i.key}`)));
  const offered: { key: string; name: string; from: OptionalItem["from"] }[] = [
    ...f.list.filter((i) => !base.includes(i)).map((i) => ({ key: i.key, name: i.name, from: "consider" as const })),
    ...f.gear.filter((g) => !onList.has(g.key)).map((g) => ({ key: g.key, name: g.name, from: "gear" as const })),
  ];
  const offers = new Set(offered.map((o) => o.key));
  const inBase = new Set(base.map((i) => i.key));

  // ---- decide each one: their own answer first, then what the trip and earlier trips say ----
  const verdicts = new Map<string, Verdict>();
  const names = new Map<string, string>();
  const say = (key: string, name: string, v: Verdict) => {
    names.set(key, name);
    verdicts.set(key, v);
  };
  const bring = (key: string) => f.marks.get(key)?.bring ?? null;
  const declined = (key: string) => bring(key) === false;
  const lesson = (key: string): string | null => {
    const m = missed.get(key);
    return m?.similar.length ? `You missed it on ${and(m.similar)}` : null;
  };
  for (const i of base) {
    const v = needed(i.when, s);
    const why = v.in ? v.why : lesson(i.key);
    say(i.key, i.name, declined(i.key) ? { in: false, why: "You said no" } : bring(i.key) || v.in || why ? { in: true, why } : v);
  }
  for (const o of offered) {
    if (bring(o.key) === true) say(o.key, o.name, { in: true, why: null });
    else if (!declined(o.key) && lesson(o.key)) say(o.key, o.name, { in: true, why: lesson(o.key) });
  }
  for (const [key, m] of missed) {
    if (inBase.has(key) || offers.has(key)) continue;
    const everywhere = agreed(`add:${key}`);
    if (!everywhere && !m.similar.length) continue;
    const v = needed(everywhere ? whenByName(m.name) : [], s);
    say(key, m.name, declined(key) ? { in: false, why: "You said no" } : bring(key) || v.in ? { in: true, why: lesson(key) ?? (v.in ? v.why : null) ?? "You agreed to add it" } : v);
  }
  // Their own additions, and what they ticked before it left the list.
  const custom = new Set<string>();
  for (const [key, m] of f.marks) {
    if (verdicts.has(key) || offers.has(key) || (!m.bring && !m.packed)) continue;
    custom.add(key);
    say(key, m.name, { in: true, why: m.bring ? "You added it" : null });
  }
  // What goes along with something that's coming, comes too.
  const comes = [...verdicts].filter(([, v]) => v.in).map(([k]) => k);
  for (let key = comes.shift(); key !== undefined; key = comes.shift()) {
    for (const name of gear.get(key)?.goes_with ?? []) {
      const k = itemKey(name);
      if (!k || declined(k) || verdicts.get(k)?.in) continue;
      say(k, onList.get(k)?.name ?? gear.get(k)?.name ?? cap(name), { in: true, why: `Goes with the ${names.get(key)!.toLowerCase()}` });
      comes.push(k);
    }
  }

  // ---- lay it out ----
  const row = (key: string): PackingItem => {
    const v = verdicts.get(key)!;
    const name = names.get(key)!;
    const q = quantity(onList.get(key)?.amount ?? null, name, s, laundry);
    const unused = inBase.has(key) && bring(key) !== true ? unusedOn(key) : null;
    return {
      key,
      name,
      qty: q.qty,
      why: [v.why, q.why].filter(Boolean).join(". ") || null,
      notes: notesFor(name, gear.get(key), s, f.today),
      packed: f.marks.get(key)?.packed ?? false,
      ask: unused ? `You didn't use it on ${and(unused)}. Bring it this time?` : null,
    };
  };
  const sections = new Map<string, PackingItem[]>();
  const put = (title: string, key: string) => sections.set(title, [...(sections.get(title) ?? []), row(key)]);
  for (const i of base) if (verdicts.get(i.key)!.in) put(i.section, i.key);
  const extras = [...verdicts].filter(([k, v]) => v.in && !inBase.has(k)).map(([k]) => k);
  for (const k of extras) put("Extras for this trip", k);
  const left_out = [...verdicts].flatMap(([key, v]) => (v.in ? [] : [{ key, name: names.get(key)!, why: v.why, declined: declined(key) }]));

  const optional = offered.map((o): OptionalItem => {
    const g = gear.get(o.key);
    const tag = goodFor(o.name, onList.get(o.key), g).find((t) => s.has.has(t));
    const v = verdicts.get(o.key);
    const bringing = bring(o.key) ?? (v?.in ? true : null);
    return { key: o.key, name: o.name, notes: notesFor(o.name, g, s, f.today).filter((n) => !n.tip), suits: tag ? cap(s.has.get(tag)!) : null, from: o.from, bring: bringing, because: bringing && bring(o.key) === null ? (v?.why ?? null) : null, packed: f.marks.get(o.key)?.packed ?? false };
  });
  optional.sort((a, b) => Number(b.suits !== null) - Number(a.suits !== null));

  // ---- changes to the file, for its owner to make ----
  const proposals: PackingProposal[] = [];
  if (f.files.list.found) {
    // What this trip itself was missing is worth writing down too, once it's over.
    const lacked = new Map([...missed].map(([key, m]) => [key, { name: m.name, trips: m.trips }]));
    for (const name of f.debrief?.missed ?? []) {
      const m = lacked.get(itemKey(name));
      lacked.set(itemKey(name), { name: m?.name ?? onList.get(itemKey(name))?.name ?? name, trips: [trip.name, ...(m?.trips ?? [])] });
    }
    for (const [key, m] of lacked) {
      if (onList.get(key)?.consider === false || f.decisions.get(`add:${key}`) === "declined") continue;
      const optionalNow = onList.has(key);
      proposals.push({ key: `add:${key}`, kind: "add", text: optionalNow ? `Always pack “${m.name}”?` : `Add “${m.name}” to your packing list?`, why: `You missed it on ${and(m.trips)}.`, edit: optionalNow ? `Move “${m.name}” out of Consider` : `Add this line: - ${m.name}`, agreed: agreed(`add:${key}`) });
    }
    for (const i of f.list) {
      if (i.consider || f.decisions.get(`move:${i.key}`) === "declined") continue;
      const unused = unusedOn(i.key);
      if (unused || agreed(`move:${i.key}`)) proposals.push({ key: `move:${i.key}`, kind: "move", text: `Move “${i.name}” to Consider?`, why: unused ? `It went unused on ${and(unused)}. The hub would offer it on every trip instead of packing it.` : "The hub offers it on every trip now.", edit: `Move “${i.name}” under a Consider heading`, agreed: agreed(`move:${i.key}`) });
    }
  }

  const items = [...sections.values()].flat();
  const ticked = [...f.marks].filter(([, m]) => m.packed).map(([key, m]) => ({ key, name: m.name }));
  const after = trip.status === "done" || trip.status === "archived" || s.ends < f.today;
  return {
    phase: after ? "after" : "before",
    files: f.files,
    starts: s.starts,
    ends: s.ends,
    nights: s.nights,
    dates_from: s.dates_from,
    options: { bags: s.bags, bags_why: s.bags_why, laundry, activities: ACTIVITIES.map((id) => ({ id, on: s.activities.has(id) })), guessed: f.options.activities === undefined },
    weather: s.weather,
    sections: [...sections].map(([title, list]) => ({ title, items: list })),
    optional,
    left_out,
    to_pack: items.length,
    packed: items.filter((i) => i.packed).length,
    to_decide: optional.filter((o) => o.bring === null).length,
    proposals,
    debrief: f.debrief,
    // Nobody ticked anything: go by the list itself.
    brought: after ? (f.debrief?.brought ?? (ticked.length ? ticked : items.map((i) => ({ key: i.key, name: i.name })))) : [],
  };
}

// ---------- reading and writing ----------

type PackingDeps = Pick<Deps, "db" | "now" | "timeZone" | "notebook" | "weather">;

async function facts(deps: PackingDeps, trip: Trip): Promise<PackingFacts> {
  const { db } = deps;
  const paths = await getPackingFiles(db);
  const read = async (path: string) => (await deps.notebook?.shared?.read(path)) ?? null;
  const [list, gear] = [await read(paths.list), await read(paths.gear)];
  const bookings = await listBookings(db, trip.id);
  const cheapest: PackingFacts["cheapest"] = new Map();
  const booked = bookedParts(bookings).legs;
  if (trip.spec.legs.some((l) => !booked.has(l.id))) {
    const best = rankTrip(trip.spec, await loadRankInputs(db, trip), { limit: 1, sort: "total" }).options[0];
    for (const l of best?.legs ?? []) cheapest.set(l.leg_id, { leaves: l.date, lands: l.option.arrive ? dateOf(l.option.arrive) : l.date });
  }
  const kept = await db.all<{ trip_id: number; options: string | null; debrief: string | null }>("SELECT trip_id, options, debrief FROM packing_trips");
  const mine = kept.find((k) => k.trip_id === trip.id);
  const trips = new Map((await listTrips(db, { includeArchived: true })).map((t) => [t.id, t.name]));
  const past = kept.flatMap((k): PastTrip[] => (k.debrief && k.trip_id !== trip.id ? [{ trip_id: k.trip_id, name: trips.get(k.trip_id) ?? "an earlier trip", debrief: JSON.parse(k.debrief) as PackingDebrief }] : []));
  past.sort((a, b) => b.debrief.ended.localeCompare(a.debrief.ended) || b.trip_id - a.trip_id);
  const marks = await db.all<{ item: string; name: string; bring: number | null; packed: number }>("SELECT item, name, bring, packed FROM packing_items WHERE trip_id = ? ORDER BY updated_at, item", [trip.id]);
  const decisions = await db.all<{ key: string; decision: "agreed" | "declined" }>("SELECT key, decision FROM packing_proposals");
  return {
    today: today(deps),
    passport: await getPassportCountry(db),
    bookings,
    cheapest,
    files: { list: { path: paths.list, found: list !== null }, gear: { path: paths.gear, found: gear !== null } },
    list: parsePackingList(list ?? ""),
    gear: parseGear(gear ?? ""),
    options: mine?.options ? (JSON.parse(mine.options) as Options) : {},
    marks: new Map(marks.map((m) => [m.item, { name: m.name, bring: m.bring === null ? null : m.bring === 1, packed: m.packed === 1 }])),
    weather: await loadWeather(db, trip),
    has_weather_source: !!deps.weather,
    past,
    debrief: mine?.debrief ? (JSON.parse(mine.debrief) as PackingDebrief) : null,
    decisions: new Map(decisions.map((d) => [d.key, d.decision])),
  };
}

export const loadPacking = async (deps: PackingDeps, trip: Trip): Promise<Packing> => buildPacking(trip, await facts(deps, trip));

/** Everything the list knows by key: what's on it, what's offered, what was left out. */
const known = (p: Packing) => new Map([...p.optional, ...p.left_out, ...p.sections.flatMap((s) => s.items)].map((i) => [i.key, i.name]));

/**
 * Tick an item, say yes or no to one, or add something of your own (a name the list doesn't have, with bring: true).
 * bring: null takes an answer back.
 */
export async function markPacking(deps: PackingDeps, trip: Trip, item: unknown, input: { bring?: unknown; packed?: unknown }): Promise<Packing> {
  const text = typeof item === "string" ? item.replace(/\s+/g, " ").trim() : "";
  const key = itemKey(text);
  if (!key || text.length > 80) throw new InvalidInput("item is required: a key or a name from the list, up to 80 characters");
  if (input.bring !== undefined && input.bring !== null && typeof input.bring !== "boolean") throw new InvalidInput("bring must be true, false or null");
  if (input.packed !== undefined && typeof input.packed !== "boolean") throw new InvalidInput("packed must be true or false");
  if (input.bring === undefined && input.packed === undefined) throw new InvalidInput("Say what to change: bring, packed or both");
  if (input.bring === false && input.packed === true) throw new InvalidInput("It can't be packed and stay at home");
  const { db } = deps;
  const now = await loadPacking(deps, trip);
  const name = known(now).get(key);
  if (name === undefined && input.bring !== true) throw new NotFound(`No item "${text}" on this trip's packing list. To add it, use bring: true`);
  const cur = (await db.all<{ bring: number | null; packed: number }>("SELECT bring, packed FROM packing_items WHERE trip_id = ? AND item = ?", [trip.id, key]))[0];
  let bring = input.bring === undefined ? (cur?.bring === undefined || cur.bring === null ? null : cur.bring === 1) : (input.bring as boolean | null);
  // It's in the bag, so it's coming.
  if (input.packed === true && !now.sections.some((s) => s.items.some((i) => i.key === key))) bring = true;
  const packed = bring === false ? false : ((input.packed as boolean | undefined) ?? cur?.packed === 1);
  if (bring === null && !packed) await db.run("DELETE FROM packing_items WHERE trip_id = ? AND item = ?", [trip.id, key]);
  else
    await db.run("INSERT INTO packing_items (trip_id, item, name, bring, packed, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(trip_id, item) DO UPDATE SET bring = excluded.bring, packed = excluded.packed, updated_at = excluded.updated_at", [
      trip.id,
      key,
      name ?? cap(text),
      bring === null ? null : Number(bring),
      Number(packed),
      deps.now().toISOString(),
    ]);
  return loadPacking(deps, trip);
}

const saveTrip = (db: SqlDriver, id: number, column: "options" | "debrief", value: unknown) => db.run(`INSERT INTO packing_trips (trip_id, ${column}) VALUES (?, ?) ON CONFLICT(trip_id) DO UPDATE SET ${column} = excluded.${column}`, [id, JSON.stringify(value)]);

/** How this trip is packed for: bags, laundry, what they'll do. null goes back to what the hub works out. */
export async function setPackingOptions(deps: PackingDeps, trip: Trip, input: { bags?: unknown; laundry?: unknown; activities?: unknown }): Promise<Packing> {
  const { options } = await facts(deps, trip);
  if (input.bags === null) delete options.bags;
  else if (input.bags === "carry_on" || input.bags === "checked") options.bags = input.bags;
  else if (input.bags !== undefined) throw new InvalidInput("bags must be carry_on, checked or null");
  if (input.laundry === null) delete options.laundry;
  else if (typeof input.laundry === "boolean") options.laundry = input.laundry;
  else if (input.laundry !== undefined) throw new InvalidInput("laundry must be true, false or null");
  if (input.activities === null) delete options.activities;
  else if (input.activities !== undefined) {
    const list = input.activities;
    if (!Array.isArray(list) || !list.every((a) => ACTIVITIES.includes(a))) throw new InvalidInput(`activities must be a list out of ${ACTIVITIES.join(", ")}, or null`);
    options.activities = ACTIVITIES.filter((a) => list.includes(a));
  }
  await saveTrip(deps.db, trip.id, "options", options);
  return loadPacking(deps, trip);
}

const strings = (v: unknown, what: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new InvalidInput(`${what} must be a list of names`);
  return v.map((x: string) => x.replace(/\s+/g, " ").trim().slice(0, 80)).filter((x) => itemKey(x));
};

/** After the trip: what went unused, what was missed. Saving again replaces the answers. */
export async function savePackingDebrief(deps: PackingDeps, trip: Trip, input: { unused?: unknown; missed?: unknown; by?: unknown }): Promise<Packing> {
  const f = await facts(deps, trip);
  const p = buildPacking(trip, f);
  if (p.phase === "before") throw new InvalidInput("The trip isn't over yet");
  const missed = [...new Map(strings(input.missed, "missed").map((n) => [itemKey(n), n])).values()];
  const lacked = new Set(missed.map(itemKey));
  const unused = [...new Set(strings(input.unused, "unused").map(itemKey))];
  const had = new Set(p.brought.map((b) => b.key));
  for (const k of unused) {
    if (lacked.has(k)) throw new InvalidInput(`"${missed.find((m) => itemKey(m) === k)}" can't be both unused and missed`);
    if (!had.has(k)) throw new InvalidInput(`"${k}" wasn't on this trip's list (${p.brought.map((b) => b.key).join(", ")})`);
  }
  const debrief: PackingDebrief = {
    kinds: setting(trip, f).kinds,
    ended: p.ends,
    // What they missed wasn't there, whatever the list said.
    brought: p.brought.filter((b) => !lacked.has(b.key)),
    unused,
    missed: missed.map(cap),
    by: typeof input.by === "string" && input.by.trim() ? input.by.trim().slice(0, 50) : null,
    at: deps.now().toISOString(),
  };
  await saveTrip(deps.db, trip.id, "debrief", debrief);
  return loadPacking(deps, trip);
}

/** The owner's answer to a proposed change. Agreed: the hub's lists follow it at once; the file stays theirs to edit. null asks again. */
export async function decidePackingProposal(db: SqlDriver, key: unknown, decision: unknown, now: Date): Promise<{ key: string; decision: "agreed" | "declined" | null }> {
  if (typeof key !== "string" || !/^(add|move):.{1,80}$/u.test(key)) throw new InvalidInput("key must be a proposal's key, e.g. add:thermos");
  if (decision !== "agreed" && decision !== "declined" && decision !== null) throw new InvalidInput("decision must be agreed, declined or null");
  if (decision === null) await db.run("DELETE FROM packing_proposals WHERE key = ?", [key]);
  else await db.run("INSERT INTO packing_proposals (key, decision, decided_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET decision = excluded.decision, decided_at = excluded.decided_at", [key, decision, now.toISOString()]);
  return { key, decision };
}
