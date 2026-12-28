import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_MIGRATIONS, tripOverview } from "@travel-hub/core";
import { listAlerts, migrate } from "@travel-hub/watch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    for (const table of ["trips", "observations", "series", "alerts", "bookings", "hotel_profiles", "hotel_picks"]) {
      const rows = `SELECT * FROM ${table} ORDER BY rowid`;
      expect(await again.db.driver.all(rows), table).toEqual(await db.driver.all(rows));
    }
    again.db.close();
    const dir = mkdtempSync(join(tmpdir(), "th-demo-"));
    await db.driver.run("VACUUM INTO ?", [join(dir, "demo.sqlite")]);
    expect(statSync(join(dir, "demo.sqlite")).size).toBeLessThan(5_000_000);
    rmSync(dir, { recursive: true });
  });

  it("have one being planned, with eight weeks of prices, deals, tiers and verdicts", async () => {
    const o = await tripOverview({ db: db.driver, now }, world.trips.crete.id);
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
    const o = await tripOverview({ db: db.driver, now }, world.trips.north.id);
    expect(o.trip.status).toBe("booked");
    expect(o.plan.checks.map((c) => c.text)).toEqual(["Free cancellation on Hotel Polar Teacup ends Sat Feb 22 (in 10 days)."]);
    expect(o.plan.uncounted).toBe(0);
    expect(world.notebook[o.trip.slug]!["guide.md"]!.text).toContain("## 2031-03-10");
  });

  it("have one finished, with nothing left to do", async () => {
    const o = await tripOverview({ db: db.driver, now }, world.trips.breton.id);
    expect(o.trip.status).toBe("done");
    expect(o.plan.checks).toEqual([]);
    expect(o.ranking.options[0]!.total_cents).toBeGreaterThan(0);
  });
});
