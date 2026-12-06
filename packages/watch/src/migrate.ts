import type { SqlDriver } from "./driver.ts";

export interface Migration {
  /** Unique across every layer that shares the database, e.g. "watch:0001_init". */
  id: string;
  sql: string;
}

/**
 * Apply every migration that has not run yet. Each layer (the watch core, the
 * travel layer, a future retail layer) brings its own list; ids are namespaced
 * so they can share one database.
 */
export async function migrate(db: SqlDriver, migrations: Migration[], now: () => Date = () => new Date()): Promise<string[]> {
  await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((await db.all<{ id: string }>("SELECT id FROM schema_migrations")).map((r) => r.id));
  const applied: string[] = [];
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    await db.transaction(async () => {
      await db.exec(m.sql);
      await db.run("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)", [m.id, now().toISOString()]);
    });
    applied.push(m.id);
  }
  return applied;
}
