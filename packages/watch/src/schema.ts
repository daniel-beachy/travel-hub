import type { Migration } from "./migrate.ts";

/** The watch core's tables. Generic: nothing here knows about travel. */
export const WATCH_MIGRATIONS: Migration[] = [
  {
    id: "watch:0001_init",
    sql: `
CREATE TABLE watches (
  id INTEGER PRIMARY KEY,
  namespace TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  params TEXT NOT NULL,
  owner_ref TEXT,
  interval_minutes INTEGER NOT NULL,
  target_cents INTEGER,
  min_drop_cents INTEGER,
  min_drop_pct REAL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_checked_at TEXT,
  next_check_at TEXT,
  last_error TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX watches_owner ON watches(namespace, owner_ref) WHERE owner_ref IS NOT NULL;

CREATE TABLE checks (
  id INTEGER PRIMARY KEY,
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  provider TEXT,
  error TEXT,
  series_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX checks_watch ON checks(watch_id, started_at);

CREATE TABLE observations (
  id INTEGER PRIMARY KEY,
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  check_id INTEGER REFERENCES checks(id) ON DELETE SET NULL,
  series TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  price_cents INTEGER,
  currency TEXT NOT NULL,
  detail TEXT,
  url TEXT
);
CREATE INDEX observations_series ON observations(watch_id, series, observed_at);

CREATE TABLE series (
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  series TEXT NOT NULL,
  label TEXT,
  currency TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_price_cents INTEGER,
  last_detail TEXT,
  last_url TEXT,
  low_cents INTEGER,
  low_at TEXT,
  high_cents INTEGER,
  observations INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (watch_id, series)
);

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  namespace TEXT NOT NULL,
  watch_id INTEGER REFERENCES watches(id) ON DELETE SET NULL,
  series TEXT,
  owner_ref TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT,
  created_at TEXT NOT NULL,
  notified_at TEXT,
  notify_error TEXT,
  dismissed_at TEXT
);
CREATE INDEX alerts_created ON alerts(created_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    id: "watch:0002_series_targets",
    sql: `
CREATE TABLE series_targets (
  watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  target_cents INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (watch_id, pattern)
);
ALTER TABLE alerts ADD COLUMN push_skipped TEXT;
`,
  },
  {
    id: "watch:0003_observations_by_check",
    sql: "CREATE INDEX observations_check ON observations(check_id);",
  },
  {
    id: "watch:0004_prices_from",
    sql: "ALTER TABLE watches ADD COLUMN prices_from TEXT;",
  },
  {
    id: "watch:0005_failed_searches",
    sql: "ALTER TABLE checks ADD COLUMN failed TEXT;",
  },
  {
    // Which target a series last alerted for, and at what price. Series still under theirs keep their last alert.
    id: "watch:0006_target_alerted",
    sql: `
ALTER TABLE series ADD COLUMN target_alerted_cents INTEGER;
ALTER TABLE series ADD COLUMN target_alerted_price_cents INTEGER;
UPDATE series SET (target_alerted_cents, target_alerted_price_cents) = (
  SELECT json_extract(a.data, '$.target_cents'), json_extract(a.data, '$.price_cents') FROM alerts a
  WHERE a.watch_id = series.watch_id AND a.series = series.series AND a.kind = 'below_target'
  ORDER BY a.id DESC LIMIT 1
);
UPDATE series SET target_alerted_cents = NULL, target_alerted_price_cents = NULL WHERE last_price_cents > target_alerted_cents;
`,
  },
  {
    // The owner's pause, apart from `active`, which says whether the watch's trip wants it.
    id: "watch:0007_paused",
    sql: "ALTER TABLE watches ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;",
  },
  {
    // Why a watch is off, and how many searches each check made (a trip's dates run out one by one).
    id: "watch:0008_dates_pass",
    sql: `
ALTER TABLE watches ADD COLUMN off_reason TEXT;
ALTER TABLE checks ADD COLUMN searches INTEGER;
`,
  },
  {
    // `priced`: how many checks found a price (`observations` counts the others too). `low_alerted_cents`: the low a
    // new one is measured from. Series that already have a baseline start from their low, so nothing alerts at once.
    id: "watch:0009_low_alerted",
    sql: `
ALTER TABLE series ADD COLUMN priced INTEGER NOT NULL DEFAULT 0;
ALTER TABLE series ADD COLUMN low_alerted_cents INTEGER;
UPDATE series SET priced = (
  SELECT count(*) FROM observations o JOIN watches w ON w.id = o.watch_id
  WHERE o.watch_id = series.watch_id AND o.series = series.series AND o.price_cents IS NOT NULL AND o.observed_at >= COALESCE(w.prices_from, '')
);
UPDATE series SET low_alerted_cents = low_cents;
`,
  },
];
