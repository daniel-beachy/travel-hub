import { listAlerts } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { checkAndNotify, createApp, getTrip, type McpContext, type PushMode, saveTrip, TOOLS, tripWork, URGENT_REASON } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

async function hub(push: PushMode) {
  const s = await setup();
  const { trip, watches } = await saveTrip(s.deps.db, { name: "Test trip", spec: { ...spec, alerts: { push } } }, s.deps.now());
  const ctx: McpContext = { deps: s.deps };
  const tool = (name: string, args: Record<string, unknown>) => TOOLS.find((t) => t.name === name)!.run(ctx, args) as Promise<Record<string, unknown>>;
  /** Three checks to settle the baseline, then a fall in every price, past a target. */
  const fall = async () => {
    for (let i = 0; i < 3; i++) {
      await checkAndNotify(s.deps);
      s.advance(13);
    }
    const out = watches.find((w) => w.kind === "flight")!;
    await tool("set_target", { watch_id: out.id, target_cents: 60000 });
    for (const k of Object.keys(s.state.fares)) s.state.fares[k]! *= 0.5;
    return checkAndNotify(s.deps);
  };
  const finding = (over: Record<string, unknown> = {}) => tool("save_finding", { key: "deal:x", trip: trip.slug, kind: "deal", title: "Two rooms left at this price", action: "Book today", priority: "urgent", ...over });
  const alerts = () => listAlerts(s.deps.db, { limit: 500 });
  return { ...s, trip, watches, tool, fall, finding, alerts };
}

describe("a trip that pushes only what's urgent", () => {
  it("keeps every price alert on record and off the phone, and still wakes the team's work", async () => {
    const h = await hub("urgent");
    await h.fall();
    const kinds = new Set((await h.alerts()).map((a) => a.kind));
    for (const k of ["new_low", "below_target", "trip_best"]) expect(kinds, k).toContain(k);
    for (const a of await h.alerts()) expect([a.kind, a.notified_at, a.push_skipped]).toEqual([a.kind, null, URGENT_REASON]);
    expect(h.pushes).toEqual([]);
    expect((await tripWork(h.deps, await getTrip(h.deps.db, h.trip.id))).work).toBe("full");
  });

  it.each(["all", "important"] as const)("leaves %s as it was", async (push) => {
    const h = await hub(push);
    await h.fall();
    expect(h.pushes).toHaveLength(1);
    const pushed = new Set((await h.alerts()).filter((a) => a.notified_at).map((a) => a.kind));
    expect([...pushed].sort()).toEqual(push === "all" ? ["below_target", "new_low", "trip_best"] : ["below_target", "trip_best"]);
    // An urgent finding is on the desk, as before: no push of its own.
    expect((await h.finding()).pushed).toBeUndefined();
    expect(h.pushes).toHaveLength(1);
  });

  it("lets an agent's own push and an urgent finding through, once", async () => {
    const h = await hub("urgent");
    await h.tool("send_push", { title: "Look at this", message: "Now" });
    expect((await h.finding({ priority: "high" })).pushed).toBeUndefined();
    expect((await h.finding()).pushed).toBe(true);
    // The same finding again, or another trip's business, says nothing new.
    expect((await h.finding({ detail: "Still there" })).pushed).toBeUndefined();
    expect((await h.finding({ key: "general", trip: undefined })).pushed).toBeUndefined();
    expect(h.pushes.map((p) => [p.title, p.message])).toEqual([["Look at this", "Now"], ["Two rooms left at this price", "Book today"]]);
    // One the owner dismissed stays quiet.
    const { finding } = (await h.finding({ key: "deal:y", priority: "normal" })) as { finding: { id: number } };
    await h.tool("update_finding", { id: finding.id, status: "dismissed" });
    expect((await h.finding({ key: "deal:y" })).pushed).toBeUndefined();
    expect(h.pushes).toHaveLength(2);
  });

  it("sends an urgent finding with the next check when the phone can't be reached, and stops a loop", async () => {
    const h = await hub("urgent");
    const { notifier } = h.deps;
    h.deps.notifier = { send: async () => { throw new Error("offline"); } };
    expect((await h.finding()).pushed).toBe(false);
    h.deps.notifier = notifier;
    await checkAndNotify(h.deps);
    expect(h.pushes.map((p) => p.title)).toEqual(["Two rooms left at this price"]);
    for (let i = 0; i < 15; i++) await h.finding({ key: `deal:${i}` });
    expect(h.pushes).toHaveLength(12);
  });

  it("speaks up about a failing check only after a full day, once", async () => {
    const h = await hub("urgent");
    const { tools } = h.deps;
    await checkAndNotify(h.deps);
    const broken = { ...tools, json: async () => { throw new Error("HTTP 500"); } };
    h.deps.tools = broken;
    h.advance(13);
    for (let hours = 0; hours < 23; hours++) {
      await checkAndNotify(h.deps);
      h.advance(1);
    }
    const errors = async () => (await h.alerts()).filter((a) => a.kind === "watch_error");
    expect((await errors()).length).toBeGreaterThan(0);
    expect(h.pushes).toEqual([]);
    for (let hours = 0; hours < 30; hours++) {
      h.advance(1);
      await checkAndNotify(h.deps);
    }
    const day = (await errors()).filter((a) => a.title.startsWith("Check failing for a day"));
    expect(day.map((a) => a.watch_id).sort()).toEqual(h.watches.map((w) => w.id).sort());
    expect(day.every((a) => a.notified_at)).toBe(true);
    // Working again, then failing for an hour: that's a new start, not another day.
    h.deps.tools = tools;
    h.advance(13);
    await checkAndNotify(h.deps);
    const sent = h.pushes.length;
    h.deps.tools = broken;
    h.advance(13);
    await checkAndNotify(h.deps);
    expect(h.pushes).toHaveLength(sent);
  });
});

describe("the trip page's choice", () => {
  it("changes only what reaches the phone", async () => {
    const h = await hub("all");
    await checkAndNotify(h.deps);
    const app = createApp(h.deps);
    const put = (push: unknown) => app.request(`/api/trips/${h.trip.slug}/push`, { method: "PUT", body: JSON.stringify({ push }) });
    const before = await getTrip(h.deps.db, h.trip.id);
    const r = await put("urgent");
    expect([r.status, await r.json()]).toEqual([200, { push: "urgent" }]);
    const after = await getTrip(h.deps.db, h.trip.id);
    expect(after).toEqual({ ...before, updated_at: after.updated_at, spec: { ...before.spec, alerts: { push: "urgent" } } });
    expect((await put("loud")).status).toBe(400);
    await h.fall();
    expect(h.pushes).toEqual([]);
  });
});
