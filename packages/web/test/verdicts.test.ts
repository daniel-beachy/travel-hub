import { checkAndNotify, createApp, saveTrip, setHotelFeedback, setPeople, tripOverview } from "@travel-hub/core";
import { describe, expect, it } from "vitest";
import { setup, spec } from "../../core/test/fixtures.ts";
import { verdictNames } from "../src/lib/verdicts.ts";

describe("whose verdicts a hotel shows", () => {
  it("lists the people set up, then anyone else who left one", () => {
    expect(verdictNames(["Annie", "Ben"], [{ who: "ben" }, { who: "Ann" }])).toEqual(["Annie", "Ben", "Ann"]);
    expect(verdictNames([], [{ who: "Ann" }])).toEqual(["Ann"]);
    expect(verdictNames(["Annie"], undefined)).toEqual(["Annie"]);
  });

  it("lets a no from an old name be undone, which puts the hotel back", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    await checkAndNotify(deps);
    const key = "key-Nice Resort";
    await setPeople(deps.db, ["Ann"]);
    await setHotelFeedback(deps.db, key, { who: "Ann", verdict: "no", trip: trip.slug }, deps.now());
    await setPeople(deps.db, ["Annie"]);
    const hotel = async () => (await tripOverview(deps, trip.id)).stays[0]!.hotels.find((h) => h.key === key)!;
    expect((await hotel()).ruled_out).toBe(true);
    const names = verdictNames(["Annie"], (await hotel()).profile!.feedback);
    expect(names).toEqual(["Annie", "Ann"]);
    // What pressing Ann's "No" again sends.
    const res = await createApp(deps).request(`/api/hotels/${encodeURIComponent(key)}/feedback`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ who: names[1], verdict: null, trip: trip.slug }) });
    expect(res.status).toBe(200);
    expect((await hotel()).ruled_out).toBe(false);
    expect((await tripOverview(deps, trip.id)).ranking.options[0]!.stays[0]!.hotel.key).toBe(key);
  });
});
