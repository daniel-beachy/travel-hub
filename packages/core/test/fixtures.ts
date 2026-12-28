import { migrate, type Notifier } from "@travel-hub/watch";
import { memDb } from "../../watch/test/memdb.ts";
import { ALL_MIGRATIONS, type Deps } from "../src/index.ts";
import { fakeTools } from "./fakeTools.ts";

// A synthetic three-leg trip: home → beach (window), a beach stay, beach → wedding, wedding → home.
export const spec = {
  travelers: 2,
  legs: [
    { id: "out", label: "Out", from: ["HMA", "HMB"], to: ["BCH"], dates: { from: "2030-03-02", to: "2030-03-03" } },
    { id: "mid", label: "To the wedding", from: ["BCH", "BCX"], to: ["WED"], dates: { from: "2030-03-10", to: "2030-03-10" } },
    { id: "home", label: "Home", from: ["WED"], to: ["HMA", "HMB"], dates: { from: "2030-03-13", to: "2030-03-13" } },
  ],
  stays: [{ id: "beach", label: "Beach", query: "Beach Town", after_leg: "out", before_leg: "mid", min_nights: 6, max_nights: 9, min_rating: 4, ground: { BCH: 5000, BCX: 1000 } }],
  bag_fees: { LC: 2500 },
  home_ground: { HMB: { cents: 8000, note: "Longer drive" } },
};

export async function setup() {
  const db = memDb();
  await migrate(db, ALL_MIGRATIONS);
  let t = Date.parse("2029-12-01T12:00:00Z");
  const state = {
    fares: {
      "HMA-BCH-2030-03-02": 600,
      "HMA-BCH-2030-03-03": 640,
      "HMB-BCH-2030-03-02": 500,
      "HMB-BCH-2030-03-03": 700,
      "BCH-WED-2030-03-10": 200,
      "BCX-WED-2030-03-10": 260,
      "WED-HMA-2030-03-13": 400,
      "WED-HMB-2030-03-13": 380,
    } as Record<string, number>,
    nightly: { "Cheap Inn": 50, "Nice Resort": 150, "Fancy Resort": 300 } as Record<string, number>,
  };
  const tools = fakeTools(state);
  const pushes: { title: string; message: string }[] = [];
  const notifier: Notifier = { send: async (p) => void pushes.push(p) };
  const deps: Deps = { db, now: () => new Date(t), timeZone: "UTC", tools, notifier, sleep: async () => {} };
  return { deps, state, tools, pushes, advance: (h: number) => (t += h * 3600_000) };
}
