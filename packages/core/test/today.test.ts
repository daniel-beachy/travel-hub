import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agencyDesk, checkAndNotify, listFindings, type McpContext, saveBooking, saveFinding, saveTrip, today, tripOverview, tripWork, TOOLS, updateFinding } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

describe("today", () => {
  it("is the day where the owner is, not in UTC", () => {
    const now = () => new Date("2030-01-21T01:00:00Z");
    expect(today({ now, timeZone: "America/New_York" })).toBe("2030-01-20");
    expect(today({ now, timeZone: "UTC" })).toBe("2030-01-21");
    expect(today({ now, timeZone: "Asia/Tokyo" })).toBe("2030-01-21");
    expect(today({ now: () => new Date("2030-07-21T03:30:00Z"), timeZone: "America/New_York" })).toBe("2030-07-20"); // summer time
  });

  it("keeps a free-cancellation deadline open through the owner's evening", async () => {
    const s = await setup();
    const deps = { ...s.deps, timeZone: "America/New_York" };
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    await saveBooking(deps.db, trip, { kind: "stay", title: "Nice Resort", stay_id: "beach", hotel_key: "key-Nice Resort", starts: "2030-03-03", ends: "2030-03-10", price_cents: 120000, refundable_until: "2030-01-20" }, deps.now(), deps.timeZone);
    await saveFinding(deps.db, { trip: trip.id, key: "x", kind: "deadline", title: "Decide on the hotel", due_on: "2030-01-20", action: "Decide" }, deps.now());
    const later = await saveFinding(deps.db, { trip: trip.id, key: "y", kind: "deal", title: "Look again tomorrow" }, deps.now());
    await updateFinding(deps.db, later.finding.id, { status: "snoozed", snoozed_until: "2030-01-21" }, deps.now());
    s.advance((Date.parse("2030-01-21T01:00:00Z") - deps.now().getTime()) / 3600_000); // 8 pm on the 20th in New York
    await saveTrip(deps.db, { id_or_slug: trip.id, status: "booked" }, deps.now(), deps.timeZone);

    // A better price still alerts, and says it's the last day.
    const run = await checkAndNotify(deps);
    expect(run.booking_alerts.map((a) => a.kind)).toEqual(["beats_booking"]);
    expect(run.booking_alerts[0]!.message).toContain("(0 days left)");
    // Everywhere the deadline shows, it's today.
    const desk = await agencyDesk(deps);
    expect(desk.today).toBe("2030-01-20");
    expect((await tripOverview(deps, trip.id)).plan.checks.map((c) => c.text)).toContain("Free cancellation on Nice Resort ends Sun Jan 20 (today).");
    const ctx: McpContext = { deps };
    const plan = (await TOOLS.find((t) => t.name === "trip_plan")!.run(ctx, { trip: trip.slug })) as { deadlines: { days_left: number }[] };
    expect(plan.deadlines[0]!.days_left).toBe(0);
    expect((await tripWork(deps, trip)).reasons.filter((r) => r.startsWith("Deadline"))).toEqual(["Deadline today: free cancellation on Nice Resort ends", "Deadline today: Decide on the hotel"]);
    // What was snoozed until tomorrow waits for tomorrow.
    expect((await listFindings(deps.db, deps.now(), { time_zone: deps.timeZone })).filter((f) => !f.key.startsWith("readiness:")).map((f) => f.title)).toEqual(["Decide on the hotel"]);

    s.advance(24);
    expect((await checkAndNotify(deps)).booking_alerts).toEqual([]);
  });

  it("is worked out in one place", () => {
    const own = /(now\(?\)?|nowMs\(\)\)|\d+\))\.toISOString\(\)\.slice\(0, ?10\)/;
    for (const root of ["core", "web", "server", "watch"].map((p) => new URL(`../../${p}/src/`, import.meta.url)))
      for (const f of readdirSync(root, { recursive: true }) as string[]) if (/\.tsx?$/.test(f) && f !== "dates.ts") expect(own.exec(readFileSync(new URL(f, root), "utf8"))?.[0], f).toBeUndefined();
  });
});
