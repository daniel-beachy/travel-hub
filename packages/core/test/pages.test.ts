import { checkHistory, judgeWatch, listAlerts, listWatches } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { checkAndNotify, type McpContext, pageText, saveTrip, searchesPerCheck, TOOLS, trackedLines } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

const page = (price: string, extra = "") => `<html><head><title>Reef Divers &amp; Co</title><style>.x{content:"$9"}</style></head><body>
<script>var price = "$1"</script><h1>Courses</h1><p>Visits today: ${extra.length}</p>
<table><tr><td>Open Water</td><td>${price}</td></tr></table><p>Closed Sundays</p>${extra}</body></html>`;

async function ready(first = page("$495")) {
  const s = await setup();
  const site = { html: first as string | Error };
  s.deps.fetchPage = async () => {
    if (site.html instanceof Error) throw site.html;
    return site.html;
  };
  const ctx: McpContext = { deps: s.deps };
  const tool = (name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.run(ctx, args) as Promise<Record<string, unknown>>;
  const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec }, s.deps.now());
  const changes = async () => (await listAlerts(s.deps.db)).filter((a) => a.kind === "page_change");
  return { ...s, site, tool, trip, changes };
}

describe("page watches", () => {
  it("reads visible text and keeps the lines with prices or the words asked for", () => {
    const { title, lines } = pageText(page("$495"));
    expect(title).toBe("Reef Divers & Co");
    expect(trackedLines(lines)).toEqual(["Open Water $495"]);
    expect(trackedLines(lines, ["closed"])).toEqual(["Open Water $495", "Closed Sundays"]);
    expect(trackedLines(["2,400 MXN each", "USD 50", "room 12", "€30", "€30"])).toEqual(["2,400 MXN each", "USD 50", "room 12 · €30"]);
    // Empty carts are skipped, a bare price keeps its label, and long lines end on a word.
    expect(trackedLines(["0 item(s) - $0.00", "$0.00", "SSI course", "$540 USD", "$630 USD", "$10 off"])).toEqual(["SSI course · $540 USD", "SSI course · $630 USD", "$10 off"]);
    expect(trackedLines([`$5 ${"word ".repeat(100)}`])[0]).toMatch(/ word…$/);
  });

  it("alerts once per change, on record but not pushed, and ignores the rest of the page", async () => {
    const t = await ready();
    const saved = await t.tool("watch_page", { trip: t.trip.slug, name: "Reef course", url: "https://example.com/course" });
    expect(saved.tracking).toEqual(["Open Water $495"]);
    const id = (saved.watch as { id: number }).id;
    const check = async (html: string) => {
      t.site.html = html;
      t.advance(24);
      return checkAndNotify(t.deps, { ids: [id] });
    };
    await check(page("$495"));
    await check(page("$495", "<p>hello</p>"));
    await check(page("$495"));
    await check(page("$495"));
    expect(await t.changes()).toHaveLength(0);
    // No prices in a page watch's checks is normal, not a broken source.
    const watch = (await listWatches(t.deps.db)).find((w) => w.id === id)!;
    expect(judgeWatch(watch, await checkHistory(t.deps.db, id), t.deps.now()).level).toBe("ok");
    expect((await listAlerts(t.deps.db)).filter((a) => a.kind === "results_drop")).toEqual([]);
    const run = await check(page("$545"));
    expect(run.page_alerts).toHaveLength(1);
    const [a] = await t.changes();
    expect(a!.message).toBe("Now: “Open Water $545”. Gone: “Open Water $495”.");
    expect(a!.notified_at).toBeNull();
    expect(a!.push_skipped).toMatch(/team to judge/);
    expect(t.pushes).toEqual([]);
    // Back to a version it has seen: not news.
    await check(page("$495"));
    expect(await t.changes()).toHaveLength(1);
  });

  it("treats a page with nothing to track as a failed check, not a change", async () => {
    const t = await ready();
    const { watch } = (await t.tool("watch_page", { trip: t.trip.slug, name: "Reef course", url: "https://example.com/course" })) as { watch: { id: number } };
    await checkAndNotify(t.deps, { ids: [watch.id] });
    t.site.html = "<p>Please turn on JavaScript</p>";
    const run = await checkAndNotify(t.deps, { ids: [watch.id] });
    expect(run.outcomes[0]!.status).toBe("error");
    expect(await t.changes()).toHaveLength(0);
    await expect(t.tool("watch_page", { trip: t.trip.slug, name: "Other", url: "https://example.com/x" })).rejects.toThrow(/Can't watch that page/);
    await expect(t.tool("watch_page", { trip: t.trip.slug, name: "Other", url: "file:///etc/passwd" })).rejects.toThrow(/http/);
  });

  it("survives a change to the trip, updates in place, and stops when the trip is done", async () => {
    const t = await ready();
    const add = () => t.tool("watch_page", { trip: t.trip.slug, name: "Reef course", url: "https://example.com/course", words: ["closed"] });
    await add();
    await add();
    const pages = async () => (await listWatches(t.deps.db)).filter((w) => w.kind === "page");
    await saveTrip(t.deps.db, { id_or_slug: t.trip.id, spec }, t.deps.now());
    expect((await pages()).map((w) => w.active)).toEqual([true]);
    await saveTrip(t.deps.db, { id_or_slug: t.trip.id, status: "booked" }, t.deps.now());
    expect((await pages())[0]!.active).toBe(true);
    await saveTrip(t.deps.db, { id_or_slug: t.trip.id, status: "done" }, t.deps.now());
    expect((await pages())[0]!.active).toBe(false);
    expect(searchesPerCheck("page", {})).toBe(1);
  });
});
