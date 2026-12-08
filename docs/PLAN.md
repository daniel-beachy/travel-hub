# Travel Hub: plan

The agreed design and build plan. Build from it milestone by milestone. The project note (path in `CLAUDE.md`) holds the short version and the status.

## What it is

A local hub that helps plan trips around the best deals:

1. **A planning toolkit for Claude.** Planning sessions run elsewhere (in the owner's private notes folder) and call the hub's MCP tools for anything it can do: live flight and stay searches, cheapest-date grids, comparing dates and places, whole-trip costs.
2. **A price watcher.** Watches flights, stays and (later) rentals, courses and pages on a schedule, keeps the history, and pushes alerts when something is worth acting on.
3. **A dashboard** in a Mac window: ranked whole-trip options, date grids, price history, stays, alerts.

Public code, private data. One person uses it; there are no accounts.

## Architecture

Same shape as Finance Hub (`~/AI_PROJECTS/finance-hub/docs/APP.md`):

| Package | What |
|---|---|
| `packages/watch` | Generic price watching. Watches, checks, observations, series stats, alert rules, the scheduler and the notifier interface. Knows nothing about travel, so another hub (a retail price tracker) can reuse it. |
| `packages/core` | The travel layer: trips, the flight and stay providers' types and parsers, whole-trip ranking, the Hono API (`createApp(deps)`) and the MCP server. |
| `packages/server` | Node only: the `th` CLI, SQLite through `node:sqlite`, the Python helper, ntfy, Keychain, launchd, the Mac app. |
| `packages/web` | React dashboard (Vite, Tailwind, React Query). |
| `py/requirements.txt` | Pinned Python libraries, installed by `th setup` into `.venv/` (gitignored). |

- **Node 26** runs the TypeScript directly; there is no build step except the dashboard.
- **Data:** `~/Library/Application Support/travel-hub/` (`TH_DATA_DIR` overrides). On the owner's Mac that folder is a link into a private repo where it is gitignored. Never in this repo.
- **Secrets** (ntfy topic, later a SerpApi key) live in the macOS Keychain under the service `travel-hub`.
- **Port:** the local server listens on `127.0.0.1:5210`; the Vite dev server on 5211.

## Data sources

All free. Each provider sits behind one interface so a broken one can be swapped.

| What | Source | Notes |
|---|---|---|
| Flights | [`fli`](https://github.com/punitarani/fli) (PyPI `flights`): Google Flights' own, unofficial API | `--format json`. Prices are the total for all passengers. Google ignores the checked-bag filter, so bag fees come from the trip's per-airline table. |
| Stays | [`stays`](https://pypi.org/project/stays/): Google Hotels' own, unofficial API | `display_price` is Google's nightly price, usually before taxes and fees. Returns hotels, resorts and vacation rentals. 25 results at most per search. |
| Fallback (M2) | SerpApi free plan (250 searches a month) | Only if `fli` or `stays` breaks. The owner creates the account; the key goes in the Keychain. |
| Airbnb (M2) | `pyairbnb`, unofficial | Saved listings only. |
| Offers (M2) | Recorded through MCP by Claude; page-change watch on the offer's page | Dive courses, fun dives, tours. |

The unofficial libraries can break when Google or Airbnb change things. A failed check records an error on the watch and raises one alert after three failures in a row; it never deletes history.

## Data model

Money is integer cents. Dates are `YYYY-MM-DD`; times are ISO strings in UTC except flight times, which are local to the airport as the provider gives them.

**Watch core (`packages/watch`)**

- `watches`: `id`, `namespace` (the layer that owns it: `travel`), `kind` (the provider: `flight`, `stay`), `label`, `params` JSON, `owner_ref` (layer-defined, e.g. `trip:3/leg:out`), `interval_minutes`, `target_cents`, `min_drop_cents`, `min_drop_pct`, `active`, `created_at`, `last_checked_at`, `next_check_at`, `last_error`, `consecutive_errors`.
- `checks`: one row per run of a watch: `status`, `provider`, `error`, `series_count`, timings.
- `observations`: one price for one **series** of a watch at one time. A watch can track many series; for a flight watch a series is `SEA-LIS-2030-05-04`, for a stay watch `hotel-key|2030-05-04|2030-05-11`. Columns: `watch_id`, `check_id`, `series`, `observed_at`, `price_cents` (null when nothing is available), `currency`, `detail` JSON (the best option's facts), `url`.
- `series`: the latest, lowest and highest price per (watch, series), kept current on every observation so lists are fast.
- `alerts`: `namespace`, `watch_id`, `series`, `kind` (`new_low`, `below_target`, `trip_best`, `watch_error`, later `summary`), `title`, `message`, `data` JSON, `created_at`, `notified_at`, `notify_error`, `dismissed_at`.
- `settings`: key/value.

**Travel layer (`packages/core`)**

- `trips`: `id`, `slug`, `name`, `status` (`planning`, `booked`, `done`, `archived`), `spec` JSON, `notes`, timestamps, and the last ranking's best total for the `trip_best` alert.
- A trip's `spec`:
  - `travelers` (adults) and `currency`.
  - `legs`, in order: `id`, `label`, `from` and `to` (lists of airports), `dates` (`from`..`to`, inclusive), `max_stops`.
  - `stays`: `id`, `label`, the search `query` (e.g. a town), `after_leg` and `before_leg` (the stay runs from the first leg's arrival to the next leg's departure), `min_nights`, `max_nights`, `min_rating`, `min_stars`, `shortlist` (hotel keys; if set, ranking uses the cheapest shortlisted hotel), and `ground`: the cost for the whole party of getting between each airport and the stay, each way (e.g. a ferry).
  - `home_ground`: an extra cost per final arrival airport (e.g. a longer drive), with a note.
  - `gap_notes`: per leg, why nothing is priced between it and the next leg (e.g. staying with family). Without one, the ranking says those nights aren't priced.
  - `gap_places`: per leg, a place name for those unpriced nights, so options read "5 Lisbon · 3 Porto".
  - Per stay: `ground_notes` (how you get from each airport), `tax_pct` and `tax_note` (taxes and fees as a % of the hotel price), `food_per_day_cents` (party food per day where meals aren't included; breakfast-only counts 75%), and `hotels` (per hotel key: `meals` all_inclusive, breakfast or none, plus a note). Google's data doesn't say what a rate includes, so planning sessions research it and record it with `set_hotel_info`; hotels not checked count as room only unless the name says all-inclusive.
- **Ranking (2026-12-07):** the whole-trip cost adds transfers, taxes and food to flights, bags and the hotel; each stay picks the hotel that's cheapest all in. Options sort by cost per night away (total ÷ nights from the first flight to the last landing) or by total. A cost-by-length table shows the cheapest option of each length and what one more night costs. Filters are by days: leave between, home by, origin and nonstop. Trip alerts still track the cheapest total.
- **Layovers (2026-12-08):** fares with a layover over 8 hours are skipped by default. A trip or a leg can set `max_layover_hours` (null for no limit); `search_flights` takes the same option.
  - `bag_fees`: per airline code, cents per traveler per flight for what the fare leaves out (e.g. a carry-on on a basic fare).
  - `alerts`: `min_drop_cents` and `min_drop_pct` for the trip's watches.
- Saving a trip creates or updates its watches: one `flight` watch per leg (every from × to × date as series) and one `stay` watch per stay (one search per possible check-in date).

## Checks and alerts

- `th check` runs every due watch (`next_check_at <= now`). launchd runs it every 30 minutes; a run that finds nothing due exits at once. launchd also runs it after the Mac wakes, so checks pause during sleep and catch up after.
- Default intervals: flights every 6 hours, stays every 12 hours. Calls to Google are spaced out (about one a second).
- **Rules,** per series after each check:
  - `new_low`: below the series' previous low by at least `min_drop_cents` ($15) and `min_drop_pct` (3%). The first observation of a series never alerts.
  - `below_target`: the watch has a target and the price crosses below it.
- **Trip rule:** after a run that touched a trip, the trip is re-ranked. `trip_best` fires when the cheapest whole trip drops by the same thresholds, or when a different combination becomes the cheapest.
- **Notify:** one ntfy push per run that summarizes every alert it raised (title, then a line per alert), so a run with ten new lows is one notification. The ntfy topic is random and kept in the Keychain. Pushes go to `https://ntfy.sh` unless `TH_NTFY_SERVER` says otherwise. Notifying never blocks recording: a failed push is kept on the alert and retried next run.

## Whole-trip ranking

For each trip, from the latest observation of every series:

1. For every leg, the cheapest option per (from, to, date): total fare, airlines, stops, departure and arrival times.
2. Every combination of one option per leg where each leg leaves on or after the previous one arrives. Across a stay, the next leg may leave from any airport the stay has a `ground` cost for; without a stay between them, it must leave from the airport the last one arrived at.
3. Nights at each stay = next leg's departure date − previous leg's arrival date, kept within `min_nights`..`max_nights`. The stay's price is the cheapest shortlisted hotel (or the cheapest hotel meeting the rating and star filters) for that check-in and check-out: Google's nightly price × nights.
4. Total = fares + bag fees (per airline, per traveler, per flight segment) + ground costs both ways + stays + `home_ground`.
5. Sorted by total. The API and MCP return the top options with a full breakdown, plus the best total per departure date and origin (the trip's date grid).

Missing prices make a combination incomplete; it is shown with what's missing rather than silently dropped from the grid.

## MCP tools

Over stdio (`th mcp`), registered once with `claude mcp add --scope user`. Results are JSON; money is cents.

- **Live search (no watch needed):** `search_flights` (routes × dates, with stops and airline filters), `flight_dates` (cheapest fare per day across a window, for comparing dates), `compare_destinations` (cheapest fare per destination from one or more origins over a window), `search_stays` (a place and dates, with filters), `stay_details` (rooms and rates for one hotel), `find_airports`.
- **Trips:** `list_trips`, `trip_overview` (spec, watches, latest prices, ranking), `save_trip` (create or update from a spec; creates its watches), `set_hotel_info` (meals and a note for one hotel), with ranking options on `trip_overview` (leave and home days, sort, a specific hotel, origins, nonstop).
- **Watches:** `list_watches` (every watch with latest, low and target), `price_history`, `set_target`, `pause_watch`, `check_now`.
- **Alerts:** `list_alerts`, `dismiss_alert`, `notify_test`.

## Dashboard

Local at `http://127.0.0.1:5210`, and in a Mac window (`Travel Hub.app`, one Swift file like Finance Hub's). Light and dark mode, phone widths too.

- **Trips:** each trip's cheapest options, with the breakdown; the date grid (total by departure date and origin); each leg's latest prices per date; the stays comparison (hotel × check-in date); recent alerts.
- **Watches:** every watch across all kinds, with last check, latest, low, target and errors. Opens a price-history chart per series.
- **Alerts:** newest first, dismissable.
- **Settings:** ntfy setup (topic, subscribe link, test push), schedule status, Python helper status.

## Milestones

Each ends at a checkpoint where the owner uses it.

1. **M1: watching and dashboard.** Watch core, flight and stay providers, trips and their watches, ranking, ntfy alerts (`new_low`, `below_target`, `trip_best`, `watch_error`), the MCP tools above, launchd, the dashboard and the Mac app, then a `ui-qa` quality pass. Checkpoint: choosing and booking the first trip's flights with it.
2. **M2: more sources.** SerpApi fallback, Airbnb listings, offers recorded through MCP with page-change watches, a weekly summary push, another quality pass.
3. **Later, each approved separately:** activities and schedules (free time, transport), an offline trip guide, open-ended discovery (a rough month but no destination yet), cruises, a public demo on synthetic data, and moving the watch core into a shared package for a retail price tracker.

## When the plan is wrong

Build what this says. If something here turns out wrong or impossible, make the smallest change that keeps the design's intent, note it under Decisions in the project note with the date and reason, and mention it to the owner.
