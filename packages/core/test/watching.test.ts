import { listAlerts, listWatches, migrate } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { ALL_MIGRATIONS, checkAndNotify, type McpContext, planWakes, saveBooking, saveTrip, setWake, TOOLS } from "../src/index.ts";
import { memDb } from "../../watch/test/memdb.ts";
import { setup, spec } from "./fixtures.ts";

/** A trip checked four times, past the baseline, so a real drop alerts. */
async function ready() {
  const s = await setup();
  s.deps.fetchPage = async () => "<html><body><p>Open Water $495</p></body></html>";
  const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec: { ...spec, stays: [{ ...spec.stays[0]!, shortlist: ["key-Nice Resort"] }] } }, s.deps.now());
  const ctx: McpContext = { deps: s.deps };
  const tool = (name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.run(ctx, args) as Promise<Record<string, unknown>>;
  const check = async () => {
    s.advance(13);
    return checkAndNotify(s.deps);
  };
  for (let k = 0; k < 4; k++) await check();
  s.pushes.length = 0;
  const watch = async (part: string) => (await listWatches(s.deps.db)).find((w) => w.owner_ref === `trip:${trip.id}/${part}`)!;
  const save = (patch: object) => saveTrip(s.deps.db, { id_or_slug: trip.id, ...patch }, s.deps.now());
  return { ...s, trip, tool, check, watch, save };
}

const flight = { kind: "flight", title: "XA 9", leg_id: "out", from: "HMA", to: "BCH", airline: "XA", flight_numbers: "XA 9", starts: "2030-03-02T09:00", ends: "2030-03-02T14:00", price_cents: 60000 } as const;
const stay = { kind: "stay", title: "Nice Resort", stay_id: "beach", hotel_key: "key-Nice Resort", starts: "2030-03-03", ends: "2030-03-10", price_cents: 120000, refundable_until: "2030-01-20" } as const;

describe("what's booked", () => {
  it("keeps a booked flight's own drops off the phone, and lets the team sleep", async () => {
    const { deps, state, pushes, trip, tool, check, watch } = await ready();
    await saveBooking(deps.db, trip, flight, deps.now());
    const out = await watch("leg:out");
    await tool("set_target", { watch_id: out.id, series: "HMB-BCH-*", target_cents: 40000 });
    state.fares["HMB-BCH-2030-03-02"] = 300; // from $500
    const run = await check();
    const own = (await listAlerts(deps.db)).filter((a) => a.watch_id === out.id && a.push_skipped);
    expect(own.map((a) => a.kind)).toEqual(expect.arrayContaining(["new_low", "below_target"]));
    expect(pushes).toEqual([]);
    await setWake(deps.db, { enabled: true });
    expect(await planWakes(deps.db, [...run.alerts, ...run.deal_alerts], deps.now())).toEqual([]);
    // A leg that isn't booked still pushes.
    state.fares["WED-HMA-2030-03-13"] = 200;
    await check();
    expect(pushes).toHaveLength(1);
  });

  it("keeps a booked trip's stay watched while it can be cancelled for free, then stops", async () => {
    const { deps, state, trip, check, watch, save, advance } = await ready();
    await saveBooking(deps.db, trip, stay, deps.now());
    await save({ status: "booked" });
    expect((await watch("stay:beach")).active).toBe(true);
    expect((await watch("leg:out")).active).toBe(false);
    state.nightly["Nice Resort"] = 100;
    expect((await check()).booking_alerts.map((a) => a.kind)).toEqual(["beats_booking"]);
    advance(Math.round((Date.parse("2030-01-20T10:00:00Z") - deps.now().getTime()) / 3600_000) - 13);
    await check(); // the last day
    expect((await watch("stay:beach")).active).toBe(true);
    advance(24 - 13);
    const after = await check();
    expect(after.outcomes).toHaveLength(0);
    expect((await watch("stay:beach")).active).toBe(false);
  });

  it("follows a booking that's added, changed or cancelled on a booked trip", async () => {
    const { deps, trip, watch, save } = await ready();
    const { trip: booked } = await save({ status: "booked" });
    expect((await watch("stay:beach")).active).toBe(false);
    const b = await saveBooking(deps.db, booked, stay, deps.now());
    expect((await watch("stay:beach")).active).toBe(true);
    await saveBooking(deps.db, booked, { ...stay, id: b.id, status: "cancelled" }, deps.now());
    expect((await watch("stay:beach")).active).toBe(false);
    expect(trip.status).toBe("planning");
  });
});

describe("pausing a watch", () => {
  it("lasts until the owner resumes it, whatever happens to the trip", async () => {
    const { tool, trip, watch, save } = await ready();
    const id = (await watch("leg:out")).id;
    expect(await tool("pause_watch", { watch_id: id, paused: true })).toMatchObject({ active: false, paused: true });
    await save({ notes: "Ask about bikes" });
    await tool("set_hotel_info", { trip: trip.slug, stay: "beach", key: "key-Nice Resort", meals: "all_inclusive" });
    expect((await watch("leg:out")).active).toBe(false);
    await save({ status: "done" });
    // Resuming can't switch on what the trip doesn't want; the pause is gone all the same.
    const resumed = await tool("pause_watch", { watch_id: id, paused: false });
    expect(resumed).toMatchObject({ active: false, paused: false });
    expect(resumed.note).toMatch(/done/);
    await save({ status: "planning" });
    expect((await watch("leg:out")).active).toBe(true);
  });

  it("brings a page watch back with its trip, unless it was paused", async () => {
    const { tool, trip, watch, save } = await ready();
    for (const name of ["Course", "Boat"]) await tool("watch_page", { trip: trip.slug, name, url: "https://example.com/x" });
    await tool("pause_watch", { watch_id: (await watch("page:boat")).id, paused: true });
    await save({ status: "done" });
    expect((await watch("page:course")).active).toBe(false);
    await save({ status: "planning" });
    expect((await watch("page:course")).active).toBe(true);
    expect((await watch("page:boat")).active).toBe(false);
  });

  it("keeps, after the update, what the owner had paused", async () => {
    const db = memDb();
    await migrate(db, ALL_MIGRATIONS.filter((m) => m.id !== "watch:0007_paused" && m.id !== "travel:0006_paused_watches"));
    const trip = (id: number, status: string) => db.run("INSERT INTO trips (id, slug, name, status, spec, created_at, updated_at) VALUES (?, ?, 'T', ?, ?, 'x', 'x')", [id, `t${id}`, status, JSON.stringify(spec)]);
    await trip(1, "planning");
    await trip(2, "booked");
    await trip(12, "done");
    const off = ["trip:1/leg:out", "trip:1/leg:dropped", "trip:1/stay:beach", "trip:1/page:shop", "trip:2/leg:out", "trip:2/page:shop", "trip:12/leg:out", "trip:12/page:shop"];
    for (const ref of [...off, "trip:1/leg:home"])
      await db.run("INSERT INTO watches (namespace, kind, label, params, owner_ref, interval_minutes, active, created_at, updated_at) VALUES ('travel', ?, 'W', '{}', ?, 60, ?, 'x', 'x')", [ref.includes("page") ? "page" : "flight", ref, ref === "trip:1/leg:home" ? 1 : 0]);
    await migrate(db, ALL_MIGRATIONS);
    const now = await listWatches(db);
    expect(now.filter((w) => w.paused).map((w) => w.owner_ref)).toEqual(["trip:1/leg:out", "trip:1/stay:beach", "trip:1/page:shop", "trip:2/page:shop"]);
    expect(now.filter((w) => w.active).map((w) => w.owner_ref)).toEqual(["trip:1/leg:home"]);
  });
});
