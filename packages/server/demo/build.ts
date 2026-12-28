/**
 * Writes the demo's data into packages/web/demo-public (git-ignored): a SQLite file and the trips' notebook.
 * Everything in it is made up here, in code. Run through `npm run build:demo`.
 */
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_MIGRATIONS } from "@travel-hub/core";
import { migrate, setSetting } from "@travel-hub/watch";
import { openNodeDatabase } from "../src/nodeDriver.ts";
import { AS_OF, buildWorld, START } from "./world.ts";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "demo-public");
mkdirSync(out, { recursive: true });
const path = join(out, "demo.sqlite");
rmSync(path, { force: true });

const db = openNodeDatabase(":memory:");
await migrate(db.driver, ALL_MIGRATIONS, () => new Date(START));
await setSetting(db.driver, "demo.as_of", AS_OF);
const { notebook } = await buildWorld(db.driver);

// VACUUM INTO writes one plain file: sql.js can't open a database in WAL mode.
await db.driver.run("VACUUM INTO ?", [path]);
db.close();
writeFileSync(join(out, "demo-notebook.json"), JSON.stringify(notebook));
console.log(`Demo data written to ${out}: ${(statSync(path).size / 1e6).toFixed(1)} MB`);
