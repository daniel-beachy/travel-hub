import { describe, expect, it } from "vitest";
import {
  composePush,
  evaluateSeries,
  isMeaningfulDrop,
  listAlerts,
  listSeries,
  migrate,
  type Notifier,
  type ProviderRegistry,
  runChecks,
  sendPendingAlerts,
  upsertWatch,
  WATCH_MIGRATIONS,
} from "../src/index.ts";
import { memDb } from "./memdb.ts";

const rule = { min_drop_cents: 1500, min_drop_pct: 3 };

describe("rules", () => {
  it("needs both thresholds", () => {
    expect(isMeaningfulDrop(50000, 48400, rule)).toBe(true); // $16, 3.2%
    expect(isMeaningfulDrop(50000, 49000, rule)).toBe(false); // $10
    expect(isMeaningfulDrop(100000, 98400, rule)).toBe(false); // $16 but 1.6%
    expect(isMeaningfulDrop(50000, 51000, rule)).toBe(false);
  });

  it("never calls the first price a new low", () => {
    expect(evaluateSeries(undefined, 1000, null, rule)).toEqual([]);
  });

  it("fires below_target only on the crossing", () => {
    const before = { low_cents: 60000, last_price_cents: 60000, observations: 3 };
    expect(evaluateSeries(before, 49000, 50000, rule).map((h) => h.kind)).toEqual(["new_low", "below_target"]);
    const already = { low_cents: 49000, last_price_cents: 49000, observations: 4 };
    expect(evaluateSeries(already, 48900, 50000, rule)).toEqual([]);
  });
});

async function setup() {
  const db = memDb();
  await migrate(db, WATCH_MIGRATIONS);
  let t = Date.parse("2026-12-06T12:00:00Z");
  const now = () => new Date(t);
  const advance = (minutes: number) => {
    t += minutes * 60_000;
  };
  return { db, now, advance };
}

describe("checks", () => {
  it("records quotes, keeps lows, and alerts on a meaningful drop", async () => {
    const { db, now, advance } = await setup();
    const prices = [80000, 79000, 70000];
    let i = 0;
    const providers: ProviderRegistry = {
      flight: async () => ({ provider: "fake", quotes: [{ series: "A-B-2027-03-04", label: "A → B", price_cents: prices[i++]!, currency: "USD" }] }),
    };
    const w = await upsertWatch(db, { namespace: "travel", kind: "flight", label: "Out", params: {}, owner_ref: "trip:1/leg:out", interval_minutes: 360 }, now());

    let r = await runChecks(db, providers, { now });
    expect(r.outcomes[0]?.status).toBe("ok");
    expect(r.alerts).toHaveLength(0);

    // Not due yet.
    advance(60);
    r = await runChecks(db, providers, { now });
    expect(r.outcomes).toHaveLength(0);

    advance(300);
    r = await runChecks(db, providers, { now }); // $790: only $10 lower
    expect(r.alerts).toHaveLength(0);
    advance(360);
    r = await runChecks(db, providers, { now }); // $700
    expect(r.alerts.map((a) => a.kind)).toEqual(["new_low"]);
    expect(r.alerts[0]?.message).toBe("$700 (was $790)");

    const [s] = await listSeries(db, w.id);
    expect(s).toMatchObject({ low_cents: 70000, high_cents: 80000, last_price_cents: 70000, observations: 3 });
  });

  it("backs off on failures and alerts once at three", async () => {
    const { db, now, advance } = await setup();
    const providers: ProviderRegistry = {
      flight: async () => {
        throw new Error("Google changed something");
      },
    };
    await upsertWatch(db, { namespace: "travel", kind: "flight", label: "Out", params: {}, interval_minutes: 360 }, now());
    const kinds: string[] = [];
    for (let k = 0; k < 5; k++) {
      const r = await runChecks(db, providers, { now });
      kinds.push(...r.alerts.map((a) => a.kind));
      advance(600);
    }
    expect(kinds).toEqual(["watch_error"]);
  });

  it("re-arms a watch when its params change", async () => {
    const { db, now, advance } = await setup();
    const providers: ProviderRegistry = { flight: async () => ({ provider: "fake", quotes: [] }) };
    const input = { namespace: "travel", kind: "flight", label: "Out", params: { dates: ["2027-03-04"] }, owner_ref: "x", interval_minutes: 360 };
    await upsertWatch(db, input, now());
    await runChecks(db, providers, { now });
    advance(10);
    await upsertWatch(db, input, now());
    expect((await runChecks(db, providers, { now })).outcomes).toHaveLength(0);
    await upsertWatch(db, { ...input, params: { dates: ["2027-03-05"] } }, now());
    expect((await runChecks(db, providers, { now })).outcomes).toHaveLength(1);
  });
});

describe("notifying", () => {
  it("sends one push for many alerts and keeps failures for retry", async () => {
    const { db, now } = await setup();
    const providers: ProviderRegistry = {
      flight: async () => ({ provider: "fake", quotes: [] }),
    };
    await runChecks(db, providers, { now });
    const { addAlert } = await import("../src/alerts.ts");
    await addAlert(db, { namespace: "travel", kind: "new_low", title: "New low: A → B", message: "$700 (was $790)" }, now());
    await addAlert(db, { namespace: "travel", kind: "trip_best", title: "Cheapest trip: $2,400", message: "Leave Mar 4 from SEA" }, now());

    const sent: { title: string; message: string }[] = [];
    let fail = true;
    const notifier: Notifier = {
      async send(p) {
        if (fail) throw new Error("offline");
        sent.push(p);
      },
    };
    expect(await sendPendingAlerts(db, notifier, now())).toEqual({ sent: 0, error: "offline" });
    fail = false;
    expect(await sendPendingAlerts(db, notifier, now())).toEqual({ sent: 2 });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe("Cheapest trip: $2,400 (+1 more)");
    expect(await sendPendingAlerts(db, notifier, now())).toEqual({ sent: 0 });
    expect((await listAlerts(db)).every((a) => a.notified_at)).toBe(true);
  });

  it("composes a single alert plainly", () => {
    const p = composePush([
      { id: 1, namespace: "t", watch_id: null, series: null, owner_ref: null, kind: "new_low", title: "New low: X", message: "$5", data: null, created_at: "", notified_at: null, notify_error: null, dismissed_at: null },
    ]);
    expect(p).toMatchObject({ title: "New low: X", message: "$5", priority: 3 });
  });
});
