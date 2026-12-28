import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_MIGRATIONS, agencyDesk, allPresentations, allWork, hubHealth, listFindings, listQuestions, listRuns, listTrips, loadPacking, runUsage, tripNotebook, tripOverview, usageSummary } from "@travel-hub/core";
import { listAlerts, migrate } from "@travel-hub/watch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memoryNotebook } from "../../web/src/demo/notebook.ts";
import { AS_OF, buildWorld, type DemoWorld, START } from "../demo/world.ts";
import { type NodeDatabase, openNodeDatabase } from "../src/nodeDriver.ts";

const make = async () => {
  const db = openNodeDatabase(":memory:");
  await migrate(db.driver, ALL_MIGRATIONS, () => new Date(START));
  return { db, world: await buildWorld(db.driver) };
};
const now = () => new Date(AS_OF);

describe("the demo's trips", () => {
  let db: NodeDatabase;
  let world: DemoWorld;
  beforeAll(async () => {
    ({ db, world } = await make());
  });
  afterAll(() => db.close());

  it("come out the same every time, and small", async () => {
    const again = await make();
    for (const table of ["trips", "observations", "series", "alerts", "bookings", "hotel_profiles", "hotel_picks", "checks", "agent_runs", "findings", "questions", "team_notes", "trip_weather", "packing_items", "packing_trips"]) {
      const rows = `SELECT * FROM ${table} ORDER BY rowid`;
      expect(await again.db.driver.all(rows), table).toEqual(await db.driver.all(rows));
    }
    expect(again.world.notebook).toEqual(world.notebook);
    again.db.close();
    const dir = mkdtempSync(join(tmpdir(), "th-demo-"));
    await db.driver.run("VACUUM INTO ?", [join(dir, "demo.sqlite")]);
    expect(statSync(join(dir, "demo.sqlite")).size).toBeLessThan(5_000_000);
    rmSync(dir, { recursive: true });
  });

  it("have one being planned, with eight weeks of prices, deals, tiers and verdicts", async () => {
    const o = await tripOverview({ db: db.driver, now, timeZone: "UTC" }, world.trips.crete.id);
    expect(o.trip.status).toBe("planning");
    expect(o.tiers.map((t) => [t.id, !!t.best])).toEqual([["pick", true], ["all_inclusive", true], ["breakfast", true], ["room_only", true]]);
    const [{ days }] = (await db.driver.all<{ days: number }>("SELECT julianday(max(observed_at)) - julianday(min(observed_at)) AS days FROM observations WHERE watch_id = ?", [o.legs[0]!.watch!.id])) as [{ days: number }];
    expect(days).toBe(56);
    const verdicts = new Set(o.legs.flatMap((l) => l.fares.map((f) => f.deal?.verdict)));
    expect(verdicts).toContain("great");
    expect(verdicts).toContain("typical");
    expect(o.stays[0]!.hotels.some((h) => h.ruled_out)).toBe(true);
    expect(o.stays[0]!.hotels.some((h) => h.loved)).toBe(true);
    // Every price the page shows is from the last check, 40 minutes before the demo's clock starts.
    expect(now().getTime() - Date.parse(o.legs[0]!.watch!.last_checked_at!)).toBe(40 * 60_000);
    const kinds = new Set((await listAlerts(db.driver, { includeDismissed: true, limit: 500 })).map((a) => a.kind));
    for (const k of ["below_target", "trip_best", "deal", "new_low"]) expect(kinds).toContain(k);
  });

  it("have one booked, that fits together, with a guide", async () => {
    const o = await tripOverview({ db: db.driver, now, timeZone: "UTC" }, world.trips.north.id);
    expect(o.trip.status).toBe("booked");
    expect(o.plan.checks.map((c) => c.text)).toEqual(["Free cancellation on Hotel Polar Teacup ends Sat Feb 22 (in 10 days)."]);
    expect(o.plan.uncounted).toBe(0);
    expect(world.notebook[o.trip.slug]!["guide.md"]!.text).toContain("## 2031-03-10");
  });

  it("have one finished, with nothing left to do", async () => {
    const o = await tripOverview({ db: db.driver, now, timeZone: "UTC" }, world.trips.breton.id);
    expect(o.trip.status).toBe("done");
    expect(o.plan.checks).toEqual([]);
    expect(o.ranking.options[0]!.total_cents).toBeGreaterThan(0);
  });

  // ---- the agency's office ----

  /** The dollar amounts in a text. */
  const amounts = (text: string) => [...text.matchAll(/\$([\d,]+)/g)].map((m) => Number(m[1]!.replaceAll(",", "")) * 100);
  const office = () => ({ db: db.driver, now, timeZone: "UTC", notebook: memoryNotebook(world.notebook) });

  it("have a team that has been at work, with things for the owners to decide", async () => {
    const desk = await agencyDesk(office());
    expect(desk.needs.map((n) => (n.type === "finding" ? n.finding.kind : "question")).sort()).toEqual(["deal", "logistics", "question", "question"]);
    expect(desk.needs[0]!.type).toBe("finding");
    expect(desk.trips.map((t) => [t.slug, t.has_brief, !!t.last_lead_run?.summary])).toEqual([["northern-lights", true, true], ["athens-and-crete", true, true]]);
    expect(desk.deadlines.map((d) => d.date)).toEqual(["2031-02-16", "2031-02-22", "2031-03-07"]);
    // One note is still waiting; the other this week has its reply.
    expect(desk.notes.map((n) => !!n.reply)).toEqual([false, true]);
    expect(desk.usage.pct).toBeGreaterThan(3);
    expect(desk.usage.pct).toBeLessThan(20);
    // The readiness list raises its own; every other finding came from a run.
    for (const f of (await listFindings(db.driver, now(), { all: true, limit: 500 })).filter((x) => !x.key.startsWith("readiness:"))) expect(f.run_id, f.key).not.toBeNull();
  });

  it("have a readiness list each: one flight waits for a passport, the booked trip has only small things left", async () => {
    const list = async (id: number) => (await tripOverview(office(), id)).readiness;
    const crete = await list(world.trips.crete.id);
    expect(crete.flights.map((f) => [f.leg_id, f.ready_to_book])).toEqual([["out", false], ["island", false], ["home", false]]);
    expect(crete.items.filter((i) => i.kind === "passport").map((i) => [i.title, i.status])).toEqual([["Is Theo's passport valid past Aug 24, 2031?", "open"], ["Maya's passport is valid past Aug 24, 2031", "ok"]]);
    const north = await list(world.trips.north.id);
    expect(north.items.map((i) => [i.key, i.status])).toEqual([["bags", "open"], ["transfer:north", "open"], ["passport:Maya", "ok"], ["passport:Theo", "ok"], ["name", "ok"], ["insurance", "ok"], ["clock", "ok"], ["entry:SCHENGEN", "not_needed"]]);
    expect(north.items.find((i) => i.key === "clock")!.detail).toBe("Tromsø is 7 hours ahead of home, and 6 hours ahead of home by Sat Mar 15. Clocks at home go forward an hour on Sun Mar 9, while you're away.");
    expect((await list(world.trips.breton.id)).items).toEqual([]);
    expect([...crete.items, ...north.items].some((i) => i.soon || i.check)).toBe(false);
  });

  it("have a packing list each, and the finished one's debrief shows on the next cold trip", async () => {
    const list = (trip: DemoWorld["trips"]["crete"]) => loadPacking(office(), trip);
    const [crete, north, breton] = [await list(world.trips.crete), await list(world.trips.north), await list(world.trips.breton)];
    const names = (p: typeof crete) => p.sections.flatMap((s) => s.items.map((i) => i.name));
    expect([crete.files.list.found, crete.files.gear.found]).toEqual([true, true]);
    expect(names(crete)).toEqual(expect.arrayContaining(["Swimsuit", "Sunscreen", "Passport"]));
    expect(crete.left_out.map((i) => i.name)).toEqual(expect.arrayContaining(["Gloves", "Smart shoes"]));
    expect(names(north)).toEqual(expect.arrayContaining(["Gloves", "Camera", "Camera charger", "Spare camera battery", "Thermos"]));
    expect(north.left_out.map((i) => i.name)).toContain("Swimsuit");
    // The same things are offered on both, whatever the trip.
    expect(crete.optional.map((o) => o.key).sort()).toEqual(north.optional.map((o) => o.key).sort());
    expect(crete.optional.length).toBeGreaterThan(8);
    expect(crete.to_decide).toBe(crete.optional.length);
    expect(breton).toMatchObject({ phase: "after", debrief: { unused: ["folding-stool"], missed: ["Thermos"], by: "Maya" } });
    for (const p of [crete, north]) expect(p.weather.map((w) => [w.basis, w.source?.label])).toEqual(p.weather.map(() => ["Usual weather for these dates", "Made-up weather for this demo"]));
  });

  it("have runs that were each finished, on time, and measured", async () => {
    const runs = await listRuns(db.driver, { limit: 1000 });
    expect(runs.length).toBeGreaterThan(80);
    for (const r of runs) {
      expect(r.finished_at! > r.started_at && r.finished_at! < AS_OF, `${r.role} ${r.started_at}`).toBe(true);
      expect(runUsage(r), `${r.role} ${r.started_at}`).not.toBeNull();
      expect(r.usage_end_pct).toBeLessThan(100);
      expect(r.summary).toBeTruthy();
    }
    expect(new Set(runs.map((r) => r.role)).size).toBeGreaterThanOrEqual(7);
    expect((await usageSummary(db.driver, now())).runs).toBeGreaterThan(5);
  });

  it("have exactly one health warning: a flight search that stopped answering", async () => {
    const health = await hubHealth(office());
    expect([health.summary.warn, health.summary.bad]).toEqual([1, 0]);
    expect(health.watches.filter((w) => w.level === "warn").map((w) => w.reasons)).toEqual([["1 search failed in the last check, and some have in each of the last 3"]]);
    const home = (await tripOverview(office(), world.trips.crete.id)).legs[2]!;
    expect(home.fares.filter((f) => f.older_seen_at).map((f) => f.series)).toEqual(["HER-MKE-2031-05-24"]);
    expect((await allWork(office())).map((w) => [w.trip.slug, w.work])).toEqual(expect.arrayContaining([["athens-and-crete", "full"], ["northern-lights", "none"], ["cape-breton-in-the-fall", "none"]]));
  });

  it("have findings, notes and a brief that say what the prices and bookings say", async () => {
    const o = await tripOverview(office(), world.trips.crete.id);
    const open = await listFindings(db.driver, now(), { trip_id: o.trip.id });
    const get = (key: string) => open.find((f) => f.key === key)!;

    // The hotel on sale is the team's pick, and the finding quotes today's best trips with it.
    const olive = get("deal:crete:olive-comet");
    const pick = o.tiers.find((t) => t.id === "pick")!.best!;
    expect(pick.stays[0]!.hotel.name).toBe("Olive Comet Resort");
    expect(olive.title).toContain(`${pick.stays[0]!.hotel.deal_pct}%`);
    expect(amounts(olive.detail!)).toEqual(expect.arrayContaining([pick.total_cents, pick.stays[0]!.hotel.nightly_cents, o.trip.best_total_cents]));
    // Two people looking at a budget of $6,000.
    expect(world.notebook[o.trip.slug]!["brief.md"]!.text).toContain("$6,000");
    expect(pick.total_cents).toBeLessThan(600_000);

    // The cheap flight from Heraklion is today's fare, and really does save nothing.
    const flight = get("deal:crete:heraklion-home");
    expect(amounts(flight.title)).toEqual([o.legs[2]!.fares.find((f) => f.series === "HER-ORD-2031-05-22")!.price_cents]);
    const totals = [...flight.detail!.matchAll(/\*\*\$([\d,]+)\*\*/g)].map((m) => Number(m[1]!.replace(",", "")));
    expect(totals).toHaveLength(2);
    expect(totals[0]! - totals[1]!).toBeGreaterThanOrEqual(0);

    // The outings the team found are booked at the prices it gave, and the hotel's last free day is the booking's.
    const north = await tripOverview(office(), world.trips.north.id);
    const found = await listFindings(db.driver, now(), { trip_id: north.trip.id, all: true });
    for (const [key, title] of [["activity:north:lights", "Northern lights by minibus"], ["activity:north:dogs", "Dog sledding"]] as const) {
      const b = north.plan.bookings.find((x) => x.title === title)!;
      const f = found.find((x) => x.key === key)!;
      expect(f.status).toBe("done");
      expect(amounts(f.detail!)).toEqual([b.price_cents]);
    }
    const cancel = found.find((f) => f.key === "deadline:north:hotel-cancel")!;
    const hotel = north.plan.bookings.find((x) => x.kind === "stay")!;
    expect(cancel.due_on).toBe(hotel.refundable_until);
    expect(amounts(cancel.detail!)).toEqual([hotel.trip_price_cents]);

    // Every answer was used, and what's still open is about a day nobody has settled.
    expect(await listQuestions(db.driver, { status: "unused" })).toEqual([]);
    expect((await listQuestions(db.driver)).map((q) => q.trip_id).sort()).toEqual([o.trip.id, north.trip.id].sort());
  });

  it("have a notebook for every trip, never written after the demo's day", async () => {
    for (const trip of Object.values(world.trips)) {
      const nb = await tripNotebook(memoryNotebook(world.notebook), trip);
      expect(nb.brief, trip.slug).toMatch(/^# /);
      expect(nb.journal, trip.slug).toMatch(/## 20\d\d-\d\d-\d\d/);
      for (const f of Object.values(world.notebook[trip.slug]!)) expect(f.modified < AS_OF).toBe(true);
    }
    expect((await tripNotebook(memoryNotebook(world.notebook), world.trips.crete)).research.map((r) => r.title)).toEqual(["Days on Crete", "Hotels in and around Chania"]);
  });

  it("have two presentations, with nothing to load and the hub's own prices", async () => {
    const at = { db: db.driver, now, timeZone: "UTC", notebook: memoryNotebook(world.notebook) };
    const listed = await allPresentations(at.notebook, await listTrips(db.driver, { includeArchived: true }));
    expect(listed.map((t) => [t.trip.slug, t.presentations.map((p) => p.title)])).toEqual([
      [world.trips.crete.slug, ["Four places to sleep in Chania"]],
      [world.trips.north.slug, ["Three ways to see the northern lights"]],
    ]);
    const html = (trip: "crete" | "north", dir: string) => world.notebook[world.trips[trip].slug]![`${dir}/index.html`]!.text;
    for (const text of [html("crete", "hotels"), html("north", "lights")]) {
      expect(text).toMatch(/made-up trip/i);
      // Opened from memory in the demo: no address of any kind, inside or outside.
      expect(text).not.toMatch(/https?:|url\((?!#)|@import|<(img|link|iframe)(?! rel="icon" href="data:,")|<script src/);
      expect(text).not.toMatch(/undefined|NaN|\[object/);
      const ids = [...text.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
      expect(new Set(ids).size).toBe(ids.length);
      for (const [, id] of text.matchAll(/(?:url\(|href=")#([\w-]+)/g)) expect(ids).toContain(id);
    }
    // The whole trips on the page are the ones in the research note written with it, and each bar adds up to its total.
    const note = world.notebook[world.trips.crete.slug]!["research/hotels.md"]!.text;
    const rows = [...html("crete", "hotels").matchAll(/<tr><th scope="row">([^<]+)<\/th>(.*?)<\/tr>/g)];
    expect(rows).toHaveLength(4);
    for (const [, name, cells] of rows) {
      const cents = amounts(cells!.replace(/ title="[^"]*"/g, ""));
      expect(cents.slice(0, 3).reduce((a, b) => a + b, 0), name).toBe(cents[3]);
      expect(amounts(note.split("\n").find((l) => l.includes(name!))!)[1], name).toBe(cents[3]);
    }
    // The outing that was booked is the one the other page recommends, at its price.
    const lights = (await tripOverview(at, world.trips.north.id)).plan.bookings.find((b) => b.title === "Northern lights by minibus")!;
    expect(amounts(html("north", "lights"))[0]).toBe(lights.price_cents);
  });
});
