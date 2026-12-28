import { today } from "../dates.ts";
import { dismissAlert, getWatch, InvalidInput, listAlerts, listSeries, listWatches, NotFound, pricesSince, seriesHistory, setPaused, setTarget } from "@travel-hub/watch";
import { Hono } from "hono";
import { addNote, answerQuestion, getPeople, listFindings, listNotes, listQuestions, listRuns, setPeople, tripPicks } from "../agency.ts";
import { listBookings, tripPlan } from "../bookings.ts";
import { checkAndNotify } from "../check.ts";
import { type Deps, NAMESPACE } from "../deps.ts";
import { agencyDesk, hubHealth } from "../desk.ts";
import { tripGuide } from "../guide.ts";
import { setHotelFeedback, type Verdict } from "../hotels.ts";
import { allPresentations, assetType, notebookFile, safeFolder, tripFolder, tripNotebook } from "../notebook.ts";
import { tripOverview } from "../overview.ts";
import { decidePackingProposal, getPackingFiles, loadPacking, markPacking, savePackingDebrief, setPackingFiles, setPackingOptions } from "../packing.ts";
import { pageState } from "../pages.ts";
import type { RankOptions } from "../ranking.ts";
import { watchFreshness } from "../ratings.ts";
import { answerReadiness, loadReadiness, settleFinding } from "../readiness.ts";
import { getTrip, listTrips, tripOwner } from "../trips.ts";
import { pushMode, setPushMode } from "../urgent.ts";
import { getWake } from "../wake.ts";
import { allWork } from "../work.ts";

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
        currency: t.spec.currency,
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

  /** Bookings by day, the fit check and deadlines. */
  app.get("/trips/:id/plan", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    return c.json({ ...tripPlan(trip, await listBookings(deps.db, trip.id, { includeCancelled: true }), today(deps)), readiness: await loadReadiness(deps, trip) });
  });

  /** What reaches the phone for this trip: all, important or urgent. */
  app.put("/trips/:id/push", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { push?: unknown };
    return c.json({ push: pushMode(await setPushMode(deps.db, trip, body.push, deps.now())) });
  });

  /** Settle one item of the readiness list (ok, not_needed), or open it again. Items marked "check this" need rule_checked. */
  app.put("/trips/:id/readiness/:item", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { status?: string; rule_checked?: boolean; note?: string; by?: string };
    return c.json({ readiness: await answerReadiness(deps, trip, c.req.param("item"), body) });
  });

  /** What to pack: the list, what's offered, what was left out, and after the trip the debrief. */
  app.get("/trips/:id/packing", async (c) => c.json(await loadPacking(deps, await getTrip(deps.db, c.req.param("id")))));

  /** Bags, laundry and what the trip is for. */
  app.put("/trips/:id/packing/options", async (c) => c.json(await setPackingOptions(deps, await getTrip(deps.db, c.req.param("id")), await c.req.json().catch(() => ({})))));

  /** Tick an item, say yes or no, or add one. */
  app.put("/trips/:id/packing/items/:item", async (c) => c.json(await markPacking(deps, await getTrip(deps.db, c.req.param("id")), c.req.param("item"), await c.req.json().catch(() => ({})))));

  app.put("/trips/:id/packing/debrief", async (c) => c.json(await savePackingDebrief(deps, await getTrip(deps.db, c.req.param("id")), await c.req.json().catch(() => ({})))));

  /** The owner's answer to a proposed change to their packing list. */
  app.put("/packing/proposals/:key", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { decision?: unknown };
    return c.json(await decidePackingProposal(deps.db, c.req.param("key"), body.decision, deps.now()));
  });

  app.get("/packing/files", async (c) => c.json(await getPackingFiles(deps.db)));

  app.put("/packing/files", async (c) => c.json(await setPackingFiles(deps.db, await c.req.json().catch(() => ({})))));

  /** The offline guide, as the one file that goes on the phone. ?download=1 saves it. */
  app.get("/trips/:id/guide", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    if (c.req.query("download") === "1") c.header("Content-Disposition", `attachment; filename="${trip.slug}.html"`);
    c.header("Cache-Control", "no-store");
    return c.html(await tripGuide(deps, trip));
  });

  /** One owner's verdict on a hotel: love, like, maybe, no (null removes it). */
  app.put("/hotels/:key/feedback", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { who?: string; verdict?: Verdict | null; note?: string | null; trip?: string | null; name?: string | null };
    const profile = await setHotelFeedback(deps.db, c.req.param("key"), { who: body.who ?? "", verdict: body.verdict ?? null, note: body.note, trip: body.trip, name: body.name }, deps.now());
    return c.json({ profile });
  });

  app.get("/desk", async (c) => c.json(await agencyDesk(deps)));

  app.get("/people", async (c) => c.json({ people: await getPeople(deps.db) }));

  app.put("/people", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { people?: unknown };
    return c.json({ people: await setPeople(deps.db, body.people) });
  });

  app.get("/agency/wake", async (c) => c.json(await getWake(deps.db)));

  app.get("/hub-health", async (c) => c.json({ ...(await hubHealth(deps)), work: await allWork(deps) }));

  app.get("/runs", async (c) => c.json({ runs: await listRuns(deps.db, { limit: Number(c.req.query("limit") ?? 100) }) }));

  /** The trip's notebook (brief, journal, research, presentations) and the team's work on it. */
  app.get("/trips/:id/notebook", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    const now = deps.now();
    const all = await listFindings(deps.db, now, { trip_id: trip.id, all: true, limit: 200 });
    const open = new Set((await listFindings(deps.db, now, { trip_id: trip.id, time_zone: deps.timeZone })).map((f) => f.id));
    return c.json({
      notebook: await tripNotebook(deps.notebook, trip),
      findings: all.filter((f) => open.has(f.id)),
      closed_findings: all.filter((f) => !open.has(f.id)).slice(0, 30),
      questions: await listQuestions(deps.db, { trip_id: trip.id, status: "all" }),
      notes: await listNotes(deps.db, { trip_id: trip.id }),
      runs: await listRuns(deps.db, { trip_id: trip.id, limit: 20 }),
      picks: await tripPicks(deps.db, trip.id),
    });
  });

  app.get("/trips/:id/file", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    return c.json(await notebookFile(deps.notebook, trip, c.req.query("path") ?? ""));
  });

  /** Every trip's presentations, archived trips' too. */
  app.get("/presentations", async (c) => c.json({ trips: await allPresentations(deps.notebook, await listTrips(deps.db, { includeArchived: true })) }));

  /**
   * A presentation, opened from the trip's notebook. The page lives at …/presentation/<dir>/ (with the slash,
   * so its relative links resolve) and its photos, styles and scripts beside it at …/presentation/<dir>/<path>.
   */
  app.get("/trips/:id/presentation/:dir", (c) => c.redirect(`${c.req.path}/`, 301));
  app.get("/trips/:id/presentation/:dir/*", async (c) => {
    const trip = await getTrip(deps.db, c.req.param("id"));
    const dir = c.req.param("dir");
    if (!safeFolder(dir)) throw new InvalidInput("Bad folder name");
    const prefix = `/presentation/${encodeURIComponent(dir)}/`;
    const at = c.req.path.indexOf(prefix);
    const rest = at >= 0 ? decodeURIComponent(c.req.path.slice(at + prefix.length)) : "";
    const folder = deps.notebook ? await tripFolder(deps.notebook, trip) : null;
    if (!folder || !deps.notebook) throw new NotFound("No presentation there");
    if (rest === "" || rest === "index.html") {
      const html = await deps.notebook.read(folder, `${dir}/index.html`);
      if (html === null) throw new NotFound("No presentation there");
      return c.html(html);
    }
    if (rest.split("/").some((part) => part === "" || part === ".." || part.startsWith("."))) throw new InvalidInput("Bad path");
    const type = assetType(rest);
    const bytes = type && deps.notebook.asset ? await deps.notebook.asset(folder, `${dir}/${rest}`) : null;
    if (!type || bytes === null) throw new NotFound("No such file in the presentation");
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": type, "Cache-Control": "private, max-age=300" });
  });

  app.post("/questions/:id/answer", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { answer?: string; by?: string; drop?: boolean };
    return c.json({ question: await answerQuestion(deps.db, Number(c.req.param("id")), { answer: body.answer, by: body.by, drop: body.drop === true }, deps.now()) });
  });

  app.patch("/findings/:id", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { status?: string; snoozed_until?: string };
    return c.json({ finding: await settleFinding(deps, Number(c.req.param("id")), body) });
  });

  app.post("/notes", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { trip?: string | number; text?: string; author?: string };
    return c.json({ note: await addNote(deps.db, body, deps.now()) });
  });

  app.get("/watches", async (c) => {
    const watches = await listWatches(deps.db, { namespace: NAMESPACE });
    const trips = new Map((await listTrips(deps.db, { includeArchived: true })).map((t) => [t.id, t]));
    const out = [];
    for (const w of watches) {
      const series = await listSeries(deps.db, w.id);
      const fresh = await watchFreshness(deps.db, w);
      const priced = series.filter((s) => s.last_price_cents !== null && fresh.current(s));
      const cheapest = priced.reduce<(typeof priced)[number] | null>((m, s) => (!m || s.last_price_cents! < m.last_price_cents! ? s : m), null);
      const tripId = w.owner_ref ? Number(/^trip:(\d+)\//.exec(w.owner_ref)?.[1]) : NaN;
      const trip = trips.get(tripId);
      out.push({
        ...w,
        trip: trip ? { id: trip.id, slug: trip.slug, name: trip.name } : null,
        currency: String(w.params.currency ?? "USD"),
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
    return c.json({ watch: w, series, page: await pageState(deps.db, w.id) });
  });

  app.get("/watches/:id/history", async (c) => {
    const series = c.req.query("series");
    if (!series) throw new InvalidInput("series is required");
    const days = Number(c.req.query("days") ?? 90);
    const w = await getWatch(deps.db, Number(c.req.param("id")));
    // Counted back from the last check: a watch that stopped months ago still has a chart.
    const until = w.last_checked_at ? Math.min(Date.parse(w.last_checked_at), deps.now().getTime()) : deps.now().getTime();
    const since = new Date(until - days * 86400_000).toISOString();
    return c.json({ history: await seriesHistory(deps.db, w.id, series, pricesSince(w, since)) });
  });

  app.patch("/watches/:id", async (c) => {
    const id = Number(c.req.param("id"));
    const body = (await c.req.json().catch(() => ({}))) as { target_cents?: number | null; active?: boolean };
    if (body.target_cents !== undefined) {
      if (body.target_cents !== null && !(Number.isInteger(body.target_cents) && body.target_cents > 0)) throw new InvalidInput("target_cents must be a positive whole number or null");
      await setTarget(deps.db, id, body.target_cents, deps.now());
    }
    if (body.active !== undefined) await setPaused(deps.db, id, !body.active, deps.now());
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
