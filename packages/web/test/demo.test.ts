import { ALL_MIGRATIONS, checkAndNotify, createApp, saveTrip } from "@travel-hub/core";
import { migrate } from "@travel-hub/watch";
import initSqlJs from "sql.js";
import { describe, expect, it } from "vitest";
import { setup, spec } from "../../core/test/fixtures.ts";
import { createWasmDriver } from "../src/demo/driver.ts";
import { memoryNotebook } from "../src/demo/notebook.ts";

describe("the hub in a browser", () => {
  it("runs every page's API on sql.js, with trip folders in memory", async () => {
    const SQL = await initSqlJs();
    const db = createWasmDriver(new SQL.Database());
    await migrate(db, ALL_MIGRATIONS);
    const s = await setup();
    const notebook = memoryNotebook({ "test-trip": { "brief.md": { text: "# Brief\n\nA week by the sea.", modified: "2029-12-01T00:00:00Z" }, "talk/index.html": { text: "<h1>Three hotels</h1>", modified: "2029-12-01T00:00:00Z" } } });
    const deps = { ...s.deps, db, notebook };
    const { trip } = await saveTrip(db, { name: "Test trip", spec }, deps.now());
    const run = await checkAndNotify(deps);
    expect(run.outcomes.every((o) => o.status === "ok")).toBe(true);
    const app = createApp(deps);
    for (const path of ["desk", "trips", "watches", "watches/1", "hub-health", "alerts", "people", "agency/wake", `trips/${trip.slug}`, `trips/${trip.slug}/plan`, `trips/${trip.slug}/guide`]) expect([path, (await app.request(`/api/${path}`)).status]).toEqual([path, 200]);
    const book = (await (await app.request(`/api/trips/${trip.slug}/notebook`)).json()) as { notebook: { brief: string; presentations: { folder: string }[] } };
    expect(book.notebook.brief).toContain("by the sea");
    expect(book.notebook.presentations.map((p) => p.folder)).toEqual(["talk"]);
    expect(await (await app.request(`/api/trips/${trip.slug}/presentation/talk/`)).text()).toContain("Three hotels");
    expect((await app.request(`/api/trips/${trip.slug}/file?path=constructor.md`)).status).toBe(404);
  });

  it("undoes a failed change", async () => {
    const SQL = await initSqlJs();
    const db = createWasmDriver(new SQL.Database());
    await db.exec("CREATE TABLE t (n INTEGER)");
    await expect(
      db.transaction(async () => {
        expect((await db.run("INSERT INTO t VALUES (?)", [1])).changes).toBe(1);
        throw new Error("no");
      }),
    ).rejects.toThrow("no");
    expect(await db.all("SELECT * FROM t")).toEqual([]);
  });
});
