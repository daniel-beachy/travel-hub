import { describe, expect, it } from "vitest";
import {
  agencyContext, agencyDesk, airportPlace, answerReadiness, type BookingInput, checkAndNotify, clockChanges, countryName, ENTRY_RULES, isFresh, listFindings, loadReadiness, type McpContext, type Readiness, saveBooking, saveEntryRule, saveTrip,
  setPassportCountry, setPeople, settleFinding, TOOLS, type Trip, tripWork, updateFinding, utcOffset,
} from "../src/index.ts";
import { setup } from "./fixtures.ts";

// Made-up trips between real airports: the list needs their countries and time zones.
const leg = (id: string, from: string[], to: string[], a: string, b = a) => ({ id, label: id === "out" ? "Out" : "Home", from, to, dates: { from: a, to: b } });
const stay = { id: "town", label: "Town", query: "Town", after_leg: "out", before_leg: "home", ground: {}, ground_notes: { FCO: "train, 30 minutes" } };
const roundTrip = (from: string, to: string, out: string, home: string) => ({ travelers: 2, legs: [leg("out", [from], [to], out), leg("home", [to], [from], home)], stays: [stay] });
const rome = roundTrip("BOS", "FCO", "2027-04-10", "2027-04-20");

/** A hub whose clock starts on a day soon after the shipped rules were read, with two people. */
async function hub(day = "2027-01-04", spec: unknown = rome) {
  const s = await setup();
  const move = (d: string) => s.advance((Date.parse(`${d}T12:00:00Z`) - s.deps.now().getTime()) / 3600_000);
  move(day);
  await setPeople(s.deps.db, ["Ana", "Bo"]);
  const { trip } = await saveTrip(s.deps.db, { name: "Test trip", spec }, s.deps.now());
  const ctx: McpContext = { deps: s.deps };
  const tool = (name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.run(ctx, args) as Promise<Record<string, unknown>>;
  const ready = () => loadReadiness(s.deps, trip);
  const book = (b: BookingInput) => saveBooking(s.deps.db, trip, b, s.deps.now(), "UTC");
  const answer = (item: string, input: Record<string, unknown> = {}) => answerReadiness(s.deps, trip, item, { status: "ok", ...input });
  return { ...s, move, trip, tool, ready, book, answer };
}
const get = (r: Readiness, key: string) => {
  const i = r.items.find((x) => x.key === key);
  if (!i) throw new Error(`no ${key} in ${r.items.map((x) => x.key).join(", ")}`);
  return i;
};
const respec = (h: { deps: Awaited<ReturnType<typeof setup>>["deps"]; trip: Trip }, spec: unknown) => saveTrip(h.deps.db, { id_or_slug: h.trip.id, spec }, h.deps.now()).then((r) => loadReadiness(h.deps, r.trip));

describe("places", () => {
  it("knows countries, zones and clock changes", () => {
    expect(airportPlace("FCO")).toEqual({ country: "IT", zone: "Europe/Rome" });
    expect(airportPlace("SJU")!.country).toBe("US"); // no border to cross
    expect(airportPlace("LYR")!.country).toBe("SJ"); // Svalbard isn't in the Schengen area
    expect(airportPlace("QQQ")).toBeNull();
    expect([countryName("GR"), countryName("NL"), countryName("GB")]).toEqual(["Greece", "the Netherlands", "the UK"]);
    expect([utcOffset("Asia/Kathmandu", "2030-01-01"), utcOffset("America/New_York", "2030-07-01")]).toEqual([345, -240]);
    expect(clockChanges("Europe/Rome", "2027-03-20", "2027-03-31")).toEqual([{ date: "2027-03-28", minutes: 60 }]);
    expect(clockChanges("Europe/Rome", "2027-03-28", "2027-03-31")).toEqual([]);
    expect(clockChanges("Pacific/Auckland", "2027-04-01", "2027-04-10")).toEqual([{ date: "2027-04-04", minutes: -60 }]); // the first Sunday in April
  });
});

describe("a domestic trip", () => {
  it("needs no passport and no entry rule, and every flight can be booked", async () => {
    const h = await hub("2027-01-04", roundTrip("BOS", "SAN", "2027-05-01", "2027-05-08"));
    const r = await h.ready();
    expect(get(r, "passport")).toMatchObject({ status: "not_needed", title: "No passport needed" });
    expect(r.items.some((i) => i.kind === "entry")).toBe(false);
    expect(r.flights.map((f) => f.ready_to_book)).toEqual([true, true]);
    expect(get(r, "clock")).toMatchObject({ status: "ok" });
    expect(get(r, "clock").detail).toContain("Town is 3 hours behind home.");
    await h.book({ kind: "flight", title: "XA 1", leg_id: "out", from: "BOS", to: "SAN", airline: "XA", starts: "2027-05-01T08:00", ends: "2027-05-01T11:00" });
    expect(get(await h.ready(), "name").title).toBe("Does the name on each ticket match the ID?");
  });
});

describe("an international trip", () => {
  it("asks each traveler about the date the country's rule sets", async () => {
    const r = await (await hub()).ready();
    const ana = get(r, "passport:Ana");
    // Three months after leaving on April 20.
    expect(ana).toMatchObject({ title: "Is Ana's passport valid past Jul 20, 2027?", who: "Ana", status: "open", check: null, due_on: "2027-01-30", days_left: 26 });
    expect(ana.sources[0]!.url).toContain("europa.eu");
    expect(get(r, "passport:Bo").who).toBe("Bo");
    expect(get(r, "entry:SCHENGEN")).toMatchObject({ status: "not_needed", title: "No visa or form for Italy" });
  });

  it("holds flights abroad back until every passport is confirmed", async () => {
    const h = await hub();
    expect((await h.ready()).flights).toEqual([
      { leg_id: "out", label: "Out", ready_to_book: false, why: "Ana's and Bo's passports aren't confirmed yet" },
      { leg_id: "home", label: "Home", ready_to_book: false, why: "Ana's and Bo's passports aren't confirmed yet" },
    ]);
    expect((await h.answer("passport:Ana", { by: "Ana" })).flights[0]!.why).toBe("Bo's passport isn't confirmed yet");
    expect((await agencyContext(h.deps, h.trip)).readiness!.not_ready_to_book).toEqual(["Out: Bo's passport isn't confirmed yet", "Home: Bo's passport isn't confirmed yet"]);
    const r = await h.answer("passport:Bo");
    expect(r.flights.every((f) => f.ready_to_book)).toBe(true);
    expect(get(r, "passport:Ana")).toMatchObject({ status: "ok", title: "Ana's passport is valid past Jul 20, 2027", answer: { by: "Ana" } });
    // Opened again, it holds them back again.
    expect((await h.answer("passport:Bo", { status: "open" })).flights[0]!.ready_to_book).toBe(false);
  });

  it("asks again when the trip gets longer, not when it gets shorter", async () => {
    const h = await hub();
    await h.answer("passport:Ana");
    expect(get(await respec(h, roundTrip("BOS", "FCO", "2027-04-10", "2027-04-18")), "passport:Ana").status).toBe("ok");
    const longer = get(await respec(h, roundTrip("BOS", "FCO", "2027-04-10", "2027-04-25")), "passport:Ana");
    expect(longer).toMatchObject({ status: "open", title: "Is Ana's passport valid past Jul 25, 2027?" });
  });

  it("never keeps a passport number", async () => {
    const h = await hub();
    for (const note of ["No. 512345678", "C01234567", "c1234567 is mine"]) await expect(h.answer("passport:Ana", { note })).rejects.toThrow("never keeps");
    await h.answer("passport:Ana", { note: "Renewed in 2026, she says" });
    const rows = await h.deps.db.all<{ answer: string }>("SELECT answer FROM readiness_answers");
    expect(Object.keys(JSON.parse(rows[0]!.answer)).sort()).toEqual(["at", "basis", "by", "note", "rule_checked_on", "status", "valid_past"]);
    await expect(h.answer("passport:Bo", { status: "not_needed" })).rejects.toThrow("A passport is needed");
  });

  it("asks for the group when the names don't match how many travel", async () => {
    const h = await hub("2027-01-04", { ...rome, travelers: 3 });
    expect((await h.ready()).items.filter((i) => i.kind === "passport").map((i) => [i.key, i.who, i.title])).toEqual([["passport:all", "Everyone", "Are all 3 passports valid past Jul 20, 2027?"]]);
  });

  it("wants the form the UK asks for, and a visa for a stay the rule doesn't cover", async () => {
    const uk = await hub("2027-01-04", roundTrip("BOS", "LHR", "2027-04-10", "2027-04-20"));
    const eta = get(await uk.ready(), "entry:GB");
    expect(eta).toMatchObject({ status: "open", title: "Get an ETA (electronic travel authorisation) for the UK", check: null, due_on: "2027-03-11" });
    expect(get(await uk.ready(), "passport:Ana").title).toContain("Apr 20, 2027"); // for the stay only
    expect(get(await uk.answer("entry:GB"), "entry:GB").title).toBe("ETA (electronic travel authorisation) for the UK");

    const days = (home: string) => hub("2027-01-04", roundTrip("BOS", "FCO", "2027-04-01", home)).then((h) => h.ready()).then((r) => get(r, "entry:SCHENGEN"));
    expect((await days("2027-06-29")).status).toBe("not_needed"); // 90 days, both ends counted
    expect(await days("2027-06-30")).toMatchObject({ status: "open", title: "A visa for Italy: you'd be there 91 days" });
  });

  it("counts from arrival when the rule does, and follows the passport's country", async () => {
    const h = await hub();
    await saveEntryRule(h.deps.db, { country: "IT", passport_months: 6, counted_from: "arrival", entry: "none", detail: "Made up.", sources: [{ label: "Test", url: "https://example.com/a" }] }, "2027-01-04", h.deps.now());
    // The flight could land the day after it leaves.
    expect(get(await h.ready(), "passport:Ana").title).toBe("Is Ana's passport valid past Oct 11, 2027?");
    await setPassportCountry(h.deps.db, "CA");
    expect(get(await h.ready(), "entry:SCHENGEN").check).toBe("The hub has no rule for Italy yet.");
  });
});

describe("a rule that's missing or old", () => {
  it("counts as fresh for six months to the day", () => {
    expect([isFresh("2026-12-28", "2027-06-28"), isFresh("2026-12-28", "2027-06-29"), isFresh("2026-08-31", "2027-02-28"), isFresh("2027-01-05", "2027-01-04"), isFresh(null, "2027-01-04")]).toEqual([true, false, true, false, false]);
  });

  it("says check this instead of ok, even for something answered before", async () => {
    const h = await hub("2027-01-04", roundTrip("BOS", "FCO", "2027-09-10", "2027-09-20"));
    await h.answer("passport:Ana");
    h.move("2027-06-28");
    expect(get(await h.ready(), "passport:Ana").status).toBe("ok");
    expect(get(await h.ready(), "entry:SCHENGEN").status).toBe("not_needed");
    h.move("2027-06-29");
    const r = await h.ready();
    for (const key of ["passport:Ana", "entry:SCHENGEN"]) expect(get(r, key)).toMatchObject({ status: "open", check: "The rule for Italy was last read on Dec 28, 2026, over six months ago." });
    expect(r.flights[0]!.ready_to_book).toBe(false);

    // A plain yes isn't enough: whoever answers has to have read the rule.
    await expect(h.answer("passport:Ana")).rejects.toThrow("rule_checked");
    expect(get(await h.answer("passport:Ana", { rule_checked: true }), "passport:Ana").status).toBe("ok");
    // The team reads it again, and only the question for Bo is left.
    await h.tool("save_entry_rule", { country: "SCHENGEN", passport_months: 3, entry: "none", detail: "Read again.", max_days: 90, sources: [{ label: "EU", url: "https://europa.eu/x" }] });
    const after = await h.ready();
    expect(get(after, "entry:SCHENGEN").status).toBe("not_needed");
    expect(get(after, "passport:Bo")).toMatchObject({ status: "open", check: null });
  });

  it("knows what it doesn't know: a country without a rule, an airport it can't place", async () => {
    const h = await hub("2027-01-04", roundTrip("BOS", "KEF", "2027-04-10", "2027-04-20"));
    expect(get(await h.ready(), "entry:SCHENGEN").title).toContain("Iceland");
    const peru = await respec(h, roundTrip("BOS", "LIM", "2027-04-10", "2027-04-20"));
    expect(get(peru, "entry:PE")).toMatchObject({ status: "open", title: "Does Peru want a visa or a form?", check: "The hub has no rule for Peru yet." });
    expect(get(peru, "passport:Ana").check).toBe("The hub has no rule for Peru yet.");
    const lost = await respec(h, roundTrip("BOS", "QQQ", "2027-04-10", "2027-04-20"));
    expect(get(lost, "entry:unknown").check).toBe("The hub doesn't know which country QQQ is in.");
    expect(lost.flights[0]!.ready_to_book).toBe(false);
  });

  it("only takes a rule with a source, and keeps the newest reading", async () => {
    const h = await hub();
    const rule = { country: "PE", passport_months: 6, entry: "none", detail: "Made up.", sources: [{ label: "Test", url: "https://example.com/pe" }] };
    const save = (x: Record<string, unknown>) => h.tool("save_entry_rule", { ...rule, ...x });
    await expect(save({ sources: [] })).rejects.toThrow("sources is required");
    await expect(save({ sources: [{ label: "x", url: "javascript:alert(1)" }] })).rejects.toThrow("sources is required");
    await expect(save({ checked_on: "2027-01-05" })).rejects.toThrow("not in the future");
    await expect(save({ entry: "visa" })).rejects.toThrow("entry_name");
    await expect(save({ passport_months: undefined })).rejects.toThrow("passport_months");
    await save({});
    await expect(save({ checked_on: "2027-01-01" })).rejects.toThrow("newer reading");
    // An older saved reading doesn't hide the newer one that came with the hub.
    await save({ country: "DE", checked_on: "2026-12-01", detail: "Older." });
    expect(get(await h.ready(), "entry:SCHENGEN").detail).not.toBe("Older.");
  });

  it("ships rules that name an official page and the day it was read", () => {
    for (const r of ENTRY_RULES) {
      expect(r.checked_on).toMatch(/^20\d\d-\d\d-\d\d$/);
      expect(r.sources.length).toBeGreaterThan(0);
      for (const s of r.sources) expect(new URL(s.url).hostname).toMatch(/(^|\.)(europa\.eu|gov\.uk|canada\.ca)$/);
    }
  });
});

describe("clock changes", () => {
  it("warns about one where you'll be, due the day before", async () => {
    const h = await hub("2027-01-04", roundTrip("BOS", "FCO", "2027-03-20", "2027-03-30"));
    const c = get(await h.ready(), "clock");
    expect(c).toMatchObject({ status: "open", title: "Clocks change on Sun Mar 28", due_on: "2027-03-27" });
    expect(c.detail).toBe("In Town, clocks go forward an hour on Sun Mar 28. Town is 5 hours ahead of home, and 6 hours ahead of home by Tue Mar 30.");
    expect(get(await h.answer("clock"), "clock").status).toBe("ok");
    // Other dates have another change, or none.
    expect(get(await respec(h, roundTrip("BOS", "FCO", "2027-03-28", "2027-04-02")), "clock").status).toBe("ok");
  });

  it("only mentions one at home while you're away, but warns when you fly out that morning", async () => {
    const away = get(await (await hub("2027-01-04", roundTrip("BOS", "FCO", "2027-03-10", "2027-03-20"))).ready(), "clock");
    expect(away.status).toBe("ok");
    expect(away.detail).toContain("Clocks at home go forward an hour on Sun Mar 14, while you're away.");
    const morning = get(await (await hub("2027-01-04", roundTrip("BOS", "FCO", "2027-03-14", "2027-03-20"))).ready(), "clock");
    expect(morning.title).toBe("Clocks change on Sun Mar 14");
  });

  it("isn't needed where the time is the same as at home", async () => {
    expect(get(await (await hub("2027-01-04", roundTrip("BOS", "MIA", "2027-05-01", "2027-05-08"))).ready(), "clock")).toMatchObject({ status: "not_needed", title: "Same time as home" });
  });
});

describe("what the bookings settle", () => {
  it("rides, bags, names and the insurance window", async () => {
    const h = await hub("2027-01-04", { ...rome, bag_fees: { XA: 3000 } });
    let r = await h.ready();
    expect(get(r, "name")).toMatchObject({ waits: true, action: null, due_on: null });
    expect(get(r, "bags").waits).toBe(true);
    await expect(h.answer("name")).rejects.toThrow("Nothing to answer yet");
    expect(get(r, "insurance").due_on).toBeNull();
    expect(get(r, "transfer:town")).toMatchObject({ status: "open", due_on: "2027-04-03", detail: "FCO: train, 30 minutes." });

    await h.book({ kind: "flight", title: "XA 1 and 3K 22", leg_id: "out", from: "BOS", to: "FCO", airline: "XA", flight_numbers: "XA 1, 3K 22", starts: "2027-04-10T18:00", ends: "2027-04-11T09:00", price_cents: 90000 });
    r = await h.ready();
    expect(get(r, "name")).toMatchObject({ waits: false, due_on: "2027-01-05" });
    expect(get(r, "insurance").due_on).toBe("2027-01-18");
    expect(get(r, "bags").detail).toBe("Nothing recorded for 3K, so the total assumes it includes bags. Counted, per person and flight: XA $30.");
    await h.answer("name");
    await h.answer("insurance", { status: "not_needed" });

    // A second ticket has names on it too.
    h.move("2027-01-10");
    await h.book({ kind: "flight", title: "XA 2", leg_id: "home", from: "FCO", to: "BOS", airline: "XA", starts: "2027-04-20T10:00", ends: "2027-04-20T14:00", price_cents: 80000 });
    r = await h.ready();
    expect(get(r, "name")).toMatchObject({ status: "open", due_on: "2027-01-11" });
    expect(get(r, "insurance").status).toBe("not_needed");
    expect(r.flights).toEqual([]);

    await h.book({ kind: "transfer", title: "Van in", starts: "2027-04-11T09:30" });
    expect(get(await h.ready(), "transfer:town").detail).toContain("The ride there is booked (Van in).");
    await h.book({ kind: "transfer", title: "Van back", starts: "2027-04-20T07:00" });
    expect(get(await h.ready(), "transfer:town")).toMatchObject({ status: "ok", detail: "Booked: Van in and Van back." });
    r = await respec(h, { ...rome, bag_fees: { XA: 3000, "3K": 0 } });
    expect(get(r, "bags")).toMatchObject({ status: "ok", title: "Checked bags are in the price" });
  });

  it("one rental car covers both ways", async () => {
    const h = await hub();
    await h.book({ kind: "flight", title: "XA 1", leg_id: "out", from: "BOS", to: "FCO", starts: "2027-04-10", ends: "2027-04-11" });
    await h.book({ kind: "flight", title: "XA 2", leg_id: "home", from: "FCO", to: "BOS", starts: "2027-04-20" });
    await h.book({ kind: "car", title: "Small car", starts: "2027-04-11", ends: "2027-04-20" });
    expect(get(await h.ready(), "transfer:town")).toMatchObject({ status: "ok", detail: "Booked: Small car." });
  });
});

describe("a trip saved at short notice", () => {
  it("is due on its first day, not weeks overdue", async () => {
    const h = await hub("2027-03-20");
    expect(get(await h.ready(), "passport:Ana")).toMatchObject({ due_on: "2027-03-20", days_left: 0 });
    h.move("2027-03-23");
    expect(get(await h.ready(), "passport:Ana").days_left).toBe(-3);
  });

  it("says in the finding what to read first when there's no rule", async () => {
    const h = await hub("2027-03-20", roundTrip("BOS", "LIM", "2027-04-10", "2027-04-20"));
    await checkAndNotify(h.deps);
    const f = (await listFindings(h.deps.db, h.deps.now())).find((x) => x.key.endsWith("entry:PE"))!;
    expect(f.action).toBe("The hub has no rule for Peru yet. Read the official page first");
  });
});

describe("an item due soon", () => {
  const open = async (h: Awaited<ReturnType<typeof hub>>) => (await listFindings(h.deps.db, h.deps.now(), { trip_id: h.trip.id })).filter((f) => f.key.startsWith("readiness:"));

  it("becomes a finding 14 days ahead, and closes when it's settled", async () => {
    const h = await hub("2027-01-15"); // passports are due January 30
    await checkAndNotify(h.deps);
    expect(await open(h)).toEqual([]);
    h.move("2027-01-16");
    await checkAndNotify(h.deps);
    const found = await open(h);
    expect(found.map((f) => [f.title, f.kind, f.priority, f.due_on])).toEqual([
      ["Is Ana's passport valid past Jul 20, 2027?", "deadline", "high", "2027-01-30"],
      ["Is Bo's passport valid past Jul 20, 2027?", "deadline", "high", "2027-01-30"],
    ]);
    expect((await agencyDesk(h.deps)).needs).toHaveLength(2);
    // It isn't touched again while nothing changes.
    h.advance(12);
    await checkAndNotify(h.deps);
    expect((await open(h)).map((f) => f.updated_at)).toEqual(found.map((f) => f.updated_at));
    await h.answer("passport:Ana");
    expect((await open(h)).map((f) => f.title)).toEqual(["Is Bo's passport valid past Jul 20, 2027?"]);
  });

  it("done on the finding settles the item; a later change opens both again", async () => {
    const h = await hub("2027-01-20");
    await checkAndNotify(h.deps);
    const ana = (await open(h)).find((f) => f.title.includes("Ana"))!;
    await settleFinding(h.deps, ana.id, { status: "done" });
    expect(get(await h.ready(), "passport:Ana").status).toBe("ok");
    await respec(h, roundTrip("BOS", "FCO", "2027-04-10", "2027-04-25"));
    await checkAndNotify(h.deps);
    expect((await open(h)).find((f) => f.id === ana.id)).toMatchObject({ status: "new", title: "Is Ana's passport valid past Jul 25, 2027?" });
  });

  it("stays away once dismissed, goes when the trip is over, and isn't work for a run", async () => {
    const h = await hub("2027-01-26");
    await checkAndNotify(h.deps);
    const [a, b] = await open(h);
    await updateFinding(h.deps.db, a!.id, { status: "dismissed" }, h.deps.now());
    await checkAndNotify(h.deps);
    expect((await open(h)).map((f) => f.id)).toEqual([b!.id]);
    expect((await tripWork(h.deps, h.trip)).reasons.filter((r) => r.startsWith("Deadline"))).toEqual([]);
    await saveTrip(h.deps.db, { id_or_slug: h.trip.id, status: "done" }, h.deps.now());
    await checkAndNotify(h.deps);
    expect(await open(h)).toEqual([]);
    expect(await loadReadiness(h.deps, { ...h.trip, status: "done" })).toEqual({ items: [], flights: [], open: 0 });
  });

  it("every open item can be settled by whoever answers it", async () => {
    const h = await hub("2027-01-20", roundTrip("BOS", "LIM", "2027-03-20", "2027-04-05"));
    await h.book({ kind: "flight", title: "XA 1", leg_id: "out", from: "BOS", to: "LIM", airline: "XA", starts: "2027-03-20T08:00", ends: "2027-03-20T17:00", price_cents: 50000 });
    for (const i of (await h.ready()).items.filter((x) => x.status === "open" && !x.waits)) expect(get(await h.answer(i.key, { rule_checked: true }), i.key).status).toBe("ok");
    expect((await h.ready()).open).toBe(0);
  });

  it("trip_plan and trip_readiness show the list", async () => {
    const h = await hub();
    expect(((await h.tool("trip_plan", { trip: h.trip.slug })).readiness as Readiness).items.length).toBeGreaterThan(5);
    expect((await h.tool("trip_readiness", { trip: h.trip.slug })).flights).toHaveLength(2);
    await h.tool("answer_readiness", { trip: h.trip.slug, item: "insurance", status: "ok", by: "Bo" });
    expect(get(await h.ready(), "insurance").answer).toMatchObject({ by: "Bo" });
    await expect(h.answer("nope")).rejects.toThrow("No readiness item");
  });
});
