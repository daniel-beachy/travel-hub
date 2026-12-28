import {
  addNote,
  answerReadiness,
  answerQuestion,
  askQuestion,
  dayMonth,
  ENTRY_RULES,
  type Deps,
  finishRun,
  type FindingInput,
  getTrip,
  handleNote,
  hotelProfiles,
  loadRankInputs,
  markPacking,
  type RankedTrip,
  type RankOptions,
  rankTrip,
  rateWatch,
  type Role,
  saveEntryRule,
  saveFinding,
  savePackingDebrief,
  setPick,
  startRun,
  staySeries,
  type Trip,
  tripOwner,
  tripWork,
  updateFinding,
} from "@travel-hub/core";
import { formatMoney, listWatches } from "@travel-hub/watch";
import type { NotebookFiles } from "../../web/src/demo/notebook.ts";
import { chance, hotelKey as key } from "./google.ts";
import { type HotelOption, hotelsPage, lightsPage } from "./presentations.ts";

/**
 * The agency's office in the demo: what a made-up team of agents did on the made-up trips, day by day.
 * The words are written here; every price in them is read from the hub when the run "happens", and how
 * much a run had to do comes from the hub too. Tours, shops and people are invented.
 */

/** Something that happens at a moment (ISO, UTC). The demo's day starts at 14:20 UTC, 8:20 in Chicago, with a price check. */
export type Event = [when: string, act: () => Promise<unknown>];

const OLIVE = key("Olive Comet Resort");
const HARBOUR = key("Harbour Thimble House");
const DAY = 86400_000;
const usd = (cents: number | null) => (cents === null ? "no price" : formatMoney(cents));
const tenth = (n: number) => Math.round(n * 10) / 10;
const date = (iso: string) => iso.slice(0, 10);
const nights = (r: RankedTrip) => r.stays.reduce((n, s) => n + s.nights, 0);

/** The account's weekly limit used so far, in percent: starts over on Mondays, and other work uses it too. */
function weekUsed(iso: string): number {
  const days = (Date.parse(iso) / DAY + 3) % 7;
  return tenth(3 + days * 8.5 + chance(`limit${date(iso)}`) * 3);
}

const COST: Partial<Record<Role, number>> = { lodging: 0.8, deals: 0.5, activities: 0.9, logistics: 0.4, weekly_review: 2.1, interview: 1.4, debrief: 1 };

export interface Office {
  /** What happened while the trips were being planned, to play between price checks. */
  events: Event[];
  /** After the finished trip. */
  debrief: Event[];
  notebook: NotebookFiles;
}

export function office(deps: Deps, trips: { crete: Trip; north: Trip; breton: Trip }): Office {
  const { db } = deps;
  const { crete, north, breton } = trips;
  const notebook: NotebookFiles = { [crete.slug]: {}, [north.slug]: {}, [breton.slug]: {} };

  // ---- the trips' folders ----
  const journals = new Map<string, Map<string, string[]>>();
  /** A line in a trip's journal, under the day it's written, newest day first. */
  const log = (trip: Trip, line: string) => {
    const at = deps.now().toISOString();
    const days = journals.get(trip.slug) ?? new Map<string, string[]>();
    journals.set(trip.slug, days);
    days.set(date(at), [...(days.get(date(at)) ?? []), line]);
    const text = [...days].reverse().map(([d, lines]) => `## ${d}\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`);
    notebook[trip.slug]!["journal.md"] = { text: `# ${trip.name}: journal\n\nWhat the team did and decided, newest first.\n\n${text.join("\n")}`, modified: at };
  };
  const write = (trip: Trip, path: string, text: string) => {
    notebook[trip.slug]![path] = { text, modified: deps.now().toISOString() };
  };

  /** A page to look at, with the few words the hub lists it by. */
  const present = (trip: Trip, dir: string, title: string, summary: string, html: string) => {
    write(trip, `${dir}/index.html`, html);
    write(trip, `${dir}/README.md`, `# ${title}\n\n${summary}\n`);
  };

  // ---- runs ----
  interface Session {
    role: Role;
    trip: Trip | null;
    from: string;
    to: string;
    trigger?: string;
    status?: "ok" | "quiet" | "failed";
    work?: "full";
    /** What it did, in order, each at a moment within the run. */
    acts?: [string, (run: number) => Promise<unknown>][];
    summary: string | (() => Promise<string>);
  }
  const session = (s: Session): Event[] => {
    let id = 0;
    const cost = (COST[s.role] ?? 0.4) * (0.75 + chance(`${s.role}${s.from}`) / 2);
    return [
      [s.from, async () => { id = (await startRun(db, { role: s.role, trip: s.trip?.id, trigger: s.trigger ?? "schedule", usage_pct: weekUsed(s.from), work: s.work }, deps.now())).id; }],
      ...(s.acts ?? []).map(([when, act]): Event => [when, () => act(id)]),
      [s.to, async () => { await finishRun(db, { run_id: id, status: s.status ?? "ok", summary: typeof s.summary === "string" ? s.summary : await s.summary(), usage_pct: tenth(weekUsed(s.from) + cost) }, deps.now()); }],
    ];
  };

  // ---- what the hub says at that moment ----
  const best = async (trip: Trip, opts: RankOptions = {}) => rankTrip(trip.spec, await loadRankInputs(db, trip), { sort: "total", limit: 1, ...opts }).options[0]!;
  const at = (hotel: string): RankOptions => ({ stay_hotels: { crete: hotel } });
  const fare = async (series: string) => {
    for (const w of await listWatches(db, { ownerPrefix: tripOwner(crete.id) })) {
      if (w.kind !== "flight") continue;
      const rated = await rateWatch(db, w, 2, deps.now());
      const row = rated.rows.find((r) => r.series === series);
      if (row) return { cents: row.last_price_cents!, under: rated.ratings.get(series)?.under_usual_pct ?? 0 };
    }
    throw new Error(`No fare ${series}`);
  };
  /** A hotel's nightly price against what Google calls usual for it, on a trip's dates. */
  const usual = async (r: RankedTrip) => {
    const s = r.stays[0]!;
    const w = (await listWatches(db, { ownerPrefix: tripOwner(crete.id) })).find((x) => x.kind === "stay")!;
    const g = (await rateWatch(db, w, 2, deps.now())).ratings.get(staySeries(s.hotel.key, s.check_in, s.check_out))?.google;
    const nightly = s.hotel.nightly_cents;
    if (g?.kind !== "vs_usual" || nightly === null) throw new Error(`Google gives no usual price for ${s.hotel.name}`);
    return { nightly, usual: g.usual_cents, pct: g.pct_below_usual, save: Math.round((g.usual_cents - nightly) / 100) * 100 * s.nights };
  };

  /** The four hotels side by side, each with its cheapest whole trip as it stands. */
  const hotelPages = async () => {
    const names: HotelOption["name"][] = ["Olive Comet Resort", "Harbour Thimble House", "Salt Button Hotel", "Tortoise Moon Apartments"];
    const profiles = await hotelProfiles(db, names.map(key));
    const trips = await Promise.all(names.map((name) => best(crete, at(key(name)))));
    const [out, , home] = trips[0]!.legs;
    const same = (r: RankedTrip) => r.legs.map((l) => `${l.date}${l.from}${l.to}`).join();
    if (trips.some((r) => same(r) !== same(trips[0]!))) throw new Error("The presentation says all four hotels go with the same flights, and they don't");
    const lemon = await best(crete, at(key("The Lemon Astronomer")));
    if (trips.some((r) => r.total_cents >= lemon.total_cents)) throw new Error("The presentation says The Lemon Astronomer costs the most, and it doesn't");
    return hotelsPage({
      day: dayMonth(date(deps.now().toISOString())),
      dates: `${dayMonth(out!.date)} to ${dayMonth(home!.date)}`,
      nights: nights(trips[0]!),
      usd: (c) => usd(c),
      hotels: names.map((name, i) => {
        const { total_cents, breakdown: b, stays } = trips[i]!;
        return {
          name,
          total: usd(total_cents),
          nightly: usd(stays[0]!.hotel.nightly_cents),
          travel_cents: b.fares + b.bags + b.ground + b.home,
          hotel_cents: b.stays + b.taxes,
          food_cents: b.food,
          verdicts: (profiles.get(key(name))?.feedback ?? []).map((f) => ({ who: f.who, verdict: { love: "loves it", like: "likes it", maybe: "maybe", no: "no" }[f.verdict], note: f.note })),
        };
      }),
      left_out: [`The Lemon Astronomer has a rooftop pool, and Maya likes it. It makes the whole trip ${usd(lemon.total_cents)}, the most on the shortlist.`, "Sparrow Windmill Bay is out: Theo said no because of the thin walls."],
    });
  };

  // ---- findings that later runs keep up to date ----
  const raise = (f: FindingInput) => saveFinding(db, f, deps.now());
  const oliveSale = async (run_id: number) => {
    const short = await best(crete, at(OLIVE));
    const long = await best(crete, { ...at(OLIVE), sort: "per_night" });
    const old = await best(crete, at(HARBOUR));
    const u = await usual(long);
    const row = (r: RankedTrip) => `| ${dayMonth(r.legs[0]!.date)} to ${dayMonth(r.legs.at(-1)!.date)} | **${usd(r.total_cents)}** | ${nights(r)} | ${usd(r.breakdown.fares + r.breakdown.bags)} | ${usd(r.breakdown.stays + r.breakdown.taxes)} |`;
    await raise({
      key: "deal:crete:olive-comet",
      trip: crete.id,
      kind: "deal",
      title: `Olive Comet Resort is ${u.pct}% under its usual price`,
      action: "Check Theo's passport, pick the day you fly home (the question below), then book the flights and the hotel together",
      priority: "high",
      due_on: "2031-02-16",
      value_cents: u.save,
      run_id,
      detail: `**${usd(u.nightly)} a night**, everything included, against about ${usd(u.usual)} usually. It dropped on February 9. We can't see when that ends, so we'd settle it this week.

| Dates | Whole trip for two | Nights on Crete | Flights and bags | Hotel with tax |
|---|---|---|---|---|
${row(short)}
${row(long)}

- **Against the old town:** Harbour Thimble House on the shorter dates makes the whole trip ${usd(old.total_cents)} once dinners are counted, ${usd(old.total_cents - short.total_cents)} more.
- **What you give up:** the old town is 20 minutes away by shuttle, and dinner is a buffet most nights.`,
    });
  };
  const heraklion = async (run_id: number) => {
    const f = await fare("HER-ORD-2031-05-22");
    const inputs = await loadRankInputs(db, crete);
    const all = rankTrip(crete.spec, inputs, { ...at(OLIVE), sort: "total", limit: 200 }).options.filter((r) => r.legs[0]!.from === "ORD" && r.legs[2]!.to === "ORD" && r.legs[2]!.date === "2031-05-22" && r.legs[1]!.to === "CHQ");
    const her = all.find((r) => r.legs[2]!.from === "HER")!;
    const chq = all.find((r) => r.legs[2]!.from === "CHQ")!;
    const row = (name: string, r: RankedTrip) => `| ${name} | **${usd(r.total_cents)}** | ${usd(r.legs[2]!.fare_cents)} | ${usd(r.legs[2]!.bag_cents)} | ${usd(r.stays[0]!.transfers.find((t) => t.way === "out")!.cents)} |`;
    await raise({
      key: "deal:crete:heraklion-home",
      trip: crete.id,
      kind: "deal",
      title: `The ${usd(f.cents)} flight home from Heraklion saves nothing door to door`,
      priority: "normal",
      run_id,
      detail: `It's ${Math.round(f.under)}% under its usual price, but Heraklion is 2 hours 45 from the hotel and that airline charges for bags. Both ways start and end in Chicago and fly home on May 22:

| Home from | Whole trip | Fare | Bags | Ride to the airport |
|---|---|---|---|---|
${row("Heraklion", her)}
${row("Chania", chq)}

Fly from Chania and sleep an hour longer.`,
    });
  };

  /** What the desk shows for a planning trip on a day when little happened. */
  let lastTotal: number | null = null;
  const daily = async () => {
    const now = (await getTrip(db, crete.id)).best_total_cents!;
    const was = lastTotal;
    lastTotal = now;
    const diff = was === null ? 0 : now - was;
    return `Cheapest whole trip ${usd(now)}${was === null ? "" : Math.abs(diff) < 100 ? ", the same as yesterday" : `, ${usd(Math.abs(diff))} ${diff < 0 ? "less" : "more"} than yesterday`}.`;
  };

  const events: Event[] = [];
  const add = (...e: Event[]) => events.push(...e);
  const lead = (trip: Trip, day: string, clock: string, script: { say?: string; acts?: [string, (run: number) => Promise<unknown>][] } = {}) => {
    let id = 0;
    let full = false;
    let reason = "";
    const from = `${day}T${clock}:00.000Z`;
    const cost = () => (full ? 0.9 : 0.1) * (0.8 + chance(`lead${trip.slug}${day}`) / 2);
    const minutes = (n: number) => new Date(Date.parse(from) + n * 60_000).toISOString();
    add(
      [from, async () => {
        const w = await tripWork(deps, await getTrip(db, trip.id));
        full = w.work === "full";
        reason = w.reasons[0]!;
        id = (await startRun(db, { role: "trip_lead", trip: trip.id, trigger: "schedule", usage_pct: weekUsed(from), work: w.work }, deps.now())).id;
      }],
      ...(script.acts ?? []).map(([hm, act]): Event => [`${day}T${hm}:00.000Z`, () => act(id)]),
      [minutes(script.acts?.length ? 12 : 3), async () => {
        const prices = trip === crete ? await daily() : "";
        const said = script.say ?? (!full ? "Nothing new." : /^No full run/.test(reason) ? "Went over everything, as it does once a week." : `Checked what changed. ${reason}.`);
        await finishRun(db, { run_id: id, status: full || script.acts?.length ? "ok" : "quiet", summary: [said, prices].filter(Boolean).join(" "), usage_pct: tenth(weekUsed(from) + cost()) }, deps.now());
      }],
    );
  };

  // ---- questions and notes: asked or written at one moment, dealt with later ----
  const ids = new Map<string, number>();
  const ask = (name: string, trip: Trip, question: string, why: string, choices: string[]) => async (run_id: number) => {
    ids.set(name, (await askQuestion(db, { trip: trip.id, question, why, choices, run_id }, deps.now())).id);
  };
  const answer = (when: string, name: string, by: string, text: string) => add([when, () => answerQuestion(db, ids.get(name)!, { answer: text, by }, deps.now())]);
  const used = (name: string) => () => answerQuestion(db, ids.get(name)!, { used: true }, deps.now());
  const note = (when: string, name: string, trip: Trip | null, author: string, text: string) =>
    add([when, async () => { ids.set(name, (await addNote(db, { trip: trip?.id, text, author }, deps.now())).id); }]);
  const reply = (name: string, text: string) => (run_id: number) => handleNote(db, ids.get(name)!, { run_id, reply: text }, deps.now());
  const settle = (when: string, findingKey: string, status: "done" | "dismissed" | "accepted") =>
    add([when, async () => {
      const [f] = await db.all<{ id: number }>("SELECT id FROM findings WHERE key = ?", [findingKey]);
      await updateFinding(db, f!.id, { status }, deps.now());
    }]);

  // ---- the readiness list: answered from the trip page, one tap each ----
  const settleItem = (when: string, trip: Trip, item: string, by: string, status: "ok" | "not_needed" = "ok") =>
    add([when, async () => { await answerReadiness(deps, await getTrip(db, trip.id), item, { status, by }); }]);
  // ---- what to pack: a few things decided on the trip's Packing tab ----
  add(...([["camera", true], ["binocular", true], ["kite", false], ["folding-stool", false]] as const).map(([item, bring], i): Event => [`2031-02-08T19:0${i}:00.000Z`, async () => { await markPacking(deps, await getTrip(db, north.id), item, { bring }); }]));

  // The rule that ships with the hub is years old by the demo's day, so the team reads the page again, as a real one would.
  const readRule = async () => {
    const { area, passport, ...rule } = ENTRY_RULES.find((r) => r.area === "SCHENGEN")!;
    await saveEntryRule(db, { ...rule, country: area, passport, sources: rule.sources.slice(0, 1), detail: "No visa for up to 90 days in any 180, counting every Schengen country together. The passport must also be less than 10 years old on the day you arrive.", checked_on: date(deps.now().toISOString()) }, date(deps.now().toISOString()), deps.now());
  };

  // ==== December: two trips begin ====
  add(
    ...session({
      role: "interview", trip: crete, from: "2030-12-18T14:25:00.000Z", to: "2030-12-18T14:55:00.000Z", trigger: "owner", work: "full",
      acts: [["2030-12-18T14:50:00.000Z", async () => log(crete, "Talked the trip through with Maya and Theo and wrote the brief.")]],
      summary: "Asked about pace, food, budget and early flights, and wrote the brief.",
    }),
    ...session({
      role: "interview", trip: north, from: "2030-12-18T15:00:00.000Z", to: "2030-12-18T15:20:00.000Z", trigger: "owner", work: "full",
      acts: [["2030-12-18T15:06:00.000Z", readRule], ["2030-12-18T15:15:00.000Z", async () => {
        write(north, "brief.md", NORTH_BRIEF);
        log(north, "Wrote the brief: a week in the snow, two planned outings, everything else open.");
      }]],
      summary: "Wrote the brief: one week, the northern lights, dogs, and a warm hotel.",
    }),
    ...PROFILE_DAYS.flatMap(([day, trip, name, line]) =>
      session({ role: "lodging", trip: trips[trip], from: `${day}T15:52:00.000Z`, to: `${day}T16:06:00.000Z`, trigger: "trip lead", summary: `Read up on ${name}: ${line}` }),
    ),
  );
  settleItem("2030-12-18T15:08:00.000Z", north, "passport:Maya", "Maya");
  settleItem("2030-12-18T15:09:00.000Z", north, "passport:Theo", "Theo");
  settleItem("2030-12-18T15:10:00.000Z", crete, "passport:Maya", "Maya");
  settleItem("2031-01-11T18:20:00.000Z", north, "name", "Maya");
  settleItem("2031-01-12T19:00:00.000Z", north, "insurance", "Theo");
  answer("2030-12-19T23:10:00.000Z", "nonstop", "Theo", "No, one stop is fine");
  note("2030-12-30T18:40:00.000Z", "empty-day", crete, "Theo", "Can we keep one whole day with nothing planned at all?");

  // ==== January ====
  add(
    ...session({ role: "deals", trip: crete, from: "2031-01-04T17:50:00.000Z", to: "2031-01-04T18:04:00.000Z", trigger: "trip lead", summary: "Set a target of $1,200 for two on Chicago to Athens. Google calls about $1,480 usual, and the brief allows one stop." }),
    ...session({
      role: "deals", trip: north, from: "2031-01-06T15:00:00.000Z", to: "2031-01-06T15:12:00.000Z", trigger: "trip lead",
      acts: [["2031-01-06T15:10:00.000Z", (run_id) => raise({ key: "deal:north:polar-teacup", trip: north.id, kind: "deal", title: "Hotel Polar Teacup is on sale for your week", action: "Book it while the rate lasts; it can be cancelled free until February 22", priority: "high", run_id, detail: "Breakfast, a sauna and the harbor, in the center. The Woollen Compass costs more and Seven Mittens Lodge has no breakfast, which you said you want." })]],
      summary: "Hotel Polar Teacup dropped below its usual price, and it fits the brief better than the other two. Raised it.",
    }),
    ["2031-01-09T21:00:00.000Z", async () => log(north, "Booked **Hotel Polar Teacup** direct, March 8 to 15, while it was on sale. Free to cancel until February 22.")],
    ["2031-01-10T22:00:00.000Z", async () => log(north, "Booked the flights with Quillwing. The way out has a wait of just over nine hours in Oslo; the one with a short wait cost more.")],
    ...session({
      role: "logistics", trip: north, from: "2031-01-11T16:00:00.000Z", to: "2031-01-11T16:11:00.000Z", trigger: "trip lead",
      acts: [["2031-01-11T16:08:00.000Z", async (run_id) => {
        await raise({ key: "deadline:north:hotel-cancel", trip: north.id, kind: "deadline", title: "Last day to cancel Hotel Polar Teacup for free", priority: "normal", due_on: "2031-02-22", run_id, detail: "Booked on January 9 for **NOK 13,090**, about $1,238. It was on sale then. After February 22 the hotel keeps the money if you cancel." });
        await raise({ key: "idea:north:oslo-wait", trip: north.id, kind: "logistics", title: "You land in Oslo at 9:35 AM on March 8 and leave at 6:50 PM", priority: "low", run_id, detail: "Long enough for an unhurried lunch in the city, with the bags left at the airport. Be back by 5 PM." });
      }]],
      summary: "The flights and the hotel fit together. Noted the hotel's last free day to cancel and the long wait in Oslo.",
    }),
    ...session({
      role: "activities", trip: north, from: "2031-01-16T16:00:00.000Z", to: "2031-01-16T16:21:00.000Z", trigger: "trip lead",
      acts: [["2031-01-16T16:15:00.000Z", async (run_id) => {
        await raise({ key: "activity:north:lights", trip: north.id, kind: "activity", title: "Northern lights by minibus on March 10", action: "Book two seats", priority: "normal", run_id, detail: "Made-up Night Tours drive to wherever the sky is clear and lend warm suits. **$324 for two**, free to cancel until March 8." });
        await raise({ key: "activity:north:dogs", trip: north.id, kind: "activity", title: "Dog sledding on March 12", action: "Book two places", priority: "normal", run_id, detail: "Made-up Sled Co., small groups, and you drive the team yourselves. **$390 for two** with lunch by the fire." });
        present(north, "lights", "Three ways to see the northern lights", "A minibus that chases clear sky, a boat on the fjord, or the hill behind town, and what each does on a cloudy night.", lightsPage({ day: "January 16", prices: { minibus: "$324", boat: "$290", hill: "$26" } }));
        log(north, "Compared three ways to see the lights in a presentation. The minibus is the pick, because it can drive to a clear sky.");
      }]],
      summary: "Found a small minibus for the northern lights and a dog sledding morning that leave three days open.",
    }),
    ["2031-01-18T17:20:00.000Z", async () => log(north, "Booked both outings: the lights on March 10 and the dogs on March 12, with a slow day between them.")],
  );
  settle("2031-01-09T20:15:00.000Z", "deal:north:polar-teacup", "done");
  settle("2031-01-18T17:05:00.000Z", "activity:north:lights", "done");
  settle("2031-01-18T17:12:00.000Z", "activity:north:dogs", "done");
  answer("2031-01-04T02:30:00.000Z", "breakfast", "Maya", "Breakfast. It will be cold out there.");
  note("2031-01-14T01:15:00.000Z", "cousin", crete, "Maya", "My cousin can have us in Athens until May 14.");
  answer("2031-01-21T23:05:00.000Z", "dates-firm", "Maya", "Not yet. We'll know about our time off in February.");
  settle("2031-01-22T02:00:00.000Z", "deal:crete:athens-january", "dismissed");
  note("2031-01-25T18:20:00.000Z", "dinners", null, "Maya", "In general, we'd rather have one really good dinner than three quick ones.");
  add(
    ...session({ role: "activities", trip: crete, from: "2031-01-29T15:20:00.000Z", to: "2031-01-29T15:41:00.000Z", trigger: "trip lead", status: "failed", summary: "Stopped before it was done and saved nothing. Tomorrow's run starts it again." }),
    ...session({
      role: "activities", trip: crete, from: "2031-01-30T15:10:00.000Z", to: "2031-01-30T15:38:00.000Z", trigger: "trip lead",
      acts: [["2031-01-30T15:34:00.000Z", async (run_id) => {
        write(crete, "research/days-on-crete.md", CRETE_DAYS);
        await raise({ key: "activity:crete:half-days", trip: crete.id, kind: "activity", title: "Three half-days that leave a whole day empty", priority: "normal", run_id, detail: CRETE_IDEAS });
        log(crete, "Three half-day ideas for Crete, none on the empty day. Nothing needs booking before April.");
      }]],
      summary: "Three half-days worth leaving the beach for, and one good dinner. Nothing needs booking before April.",
    }),
    ...session({
      role: "logistics", trip: crete, from: "2031-02-04T15:05:00.000Z", to: "2031-02-04T15:18:00.000Z", trigger: "trip lead",
      acts: [["2031-02-04T15:14:00.000Z", (run_id) => raise({ key: "logistics:crete:car", trip: crete.id, kind: "logistics", title: "Rent a car for two days, not the whole stay", priority: "low", run_id, detail: "A small car is about **$52 a day**. The shuttle and the bus cover the old town and the beach, so it only earns its keep on the two days you'd go further." })]],
      summary: "Compared a car for the whole stay with two days of it. Two days is enough.",
    }),
    ...session({
      role: "logistics", trip: north, from: "2031-02-04T15:40:00.000Z", to: "2031-02-04T15:52:00.000Z",
      acts: [
        ["2031-02-04T15:47:00.000Z", (run_id) => raise({ key: "logistics:north:arrival", trip: north.id, kind: "logistics", title: "You reach Hotel Polar Teacup after its kitchen closes", action: "Email the front desk and ask them to keep two plates", priority: "normal", run_id, detail: "You land at 8:45 PM on March 8. The desk is open all night, but the kitchen closes at 9." })],
        ["2031-02-04T15:49:00.000Z", ask("second-night", north, "Want a second night out for the northern lights, in case March 10 is cloudy?", "You have one tour booked, and March 11, 13 and 14 are open.", ["Yes, look for one", "No, one night is enough", "Decide when we're there"])],
      ],
      summary: "Went through the week hour by hour, a month ahead. One email for you to send, and one question about the northern lights.",
    }),
    ...session({
      role: "deals", trip: crete, from: "2031-02-05T15:00:00.000Z", to: "2031-02-05T15:13:00.000Z", trigger: "trip lead",
      acts: [["2031-02-05T15:10:00.000Z", (run_id) => raise({ key: "deal:crete:blue-ladder", trip: crete.id, kind: "deal", title: "Blue Ladder Beach Club is about a third off, but it isn't your kind of place", priority: "low", run_id, detail: "It's cheap this week, and it's all-inclusive on the beach. Reviews keep mentioning music until midnight, and the brief says quiet nights. We left it off the shortlist." })]],
      summary: "Looked at the Blue Ladder Beach Club price. Too loud for the brief, so it stays off the shortlist.",
    }),
  );
  settle("2031-01-29T23:40:00.000Z", "deal:crete:harbour-january", "dismissed");
  settle("2031-02-05T01:10:00.000Z", "logistics:north:arrival", "accepted");
  settle("2031-02-07T01:20:00.000Z", "deal:crete:blue-ladder", "dismissed");

  // ==== February: time to decide ====
  note("2031-02-10T01:30:00.000Z", "time-off", crete, "Maya", "Our time off came through: any days from May 9 to 25.");
  note("2031-02-12T14:52:00.000Z", "racket", crete, "Theo", "Can I borrow a racket at Olive Comet, or should I bring mine?");

  // ---- the trip lead, every morning ----
  const script: Record<string, Parameters<typeof lead>[3]> = {
    "2030-12-19": { say: "First look at the prices, and one question for you.", acts: [["14:40", ask("nonstop", crete, "Would you pay more for a nonstop to Athens?", "Nonstops cost about a third more than one stop.", ["Yes", "No, one stop is fine"])]] },
    "2030-12-20": { say: "One stop is fine, says Theo. It's in the brief.", acts: [["14:38", used("nonstop")]] },
    "2030-12-31": { say: "Theo wants a day with nothing planned. It's in the brief.", acts: [["14:39", reply("empty-day", "Yes. The brief now keeps one day on Crete completely empty.")]] },
    "2031-01-14": { say: "Athens is free until May 14, so Crete can start on the 13th or 14th.", acts: [["14:39", reply("cousin", "Good to know. The nights in Athens cost nothing, so we'll look at leaving for Crete on the 13th or 14th.")]] },
    "2031-01-20": {
      say: "Chicago to Athens fell under the target. Asked whether the dates are firm enough to buy.",
      acts: [
        ["14:40", async (run_id) => {
          const f = await fare("ORD-ATH-2031-05-11");
          await raise({ key: "deal:crete:athens-january", trip: crete.id, kind: "deal", title: `Chicago to Athens for ${usd(f.cents)}, under your $1,200 target`, action: "Buy it if your dates are firm", priority: "high", run_id, detail: `Two seats on May 11, one stop. It's ${Math.round(f.under)}% under its usual price.` });
          log(crete, `Chicago to Athens is **${usd(f.cents)}** for two on May 11, under the $1,200 target. Asked if the dates are firm.`);
        }],
        ["14:41", ask("dates-firm", crete, "Are your May dates firm enough to buy flights?", "Athens is on sale, and these fares can't be refunded.", ["Yes, buy", "Not yet"])],
      ],
    },
    "2031-01-22": { say: "The dates aren't firm, so we're letting the Athens sale go.", acts: [["14:38", used("dates-firm")], ["14:40", async () => log(crete, "Let the Athens sale go: the time off isn't settled until February, and those fares can't be refunded.")]] },
    "2031-01-26": { say: "Added Maya's note about dinners to what we know about you both.", acts: [["14:39", reply("dinners", "Noted for every trip: one good dinner over several quick ones.")]] },
    "2031-01-28": {
      say: "Harbour Thimble House is on sale. Raised it, though it has no pool.",
      acts: [["14:41", async (run_id) => {
        const u = await usual(await best(crete, at(HARBOUR)));
        await raise({ key: "deal:crete:harbour-january", trip: crete.id, kind: "deal", title: `Harbour Thimble House is ${u.pct}% under its usual price`, action: "Say if you'd take it without a pool", priority: "normal", run_id, detail: `**${usd(u.nightly)} a night** with breakfast. Maya loved the terrace; Theo missed a pool.` });
      }]],
    },
    "2031-01-30": { say: "You passed on Harbour Thimble House. Ideas for the days on Crete come later today.", acts: [["14:40", async () => log(crete, "Passed on Harbour Thimble House's sale: Theo wants a pool.")]] },
    "2031-02-09": { say: "Olive Comet Resort dropped by about a third overnight. Lodging takes a proper look tomorrow." },
    "2031-02-10": { say: "Your time off is settled, so booking can start once Theo has checked his passport. Lodging is comparing hotels now.", acts: [["14:39", reply("time-off", "Lovely. That covers every date we're watching, so flights and hotel can be booked as soon as Theo has checked his passport.")], ["14:42", async () => log(crete, "Time off is settled: any days from May 9 to 25.")]] },
    "2031-02-11": { say: "Olive Comet Resort is still on sale. We need the day home, and Theo's passport checked.", acts: [["14:40", oliveSale], ["14:42", heraklion]] },
    "2031-02-12": {
      say: "Olive Comet Resort is still on sale. Google hasn't answered one search for a day, Heraklion to Milwaukee on May 24; it isn't a flight we'd pick.",
      acts: [["14:39", oliveSale], ["14:41", heraklion], ["14:44", async () => log(crete, "Olive Comet Resort still on sale, day four. Waiting for the day home.")]],
    },
  };
  for (let t = Date.parse("2030-12-19T00:00:00Z"); t <= Date.parse("2031-02-12T00:00:00Z"); t += DAY) lead(crete, date(new Date(t).toISOString()), "14:36", script[date(new Date(t).toISOString())]);
  // The northern trip: every morning until it's booked, then once a week.
  const northScript: Record<string, Parameters<typeof lead>[3]> = {
    "2030-12-19": { say: "Prices are coming in. Nothing to decide yet." },
    "2031-01-03": { say: "One question about breakfast before we pick a hotel.", acts: [["15:12", ask("breakfast", north, "Breakfast at the hotel, or a kitchen of your own?", "The three hotels on the list differ mostly in this.", ["Breakfast", "A kitchen"])]] },
    "2031-01-04": { say: "Breakfast at the hotel, says Maya. It's in the brief.", acts: [["15:11", used("breakfast")]] },
    "2031-01-10": { say: "The hotel is booked. The flights are next." },
    "2031-02-11": { say: "Everything is booked and fits together. The hotel can be cancelled free until February 22." },
  };
  for (let t = Date.parse("2030-12-19T00:00:00Z"); t <= Date.parse("2031-02-11T00:00:00Z"); t += t < Date.parse("2031-01-10T00:00:00Z") ? DAY : t === Date.parse("2031-01-10T00:00:00Z") ? 4 * DAY : 7 * DAY)
    lead(north, date(new Date(t).toISOString()), "15:08", northScript[date(new Date(t).toISOString())]);

  // ---- lodging picks the best value ----
  add(
    ...session({
      role: "lodging", trip: crete, from: "2031-02-10T15:05:00.000Z", to: "2031-02-10T15:36:00.000Z", trigger: "trip lead",
      acts: [["2031-02-10T15:32:00.000Z", async (run_id) => {
        await setPick(db, crete, { stay_id: "crete", hotel_key: OLIVE, headline: "Everything included on a quiet cove, a third under its usual price", reasoning: "With meals and drinks in the rate it costs about what the old-town hotels do once dinners are added, and it has the pool Theo wants. It gives up the old town: 20 minutes by shuttle.", score: 8.6, ranking: [{ key: OLIVE, score: 8.6 }, { key: HARBOUR, score: 8.3, note: "Maya's favorite; no pool" }, { key: key("Tortoise Moon Apartments"), score: 7.4, note: "Cheapest, needs a car" }], run_id }, deps.now());
        await oliveSale(run_id);
        const rows: string[] = [];
        for (const s of crete.spec.stays[0]!.shortlist ?? []) {
          const r = rankTrip(crete.spec, await loadRankInputs(db, crete), { ...at(s), sort: "total", limit: 1 }).options[0];
          if (r) rows.push(`| ${r.stays[0]!.hotel.name} | ${r.stays[0]!.meals === "all_inclusive" ? "Everything" : r.stays[0]!.meals === "breakfast" ? "Breakfast" : "None"} | ${usd(r.stays[0]!.hotel.nightly_cents)} | ${usd(r.total_cents)} |`);
        }
        write(crete, "research/hotels.md", `# Hotels in and around Chania\n\nThe shortlist on February 10, each with the cheapest flights that fit. The whole trip counts tax, rides, bags, and $125 a day for food where it isn't included.\n\n| Hotel | Meals | A night | Whole trip for two |\n|---|---|---|---|\n${rows.join("\n")}\n\nSparrow Windmill Bay is out: Theo said no because of the thin walls.\n`);
        present(crete, "hotels", "Four places to sleep in Chania", "The four hotels that fit the brief, on the same flights: what each is like, and what the whole trip comes to.", await hotelPages());
        log(crete, "Picked **Olive Comet Resort** as the best value: with meals included it costs less than the old-town hotels once dinners are added. The four best are side by side in a presentation.");
      }]],
      summary: "Olive Comet Resort is the best value at its sale price: everything included, and the pool and tennis Theo wants. Harbour Thimble House comes second. Made a presentation to compare the four.",
    }),
    ...session({
      role: "deals", trip: crete, from: "2031-02-10T15:40:00.000Z", to: "2031-02-10T15:52:00.000Z", trigger: "trip lead",
      acts: [
        ["2031-02-10T15:48:00.000Z", heraklion],
        ["2031-02-10T15:49:00.000Z", ask("home", crete, "Fly home on May 22 or May 24?", "May 22 is the cheapest day to fly. May 24 gives you two more days by the water.", ["May 22", "May 24", "Show me the 23rd too"])],
        ["2031-02-10T15:50:00.000Z", async () => log(crete, "The cheap flight home from Heraklion saves nothing once the ride there and the bags are counted. Staying with Chania.")],
      ],
      summary: "Checked the cheap flight home from Heraklion door to door. It saves nothing. Asked which day you'd like to fly.",
    }),
  );

  // ---- Sundays ----
  for (const [day, line] of WEEKLY)
    add(...session({ role: "weekly_review", trip: null, from: `${day}T17:00:00.000Z`, to: `${day}T17:34:00.000Z`, work: "full", summary: line }));

  // ---- the brief as it stands, last touched when the time off came through ----
  add(["2031-02-10T14:46:00.000Z", async () => write(crete, "brief.md", CRETE_BRIEF)]);

  const debrief = session({
    role: "debrief", trip: breton, from: "2030-10-13T14:30:00.000Z", to: "2030-10-13T15:10:00.000Z", trigger: "owner",
    acts: [["2030-10-13T15:05:00.000Z", async () => {
      write(breton, "brief.md", BRETON_BRIEF);
      log(breton, "**Worth repeating:** a week in one place. The Fiddle & Heron Inn, above all its porch. The whale boat, in every layer you own.");
      log(breton, "**Would change:** one drive was too long for a day with a boat trip in it. One big thing a day from now on.");
      await savePackingDebrief(deps, await getTrip(db, breton.id), { unused: ["folding-stool"], missed: ["Thermos"], by: "Maya" });
      log(breton, "**For the next trips:** Maya picks the hotel by its porch or terrace. Theo wants to move about once a day: a court, a pool or a long walk.");
    }]],
    summary: "Asked how the week went and wrote down what to repeat: one place, one big thing a day, a good porch. A thermos was missed, and the folding stool stayed folded.",
  });
  return { events, debrief, notebook };
}

const PROFILE_DAYS: [day: string, trip: "crete" | "north", name: string, line: string][] = [
  ["2030-12-20", "crete", "Olive Comet Resort", "three pools, tennis and a quiet cove, 20 minutes from the old town."],
  ["2030-12-21", "crete", "Sparrow Windmill Bay", "good value, busy with families, and several reviews mention thin walls."],
  ["2030-12-22", "crete", "Harbour Thimble House", "the best breakfast on the list, no pool, and four flights of stairs."],
  ["2030-12-23", "crete", "Salt Button Hotel", "free bikes and a small pool. Ask for a room at the back."],
  ["2030-12-24", "crete", "Tortoise Moon Apartments", "the cheapest that still scores well, but it needs a car or the bus."],
  ["2030-12-25", "north", "Hotel Polar Teacup", "a sauna, the harbor, and tour buses that stop outside."],
];

const WEEKLY: [day: string, line: string][] = [
  ["2030-12-22", "Both briefs are clear. Crete's prices need a few weeks of history before a deal means much."],
  ["2030-12-29", "Your hotel verdicts changed the Crete shortlist: one loved, one ruled out."],
  ["2031-01-05", "The northern trip starts in nine weeks, so its hotel should be settled this month."],
  ["2031-01-12", "The northern trip has its flights and hotel. Next are the two outings."],
  ["2031-01-19", "The northern trip is fully booked. Crete waits for your dates."],
  ["2031-01-26", "We let the Athens sale pass because the dates weren't firm. Fares have gone back up."],
  ["2031-02-02", "A quiet week. Crete needs only your dates before it can be booked."],
  ["2031-02-09", "Olive Comet Resort is on sale and could change the order of the hotels. Nothing is due on the northern trip until February 22."],
];

const CRETE_BRIEF = `# Athens and Crete

Two weeks in May for Maya and Theo: a few days in Athens, then one place by the sea.

## What matters

- **Pace:** one plan a day at most, and one day on Crete with nothing planned at all
- **Quiet nights.** Thin walls rule a hotel out
- **Food:** one really good dinner over three quick ones
- Theo wants a pool or a tennis court. Maya wants a terrace

## Dates

- Any days from **May 9 to 25**. The time off is settled
- Athens with Maya's cousin until May 14 at the latest, so those nights cost nothing
- Home on May 22, 23 or 24. Still open

## Getting there

- From Chicago or Milwaukee, whichever is cheaper door to door
- One stop is fine. No layover over eight hours
- No flight to Crete before 8 in the morning

## Budget

About **$6,000** for two, with flights, rides, the hotel and food.
`;

const CRETE_IDEAS = `Prices are for two. None of these needs booking before April.

- **Small boat to the next cove:** Made-up Boats, a morning with a swim stop, $90
- **Cooking in a village kitchen:** four dishes and lunch at The Copper Ladle, $130
- **The old town at dusk:** a slow walk, then the one good dinner. Free, apart from dinner

There's a free day or two between them, and one day with nothing at all.`;

const CRETE_DAYS = `# Days on Crete

A loose plan for eight to ten nights. Everything can move for the weather.

| Day | Plan |
|---|---|
| 1 | Arrive, swim, early night |
| 2 | Beach |
| 3 | Small boat in the morning |
| 4 | Tennis for Theo, terrace for Maya |
| 5 | **Nothing at all** |
| 6 | Cooking in the village, long lunch |
| 7 | Beach |
| 8 | Old town at dusk and the good dinner |
| 9 and 10 | If you stay until May 24: a car for two days, and the far side of the island |

## If it rains

The covered market, the cooking class on another day, or a long lunch.
`;

const NORTH_BRIEF = `# Northern lights

One week in Tromsø in March for Maya and Theo.

## What matters

- The northern lights, with somebody who will drive to a clear sky
- One day with dogs and snow
- A warm hotel in the center, with breakfast. Nobody wants to cook in the dark
- Two planned outings at most. The other days stay open

## Dates

March 7 to 15, from Chicago.
`;

const BRETON_BRIEF = `# Cape Breton in the fall

One week of leaves, one inn, one small car.

- Stay in one place and drive out from it
- One boat trip, weather allowing
- Lobster at least twice
`;
