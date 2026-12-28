import { type Migration, WATCH_MIGRATIONS } from "@travel-hub/watch";
import { AGENCY_MIGRATIONS } from "./agency.ts";
import { BOOKING_MIGRATIONS } from "./bookings.ts";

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
];

/** Every migration for the hub's database, watch core first. */
export const ALL_MIGRATIONS: Migration[] = [...WATCH_MIGRATIONS, ...TRAVEL_MIGRATIONS];
