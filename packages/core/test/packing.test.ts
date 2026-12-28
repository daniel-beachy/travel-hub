import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  agencyContext, checkAndNotify, createApp, FORECAST_DAYS, itemKey, loadPacking, type McpContext, openMeteo, type Packing, parseGear, parsePackingList, parseTags, refreshWeather, saveBooking, saveTrip, setPackingFiles, TOOLS, type Trip, type WeatherDay, type WeatherSource,
} from "../src/index.ts";
import { addDays, dateRange } from "../src/dates.ts";
import { setup } from "./fixtures.ts";

const LIST = `# My list

## Clothes
- [ ] Underwear
- [ ] Socks (1 per night, max 6)
- [ ] Trousers
- Sweater
- Rain jacket
- Swimsuit
- Gloves
- [x] **Smart shoes** (if dressy)

## Washbag
- Toothpaste
- Vitamins

## Papers
- Passport
- Travel guide (the small one)

## Consider
- Sketchbook
- Umbrella
`;
const GEAR = `- Camera: needs charging, battery 12 Wh, with camera charger
- Power bank: 74 Wh
- Kite: bulky, for beach
- Drone: carry-on only
- Folding stool: bulky
`;

/** Weather made to order: highs, lows, chance of rain, and whether it's snow. */
const sky = (high_c: number, low_c: number, wet = 0, snow = false) => (kind: WeatherDay["kind"]) => (date: string): WeatherDay => ({ date, high_c, low_c, wet, snow, kind });
function fakeWeather(usual: ReturnType<typeof sky>, forecast = usual) {
  const calls: string[] = [];
  const source: WeatherSource = {
    label: "Test weather",
    url: null,
    locate: async (names) => ({ name: names[0]!, lat: 1, lon: 2 }),
    usual: async (_at, a, b) => { calls.push(`usual ${a} ${b}`); return dateRange(a, b).map(usual("usual")); },
    forecast: async (_at, a, b) => { calls.push(`forecast ${a} ${b}`); return dateRange(a, b).map(forecast("forecast")); },
  };
  return { source, calls };
}
const WARM = sky(29, 20);
const COLD = sky(-2, -9, 0.6, true);
const MILD = sky(17, 9, 0.4);

const leg = (id: string, from: string, to: string, day: string) => ({ id, label: id, from: [from], to: [to], dates: { from: day, to: day } });
const spec = (to: string, out: string, home: string, extra = {}) => ({ travelers: 2, legs: [leg("out", "BOS", to, out), leg("home", to, "BOS", home)], stays: [{ id: "town", label: "Town", query: "Town", after_leg: "out", before_leg: "home", ground: {} }], ...extra });

async function hub(files: Record<string, string> = { "packing.md": LIST, "gear.md": GEAR }) {
  const s = await setup();
  const move = (d: string) => s.advance((Date.parse(`${d}T12:00:00Z`) - s.deps.now().getTime()) / 3600_000);
  move("2027-01-04");
  s.deps.notebook = { folders: async () => [], list: async () => [], read: async () => null, where: (f) => f, shared: { read: async (p) => files[p] ?? null, where: (p) => `/trips/${p}` } };
  const ctx: McpContext = { deps: s.deps };
  const tool = <T = Packing>(name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.run(ctx, args) as Promise<T>;
  /** Save a trip and look its weather up, as the next price check would. */
  const plan = async (name: string, what: unknown, weather: ReturnType<typeof sky> | null = MILD, notes?: string) => {
    const { trip } = await saveTrip(s.deps.db, { name, spec: what, notes }, s.deps.now());
    if (weather) await refreshWeather({ ...s.deps, weather: fakeWeather(weather).source }, trip);
    return trip;
  };
  const list = (trip: Trip) => loadPacking(s.deps, trip);
  /** Finish a trip and answer the two questions. */
  const debrief = async (trip: Trip, unused: string[], missed: string[]) => {
    await saveTrip(s.deps.db, { id_or_slug: trip.id, status: "done" }, s.deps.now());
    return tool("packing_debrief", { trip: trip.slug, unused, missed });
  };
  return { ...s, files, move, tool, plan, list, debrief };
}
const items = (p: Packing) => p.sections.flatMap((s) => s.items);
const item = (p: Packing, key: string) => items(p).find((i) => i.key === key);
const out = (p: Packing, key: string) => p.left_out.find((i) => i.key === key);
const offer = (p: Packing, key: string) => p.optional.find((i) => i.key === key)!;
const OPTIONAL = ["camera", "drone", "folding-stool", "kite", "power-bank", "sketchbook", "umbrella"];
const offered = (p: Packing) => p.optional.map((o) => o.key).sort();

describe("the owner's files", () => {
  it("reads a plain checklist, and a few words in brackets", () => {
    const l = new Map(parsePackingList(LIST).map((i) => [i.key, i]));
    expect(l.get("underwear")).toMatchObject({ name: "Underwear", section: "Clothes", amount: { n: 1, per: 1, max: null }, when: [], consider: false });
    expect(l.get("sock")!.amount).toEqual({ n: 1, per: 1, max: 6 });
    expect(l.get("smart-shoe")).toMatchObject({ name: "Smart shoes", when: ["dressy"], told: true });
    expect(l.get("travel-guide")!.name).toBe("Travel guide (the small one)");
    expect(l.get("sketchbook")).toMatchObject({ consider: true, section: "Consider" });
    expect(parsePackingList("- Hat\n- the hat\n\n```\n- not this\n```\n<!-- - nor this -->").map((i) => i.name)).toEqual(["Hat"]);
    expect(parsePackingList("## Cold weather\n- Blanket\n\n## Everyday\n- Phone").map((i) => [i.name, i.when])).toEqual([["Blanket", ["cold"]], ["Phone", []]]);
    expect(parsePackingList("## Optional\n### Games\n- Dice\n## Papers\n- Card").map((i) => i.consider)).toEqual([true, false]);
  });

  it("understands conditions, or says it doesn't", () => {
    expect(parseTags("if it's cold")).toEqual(["cold"]);
    expect(parseTags("if it rains or snow")).toEqual(["rain", "snow"]);
    expect(parseTags("beach trips")).toEqual(["beach"]);
    expect(parseTags("carry-on only")).toEqual(["carry_on"]);
    expect(parseTags("grandma")).toBeNull();
    expect(parsePackingList("- Cake tin (if grandma)")[0]).toMatchObject({ name: "Cake tin (if grandma)", when: [] });
  });

  it("reads what the gear list says about each thing", () => {
    const g = new Map(parseGear(`${GEAR}- Spare camera battery\n- Tripod (bulky, legs need oil)\n- Notebook\n- Lamp: with spare battery 9 Wh & its charger`).map((i) => [i.key, i]));
    expect(g.get("camera")).toMatchObject({ charge: true, battery: true, wh: 12, spare: false, goes_with: ["camera charger"] });
    expect(g.get("power-bank")).toMatchObject({ battery: true, spare: true, wh: 74 });
    expect(g.get("kite")).toMatchObject({ bulky: true, good_for: ["beach"] });
    expect(g.get("spare-camera-battery")!.spare).toBe(true);
    expect(g.get("tripod")).toMatchObject({ bulky: true, note: "legs need oil" });
    expect(g.get("lamp")).toMatchObject({ battery: false, spare: false, goes_with: ["spare battery 9 Wh", "charger"] });
    expect(g.get("notebook")!.name).toBe("Notebook");
  });

  it("gives one thing one key", () => {
    expect(["The Swim Goggles", "swim goggle", "Swim-goggles (old)"].map(itemKey)).toEqual(["swim-goggle", "swim-goggle", "swim-goggle"]);
    expect([itemKey("Dress"), itemKey("Grün"), itemKey("!!")]).toEqual(["dress", "grün", ""]);
  });

  it("ships examples that parse", () => {
    const example = (f: string) => readFileSync(new URL(`../../../docs/examples/${f}`, import.meta.url), "utf8");
    expect(parsePackingList(example("packing.md")).length).toBeGreaterThan(20);
    expect(parseGear(example("gear.md")).length).toBeGreaterThan(6);
  });

  it("only takes Markdown files in the trips folder", async () => {
    const h = await hub({ "lists/mine.md": "- Hat" });
    for (const bad of ["../secrets.md", "/etc/x.md", "a/b/c.md", "packing.txt", ".hidden.md", ""]) await expect(setPackingFiles(h.deps.db, { list: bad }), bad).rejects.toThrow("Markdown file");
    await expect(setPackingFiles(h.deps.db, { list: "gear.md" })).rejects.toThrow("two files");
    expect(await h.tool("packing_setup", { list: "lists/mine.md" })).toEqual({ proposal: null, list: { path: "/trips/lists/mine.md", found: true }, gear: { path: "/trips/gear.md", found: false } });
    expect(items(await h.list(await h.plan("Trip", spec("FCO", "2027-04-10", "2027-04-17")))).map((i) => i.name)).toEqual(["Hat"]);
  });
});

describe("a cold trip", () => {
  it("packs for the cold, and says why", async () => {
    const h = await hub();
    const p = await h.list(await h.plan("A week up north", spec("TOS", "2027-03-01", "2027-03-08"), COLD));
    expect(p).toMatchObject({ phase: "before", nights: 7, dates_from: "window", starts: "2027-03-01", ends: "2027-03-08" });
    expect(item(p, "glove")!.why).toBe("Lows usually around 16°F in Town");
    expect(item(p, "passport")!.why).toBe("You're going to Norway");
    expect(out(p, "swimsuit")).toEqual({ key: "swimsuit", name: "Swimsuit", why: "No beach or swimming planned", declined: false });
    expect(out(p, "smart-shoe")!.why).toBe("Nothing dressy planned");
    // It snows; it doesn't rain.
    expect(out(p, "rain-jacket")!.why).toBe("Little rain expected");
    expect(p.weather).toEqual([{ label: "Town", basis: "Usual weather for these dates", text: "Highs around 28°F, lows around 16°F, snow on about 5 of 8 days.", missing: null, source: { label: "Test weather", url: null } }]);
    // One a night, four nights to a pair of trousers, socks up to the owner's own limit.
    expect(["underwear", "sock", "trouser", "vitamin"].map((k) => [item(p, k)!.qty, item(p, k)!.why])).toEqual([[7, null], [6, null], [2, null], [null, "Enough for 8 days"]]);
  });
});

describe("a beach trip", () => {
  it("packs for the water, not the cold", async () => {
    const h = await hub();
    const p = await h.list(await h.plan("Two weeks away", spec("ATH", "2027-07-01", "2027-07-15"), WARM, "Mostly the beach."));
    expect(item(p, "swimsuit")!.why).toBe("Beach or swimming on this trip");
    expect([out(p, "glove")!.why, out(p, "sweater")!.why]).toEqual(["It won't be cold", "Evenings stay warm"]);
    expect(p.options.activities.filter((a) => a.on).map((a) => a.id)).toEqual(["beach"]);
    expect(offer(p, "kite").suits).toBe("Beach or swimming on this trip");
    expect(item(p, "underwear")!.qty).toBe(14);
    // Laundry: five nights' worth, and the owner's own limit still counts.
    const washed = await h.tool("update_packing", { trip: "two-weeks-away", laundry: true });
    expect(["underwear", "sock", "trouser"].map((k) => [item(washed, k)!.qty, item(washed, k)!.why])).toEqual([[5, "With a wash on the way"], [5, "With a wash on the way"], [2, "With a wash on the way"]]);
  });

  it("follows the owner when the guess is wrong", async () => {
    const h = await hub();
    const trip = await h.plan("Beach reads by the fire", spec("ATH", "2027-01-20", "2027-01-24"));
    expect((await h.list(trip)).options.guessed).toBe(true);
    const p = await h.tool("update_packing", { trip: trip.slug, activities: [] });
    expect(out(p, "swimsuit")).toBeTruthy();
    expect(p.options).toMatchObject({ guessed: false });
    await expect(h.tool("update_packing", { trip: trip.slug, activities: ["yodeling"] })).rejects.toThrow("out of beach");
  });
});

describe("a flight with a carry-on only", () => {
  it("names the problem beside the item, with a source or a warning that nobody has checked", async () => {
    const h = await hub();
    const trip = await h.plan("Trip", spec("FCO", "2027-04-10", "2027-04-17", { bag_note: "Carry-on only, both ways." }));
    const p = await h.list(trip);
    expect(p.options).toMatchObject({ bags: "carry_on", bags_why: "the trip's note says “Carry-on only, both ways.”" });
    expect(item(p, "toothpaste")!.notes).toEqual([{ text: "In a carry-on, bottles of 3.4 oz (100 ml) at most.", check: false, source: expect.objectContaining({ url: expect.stringContaining("tsa.gov") }) }]);
    expect(offer(p, "kite").notes[0]!.text).toBe("Your gear list calls it bulky: it may not fit, with a carry-on only.");
    expect(offer(p, "power-bank").notes[0]).toMatchObject({ text: "Carry-on only: not allowed in a checked bag.", source: { url: expect.stringContaining("faa.gov") } });
    expect(offer(p, "drone").notes).toEqual([
      { text: "Your gear list says carry-on only.", check: false, source: null },
      { text: "Some countries ban or license drones. Look up Italy before you pack it.", check: true, source: null },
    ]);
    // Checking a bag after all.
    const checked = await h.tool("update_packing", { trip: trip.slug, bags: "checked" });
    expect(item(checked, "toothpaste")!.notes).toEqual([]);
    expect(offer(checked, "kite").notes).toEqual([]);
    expect(offer(checked, "power-bank").notes).toHaveLength(1);
    // The pages were read in December 2026: half a year on, look again.
    h.move("2027-08-01");
    expect(offer(await h.list(trip), "power-bank").notes[0]!.check).toBe(true);
  });

  it("knows the sizes a battery may have", async () => {
    const h = await hub({ "gear.md": "- Power bank: 27 Wh\n- Big power bank: 130 Wh\n- Huge power bank: 500 Wh\n- Odd power bank" });
    const p = await h.list(await h.plan("Trip", spec("FCO", "2027-04-10", "2027-04-17")));
    expect(["power-bank", "big-power-bank", "huge-power-bank", "odd-power-bank"].map((k) => offer(p, k).notes[0]!.text.replace("Carry-on only: not allowed in a checked bag.", ""))).toEqual([
      "", " 130 Wh is over 100, so the airline has to agree first.", " 500 Wh is over the 160 that an airline can allow.", " Up to 100 Wh is fine; the number is printed on it.",
    ]);
  });
});

describe("“Want to bring these?”", () => {
  it("offers every optional thing on every trip, even when nothing suggests it", async () => {
    const h = await hub();
    for (const [name, to, weather] of [["Snow", "TOS", COLD], ["Sun", "ATH", WARM], ["At home", "SAN", MILD], ["No weather", "FCO", null]] as const) {
      const p = await h.list(await h.plan(name, spec(to, "2027-05-01", "2027-05-06"), weather));
      expect(offered(p), name).toEqual(OPTIONAL);
      expect(p.to_decide, name).toBe(OPTIONAL.length);
      expect(items(p).some((i) => OPTIONAL.includes(i.key)), name).toBe(false);
      // What suits the trip comes first.
      const suits = p.optional.map((o) => o.suits !== null);
      expect(suits, name).toEqual([...suits].sort((a, b) => Number(b) - Number(a)));
    }
    // No packing list at all: the gear still shows.
    delete h.files["packing.md"];
    const bare = await h.list(await h.plan("Bare", spec("FCO", "2027-05-01", "2027-05-06")));
    expect(bare.files.list).toEqual({ path: "packing.md", found: false });
    expect(offered(bare)).toEqual(["camera", "drone", "folding-stool", "kite", "power-bank"]);
  });

  it("takes a yes with everything that goes along, and keeps a no where it can be changed", async () => {
    const h = await hub();
    const trip = await h.plan("Trip", spec("FCO", "2027-05-01", "2027-05-06"));
    let p = await h.tool("update_packing", { trip: trip.slug, items: [{ item: "camera", bring: true }, { item: "Kite", bring: false }] });
    // How to pack it is said once it's coming, not while deciding.
    expect([offer(p, "camera").notes.length, item(p, "camera")!.notes.map((n) => n.text)]).toEqual([0, ["A lithium battery inside: better in your carry-on than in a checked bag.", "Charge it before you leave."]]);
    expect(p.sections.at(-1)).toMatchObject({ title: "Extras for this trip", items: [{ key: "camera", why: null }, { key: "camera-charger", name: "Camera charger", why: "Goes with the camera" }] });
    expect([offer(p, "camera").bring, offer(p, "kite").bring, p.to_decide]).toEqual([true, false, 5]);
    expect(offered(p)).toEqual(OPTIONAL);
    // The charger can stay at home, and the camera can go back to undecided.
    p = await h.tool("update_packing", { trip: trip.slug, items: [{ item: "camera-charger", bring: false }] });
    expect(item(p, "camera-charger")).toBeUndefined();
    p = await h.tool("update_packing", { trip: trip.slug, items: [{ item: "camera", bring: null }] });
    expect([item(p, "camera"), offer(p, "camera").bring]).toEqual([undefined, null]);
  });
});

describe("the checklist", () => {
  it("keeps ticks, brings back what was left out, and takes additions", async () => {
    const h = await hub();
    const trip = await h.plan("Trip", spec("FCO", "2027-05-01", "2027-05-06"));
    const app = createApp(h.deps);
    const put = async (path: string, body: unknown) => {
      const r = await app.request(`/api/trips/${trip.slug}/packing/${path}`, { method: "PUT", body: JSON.stringify(body) });
      return { status: r.status, body: (await r.json()) as Packing & { error?: string } };
    };
    let p = (await put("items/passport", { packed: true })).body;
    expect([p.packed, item(p, "passport")!.packed]).toEqual([1, true]);
    p = (await put("items/glove", { bring: true })).body;
    expect([item(p, "glove")!.why, out(p, "glove")]).toEqual([null, undefined]);
    p = (await put("items/underwear", { bring: false })).body;
    expect(out(p, "underwear")).toMatchObject({ why: "You said no", declined: true });
    p = (await put(`items/${encodeURIComponent("birthday present")}`, { bring: true })).body;
    expect(item(p, "birthday-present")).toMatchObject({ name: "Birthday present", why: "You added it", packed: false });
    p = (await put("items/birthday-present", { bring: null })).body;
    expect(item(p, "birthday-present")).toBeUndefined();
    // Ticking something that was only offered means it's coming.
    p = (await put("items/umbrella", { packed: true })).body;
    expect([offer(p, "umbrella").bring, item(p, "umbrella")!.packed]).toEqual([true, true]);
    expect((await put("items/submarine", { packed: true })).status).toBe(404);
    expect((await put("items/umbrella", {})).status).toBe(400);
    expect((await put("items/umbrella", { bring: false, packed: true })).status).toBe(400);
    expect((await put("options", { bags: "crate" })).status).toBe(400);
    // The owner's file changes under a tick: what's in the bag stays on the list.
    h.files["packing.md"] = LIST.replace("- Passport\n", "");
    expect(item(await h.list(trip), "passport")).toMatchObject({ packed: true });
  });

  it("uses booked dates, and otherwise the cheapest trip's", async () => {
    const h = await hub();
    const { fares, nightly } = h.state;
    fares["HMA-BCH-2030-03-02"] = 100;
    h.move("2029-12-01");
    const { spec: three } = await import("./fixtures.ts");
    const trip = await h.plan("Wedding by the sea", three, null);
    expect(await h.list(trip)).toMatchObject({ dates_from: "window", starts: "2030-03-02", nights: 11 });
    expect(Object.keys(nightly).length).toBeGreaterThan(0);
    await checkAndNotify(h.deps);
    const p = await h.list(trip);
    expect(p.dates_from).toBe("cheapest");
    expect(p.options.activities.filter((a) => a.on).map((a) => a.id)).toEqual(["beach", "dressy"]);
    for (const [id, from, to, day] of [["out", "HMA", "BCH", "2030-03-03"], ["mid", "BCH", "WED", "2030-03-10"], ["home", "WED", "HMA", "2030-03-13"]] as const)
      await saveBooking(h.deps.db, trip, { kind: "flight", title: id, leg_id: id, from, to, airline: "LA", starts: `${day}T08:00`, ends: `${day}T12:00` }, h.deps.now(), "UTC");
    expect(await h.list(trip)).toMatchObject({ dates_from: "booked", starts: "2030-03-03", ends: "2030-03-13", nights: 10 });
  });
});

describe("after a trip", () => {
  it("asks once it's over, and adds what was missed to trips like it", async () => {
    const h = await hub();
    const past = await h.plan("Ice week", spec("TOS", "2027-01-20", "2027-01-26"), COLD);
    await expect(h.tool("packing_debrief", { trip: past.slug, unused: [], missed: [] })).rejects.toThrow("isn't over yet");
    await h.tool("update_packing", { trip: past.slug, items: [{ item: "glove", packed: true }, { item: "camera", packed: true }] });
    h.move("2027-02-01");
    expect(await h.list(past)).toMatchObject({ phase: "after", debrief: null, brought: [{ key: "camera" }, { key: "glove" }] });
    expect((await agencyContext(h.deps, past)).packing).toMatchObject({ debrief: "not asked yet" });
    await expect(h.debrief(past, ["kite"], [])).rejects.toThrow("wasn't on this trip's list");
    await expect(h.debrief(past, ["gloves"], ["Gloves"])).rejects.toThrow("both unused and missed");
    const done = await h.debrief(past, ["Gloves"], ["a thermos", "umbrella"]);
    // The list itself could change too, and the finished trip is where they are looking.
    expect(done.proposals.map((x) => [x.key, x.why])).toEqual([["add:thermo", "You missed it on Ice week."], ["add:umbrella", "You missed it on Ice week."]]);
    expect(done.debrief).toMatchObject({ kinds: ["cold"], unused: ["glove"], missed: ["A thermos", "Umbrella"] });
    expect((await agencyContext(h.deps, past)).packing!.debrief).toBe("done");

    const cold = await h.list(await h.plan("More ice", spec("TOS", "2027-03-01", "2027-03-08"), COLD));
    expect(item(cold, "thermo")).toMatchObject({ name: "A thermos", why: "You missed it on Ice week" });
    // An optional thing they missed gets a yes, which they can still change.
    expect(offer(cold, "umbrella")).toMatchObject({ bring: true, because: "You missed it on Ice week" });
    const no = await h.tool("update_packing", { trip: "more-ice", items: [{ item: "umbrella", bring: false }] });
    expect([offer(no, "umbrella").bring, item(no, "umbrella")]).toEqual([false, undefined]);
    // A trip of another kind is left alone.
    const warm = await h.list(await h.plan("Sun", spec("ATH", "2027-07-01", "2027-07-08"), WARM));
    expect([item(warm, "thermo"), offer(warm, "umbrella").bring]).toEqual([undefined, null]);
  });

  it("proposes the change to the owner's file, and follows a yes everywhere", async () => {
    const h = await hub();
    h.move("2027-02-01");
    await h.debrief(await h.plan("Ice week", spec("TOS", "2027-01-20", "2027-01-26"), COLD), [], ["Thermos"]);
    const sun = await h.plan("Sun", spec("ATH", "2027-07-01", "2027-07-08"), WARM);
    expect((await h.list(sun)).proposals).toEqual([{ key: "add:thermo", kind: "add", text: "Add “Thermos” to your packing list?", why: "You missed it on Ice week.", edit: "Add this line: - Thermos", agreed: false }]);
    await h.tool("packing_setup", { proposal: "add:thermo", decision: "agreed" });
    const p = await h.list(sun);
    expect(item(p, "thermo")!.why).toBe("You agreed to add it");
    expect(p.proposals).toMatchObject([{ agreed: true }]);
    h.files["packing.md"] = `${LIST.replace("## Washbag", "- Thermos\n\n## Washbag")}`;
    expect((await h.list(sun)).proposals).toEqual([]);
    expect(item(await h.list(sun), "thermo")!.why).toBeNull();
    // Said no: not asked again, and still on trips like the one it was missed on.
    h.files["packing.md"] = LIST;
    await h.tool("packing_setup", { proposal: "add:thermo", decision: "declined" });
    expect((await h.list(sun)).proposals).toEqual([]);
    expect(item(await h.list(await h.plan("Ice again", spec("TOS", "2027-03-01", "2027-03-05"), COLD)), "thermo")).toBeTruthy();
    await expect(h.tool("packing_setup", { proposal: "burn:everything", decision: "agreed" })).rejects.toThrow("proposal's key");
  });

  it("asks about what stayed in the bag on three trips like this one, and never drops it", async () => {
    const h = await hub();
    h.move("2027-06-01");
    const go = async (n: number, unused: string[], weather = COLD) => h.debrief(await h.plan(`Trip ${n}`, spec("TOS", `2027-0${n}-01`, `2027-0${n}-06`), weather), unused, []);
    const next = await h.plan("Next", spec("TOS", "2027-11-01", "2027-11-06"), COLD);
    await go(1, ["sweater"]);
    await go(2, ["sweater"]);
    // A warm trip says nothing about cold ones.
    await go(3, ["trouser"], WARM);
    expect(item(await h.list(next), "sweater")!.ask).toBeNull();
    await go(4, ["sweater"]);
    let p = await h.list(next);
    expect(item(p, "sweater")).toMatchObject({ ask: "You didn't use it on Trip 4, Trip 2 and Trip 1. Bring it this time?", packed: false });
    expect(p.proposals).toMatchObject([{ key: "move:sweater", kind: "move", text: "Move “Sweater” to Consider?" }]);
    // Yes for this trip settles it here.
    p = await h.tool("update_packing", { trip: "next", items: [{ item: "sweater", bring: true }] });
    expect(item(p, "sweater")!.ask).toBeNull();
    // Agreed: offered from now on, not packed unasked.
    await h.tool("packing_setup", { proposal: "move:sweater", decision: "agreed" });
    const later = await h.list(await h.plan("Later", spec("TOS", "2027-12-01", "2027-12-06"), COLD));
    expect([item(later, "sweater"), offer(later, "sweater").bring]).toEqual([undefined, null]);
    // Used once since: the count starts over.
    await h.tool("packing_setup", { proposal: "move:sweater", decision: null });
    await go(5, []);
    expect(item(await h.list(next), "sweater")!.ask).toBeNull();
  });

  it("never drops an optional thing for going unused", async () => {
    const h = await hub();
    h.move("2027-06-01");
    for (const n of [1, 2, 3, 4]) {
      const trip = await h.plan(`Trip ${n}`, spec("TOS", `2027-0${n}-01`, `2027-0${n}-06`), COLD);
      await h.tool("update_packing", { trip: trip.slug, items: OPTIONAL.map((o) => ({ item: o, packed: true })) });
      await h.debrief(trip, OPTIONAL, []);
    }
    const p = await h.list(await h.plan("Next", spec("TOS", "2027-11-01", "2027-11-06"), COLD));
    expect(offered(p)).toEqual(OPTIONAL);
    expect(p.proposals).toEqual([]);
  });
});

describe("the weather", () => {
  it("comes with a price check: usual weather far ahead, a forecast close by, and says which", async () => {
    const h = await hub();
    const w = fakeWeather(sky(20, 14), sky(12, 4, 0.9));
    h.deps.weather = w.source;
    const { trip } = await saveTrip(h.deps.db, { name: "Trip", spec: spec("FCO", "2027-02-10", "2027-02-20") }, h.deps.now());
    let p = await h.list(trip);
    expect(p.weather[0]).toMatchObject({ basis: "Weather not known yet", text: null, missing: "It comes with the next price check." });
    // Not knowing isn't a reason to leave the rain jacket at home.
    expect(item(p, "rain-jacket")!.why).toBe("Just in case: the weather there isn't known yet");
    await checkAndNotify(h.deps);
    expect(w.calls).toEqual(["usual 2027-02-10 2027-02-20"]);
    p = await h.list(trip);
    expect(p.weather[0]).toMatchObject({ basis: "Usual weather for these dates", text: "Highs around 68°F, lows around 57°F, little rain." });
    await checkAndNotify(h.deps);
    expect(w.calls).toHaveLength(1);

    h.move("2027-02-05");
    await checkAndNotify(h.deps);
    expect(w.calls.at(-1)).toBe(`forecast 2027-02-10 ${addDays("2027-02-05", FORECAST_DAYS)}`);
    p = await h.list(trip);
    expect(p.weather[0]!.basis).toBe("Forecast to Feb 15, usual weather after that");
    expect(p.weather[0]!.text).toContain("rain on about 6 of 11 days");
    // Again only after half a day.
    h.advance(6);
    await checkAndNotify(h.deps);
    expect(w.calls).toHaveLength(2);
    h.advance(7);
    await checkAndNotify(h.deps);
    expect(w.calls).toHaveLength(3);
    h.move("2027-02-14");
    await checkAndNotify(h.deps);
    p = await h.list(trip);
    expect(p.weather[0]!.basis).toBe("Forecast");
    expect(item(p, "rain-jacket")!.why).toMatch(/^Rain likely on 11 days in Town/);
  });

  it("keeps what it has when the service fails, says so, and waits before asking again", async () => {
    const h = await hub();
    const w = fakeWeather(MILD);
    const trip = await h.plan("Trip", spec("FCO", "2027-02-10", "2027-02-20"), null);
    let down = true;
    let asked = 0;
    const source: WeatherSource = { ...w.source, usual: async (...a) => { asked++; if (down) throw new Error("HTTP 503"); return w.source.usual(...a); } };
    const look = () => refreshWeather({ ...h.deps, weather: source }, trip);
    await look();
    await look();
    expect(asked).toBe(1);
    expect((await h.list(trip)).weather[0]!.missing).toBe("Test weather didn't answer. The hub tries again by itself.");
    down = false;
    h.advance(7);
    await look();
    expect((await h.list(trip)).weather[0]!.missing).toBeNull();
    // New dates, and the service is down: the old days still inside them stand.
    down = true;
    const { trip: later } = await saveTrip(h.deps.db, { id_or_slug: trip.id, spec: spec("FCO", "2027-02-15", "2027-02-25") }, h.deps.now());
    await refreshWeather({ ...h.deps, weather: source }, later);
    expect((await h.list(later)).weather[0]!.text).not.toBeNull();
    // Another town: its old weather says nothing.
    const moved = spec("FCO", "2027-02-15", "2027-02-25");
    moved.stays[0]!.label = "Hills";
    const { trip: hills } = await saveTrip(h.deps.db, { id_or_slug: trip.id, spec: moved }, h.deps.now());
    await refreshWeather({ ...h.deps, weather: source }, hills);
    expect((await h.list(hills)).weather[0]!.text).toBeNull();
  });

  it("looks a town up by its name, then by less of it, and says under which", async () => {
    const h = await hub();
    const asked: string[][] = [];
    const source: WeatherSource = { ...fakeWeather(MILD).source, locate: async (names) => { asked.push(names); return { name: "Québec", lat: 1, lon: 2 }; } };
    const s = spec("YQB", "2027-05-01", "2027-05-06");
    Object.assign(s.stays[0]!, { label: "Quebec City", query: "Old Town Quebec, Canada" });
    const { trip } = await saveTrip(h.deps.db, { name: "Trip", spec: s }, h.deps.now());
    await refreshWeather({ ...h.deps, weather: source }, trip);
    expect(asked).toEqual([["Quebec City", "Old Town Quebec", "Quebec"]]);
    expect((await h.list(trip)).weather[0]).toMatchObject({ label: "Quebec City", basis: "Usual weather for these dates, for Québec" });
  });

  it("asks Open-Meteo for the town in the right country, and averages the last five years", async () => {
    const urls: string[] = [];
    const source = openMeteo(async (url) => {
      urls.push(url);
      if (url.includes("geocoding")) return url.includes("name=Chania+Crete") || url.includes("name=West") ? { generationtime_ms: 1 } : { results: [{ name: "Chania", latitude: 35.5, longitude: 24, country_code: "GR" }] };
      const q = new URL(url).searchParams;
      const time = dateRange(q.get("start_date")!, q.get("end_date")!);
      const year = Number(q.get("start_date")!.slice(0, 4));
      return { daily: { time, temperature_2m_max: time.map(() => (year === 2024 ? null : year - 2000)), temperature_2m_min: time.map(() => 10), precipitation_sum: time.map(() => (year === 2026 ? 3 : 0.4)), snowfall_sum: time.map(() => 0) } };
    }, () => new Date("2027-01-04T12:00:00Z"));
    const at = (await source.locate(["West", "Chania Crete", "Chania"], "GR"))!;
    expect(at).toEqual({ name: "Chania", lat: 35.5, lon: 24 });
    expect(urls).toHaveLength(3);
    expect(urls[2]).toContain("countryCode=GR");
    const days = await source.usual(at, "2027-05-10", "2027-05-12");
    expect(urls.slice(3).map((u) => new URL(u).searchParams.get("start_date"))).toEqual(["2026-05-10", "2025-05-10", "2024-05-10", "2023-05-10", "2022-05-10"]);
    // 2024 sent nothing for the highs, so four years count.
    expect(days).toHaveLength(3);
    expect(days[0]).toMatchObject({ date: "2027-05-10", high_c: 24, low_c: 10, wet: 0.25, snow: false, kind: "usual" });
    await expect(openMeteo(async () => ({ error: true }), () => new Date("2027-01-04")).usual(at, "2027-05-10", "2027-05-12")).rejects.toThrow("something else");
  });
});
