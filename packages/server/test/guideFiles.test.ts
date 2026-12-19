import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_MIGRATIONS, saveBooking, saveTrip } from "@travel-hub/core";
import { migrate } from "@travel-hub/watch";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spec } from "../../core/test/fixtures.ts";
import { memDb } from "../../watch/test/memdb.ts";
import { guideSyncDir, setGuideSyncDir, syncGuides } from "../src/guideFiles.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "th-guides-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("synced guides", () => {
  it("writes nothing until turned on, then only what changed", async () => {
    const db = memDb();
    await migrate(db, ALL_MIGRATIONS);
    let t = new Date("2029-12-01T12:00:00Z");
    const deps = { db, now: () => t };
    const { trip } = await saveTrip(db, { name: "Test trip", spec }, t);
    await saveTrip(db, { name: "Nothing booked", spec }, t);
    await saveBooking(db, trip, { kind: "stay", stay_id: "beach", title: "Nice Resort", starts: "2030-03-03T15:00", ends: "2030-03-10T12:00", confirmation: "ZX-9" }, t);
    expect(await syncGuides(deps)).toEqual([]);

    const out = join(dir, "Guides");
    await setGuideSyncDir(db, out);
    expect(await syncGuides(deps)).toEqual([join(out, "test-trip.html")]);
    expect(readdirSync(out)).toEqual(["test-trip.html"]);
    expect(readFileSync(join(out, "test-trip.html"), "utf8")).toContain("ZX-9");

    t = new Date("2029-12-02T12:00:00Z");
    expect(await syncGuides(deps)).toEqual([]);
    await saveBooking(db, trip, { kind: "activity", title: "Dive course", starts: "2030-03-05T08:00" }, t);
    expect(await syncGuides(deps)).toHaveLength(1);

    // Over: left as it is.
    t = new Date("2030-04-01T12:00:00Z");
    await saveBooking(db, trip, { kind: "activity", title: "Late add", starts: "2030-03-06" }, t);
    expect(await syncGuides(deps)).toEqual([]);

    await setGuideSyncDir(db, null);
    expect(await guideSyncDir(db)).toBeNull();
    await expect(setGuideSyncDir(db, "relative/path")).rejects.toThrow(/full path/);
    await expect(setGuideSyncDir(db, join(dir, "missing", "deep"))).rejects.toThrow(/No folder/);
  });
});
