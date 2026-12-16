import type { Alert } from "@travel-hub/watch";
import { describe, expect, it } from "vitest";
import { finishRun, getWake, planWakes, recordWake, saveTrip, setWake, tripOwner } from "../src/index.ts";
import { setup, spec } from "./fixtures.ts";

const alert = (kind: string, owner: string | null): Alert => ({
  id: 1,
  namespace: "travel",
  watch_id: 1,
  series: "S",
  owner_ref: owner,
  kind,
  title: "Fare under target",
  message: "$300 for two, target $320",
  data: null,
  created_at: "2030-01-01T00:00:00Z",
  notified_at: null,
  notify_error: null,
  dismissed_at: null,
  push_skipped: null,
});

describe("waking the team early", () => {
  it("is off until turned on, then wakes once per trip per cooldown on a fired tripwire", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const fired = [alert("below_target", `${tripOwner(trip.id)}leg:out`), alert("new_low", `${tripOwner(trip.id)}leg:out`)];

    expect((await getWake(deps.db)).enabled).toBe(false);
    expect(await planWakes(deps.db, fired, deps.now())).toEqual([]);

    await setWake(deps.db, { enabled: true });
    const plans = await planWakes(deps.db, fired, deps.now());
    expect(plans).toHaveLength(1);
    expect(plans[0]!.reasons).toEqual(["Fare under target: $300 for two, target $320"]);

    const { run, prompt } = await recordWake(deps.db, plans[0]!, deps.now());
    expect(run.trigger).toMatch(/^urgent: /);
    expect(prompt).toContain(`run_id ${run.id}`);
    expect(prompt).toContain("agency/trip-lead.md");

    // Recorded runs hold the cooldown, even a failed one.
    await finishRun(deps.db, { run_id: run.id, status: "failed", summary: "x" }, deps.now());
    expect(await planWakes(deps.db, fired, deps.now())).toEqual([]);
    const later = new Date(deps.now().getTime() + 13 * 3_600_000);
    expect(await planWakes(deps.db, fired, later)).toHaveLength(1);

    // Only planning trips, only tripwires.
    await saveTrip(deps.db, { id_or_slug: trip.id, status: "booked" }, deps.now());
    expect(await planWakes(deps.db, fired, later)).toEqual([]);
    expect(await planWakes(deps.db, [alert("new_low", `${tripOwner(trip.id)}leg:out`)], later)).toEqual([]);
  });

  it("validates its settings", async () => {
    const { deps } = await setup();
    await expect(setWake(deps.db, { cooldown_hours: 0 })).rejects.toThrow();
    await expect(setWake(deps.db, { instructions: "../x.md" })).rejects.toThrow();
    expect((await setWake(deps.db, { cooldown_hours: 6 })).cooldown_hours).toBe(6);
  });
});
