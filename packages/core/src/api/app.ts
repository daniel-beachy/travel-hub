import { dismissAlert, getWatch, InvalidInput, listAlerts, listSeries, listWatches, NotFound, seriesHistory, setActive, setTarget } from "@travel-hub/watch";
import { Hono } from "hono";
import { checkAndNotify } from "../check.ts";
import { type Deps, NAMESPACE } from "../deps.ts";
import { tripOverview } from "../overview.ts";
import type { RankOptions } from "../ranking.ts";
import { getTrip, listTrips, tripOwner } from "../trips.ts";

export interface AppDeps extends Deps {
  /** Server status: schedule, notifier, Python tools. */
  status?: () => Promise<Record<string, unknown>>;
  /** Send a test push. */
  notifyTest?: () => Promise<void>;
}

/**
 * The dashboard's API as a fetch-shaped function. The Node server mounts it;
 * a future static demo can run it in the browser on a synthetic database.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono().basePath("/api");
  let running: Promise<unknown> | null = null;

  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: err.message }, 404);
    if (err instanceof InvalidInput) return c.json({ error: err.message }, 400);
    deps.log?.(`API error: ${err instanceof Error ? err.stack : String(err)}`);
    return c.json({ error: "Something went wrong" }, 500);
  });

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/status", async (c) => {
    const status = deps.status ? await deps.status() : {};
    return c.json({ ...status, checking: running !== null });
  });

  app.get("/trips", async (c) => {
    const trips = await listTrips(deps.db, { includeArchived: c.req.query("archived") === "1" });
    const out = [];
    for (const t of trips) {
      const watches = await listWatches(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(t.id) });
      out.push({
        id: t.id,
        slug: t.slug,
        name: t.name,
        status: t.status,
        legs: t.spec.legs,
        stays: t.spec.stays.map((s) => ({ id: s.id, label: s.label })),
        travelers: t.spec.travelers,
        best_total_cents: t.best_total_cents,
        best_at: t.best_at,
        last_checked_at: watches.reduce<string | null>((m, w) => (w.last_checked_at && (!m || w.last_checked_at > m) ? w.last_checked_at : m), null),
        errors: watches.filter((w) => w.last_error).length,
      });
    }
    return c.json({ trips: out });
  });

  app.get("/trips/:id", async (c) => {
    const q = c.req.query();
    const opts: RankOptions = {
      limit: q.limit ? Number(q.limit) : 10,
      from: q.from ? q.from.split(",") : undefined,
      min_nights: q.min_nights ? Number(q.min_nights) : undefined,
      max_nights: q.max_nights ? Number(q.max_nights) : undefined,
      hotel: q.hotel || undefined,
      nonstop: q.nonstop === "1",
      leave_from: q.leave_from || undefined,
      leave_to: q.leave_to || undefined,
      home_by: q.home_by || undefined,
      sort: q.sort === "total" ? "total" : "per_night",
    };
    return c.json(await tripOverview(deps, c.req.param("id"), opts));
  });

  app.get("/watches", async (c) => {
    const watches = await listWatches(deps.db, { namespace: NAMESPACE });
    const trips = new Map((await listTrips(deps.db, { includeArchived: true })).map((t) => [t.id, t]));
    const out = [];
    for (const w of watches) {
      const series = await listSeries(deps.db, w.id);
      const priced = series.filter((s) => s.last_price_cents !== null);
      const cheapest = priced.reduce<(typeof priced)[number] | null>((m, s) => (!m || s.last_price_cents! < m.last_price_cents! ? s : m), null);
      const tripId = w.owner_ref ? Number(/^trip:(\d+)\//.exec(w.owner_ref)?.[1]) : NaN;
      const trip = trips.get(tripId);
      out.push({
        ...w,
        trip: trip ? { id: trip.id, slug: trip.slug, name: trip.name } : null,
        series_count: series.length,
        priced_count: priced.length,
        cheapest: cheapest ? { series: cheapest.series, label: cheapest.label, price_cents: cheapest.last_price_cents, low_cents: cheapest.low_cents } : null,
      });
    }
    return c.json({ watches: out });
  });

  app.get("/watches/:id", async (c) => {
    const w = await getWatch(deps.db, Number(c.req.param("id")));
    const shortlist = new Set((w.params.shortlist as string[] | undefined) ?? []);
    const series = (await listSeries(deps.db, w.id)).map(({ last_detail: _d, ...s }) => ({ ...s, shortlisted: w.kind === "stay" ? shortlist.has(s.series.split("|")[0]!) : undefined }));
    return c.json({ watch: w, series });
  });

  app.get("/watches/:id/history", async (c) => {
    const series = c.req.query("series");
    if (!series) throw new InvalidInput("series is required");
    const days = Number(c.req.query("days") ?? 90);
    const since = new Date(deps.now().getTime() - days * 86400_000).toISOString();
    return c.json({ history: await seriesHistory(deps.db, Number(c.req.param("id")), series, since) });
  });

  app.patch("/watches/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { target_cents?: number | null; active?: boolean };
    if (body.target_cents !== undefined) {
      if (body.target_cents !== null && !(Number.isInteger(body.target_cents) && body.target_cents > 0)) throw new InvalidInput("target_cents must be a positive whole number or null");
      await setTarget(deps.db, id, body.target_cents, deps.now());
    }
    if (body.active !== undefined) await setActive(deps.db, id, !!body.active, deps.now());
    return c.json({ watch: await getWatch(deps.db, id) });
  });

  app.get("/alerts", async (c) => {
    const alerts = await listAlerts(deps.db, { namespace: NAMESPACE, includeDismissed: c.req.query("all") === "1", limit: Number(c.req.query("limit") ?? 100) });
    return c.json({ alerts });
  });

  app.post("/alerts/:id/dismiss", async (c) => c.json({ alert: await dismissAlert(deps.db, Number(c.req.param("id")), deps.now()) }));

  /** Start a check in the background; the dashboard polls /status for `checking`. */
  app.post("/check", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { trip?: string | number; watch_ids?: number[] };
    if (running) return c.json({ started: false, reason: "A check is already running" }, 409);
    let ids = body.watch_ids;
    if (body.trip !== undefined) {
      const trip = await getTrip(deps.db, body.trip);
      ids = (await listWatches(deps.db, { namespace: NAMESPACE, ownerPrefix: tripOwner(trip.id), activeOnly: true })).map((w) => w.id);
    }
    running = checkAndNotify(deps, { ids })
      .catch((err) => deps.log?.(`check failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        running = null;
      });
    return c.json({ started: true });
  });

  app.post("/notify/test", async (c) => {
    if (!deps.notifyTest) throw new InvalidInput("Phone notifications aren't set up. Run: npm run th -- notify setup");
    await deps.notifyTest();
    return c.json({ sent: true });
  });

  return app;
}
