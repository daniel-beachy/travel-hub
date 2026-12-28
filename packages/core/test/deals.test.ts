import { listAlerts, migrate, type Notifier } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { memDb } from "../../watch/test/memdb.ts";
import { ALL_MIGRATIONS, changesSince, checkAndNotify, type Deps, hotelLinks, loadRankInputs, type McpContext, rankTrip, rateDeal, saveTrip, sendAgentPush, TOOLS, validateSpec } from "../src/index.ts";
import { fakeTools } from "./fakeTools.ts";

// The same synthetic trip as trip.test.ts: home → beach stay → wedding → home.
const spec = {
  travelers: 2,
  legs: [
    { id: "out", label: "Out", from: ["HMA", "HMB"], to: ["BCH"], dates: { from: "2030-03-02", to: "2030-03-03" } },
    { id: "mid", label: "To the wedding", from: ["BCH", "BCX"], to: ["WED"], dates: { from: "2030-03-10", to: "2030-03-10" } },
    { id: "home", label: "Home", from: ["WED"], to: ["HMA", "HMB"], dates: { from: "2030-03-13", to: "2030-03-13" } },
  ],
  stays: [{ id: "beach", label: "Beach", query: "Beach Town", after_leg: "out", before_leg: "mid", min_nights: 6, max_nights: 9, min_rating: 4, shortlist: ["key-Nice Resort"], ground: { BCH: 5000, BCX: 1000 } }],
};

async function setup(extra: Partial<Parameters<typeof fakeTools>[0]> = {}) {
  const db = memDb();
  await migrate(db, ALL_MIGRATIONS);
  let t = Date.parse("2029-12-01T12:00:00Z");
  const state = {
    fares: { "HMA-BCH-2030-03-02": 600, "HMA-BCH-2030-03-03": 640, "HMB-BCH-2030-03-02": 500, "HMB-BCH-2030-03-03": 700, "BCH-WED-2030-03-10": 200, "BCX-WED-2030-03-10": 260, "WED-HMA-2030-03-13": 400, "WED-HMB-2030-03-13": 380 } as Record<string, number>,
    nightly: { "Cheap Inn": 50, "Nice Resort": 150, "Fancy Resort": 300 } as Record<string, number>,
    ...extra,
  };
  const tools = fakeTools(state);
  const pushes: { title: string; message: string; click?: string }[] = [];
  const notifier: Notifier = { send: async (p) => void pushes.push(p) };
  const deps: Deps = { db, now: () => new Date(t), tools, notifier, sleep: async () => {} };
  const ctx: McpContext = { deps };
  const tool = (name: string, args: Record<string, unknown>) => TOOLS.find((x) => x.name === name)!.run(ctx, args) as Promise<Record<string, unknown>>;
  return { deps, state, pushes, tool, advance: (h: number) => (t += h * 3600_000) };
}

describe("deal rating", () => {
  const base = { currency: "USD" };
  it("rates a fare against Google's typical range first", () => {
    const g = (price: number) => rateDeal({ ...base, price_cents: price, unit: " for 2", google: { kind: "range", low_cents: 27500, high_cents: 56000, usual_cents: 35900 } });
    expect(g(25000)).toMatchObject({ verdict: "great", basis: "google", google: { position: "below" } });
    expect(g(30000).verdict).toBe("good");
    expect(g(40000).verdict).toBe("typical");
    expect(g(60000).verdict).toBe("high");
    expect(g(25000).summary).toBe("$250 for 2: $25 under Google's typical $275–$560 for this route at this time of year, usually about $359");
    expect(g(25000).under_usual_pct).toBe(30); // vs the usual $359
  });

  it("rates a hotel by Google's 'less than usual', then its history and nearby dates", () => {
    const r = rateDeal({ ...base, price_cents: 15600, unit: "/night", subject: "hotel", google: { kind: "pct", pct_below_usual: 31 } });
    expect(r).toMatchObject({ verdict: "great", under_usual_pct: 31 });
    expect(r.summary).toBe("$156/night: Google says 31% less than usual (about $226)");

    const history = [200, 210, 205, 200, 160].map((p, i) => ({ observed_at: `2029-12-0${i + 1}T00:00:00Z`, price_cents: p * 100 }));
    const h = rateDeal({ ...base, price_cents: 16000, history, nearby: [{ label: "Mar 4", price_cents: 18000 }, { label: "Mar 5", price_cents: 19000 }] });
    expect(h).toMatchObject({ verdict: "great", basis: "history", under_usual_pct: 20, history: { observations: 5, median_cents: 20000, lowest_seen: true }, nearby: { rank: 1, compared: 3 } });
    expect(h.summary).toBe("$160: lowest of 5 checks, 20% under its median of $200 over 4 days; cheapest of 3 nearby dates");

    // Too little history: nearby dates decide, and never say "great".
    const n = rateDeal({ ...base, price_cents: 10000, nearby: [{ label: "a", price_cents: 15000 }, { label: "b", price_cents: 16000 }] });
    expect(n).toMatchObject({ verdict: "good", basis: "nearby", under_usual_pct: null });
    expect(rateDeal({ ...base, price_cents: 1 }).verdict).toBe("unknown");
  });
});

describe("Google signals and deal alerts", () => {
  it("keeps Google's typical range and hotel deal badges, and rates them in trip_overview", async () => {
    const { deps, tool } = await setup({ insights: { "HMB-BCH-2030-03-02": { low: 550, high: 900, usual: 700 } }, deals: { "Nice Resort": 20 }, withTaxes: { "Nice Resort": 180 } });
    await saveTrip(deps.db, { name: "Test trip", spec: { ...spec, alerts: { deal_pct: null } } }, deps.now());
    await checkAndNotify(deps);
    const o = (await tool("trip_overview", { trip: "test-trip" })) as {
      fares: { by_day: { route: string; date: string; deal: { verdict: string; summary: string } | null }[] }[];
      stays: { shortlisted: { name: string; links: Record<string, string>; prices: Record<string, { nightly_with_taxes_cents: number; deal: { verdict: string; under_usual_pct: number } }> }[] }[];
      cheapest: { stays: { taxes_source: string; taxes_cents: number; nights: number }[] }[];
    };
    const fare = o.fares[0]!.by_day.find((f) => f.route === "HMB→BCH" && f.date === "2030-03-02")!;
    expect(fare.deal).toMatchObject({ verdict: "great" });
    expect(fare.deal!.summary).toMatch(/under Google's typical \$550–\$900/);
    const nice = o.stays[0]!.shortlisted[0]!;
    expect(nice.name).toBe("Nice Resort");
    expect(Object.values(nice.prices)[0]).toMatchObject({ nightly_with_taxes_cents: 18000, deal: { verdict: "good", under_usual_pct: 20 } });
    expect(nice.links.google_photos).toBe("https://www.google.com/travel/hotels/entity/key-Nice%20Resort/photos");
    expect(nice.links.google_maps).toMatch(/^https:\/\/maps\.google\.com\/\?cid=\d+$/);
    // Taxes come from Google's price with taxes ($30/night) where it gave one.
    const st = o.cheapest[0]!.stays[0]!;
    expect(st).toMatchObject({ taxes_source: "google", taxes_cents: st.nights * 3000 });
  });

  it("alerts on any hotel far under its usual price, once, and only if it meets the stay's filters", async () => {
    const { deps, advance, pushes } = await setup({ deals: { "Fancy Resort": 40, "Cheap Inn": 60 } });
    await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    let run = await checkAndNotify(deps);
    // Fancy Resort isn't shortlisted but meets min_rating 4; Cheap Inn (3.2) doesn't.
    expect(run.deal_alerts.map((a) => a.title)).toEqual([expect.stringMatching(/^Deal: Fancy Resort, /)]);
    expect(run.deal_alerts[0]!.message).toMatch(/Google says 40% less than usual .*\(off the shortlist\)/);
    expect(pushes.at(-1)!.title).toMatch(/^Deal: Fancy Resort/);
    advance(13);
    run = await checkAndNotify(deps);
    expect(run.deal_alerts).toHaveLength(0); // same price: no repeat within a week
  });

  it("keeps new lows and deals off the phone when the trip pushes only important alerts", async () => {
    const { deps, pushes } = await setup({ deals: { "Fancy Resort": 40 } });
    await saveTrip(deps.db, { name: "Test trip", spec: { ...spec, alerts: { push: "important" } } }, deps.now());
    const run = await checkAndNotify(deps);
    expect(run.deal_alerts).toHaveLength(1);
    expect(pushes).toHaveLength(0);
    expect((await listAlerts(deps.db)).find((a) => a.kind === "deal")?.push_skipped).toMatch(/only targets/);
    expect(() => validateSpec({ ...spec, alerts: { push: "loud" } })).toThrow(/alerts.push/);
  });

  it("fires a per-series tripwire set through set_target, even on a hotel off the shortlist", async () => {
    const { deps, state, advance, tool } = await setup();
    const { watches } = await saveTrip(deps.db, { name: "Test trip", spec: { ...spec, alerts: { deal_pct: null } } }, deps.now());
    await checkAndNotify(deps);
    const stayWatch = watches.find((w) => w.kind === "stay")!;
    const set = await tool("set_target", { watch_id: stayWatch.id, series: "key-Fancy Resort|*", target_cents: 200000, note: "pool view" });
    expect(set.series_targets).toEqual([{ series: "key-Fancy Resort|*", target_cents: 200000, note: "pool view" }]);
    // It says how many prices the target covers, and warns when that's none.
    expect(set.matches).toBeGreaterThan(0);
    expect(set.warning).toBeUndefined();
    const flights = watches.find((w) => w.kind === "flight")!;
    expect(await tool("set_target", { watch_id: flights.id, series: "HMA-BCH-*", target_cents: 100 })).toMatchObject({ matches: 2 });
    const typo = await tool("set_target", { watch_id: flights.id, series: "hma-bch-2030-03-02", target_cents: 65000 });
    expect(typo).toMatchObject({ matches: 0, warning: expect.stringContaining("HMA-BCH-2030-03-02") });
    expect((await tool("set_target", { watch_id: flights.id, series: "hma-bch-2030-03-02", target_cents: null })).warning).toBeUndefined();
    expect(await tool("set_target", { watch_id: flights.id, target_cents: 100 })).toMatchObject({ matches: 4 });
    advance(13);
    state.nightly["Fancy Resort"] = 200; // 7 nights × $200 = $1,400
    const run = await checkAndNotify(deps);
    const hits = run.alerts.filter((a) => a.kind === "below_target");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((a) => a.series!.startsWith("key-Fancy Resort|"))).toBe(true);
    expect(hits[0]!.message).toMatch(/: pool view\)/);
  });
});

describe("changes since", () => {
  it("lists moves, new lows and new hotels across every hotel and fare", async () => {
    const { deps, state, advance, tool } = await setup();
    await saveTrip(deps.db, { name: "Test trip", spec: { ...spec, alerts: { deal_pct: null } } }, deps.now());
    for (let k = 0; k < 3; k++) {
      await checkAndNotify(deps);
      advance(13);
    }
    const since = deps.now().toISOString();
    advance(1);
    state.fares["HMB-BCH-2030-03-02"] = 400;
    state.nightly["Fancy Resort"] = 330;
    state.nightly["New Place"] = 120;
    await checkAndNotify(deps);
    const out = await changesSince(deps.db, { since }, deps.now());
    const c = out.trips[0]!;
    expect(c.checks).toBeGreaterThan(0);
    expect(c.new_lows.map((i) => i.series)).toContain("HMB-BCH-2030-03-02");
    const fare = c.moves.find((i) => i.series === "HMB-BCH-2030-03-02")!;
    expect(fare).toMatchObject({ before_cents: 50000, price_cents: 40000, change_cents: -10000, change_pct: -20 });
    expect(fare.flight).toMatchObject({ route: "HMB→BCH", stops: 1, layover_minutes: [] });
    const fancy = c.moves.find((i) => i.hotel?.name === "Fancy Resort")!;
    expect(fancy).toMatchObject({ change_pct: 10, hotel: { shortlisted: false } });
    expect(c.hotels[fancy.hotel!.key]).toMatchObject({ meets_filters: true, rating: 4.5 });
    expect(c.hotels[fancy.hotel!.key]!.links.tripadvisor).toBe("https://www.tripadvisor.com/Search?q=Fancy%20Resort%20Beach%20Town");
    expect(c.new.map((i) => i.hotel?.name)).toContain("New Place");
    // The MCP tool takes a date too, and can narrow to the shortlist.
    const viaTool = (await tool("changes_since", { since: since.slice(0, 10), hotels: "shortlist" })) as { trips: { moves: { hotel?: { shortlisted: boolean } }[] }[] };
    expect(viaTool.trips[0]!.moves.every((i) => !i.hotel || i.hotel.shortlisted)).toBe(true);
  });
});

describe("hotel research", () => {
  it("keeps a profile per hotel and trip costs per stay, and ranks with them", async () => {
    const { deps, tool } = await setup();
    await saveTrip(deps.db, { name: "Test trip", spec: { ...spec, stays: [{ ...spec.stays[0], shortlist: [], food_note: "two meals out a day" }] } }, deps.now());
    await checkAndNotify(deps);
    const r = await tool("set_hotel_info", { key: "key-Nice Resort", pros: ["quiet"], offerings: ["adults pool", "hot tub"], bed: "King on request", links: { site: "https://nice.example" } });
    expect(r.profile).toMatchObject({ pros: ["quiet"], bed: "King on request", links: { site: "https://nice.example" } });
    await tool("set_hotel_info", { key: "key-Nice Resort", add_pros: ["near the dive shop"], add_cons: ["small beach"] });
    // Far from everything: its own transfer cost and a daily taxi.
    await tool("set_hotel_info", { key: "key-Nice Resort", trip: "test-trip", stay: "beach", ground: { BCH: 9000 }, daily_local_cents: 2000, daily_local_note: "taxi to the dive shop" });
    await expect(tool("set_hotel_info", { key: "key-Nice Resort", meals: "none" })).rejects.toThrow(/pass trip and stay/);

    const o = (await tool("trip_overview", { trip: "test-trip", hotel: "key-Nice Resort", sort: "total" })) as {
      trip: { spec: { stays: { food_note?: string }[] } };
      cheapest: { stays: { transfers: { way: string; cents: number; note?: string }[]; ground_cents: number; nights: number; profile: { pros: string[]; cons: string[]; offerings: string[] } }[] }[];
    };
    expect(o.trip.spec.stays[0]!.food_note).toBe("two meals out a day");
    const s = o.cheapest[0]!.stays[0]!;
    expect(s.profile).toMatchObject({ pros: ["quiet", "near the dive shop"], cons: ["small beach"], offerings: ["adults pool", "hot tub"] });
    expect(s.transfers).toContainEqual({ way: "daily", airport: "", cents: 2000 * s.nights, note: "taxi to the dive shop" });
    expect(s.transfers.find((x) => x.way === "in")!.cents).toBe(9000);
    expect(s.ground_cents).toBe(s.transfers.reduce((sum, x) => sum + x.cents, 0));
  });

  it("picks the cheaper hotel once its own transfers count", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec: { ...spec, shortlist: undefined, stays: [{ ...spec.stays[0], shortlist: [] }] } }, deps.now());
    await checkAndNotify(deps);
    const inputs = await loadRankInputs(deps.db, trip);
    expect(rankTrip(trip.spec, inputs, { sort: "total" }).options[0]!.stays[0]!.hotel.name).toBe("Nice Resort");
    // Nice Resort's transfers cost $1,200 each way: Fancy Resort ($150/night more) wins over 7 nights.
    const far = validateSpec({ ...trip.spec, stays: [{ ...trip.spec.stays[0]!, hotels: { "key-Nice Resort": { ground: { BCH: 120000 } } } }] });
    expect(rankTrip(far, inputs, { sort: "total" }).options[0]!.stays[0]!.hotel.name).toBe("Fancy Resort");
  });

  it("builds photo and map links", () => {
    expect(hotelLinks({ key: "K", name: "Casa Azul", fid: "0x8f4e:0xdb8c38baa356c7d0", query: "Cozumel" })).toEqual({
      google_photos: "https://www.google.com/travel/hotels/entity/K/photos",
      google_hotels: "https://www.google.com/travel/hotels/entity/K",
      google_maps: "https://maps.google.com/?cid=15820081965301155792",
      tripadvisor: "https://www.tripadvisor.com/Search?q=Casa%20Azul%20Cozumel",
    });
  });
});

describe("agent pushes", () => {
  it("sends one push through the hub's notifier and records it", async () => {
    const { deps, pushes, tool } = await setup();
    const r = await tool("send_push", { title: "Book the Mar 3 fare", message: "PDX→CUN $410 for 2, under Google's typical range.", click: "https://example.test/book" });
    expect(r.sent).toBe(true);
    expect(pushes).toEqual([{ title: "Book the Mar 3 fare", message: "PDX→CUN $410 for 2, under Google's typical range.", click: "https://example.test/book", priority: 4, tags: ["mag"] }]);
    expect((await listAlerts(deps.db))[0]).toMatchObject({ kind: "agent_push", push_skipped: null });
    await expect(tool("send_push", { title: "x", message: "y", click: "javascript:alert(1)" })).rejects.toThrow(/click/);
    await expect(sendAgentPush({ ...deps, notifier: null }, { title: "x", message: "y" })).rejects.toThrow(/notify setup/);
  });

  it("refuses a loop of pushes", async () => {
    const { tool } = await setup();
    for (let i = 0; i < 12; i++) await tool("send_push", { title: `t${i}`, message: "m" });
    await expect(tool("send_push", { title: "one more", message: "m" })).rejects.toThrow(/loop/);
  });
});
