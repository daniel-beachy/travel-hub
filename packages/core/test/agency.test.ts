import { checkHistory, judgeWatch, listWatches, resultDropAlerts } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import {
  agencyContext,
  agencyDesk,
  answerQuestion,
  askQuestion,
  checkAndNotify,
  createApp,
  finishRun,
  hubHealth,
  listFindings,
  loadRankInputs,
  type NotebookStore,
  rankTiers,
  runUsage,
  saveFinding,
  saveTrip,
  setPick,
  startRun,
  tripNotebook,
  tripPicks,
  updateFinding,
  validateSpec,
} from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

function memNotebook(files: Record<string, Record<string, string>>): NotebookStore {
  return {
    folders: async () => Object.keys(files),
    list: async (f) => Object.entries(files[f] ?? {}).map(([path, t]) => ({ path, size: t.length, modified: "2029-12-01T00:00:00Z" })),
    read: async (f, p) => files[f]?.[p] ?? null,
    where: (f) => `/trips/${f}`,
  };
}

describe("hotel tiers", () => {
  it("gives the best whole trip per meal plan and prices the agents' pick", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    await checkAndNotify(deps);
    const inputs = await loadRankInputs(deps.db, trip);
    const keyOf = (name: string) => [...inputs.stays.get("beach")!.values()].flat().find((h) => h.name === name)!.key;
    const s = validateSpec({
      ...spec,
      stays: [{ ...spec.stays[0], min_rating: undefined, food_per_day_cents: 10000, hotels: { [keyOf("Nice Resort")]: { meals: "breakfast" }, [keyOf("Fancy Resort")]: { meals: "all_inclusive" } } }],
    });
    const tiers = rankTiers(s, inputs, {});
    expect(tiers.map((t) => t.id)).toEqual(["all_inclusive", "breakfast", "room_only"]);
    expect(tiers[0]!.best!.stays[0]!.hotel.name).toBe("Fancy Resort");
    expect(tiers[1]!.best!.stays[0]!.hotel.name).toBe("Nice Resort");
    expect(tiers[2]!.best!.stays[0]!.hotel.name).toBe("Cheap Inn");

    const pick = await setPick(deps.db, trip, { stay_id: "beach", hotel_key: keyOf("Nice Resort"), headline: "Best reviews for the money", reasoning: "Quiet, on the beach.", score: 8.5 }, deps.now());
    expect(pick).toMatchObject({ stay_id: "beach", score: 8.5 });
    const withPick = rankTiers(s, inputs, {}, await tripPicks(deps.db, trip.id));
    expect(withPick[0]).toMatchObject({ id: "pick", label: "Best value" });
    expect(withPick[0]!.best!.stays[0]!.hotel.name).toBe("Nice Resort");
    await expect(setPick(deps.db, trip, { stay_id: "nope", hotel_key: "x", headline: "x", reasoning: "x" }, deps.now())).rejects.toThrow(/no stay/);
  });
});

describe("agency records", () => {
  it("records runs with usage, raises findings once, and keeps the owner's choices", async () => {
    const { deps, advance } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const run = await startRun(deps.db, { role: "trip_lead", trip: trip.slug, trigger: "schedule", usage_pct: 20 }, deps.now());
    advance(0.2);
    const done = await finishRun(deps.db, { run_id: run.id, status: "ok", summary: "Checked prices.", usage_pct: 21.5, counts: { findings: 1 } }, deps.now());
    expect(runUsage(done)).toBe(1.5);
    await expect(startRun(deps.db, { role: "pilot" }, deps.now())).rejects.toThrow(/role must be/);

    const a = await saveFinding(deps.db, { key: "deal:beach:x", trip: trip.id, kind: "deal", title: "Nice Resort 30% under usual", action: "Book by Friday", priority: "high", due_on: "2029-12-05", run_id: run.id }, deps.now());
    expect(a.created).toBe(true);
    const again = await saveFinding(deps.db, { key: "deal:beach:x", trip: trip.id, kind: "deal", title: "Nice Resort 35% under usual" }, deps.now());
    expect(again).toMatchObject({ created: false, finding: { id: a.finding.id, title: "Nice Resort 35% under usual", run_id: run.id } });
    await updateFinding(deps.db, a.finding.id, { status: "dismissed" }, deps.now());
    await saveFinding(deps.db, { key: "deal:beach:x", kind: "deal", title: "Still cheap" }, deps.now());
    expect(await listFindings(deps.db, deps.now())).toHaveLength(0);

    const f = await saveFinding(deps.db, { key: "idea:snorkel", trip: trip.id, kind: "activity", title: "Snorkel trip" }, deps.now());
    await updateFinding(deps.db, f.finding.id, { status: "snoozed", snoozed_until: "2029-12-03" }, deps.now());
    expect(await listFindings(deps.db, deps.now())).toHaveLength(0);
    advance(72);
    expect((await listFindings(deps.db, deps.now())).map((x) => x.key)).toEqual(["idea:snorkel"]);

    const q = await askQuestion(deps.db, { trip: trip.slug, question: "Pool or beach?", choices: ["Pool", "Beach"] }, deps.now());
    expect((await askQuestion(deps.db, { trip: trip.slug, question: "Pool or beach?" }, deps.now())).id).toBe(q.id);
    await answerQuestion(deps.db, q.id, { answer: "Beach", by: "Dan" }, deps.now());
    let ctx = await agencyContext(deps, trip);
    expect(ctx.answers_to_use.map((x) => x.answer)).toEqual(["Beach"]);
    expect(ctx.last_run_by_role.trip_lead).toBe(run.started_at);
    await answerQuestion(deps.db, q.id, { used: true }, deps.now());
    ctx = await agencyContext(deps, trip);
    expect(ctx.answers_to_use).toHaveLength(0);
  });

  it("stops asking about a trip that's over, until it's back in play", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    await saveFinding(deps.db, { key: "k1", trip: trip.id, kind: "deal", title: "Book by Friday", action: "Book", due_on: "2029-12-07" }, deps.now());
    await askQuestion(deps.db, { trip: trip.id, question: "Pool or beach?" }, deps.now());
    await saveFinding(deps.db, { key: "k2", kind: "idea", title: "Renew the travel card", action: "Renew", due_on: "2029-12-09" }, deps.now());
    await askQuestion(deps.db, { question: "Fly from the smaller airport?" }, deps.now());
    const shown = async () => {
      const desk = await agencyDesk(deps);
      return [...desk.needs.map((n) => (n.type === "finding" ? n.finding.title : n.question.question)).sort(), ...desk.deadlines.map((d) => d.text)];
    };
    const general = ["Fly from the smaller airport?", "Renew the travel card", "Renew the travel card"];
    const all = ["Book by Friday", "Fly from the smaller airport?", "Pool or beach?", "Renew the travel card", "Book by Friday", "Renew the travel card"];
    expect(await shown()).toEqual(all);
    for (const status of ["archived", "done"] as const) {
      await saveTrip(deps.db, { id_or_slug: trip.id, status }, deps.now());
      expect(await shown()).toEqual(general);
    }
    await saveTrip(deps.db, { id_or_slug: trip.id, status: "planning" }, deps.now());
    expect(await shown()).toEqual(all);
  });

  it("serves the desk, notes and questions over the API", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    deps.notebook = memNotebook({ [trip.slug]: { "brief.md": "# Brief\n\nBeach and diving." } });
    await saveFinding(deps.db, { key: "k1", trip: trip.id, kind: "lodging", title: "Book the resort", action: "Book" }, deps.now());
    await askQuestion(deps.db, { trip: trip.id, question: "Budget per night?" }, deps.now());
    const app = createApp(deps);
    const desk = (await (await app.request("/api/desk")).json()) as Awaited<ReturnType<typeof agencyDesk>>;
    expect(desk.needs.map((n) => n.type)).toEqual(["finding", "question"]);
    expect(desk.trips[0]).toMatchObject({ slug: trip.slug, has_brief: true, open_questions: 1 });

    const qid = desk.needs.find((n) => n.type === "question")!.type === "question" ? (desk.needs[1] as { question: { id: number } }).question.id : 0;
    const res = await app.request(`/api/questions/${qid}/answer`, { method: "POST", body: JSON.stringify({ answer: "$250", by: "Dan" }), headers: { "Content-Type": "application/json" } });
    expect(res.status).toBe(200);
    const note = await app.request("/api/notes", { method: "POST", body: JSON.stringify({ trip: trip.slug, text: "We want a hot tub" }), headers: { "Content-Type": "application/json" } });
    expect(note.status).toBe(200);
    const nb = (await (await app.request(`/api/trips/${trip.slug}/notebook`)).json()) as { notebook: { brief: string }; notes: unknown[]; questions: { status: string }[] };
    expect(nb.notebook.brief).toContain("Beach and diving");
    expect(nb.notes).toHaveLength(1);
    expect(nb.questions[0]!.status).toBe("answered");
    expect((await app.request(`/api/trips/${trip.slug}/file?path=../secret.md`)).status).toBe(400);
  });
});

describe("trip notebook", () => {
  it("finds the trip's folder and lists research and presentations", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const store = memNotebook({
      "2030-03-beach": {
        "travel-hub-trip.json": JSON.stringify({ name: "Test trip" }),
        "README.md": "# Beach trip",
        "journal.md": "# Journal",
        "research/README.md": "# Research\n\n2030-01-02 · The deep dive behind the presentation (`../presentation/`). Done following `../../lodging-deep-dive.md`.",
        "research/nice-resort.md": "# Nice Resort\n\n**Pick #1.** On the beach.",
        "presentation/index.html": "<html></html>",
        "presentation/README.md": "# Trip presentation\n\n- **Artifact:** https://claude.ai/artifact/AbC123",
      },
      other: {},
    });
    const nb = await tripNotebook(store, trip);
    expect(nb).toMatchObject({ folder: "2030-03-beach", path: "/trips/2030-03-beach", journal: "# Journal", brief: null });
    expect(nb.research.map((r) => r.path)).toEqual(["research/README.md", "research/nice-resort.md"]);
    expect(nb.research[1]).toMatchObject({ title: "Nice Resort", summary: "Pick #1. On the beach." });
    expect(nb.research[0]!.summary).toBe("The deep dive behind the presentation. Done following lodging deep dive.");
    expect(nb.presentations).toEqual([expect.objectContaining({ folder: "presentation", title: "Trip presentation", artifact_url: "https://claude.ai/artifact/AbC123" })]);
    expect(nb.other).toHaveLength(0);
  });
});

describe("health", () => {
  it("flags failures, late checks and result drops, and alerts on two low checks in a row", async () => {
    const { deps, state, advance } = await setup();
    await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    for (let i = 0; i < 4; i++) {
      if (i) advance(13);
      await checkAndNotify(deps);
    }
    let h = await hubHealth(deps);
    expect(h.watches.every((w) => w.level === "ok")).toBe(true);

    // The hotel source quietly returns one hotel instead of three.
    state.nightly = { "Cheap Inn": 50 };
    advance(13);
    await checkAndNotify(deps);
    const stay = (await listWatches(deps.db, { namespace: "travel" })).find((w) => w.kind === "stay")!;
    h = await hubHealth(deps);
    const sw = h.watches.find((w) => w.watch.id === stay.id)!;
    expect(sw.level).toBe("warn");
    expect(sw.reasons[0]).toMatch(/Fewer results than usual/);
    expect(await resultDropAlerts(deps.db, [stay], deps.now())).toHaveLength(0);
    advance(13);
    const run = await checkAndNotify(deps);
    expect(run.health_alerts.map((a) => a.kind)).toEqual(["results_drop"]);

    // Late: nothing checked for days.
    advance(24 * 5);
    const late = judgeWatch(stay, await checkHistory(deps.db, stay.id), deps.now());
    expect(late.level).toBe("bad");
    expect(late.reasons.join(" ")).toMatch(/No check for/);
  });
});

describe("presentation files", () => {
  it("serves the page at a trailing slash and the photos beside it, nothing else", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const files: Record<string, string> = { "presentation/index.html": '<img src="photos/a.jpg">', "presentation/photos/a.jpg": "JPEG", "presentation/notes.txt": "x" };
    const notebook: NotebookStore = {
      ...memNotebook({ [trip.slug]: files }),
      asset: async (_f, p) => (p in files ? new TextEncoder().encode(files[p]) : null),
    };
    const app = createApp({ ...deps, notebook });
    const base = `/api/trips/${trip.slug}/presentation/presentation`;
    const bare = await app.request(base);
    expect(bare.status).toBe(301);
    expect(bare.headers.get("location")).toBe(`${base}/`);
    const page = await app.request(`${base}/`);
    expect(await page.text()).toContain("photos/a.jpg");
    const photo = await app.request(`${base}/photos/a.jpg`);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(await photo.text()).toBe("JPEG");
    expect((await app.request(`${base}/notes.txt`)).status).toBe(404);
    expect((await app.request(`${base}/photos/missing.jpg`)).status).toBe(404);
    expect((await app.request(`${base}/photos/..%2F..%2Fx.jpg`)).status).toBe(400);
  });
});

describe("every trip's presentations", () => {
  type Listed = { trips: { trip: { slug: string; name: string; status: string }; presentations: { folder: string; title: string; modified: string }[] }[] };
  /** Like memNotebook, with a time per file. */
  const dated = (files: Record<string, Record<string, [text: string, modified: string]>>): NotebookStore => ({
    ...memNotebook(Object.fromEntries(Object.entries(files).map(([f, all]) => [f, Object.fromEntries(Object.entries(all).map(([p, [text]]) => [p, text]))]))),
    list: async (f) => Object.entries(files[f] ?? {}).map(([path, [text, modified]]) => ({ path, size: text.length, modified })),
  });
  const list = async (deps: Awaited<ReturnType<typeof setup>>["deps"], notebook?: NotebookStore) => {
    const res = await createApp({ ...deps, notebook }).request("/api/presentations");
    expect(res.status).toBe(200);
    return ((await res.json()) as Listed).trips;
  };

  it("is empty without a trips folder, without trips, and when no trip has one", async () => {
    const { deps } = await setup();
    expect(await list(deps)).toEqual([]);
    expect(await list(deps, memNotebook({}))).toEqual([]);
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    expect(await list(deps, memNotebook({ [trip.slug]: { "brief.md": "# Brief", "research/a.md": "# A" }, "no-such-trip": { "talk/index.html": "<html></html>" } }))).toEqual([]);
  });

  it("lists one as its trip does, and each opens", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const notebook = memNotebook({ [trip.slug]: { "talk/index.html": "<h1>Three hotels</h1>", "talk/README.md": "# Where to stay\n\nThree hotels side by side." } });
    const [only, ...rest] = await list(deps, notebook);
    expect(rest).toEqual([]);
    expect(only!.trip).toMatchObject({ slug: trip.slug, name: "Test trip", status: "planning" });
    expect(only!.presentations).toEqual((await tripNotebook(notebook, trip)).presentations);
    expect(only!.presentations).toEqual([expect.objectContaining({ folder: "talk", title: "Where to stay", summary: "Three hotels side by side." })]);
    const page = await createApp({ ...deps, notebook }).request(`/api/trips/${only!.trip.slug}/presentation/${only!.presentations[0]!.folder}/`);
    expect(await page.text()).toContain("Three hotels");
  });

  it("puts the trip with the newest one first, newest first within it, archived trips too", async () => {
    const { deps } = await setup();
    const { trip: a } = await saveTrip(deps.db, { name: "Trip A", spec }, deps.now());
    const { trip: b } = await saveTrip(deps.db, { name: "Trip B", spec }, deps.now());
    const { trip: c } = await saveTrip(deps.db, { name: "Trip C", spec }, deps.now());
    await saveTrip(deps.db, { id_or_slug: c.slug, status: "archived" }, deps.now());
    const notebook = dated({
      [a.slug]: { "first/index.html": ["x", "2029-10-01T00:00:00Z"], "third/index.html": ["x", "2029-12-01T00:00:00Z"], "second/index.html": ["x", "2029-11-01T00:00:00Z"] },
      // Newer notes beside an old page don't make the page newer.
      [b.slug]: { "talk/index.html": ["x", "2029-09-01T00:00:00Z"], "talk/README.md": ["# Talk", "2029-12-30T00:00:00Z"] },
      [c.slug]: { "talk/index.html": ["x", "2029-12-15T00:00:00Z"] },
    });
    const trips = await list(deps, notebook);
    expect(trips.map((t) => [t.trip.name, t.trip.status, t.presentations.map((p) => p.folder)])).toEqual([
      ["Trip C", "archived", ["talk"]],
      ["Trip A", "planning", ["third", "second", "first"]],
      ["Trip B", "planning", ["talk"]],
    ]);
  });
});
