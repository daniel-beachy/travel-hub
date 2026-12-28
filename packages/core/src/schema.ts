import { type Migration, WATCH_MIGRATIONS } from "@travel-hub/watch";
import { AGENCY_MIGRATIONS } from "./agency.ts";
import { BOOKING_MIGRATIONS } from "./bookings.ts";
import { ENTRY_RULE_MIGRATIONS } from "./entryRules.ts";
import { PACKING_MIGRATIONS } from "./packing.ts";
import { READINESS_MIGRATIONS } from "./readiness.ts";

export const TRAVEL_MIGRATIONS: Migration[] = [
  {
    id: "travel:0001_trips",
    sql: `
CREATE TABLE trips (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planning',
  spec TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  best_total_cents INTEGER,
  best_key TEXT,
  best_at TEXT,
  alerted_total_cents INTEGER
);
`,
  },
  {
    id: "travel:0002_hotel_profiles",
    sql: `
CREATE TABLE hotel_profiles (
  key TEXT PRIMARY KEY,
  name TEXT,
  profile TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  ...AGENCY_MIGRATIONS,
  ...BOOKING_MIGRATIONS,
  {
    id: "travel:0005_run_work",
    sql: "ALTER TABLE agent_runs ADD COLUMN work TEXT; ALTER TABLE agent_runs ADD COLUMN preferred TEXT;",
  },
  {
    // A watch that was off though its trip wants it had been paused by the owner.
    id: "travel:0006_paused_watches",
    sql: `
UPDATE watches SET paused = 1, active = 1 WHERE active = 0 AND namespace = 'travel' AND (
  owner_ref IS NULL
  OR owner_ref IN (SELECT 'trip:' || t.id || '/leg:' || json_extract(j.value, '$.id') FROM trips t, json_each(t.spec, '$.legs') j WHERE t.status = 'planning')
  OR owner_ref IN (SELECT 'trip:' || t.id || '/stay:' || json_extract(j.value, '$.id') FROM trips t, json_each(t.spec, '$.stays') j WHERE t.status = 'planning')
  OR (kind = 'page' AND EXISTS (SELECT 1 FROM trips t WHERE t.status IN ('planning', 'booked') AND watches.owner_ref LIKE 'trip:' || t.id || '/%'))
);
`,
  },
  ...ENTRY_RULE_MIGRATIONS,
  ...READINESS_MIGRATIONS,
  ...PACKING_MIGRATIONS,
];

/** Every migration for the hub's database, watch core first. */
export const ALL_MIGRATIONS: Migration[] = [...WATCH_MIGRATIONS, ...TRAVEL_MIGRATIONS];
