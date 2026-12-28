import { describe, expect, it } from "vitest";
import { addNote, agencyContext, answerQuestion, askQuestion, finishRun, handleNote, type Role, saveFinding, saveTrip, startRun } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

async function office() {
  const s = await setup();
  const { db } = s.deps;
  const now = () => s.deps.now();
  const { trip } = await saveTrip(db, { name: "Test trip", spec }, now());
  const { trip: other } = await saveTrip(db, { name: "Other trip", spec }, now());
  const run = async (role: Role, on: number | undefined, status: "ok" | "failed" = "ok") => {
    s.advance(1);
    const r = await startRun(db, { role, trip: on }, now());
    await finishRun(db, { run_id: r.id, status }, now());
    return r.started_at;
  };
  return { ...s, db, now, trip, other, run };
}

describe("what a trip's run is told", () => {
  it("includes what the owner said to the whole team, but not about other trips", async () => {
    const { deps, db, now, trip, other } = await office();
    const general = await addNote(db, { text: "Keep hotels under $200" }, now());
    await addNote(db, { trip: trip.id, text: "No early flights" }, now());
    await addNote(db, { trip: other.id, text: "Bring the kite" }, now());
    const asked = await askQuestion(db, { question: "Aisle or window?" }, now());
    await askQuestion(db, { trip: other.id, question: "Dogs allowed?" }, now());
    await saveFinding(db, { key: "passport", kind: "risk", title: "Check the passports" }, now());

    const ctx = await agencyContext(deps, trip);
    expect(ctx.notes_from_owner.map((n) => [n.text, n.general]).sort()).toEqual([["Keep hotels under $200", true], ["No early flights", undefined]]);
    expect(ctx.open_questions.map((q) => [q.question, q.general])).toEqual([["Aisle or window?", true]]);
    expect(ctx.open_findings.map((f) => [f.title, f.general])).toEqual([["Check the passports", true]]);

    await answerQuestion(db, asked.id, { answer: "Window" }, now());
    expect((await agencyContext(deps, trip)).answers_to_use.map((q) => [q.answer, q.general])).toEqual([["Window", true]]);
    await handleNote(db, general.id, { reply: "Noted" }, now());
    expect((await agencyContext(deps, trip)).notes_from_owner.map((n) => n.text)).toEqual(["No early flights"]);
    // The whole agency's run sees everything, with each item's trip on it.
    expect((await agencyContext(deps, null)).notes_from_owner.map((n) => [n.text, n.trip_id])).toEqual(expect.arrayContaining([["Bring the kite", other.id], ["No early flights", trip.id]]));
  });

  it("knows each role's last run however many others came since", async () => {
    const { deps, trip, other, run } = await office();
    const lodging = await run("lodging", trip.id);
    let lead = "";
    for (let k = 0; k < 12; k++) lead = await run("trip_lead", trip.id);
    await run("lodging", other.id);
    await startRun(deps.db, { role: "lodging", trip: trip.id }, deps.now()); // still going
    const ctx = await agencyContext(deps, trip);
    expect(ctx.last_run_by_role).toEqual({ lodging, trip_lead: lead });
    expect(ctx.recent_runs).toHaveLength(10);
  });
});
