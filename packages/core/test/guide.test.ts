import { migrate } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { memDb } from "../../watch/test/memdb.ts";
import { ALL_MIGRATIONS, buildGuide, listBookings, parseGuideNotes, sameGuide, saveBooking, saveTrip, tripPlan } from "../src/index.ts";
import { spec } from "./fixtures.ts";

const now = new Date("2029-12-01T12:00:00Z");
const notes = `# Beach trip

Passports in the blue bag.

## 2030-03-04 · Course day

- Meet at **8:00**
- [ ] Bring towels

## Emergency

Call 911. <script>alert(1)</script> [bad](javascript:alert(1)) [shop](https://example.com/a?b=1&c=2)

| Place | Fare |
|---|---|
| Town | 75 |
`;

async function guide(markdown: string | null = notes, made = now.toISOString()) {
  const db = memDb();
  await migrate(db, ALL_MIGRATIONS);
  const { trip } = await saveTrip(db, { name: "Beach <Trip>", spec: { ...spec, stays: [{ ...spec.stays[0], ground_notes: { BCH: "bus, 40 minutes", BCX: "taxi" } }] } }, now);
  await saveBooking(db, trip, { kind: "flight", leg_id: "out", from: "HMB", to: "BCH", title: "Air 12", starts: "2030-03-03T08:00", ends: "2030-03-03T13:05", confirmation: "ABC123" }, now);
  await saveBooking(db, trip, { kind: "stay", stay_id: "beach", title: "Nice Resort", starts: "2030-03-03T15:00", ends: "2030-03-10T12:00", contact: "+52 555 010 9600 · Beach Road 7", confirmation: "ZX-9" }, now);
  return buildGuide({ trip, plan: tripPlan(trip, await listBookings(db, trip.id), "2029-12-01"), markdown, made, timeZone: "UTC" });
}

describe("offline guide", () => {
  it("splits the notes into an intro, dated days and sections", () => {
    const n = parseGuideNotes(notes);
    expect(n.intro).toBe("Passports in the blue bag.");
    expect(n.days.get("2030-03-04")).toEqual({ title: "Course day", text: "- Meet at **8:00**\n- [ ] Bring towels" });
    expect(n.sections.map((s) => s.title)).toEqual(["Emergency"]);
    expect(parseGuideNotes("```\n## not a heading\n```\n## Real\nx").sections.map((s) => s.title)).toEqual(["Real"]);
    expect(parseGuideNotes(null).sections).toEqual([]);
  });

  it("carries bookings, days, transfers and notes, with call links", async () => {
    const html = await guide();
    expect(html).toContain("Beach &lt;Trip&gt;");
    for (const text of ["ABC123", "ZX-9", "1:05 PM", "Course day", "Sunday, March 3", "bus, 40 minutes", "☐ ", 'href="tel:+525550109600"', "Tonight: Nice Resort"]) expect(html).toContain(text);
    // The confirmation is on its card and on the day it's needed, not at check-out; what's left to book comes first.
    expect(html.match(/ZX-9/g)).toHaveLength(2);
    expect(html).toContain("<li>Book: Home flight");
    expect(html.indexOf('id="left"')).toBeLessThan(html.indexOf('id="days"'));
    // Only the booked flight's airport is explained.
    expect(html).not.toContain("BCX airport");
    // Links inside the page all land somewhere.
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
  });

  it("needs nothing else: no scripts, no outside files, no unsafe links", async () => {
    const html = await guide();
    expect(html).not.toMatch(/<script|<link|<img|<iframe|\ssrc=|@import|url\(/i);
    expect(html).not.toContain("javascript:");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain('href="https://example.com/a?b=1&amp;c=2"');
  });

  it("knows when only the time it was made differs", async () => {
    const a = await guide();
    expect(sameGuide(a, await guide(notes, "2029-12-05T12:00:00Z"))).toBe(true);
    expect(sameGuide(a, await guide("## Emergency\nCall 112."))).toBe(false);
    expect(await guide(null)).toContain("Nice Resort");
  });
});
