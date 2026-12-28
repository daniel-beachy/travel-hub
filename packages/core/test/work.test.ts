import { listWatches, setActive, setSeriesTarget } from "@travel-hub/watch";
import { beforeEach, describe, expect, it } from "vitest";
import { addNote, agencyContext, answerQuestion, askQuestion, checkAndNotify, createApp, finishRun, getTrip, type McpContext, recordWake, saveBooking, saveFinding, saveTrip, setWorkRules, startRun, TOOLS, type Trip, tripWork } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

type World = Awaited<ReturnType<typeof setup>>;
let s: World;
let trip: Trip;

const check = async (hours = 13) => {
  s.advance(hours);
  await checkAndNotify(s.deps);
};
const fullRun = async () => {
  const run = await startRun(s.deps.db, { role: "trip_lead", trip: trip.id, work: "full" }, s.deps.now());
  await finishRun(s.deps.db, { run_id: run.id, status: "ok" }, s.deps.now());
  s.advance(1);
};
const now = async () => tripWork(s.deps, await getTrip(s.deps.db, trip.id));
/** The one reason there should be. */
const why = async () => {
  const w = await now();
  expect(w.work).toBe("full");
  expect(w.reasons).toHaveLength(1);
  return w.reasons[0]!;
};
const watch = async (ref: string) => (await listWatches(s.deps.db)).find((w) => w.owner_ref === `trip:${trip.id}/${ref}`)!;

// A trip with four checks behind it and a full run just done: nothing to do but watch. Deal alerts off, so one thing at a time.
beforeEach(async () => {
  s = await setup();
  trip = (await saveTrip(s.deps.db, { name: "Test trip", spec: { ...spec, alerts: { deal_pct: null } } }, s.deps.now())).trip;
  await checkAndNotify(s.deps);
  for (let k = 0; k < 3; k++) await check();
  await fullRun();
});

describe("how much a scheduled run has to do", () => {
  it("is light while flights are watched and nothing happened, none once they're booked", async () => {
    expect(await now()).toMatchObject({ work: "light", reasons: ["Nothing new since the last full run; flights are still being watched"] });
    await check();
    expect((await now()).work).toBe("light");
    for (const w of await listWatches(s.deps.db)) if (w.kind === "flight") await setActive(s.deps.db, w.id, false, s.deps.now());
    expect((await now()).work).toBe("none");
  });

  it("is full until a full run is recorded, and a failed or light one doesn't count", async () => {
    const other = (await saveTrip(s.deps.db, { name: "Second trip", spec }, s.deps.now())).trip;
    await check();
    const again = async () => (await tripWork(s.deps, other)).reasons;
    expect(await again()).toEqual(["No full run recorded yet"]);
    for (const [work, status] of [["light", "ok"], ["full", "failed"], ["none", "quiet"], [undefined, "ok"]] as const) {
      const run = await startRun(s.deps.db, { role: "trip_lead", trip: other.id, work }, s.deps.now());
      expect(run.work).toBe(work ?? null);
      await finishRun(s.deps.db, { run_id: run.id, status }, s.deps.now());
    }
    // One still running doesn't either, until it finishes.
    const run = await startRun(s.deps.db, { role: "trip_lead", trip: other.id }, s.deps.now());
    expect(await again()).toEqual(["No full run recorded yet"]);
    await finishRun(s.deps.db, { run_id: run.id, status: "ok", work: "full" }, s.deps.now());
    expect((await tripWork(s.deps, other)).work).toBe("light");
  });

  it("counts a weekly review of the whole agency as a full run", async () => {
    const other = (await saveTrip(s.deps.db, { name: "Second trip", spec }, s.deps.now())).trip;
    await check();
    const run = await startRun(s.deps.db, { role: "weekly_review", work: "full" }, s.deps.now());
    await finishRun(s.deps.db, { run_id: run.id }, s.deps.now());
    expect((await tripWork(s.deps, other)).work).toBe("light");
  });

  it("is full again after a week", async () => {
    // An hour has passed since the run. Watches keep checking, so nothing else comes up.
    for (let k = 0; k < 13; k++) await check(12); // 157 hours
    s.advance(8.9); // 165.9: 2.1 hours short of a week
    expect((await now()).work).toBe("light");
    s.advance(0.2);
    expect(await why()).toBe("No full run for 7 days");
  });

  it("sees a fare on the best options' dates move past both limits, and only then", async () => {
    const FARE = "HMB-BCH-2030-03-02"; // $500 in the cheapest trip
    s.state.fares[FARE] = 549; // 9.8% and $49
    await check();
    expect((await now()).work).toBe("light");
    s.state.fares[FARE] = 550; // 10% and $50
    await check();
    expect(await why()).toBe("HMB → BCH, Sat Mar 2 rose 10%, $500 to $550");
    await setWorkRules(s.deps.db, { move_cents: 5100 });
    expect((await now()).work).toBe("light");
    await setWorkRules(s.deps.db, { move_cents: 5000, move_pct: 11 });
    expect((await now()).work).toBe("light");
    await expect(setWorkRules(s.deps.db, { move_pct: 0 })).rejects.toThrow(/move_pct must be 1 to 90/);
  });

  it("is light when a price moved and moved back", async () => {
    s.state.fares["HMB-BCH-2030-03-02"] = 900;
    s.state.nightly["Nice Resort"] = 60;
    await check();
    expect((await now()).work).toBe("full");
    s.state.fares["HMB-BCH-2030-03-02"] = 500;
    s.state.nightly["Nice Resort"] = 150;
    await check();
    expect((await now()).work).toBe("light");
  });

  it("sees a date that wasn't among the best become one, but not a move that changes nothing", async () => {
    s.state.fares["HMA-BCH-2030-03-02"] = 660; // dearer than the best and still is
    await check();
    expect((await now()).work).toBe("light");
    s.state.fares["HMA-BCH-2030-03-03"] = 200; // was $640 and not in the best trip
    await check();
    expect((await now()).reasons.join("\n")).toContain("HMA → BCH, Sun Mar 3 fell 69%, $640 to $200");
  });

  it("compares a hotel only with itself, and says when it's gone", async () => {
    // Fancy takes over as the cheapest only because Nice left: Fancy's own price didn't move.
    delete s.state.nightly["Nice Resort"];
    await check();
    expect(await why()).toMatch(/^No longer offered: Nice Resort, Sun Mar 3 \(7 nights\), was \$1,050$/);
  });

  it("doesn't compare prices from before the trip changed", async () => {
    await saveTrip(s.deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, travelers: 1 } }, s.deps.now());
    for (const k of Object.keys(s.state.fares)) s.state.fares[k]! /= 2;
    await check();
    const { reasons } = await now();
    expect(reasons.join("\n")).toMatch(/Priced since the last full run/);
    expect(reasons.join("\n")).not.toMatch(/fell|rose/);
  });

  it("sees a target hit while the price still stands", async () => {
    // On a fare outside the best options, so only the target can count.
    await setSeriesTarget(s.deps.db, (await watch("leg:out")).id, "HMB-BCH-2030-03-03", 69000, null, s.deps.now());
    await check();
    expect((await now()).work).toBe("light");
    s.state.fares["HMB-BCH-2030-03-03"] = 690;
    await check();
    expect(await why()).toBe("Target hit: HMB → BCH, Sun Mar 3");
    s.state.fares["HMB-BCH-2030-03-03"] = 691;
    await check();
    expect((await now()).work).toBe("light");
  });

  it("sees a deal while it still is one, and not one from before the last full run", async () => {
    await saveTrip(s.deps.db, { id_or_slug: trip.id, spec: { ...trip.spec, alerts: { deal_pct: 30 } } }, s.deps.now());
    Object.assign(s.state, { deals: { "Fancy Resort": 30 } }); // not the cheapest, so not among the best options
    await check();
    expect(await why()).toMatch(/^Deal: Fancy Resort/);
    Object.assign(s.state, { deals: { "Fancy Resort": 29 } });
    await check();
    expect((await now()).work).toBe("light");
    Object.assign(s.state, { deals: { "Fancy Resort": 30 } });
    await check();
    expect((await now()).work).toBe("full");
    await fullRun();
    expect((await now()).work).toBe("light");
  });

  it("sees a new or changed booking, and a price that beats one", async () => {
    const b = await saveBooking(s.deps.db, trip, { kind: "stay", title: "Nice Resort", stay_id: "beach", hotel_key: "key-Nice Resort", starts: "2030-03-03", ends: "2030-03-10", price_cents: 105000, refundable_until: "2030-02-20" }, s.deps.now());
    expect(await why()).toBe("A booking added or changed: Nice Resort");
    await fullRun();
    await check();
    expect((await now()).work).toBe("light");
    s.state.nightly["Nice Resort"] = 143; // $49 under what was paid
    await check();
    expect((await now()).work).toBe("light");
    s.state.nightly["Nice Resort"] = 142; // $56 under
    await check();
    expect(await why()).toMatch(/^Beats your booking: Nice Resort/);
    await fullRun();
    await saveBooking(s.deps.db, trip, { id: b.id, status: "cancelled" }, s.deps.now());
    expect((await now()).reasons).toContain("A booking added or changed: Nice Resort");
  });

  it("sees notes and answers until they're dealt with, but not a question still waiting", async () => {
    const q = await askQuestion(s.deps.db, { trip: trip.id, question: "Window or aisle?" }, s.deps.now());
    expect((await now()).work).toBe("light");
    await answerQuestion(s.deps.db, q.id, { answer: "Aisle" }, s.deps.now());
    expect(await why()).toBe("1 answer to use");
    await answerQuestion(s.deps.db, q.id, { used: true }, s.deps.now());
    expect((await now()).work).toBe("light");
    // A note to the whole team is for every open trip.
    await addNote(s.deps.db, { text: "Keep hotels under $200" }, s.deps.now());
    expect(await why()).toBe("1 note from the owner to deal with");
    const other = (await saveTrip(s.deps.db, { name: "Second trip", spec }, s.deps.now())).trip;
    await s.deps.db.run("UPDATE team_notes SET trip_id = ?", [other.id]);
    expect((await now()).work).toBe("light");
  });

  it("sees deadlines from 7 days out until they've passed", async () => {
    const in7 = new Date(s.deps.now().getTime() + 7 * 86400_000).toISOString().slice(0, 10);
    const on = (n: number) => new Date(Date.parse(in7) + n * 86400_000).toISOString().slice(0, 10);
    const { finding } = await saveFinding(s.deps.db, { key: "k", kind: "deadline", trip: trip.id, title: "Seat sale ends", due_on: on(1) }, s.deps.now());
    expect((await now()).work).toBe("light");
    await saveFinding(s.deps.db, { key: "k", kind: "deadline", trip: trip.id, title: "Seat sale ends", due_on: in7 }, s.deps.now());
    expect(await why()).toBe("Deadline in 7 days: Seat sale ends");
    await saveFinding(s.deps.db, { key: "k", kind: "deadline", trip: trip.id, title: "Seat sale ends", due_on: on(-7) }, s.deps.now());
    expect(await why()).toBe("Deadline today: Seat sale ends");
    await saveFinding(s.deps.db, { key: "k", kind: "deadline", trip: trip.id, title: "Seat sale ends", due_on: on(-8) }, s.deps.now());
    expect((await now()).work).toBe("light");
    await s.deps.db.run("UPDATE findings SET due_on = ?, status = 'dismissed' WHERE id = ?", [in7, finding.id]);
    expect((await now()).work).toBe("light");
  });

  it("sees free cancellation about to end", async () => {
    const at = (days: number) => new Date(s.deps.now().getTime() + days * 86400_000).toISOString().slice(0, 10);
    const b = await saveBooking(s.deps.db, trip, { kind: "car", title: "Small car", starts: "2030-03-03", refundable_until: at(8) }, s.deps.now());
    await fullRun();
    expect((await now()).work).toBe("light");
    await s.deps.db.run("UPDATE bookings SET data = json_set(data, '$.refundable_until', ?) WHERE id = ?", [at(7), b.id]);
    expect(await why()).toBe("Deadline in 7 days: free cancellation on Small car ends");
  });

  it("sees a watch that isn't healthy, but not a paused one", async () => {
    const w = await watch("leg:out");
    await s.deps.db.run("UPDATE watches SET consecutive_errors = 1, last_error = 'boom' WHERE id = ?", [w.id]);
    expect(await why()).toBe("Watch not healthy: Out. The last check failed: boom");
    await setActive(s.deps.db, w.id, false, s.deps.now());
    expect((await now()).work).toBe("light");
    s.advance(12); // the other flights are due every 6 hours; hotels every 12
    expect(await why()).toBe("2 watches not healthy: To the wedding, Home. Late: last checked 13 hours ago (due every 6)");
  });

  it("leaves finished and archived trips alone", async () => {
    await saveTrip(s.deps.db, { id_or_slug: trip.id, status: "done" }, s.deps.now());
    s.advance(24 * 30);
    expect(await now()).toMatchObject({ work: "none", reasons: ["The trip is done"] });
    await addNote(s.deps.db, { trip: trip.id, text: "The boat was great" }, s.deps.now());
    expect(await why()).toBe("1 note from the owner to deal with");
    await saveTrip(s.deps.db, { id_or_slug: trip.id, status: "archived" }, s.deps.now());
    expect((await now()).work).toBe("none");
  });
});

describe("where a run and the owner see it", () => {
  it("is in agency_context, agency_work and the Health page's data", async () => {
    const one = await agencyContext(s.deps, trip);
    expect(one.trip).toMatchObject({ slug: "test-trip", work: "light", work_reasons: [expect.stringContaining("Nothing new")] });
    expect((await agencyContext(s.deps, null)).trips).toMatchObject([{ slug: "test-trip", work: "light" }]);
    const ctx: McpContext = { deps: s.deps };
    const tool = TOOLS.find((t) => t.name === "agency_work")!;
    expect(tool.readOnly).toBe(true);
    expect(await tool.run(ctx, {})).toMatchObject({ trips: [{ slug: "test-trip", work: "light" }], rules: { move_pct: 10 } });
    const health = (await (await createApp(s.deps).request("/api/hub-health")).json()) as { work: { work: string }[]; agents: { runs: Record<string, unknown>[] } };
    expect(health.work).toMatchObject([{ work: "light" }]);
    expect(health.agents.runs[0]).toMatchObject({ work: "full" });
    expect(health.agents.runs[0]).not.toHaveProperty("preferred");
  });

  it("counts a run the hub woke itself as full", async () => {
    s.advance(24 * 8);
    const { run } = await recordWake(s.deps.db, { trip, reasons: ["Under target"] }, s.deps.now());
    expect(run.work).toBe("full");
  });
});
