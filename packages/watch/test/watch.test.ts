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
  setSeriesTarget,
  setTarget,
  skipPush,
  targetFor,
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
    const already = { low_cents: 49000, last_price_cents: 49000, observations: 4, target_alerted_cents: 50000 };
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
    const prices = [80000, 79000, 79500, 70000];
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
    r = await runChecks(db, providers, { now }); // $795
    expect(r.alerts).toHaveLength(0);
    advance(360);
    r = await runChecks(db, providers, { now }); // $700
    expect(r.alerts.map((a) => a.kind)).toEqual(["new_low"]);
    expect(r.alerts[0]?.message).toBe("$700 (was $790)");

    const [s] = await listSeries(db, w.id);
    expect(s).toMatchObject({ low_cents: 70000, high_cents: 80000, last_price_cents: 70000, observations: 4 });
  });

  it("treats a new series' first prices as its baseline", async () => {
    const { db, now, advance } = await setup();
    const prices = [100000, 60000, 59000, 50000];
    let i = 0;
    const providers: ProviderRegistry = { stay: async () => ({ provider: "fake", quotes: [{ series: "h|2027-02-27|2027-03-11", price_cents: prices[i++]!, currency: "USD" }] }) };
    await upsertWatch(db, { namespace: "travel", kind: "stay", label: "Stays", params: {}, interval_minutes: 60 }, now());
    const kinds: string[] = [];
    for (let k = 0; k < prices.length; k++) {
      kinds.push(...(await runChecks(db, providers, { now })).alerts.map((a) => a.kind));
      advance(60);
    }
    // $1,000 → $600 and → $590 are the baseline settling; $500 after three prices is news.
    expect(kinds).toEqual(["new_low"]);
  });

  it("fires a series tripwire, even on a quiet series, and leaves other series alone", async () => {
    const { db, now, advance } = await setup();
    let price = 50000;
    const providers: ProviderRegistry = {
      flight: async () => ({
        provider: "fake",
        quotes: [
          { series: "PDX-CUN-2027-03-03", price_cents: price, currency: "USD", quiet: true },
          { series: "SEA-CUN-2027-03-03", price_cents: price, currency: "USD" },
        ],
      }),
    };
    const w = await upsertWatch(db, { namespace: "travel", kind: "flight", label: "Out", params: {}, interval_minutes: 60 }, now());
    await setSeriesTarget(db, w.id, "PDX-CUN-*", 42000, "for two, nonstop or not", now());
    expect((await runChecks(db, providers, { now })).alerts).toHaveLength(0);
    advance(60);
    price = 41000;
    const r = await runChecks(db, providers, { now });
    expect(r.alerts.map((a) => [a.kind, a.series])).toEqual([["below_target", "PDX-CUN-2027-03-03"]]);
    expect(r.alerts[0]?.message).toBe("$410 (target $420: for two, nonstop or not)");
    expect(targetFor("PDX-CUN-2027-03-03", [{ pattern: "PDX-CUN-*", target_cents: 1, note: null }, { pattern: "PDX-CUN-2027-03-03", target_cents: 2, note: null }], 3)?.target_cents).toBe(2);
  });

  /** One fare whose price each check comes from the list, and what alerts each check raised. */
  async function fare(prices: (number | null)[]) {
    const { db, now, advance } = await setup();
    let i = 0;
    const providers: ProviderRegistry = { flight: async () => ({ provider: "fake", quotes: [{ series: "HMA-BCH-2030-03-02", price_cents: prices[i++] ?? null, currency: "USD" }] }) };
    const w = await upsertWatch(db, { namespace: "travel", kind: "flight", label: "Out", params: {}, interval_minutes: 60 }, now());
    const check = async () => {
      const kinds = (await runChecks(db, providers, { now })).alerts.map((a) => a.kind);
      advance(60);
      return kinds;
    };
    return { db, now, w, check };
  }

  it("alerts once for a target set on a price that's already under it, and again for a new target", async () => {
    const { db, now, w, check } = await fare([60000, 60000, 60000, 60000, 60000]);
    expect(await check()).toEqual([]);
    await setTarget(db, w.id, 65000, now());
    expect(await check()).toEqual(["below_target"]);
    expect(await check()).toEqual([]);
    await setSeriesTarget(db, w.id, "HMA-BCH-*", 61000, null, now());
    expect(await check()).toEqual(["below_target"]);
    expect(await check()).toEqual([]);
  });

  it("doesn't repeat a target when a check finds no price in between", async () => {
    const { db, now, w, check } = await fare([60000, null, 60000, null, 59900]);
    await setTarget(db, w.id, 65000, now());
    expect(await check()).toEqual(["below_target"]);
    for (let k = 0; k < 4; k++) expect(await check()).toEqual([]);
  });

  it("alerts again when the price rose above the target and fell back", async () => {
    const { db, now, w, check } = await fare([70000, 64000, 64000, 66000, 64500]);
    await setTarget(db, w.id, 65000, now());
    const kinds: string[][] = [];
    for (let k = 0; k < 5; k++) kinds.push(await check());
    expect(kinds).toEqual([[], ["below_target"], [], [], ["below_target"]]);
  });

  it("doesn't repeat, after the update, a target that had already alerted", async () => {
    const db = memDb();
    const now = () => new Date("2030-01-05T12:00:00Z");
    await migrate(db, WATCH_MIGRATIONS.slice(0, WATCH_MIGRATIONS.findIndex((m) => m.id === "watch:0006_target_alerted")));
    await db.run("INSERT INTO watches (namespace, kind, label, params, interval_minutes, target_cents, created_at, updated_at) VALUES ('travel', 'flight', 'Out', '{}', 60, 65000, 'x', 'x')");
    for (const [series, last] of [["alerted", 60000], ["no-price-now", null], ["rose", 70000]] as const) {
      await db.run("INSERT INTO series (watch_id, series, currency, first_seen_at, last_seen_at, last_price_cents, observations) VALUES (1, ?, 'USD', 'x', 'x', ?, 5)", [series, last]);
      await db.run("INSERT INTO alerts (namespace, watch_id, series, kind, title, message, data, created_at) VALUES ('travel', 1, ?, 'below_target', 't', 'm', ?, 'x')", [series, JSON.stringify({ target_cents: 65000, price_cents: 61000 })]);
    }
    await migrate(db, WATCH_MIGRATIONS);
    const providers: ProviderRegistry = { flight: async () => ({ provider: "fake", quotes: ["alerted", "no-price-now", "rose"].map((series) => ({ series, price_cents: 60000, currency: "USD" })) }) };
    expect((await runChecks(db, providers, { now })).alerts.map((a) => a.series)).toEqual(["rose"]);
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

  it("keeps a skipped alert on record without pushing it", async () => {
    const { db, now } = await setup();
    const { addAlert } = await import("../src/alerts.ts");
    const a = await addAlert(db, { namespace: "travel", kind: "new_low", title: "New low", message: "$1" }, now());
    await skipPush(db, [a.id], "trip pushes only targets");
    const sent: unknown[] = [];
    expect(await sendPendingAlerts(db, { send: async (p) => void sent.push(p) }, now())).toEqual({ sent: 0 });
    expect((await listAlerts(db))[0]?.push_skipped).toBe("trip pushes only targets");
  });

  it("composes a single alert plainly", () => {
    const p = composePush([
      { id: 1, namespace: "t", watch_id: null, series: null, owner_ref: null, kind: "new_low", title: "New low: X", message: "$5", data: null, created_at: "", notified_at: null, notify_error: null, dismissed_at: null, push_skipped: null },
    ]);
    expect(p).toMatchObject({ title: "New low: X", message: "$5", priority: 3 });
  });
});
