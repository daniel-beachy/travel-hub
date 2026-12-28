# Travel Hub: plan

The agreed design and build plan. Build from it milestone by milestone. The project note (path in `CLAUDE.md`) holds the short version and the status.

## What it is

A local hub that helps plan trips around the best deals:

1. **A planning toolkit for Claude.** Planning sessions run elsewhere (in the owner's private notes folder) and call the hub's MCP tools for anything it can do: live flight and stay searches, cheapest-date grids, comparing dates and places, whole-trip costs.
2. **A price watcher.** Watches flights, stays and (later) rentals, courses and pages on a schedule, keeps the history, and pushes alerts when something is worth acting on.
3. **A dashboard** in a Mac window: ranked whole-trip options, date grids, price history, stays, alerts.
4. **The agency's office (2026-12-15).** A team of scheduled Claude runs works each trip like professional travel agents: it keeps the trip's brief current, researches deals and value, plans days full of fun with room to rest, learns the owners' style and logs each trip. The hub records their runs, findings and questions, shows them on an agency desk, and watches its own health. See "The agency".

Public code, private data. One person uses it; there are no accounts.

## Architecture

Same shape as Finance Hub (`~/projects/finance-hub/docs/APP.md`):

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
| Airbnb | Not built (2026-12-18) | `pyairbnb` gets in by posing as Chrome to pass Airbnb's bot checks. Use `search_stays` with `property_type: VACATION_RENTALS`. |
| Offers | Recorded through MCP by Claude; page-change watch on the offer's page (`watch_page`, 2026-12-18) | Dive courses, fun dives, tours. |

**Google's own signals (2026-12-12).** `py/th_py.py` runs `fli flights` and `stays search` exactly like their CLIs, but keeps what the libraries read from Google and then drop: Google Flights' typical price range, usual price and price history for the route and season (`price_insights`), and each hotel's "N% less than usual" badge (`deal_pct`, which `stays` declares but never parses), its nightly price with taxes and fees, and its Maps id. If anything in it fails it prints the library's own output unchanged.

The unofficial libraries can break when Google or Airbnb change things. A failed check records an error on the watch and raises one alert after three failures in a row; it never deletes history.

## Data model

Money is integer cents. Dates are `YYYY-MM-DD`; times are ISO strings in UTC except flight times, which are local to the airport as the provider gives them.

**Watch core (`packages/watch`)**

- `watches`: `id`, `namespace` (the layer that owns it: `travel`), `kind` (the provider: `flight`, `stay`), `label`, `params` JSON, `owner_ref` (layer-defined, e.g. `trip:3/leg:out`), `interval_minutes`, `target_cents`, `min_drop_cents`, `min_drop_pct`, `active` (its trip wants it), `off_reason` (why it doesn't, e.g. every date it watches has passed), `paused` (the owner's own pause, which nothing else undoes; a watch runs when it is wanted and not paused), `created_at`, `last_checked_at`, `next_check_at`, `last_error`, `consecutive_errors`.
- `checks`: one row per run of a watch: `status`, `provider`, `error`, `series_count`, timings.
- `observations`: one price for one **series** of a watch at one time. A watch can track many series; for a flight watch a series is `SEA-LIS-2030-05-04`, for a stay watch `hotel-key|2030-05-04|2030-05-11`. Columns: `watch_id`, `check_id`, `series`, `observed_at`, `price_cents` (null when nothing is available), `currency`, `detail` JSON (the best option's facts), `url`.
- `series`: the latest, lowest and highest price per (watch, series), kept current on every observation so lists are fast.
- `series_targets` (2026-12-12): per-series tripwires: `watch_id`, `pattern` (an exact series or a `prefix*`), `target_cents`, `note`. An exact match beats the longest prefix, which beats the watch's own target.
- **Today** is the owner's day, not the UTC one: `today(deps)` in `core/dates.ts` (the computer's time zone; tests and the demo set `deps.timeZone`), and `todayPlus()` in the dashboard. Timestamps stay in UTC.
- `alerts`: `namespace`, `watch_id`, `series`, `kind` (`new_low`, `below_target`, `deal`, `trip_best`, `watch_error`, `agent_push`, later `summary`), `title`, `message`, `data` JSON, `created_at`, `notified_at`, `notify_error`, `push_skipped` (why it was recorded but deliberately not pushed), `dismissed_at`.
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
  - `alerts.push` (2026-12-12): `all` (default) or `important`, which records new lows and deals without pushing them; only targets, `trip_best` and failing checks reach the phone. `urgent` (2026-12-28, `core/urgent.ts`): only an agent's own push, a finding that becomes `urgent` (pushed as `urgent_finding` when it is saved) and a check that has failed for a full day; everything else is recorded with `push_skipped`. The trip page sets it.
  - `alerts.deal_pct` (2026-12-12): how far under the usual price raises a `deal` alert (default 30; null turns deal alerts off).
  - Per stay, `food_note`; per hotel in `hotels`, also `ground` (transfer cost each way for the party, overriding the stay's) and `daily_local_cents` with `daily_local_note` (a daily cost of staying there, e.g. taxis into town).
- `hotel_profiles` (2026-12-12): research on one hotel, shared by every trip: `key`, `name`, `profile` JSON (`offerings`, `pros`, `cons`, `bed`, `location`, `notes`, `links`). Every hotel also gets links to Google Hotels photos, Google Maps and a TripAdvisor search, so photos and reviews are a click away.
- Agency tables (2026-12-15): `agent_runs` (role, trip, trigger, model, session link, weekly-limit percent at start and end, summary, counts), `findings` (stable `key`, kind, title, Markdown detail, `action` for the owner, priority, `due_on`, `value_cents`, links, status new/seen/accepted/done/dismissed/snoozed), `questions` (with choices, answer, who answered, when a run folded it into the brief), `team_notes` (the owner's "Tell the team" notes, with the run's reply), `hotel_picks` (per trip and stay: the team's best-value hotel, headline, reasoning, 0–10 score and a value ranking).
- Trip `folder` (2026-12-15): the trip's notebook folder under the trips root (`TH_TRIPS_DIR`, or the folder above the data folder's link target). Default: a folder named like the slug, or one whose `travel-hub-trip.json` names the trip.
- Saving a trip creates or updates its watches: one `flight` watch per leg (every from × to × date as series) and one `stay` watch per stay (one search per possible check-in date).

## Checks and alerts

- `th check` runs every due watch (`next_check_at <= now`). launchd runs it every 30 minutes; a run that finds nothing due exits at once. launchd also runs it after the Mac wakes, so checks pause during sleep and catch up after.
- Default intervals: flights every 6 hours, stays every 12 hours. Calls to Google are spaced out (about one a second).
- **Rules,** per series after each check:
  - `new_low`: a price never seen before, at least `min_drop_cents` ($15) and `min_drop_pct` (3%) below the low that last alerted, or below the baseline's if none has (so a slow slide counts once it adds up). A series' first three prices, not counting checks that found none, are its baseline and never alert (2026-12-12; before, new dates entering a window pushed a burst of "new lows").
  - `below_target`: the price is at or below the series' target (a series tripwire, else the watch's target). Once per target, also when the price was already there; again only after a real price above it. Tripwires fire on every series, including hotels off the shortlist.
- **Deal ratings (2026-12-12):** every fare and hotel price is rated `great`, `good`, `typical` or `high` (or `unknown`), with `under_usual_pct` and a one-line reason. The basis, in order: Google's signal (the route's typical range for that time of year; a hotel's "less than usual"), the series' own history once it has 5 prices, then nearby dates (never "great" on nearby alone). Ratings show in `trip_overview`, `changes_since`, the dashboard and the text of new-low and target alerts.
- **Deal alerts (2026-12-12):** after a check, any hotel that meets the stay's rating and star filters (shortlisted or not) and any fare at least `alerts.deal_pct` under its usual price raises a `deal` alert: the deepest per hotel or route, at most 5 per check, and not again within 7 days unless it drops further.
- **When searches fail (2026-12-28):** each check records which of its searches failed (`checks.failed`). Prices those would have refreshed stand, with their age, for two days or three checks, whichever is longer; then they leave the totals, ratings and lists (a fare goes to `missing_prices`). A hotel that a working search no longer lists goes at once. While searches are failing the `trip_best` baseline isn't raised or first set, unless they have failed for longer than prices are kept. Health names the failed searches and warns after three checks in a row with some.
- **A hotel the search misses (2026-12-28):** a shortlisted hotel that isn't among a search's results is looked up on its own, but only for two adults: the lookup has no option for the party's size. For other parties it has no price on those dates, and the check's log says so.
- **A changed trip isn't a price drop (2026-12-28):** when travelers, stops, layover limit, usable times or currency change, that watch starts over (`watches.prices_from`): latest, low, high and count are cleared, and ratings, `changes_since` and `price_history` leave out older prices, which stay on record. More dates, airports or shortlisted hotels reset nothing. Any change to the spec, a booking, or a hotel ruled out or back in takes the trip's total at the stored prices as the new `trip_best` baseline. A check that was running while the search changed is dropped.
- **Trip rule:** after a run that touched a trip, the trip is re-ranked. `trip_best` fires when the cheapest whole trip drops by the same thresholds, or when a different combination becomes the cheapest.
- **Notify:** one ntfy push per run that summarizes every alert it raised (title, then a line per alert), so a run with ten new lows is one notification. The ntfy topic is random and kept in the Keychain. Pushes go to `https://ntfy.sh` unless `TH_NTFY_SERVER` says otherwise. Notifying never blocks recording: a failed push is kept on the alert and retried next run. Alerts with `push_skipped` set are never pushed.
- **Health (2026-12-15):** each watch is `ok`, `warn`, `bad` or `paused`: a failed check, a late watch (over twice its interval), or a check returning 40% fewer results or prices than the median of its previous ten, scaled to the searches it made (days that are over aren't searched). Two low checks in a row raise one `results_drop` alert a day. Agent runs are flagged when a trip's daily lead run is late, a run failed or one never finished.
- **Agent pushes (2026-12-12):** `send_push` (MCP) and `th notify send` send one push written by Claude (for the daily deal-watch run) through the same ntfy topic, without the agent touching the Keychain. Each is recorded as an `agent_push` alert; at most 12 a day.

## Whole-trip ranking

For each trip, from the latest observation of every series:

1. For every leg, the cheapest option per (from, to, date): total fare, airlines, stops, departure and arrival times.
2. Every combination of one option per leg where each leg leaves on or after the previous one arrives. Across a stay, the next leg may leave from any airport the stay has a `ground` cost for; without a stay between them, it must leave from the airport the last one arrived at.
3. Nights at each stay = next leg's departure date − previous leg's arrival date, kept within `min_nights`..`max_nights`. The stay's price is the cheapest shortlisted hotel (or the cheapest hotel meeting the rating and star filters) for that check-in and check-out: Google's nightly price × nights.
4. Total = fares + bag fees (per airline, per traveler, per flight segment) + ground costs both ways + stays + taxes + food + `home_ground`. Taxes use Google's nightly price with taxes where it gave one (`taxes_source: google`), else the stay's `tax_pct`. A hotel's own transfer and daily costs count when picking the stay's cheapest hotel.
5. Sorted by total. The API and MCP return the top options with a full breakdown, plus the best total per departure date and origin (the trip's date grid).
6. **Tiers (2026-12-15):** the best whole trip again with only all-inclusive hotels, only breakfast-included and only room-only (which includes hotels whose plan isn't researched), plus a "Best value" tier priced at the team's pick for each stay. One cheap hotel winning every combination no longer hides the other ways to do the trip.

Missing prices make a combination incomplete; it is shown with what's missing rather than silently dropped from the grid.

## MCP tools

Over stdio (`th mcp`), registered once with `claude mcp add --scope user`. Results are JSON; money is cents.

- **Live search (no watch needed):** `search_flights` (routes × dates, with stops and airline filters), `flight_dates` (cheapest fare per day across a window, for comparing dates), `compare_destinations` (cheapest fare per destination from one or more origins over a window), `search_stays` (a place and dates, with filters), `stay_details` (rooms and rates for one hotel), `find_airports`.
- **Trips:** `list_trips`, `trip_overview` (spec, watches, latest prices with deal ratings, ranking, shortlisted hotels with profiles and links, `deals_off_shortlist`), `save_trip` (create or update from a spec; creates its watches), `set_hotel_info` (a hotel's profile: offerings, pros, cons, bed, location, notes, links; and per trip and stay: meals, a note, transfers, daily costs), with ranking options on `trip_overview` (leave and home days, sort, a specific hotel, origins, nonstop).
- **Readiness (2026-12-28):** `trip_readiness` (what's left to settle besides bookings), `answer_readiness`, `save_entry_rule` (what a country's official page says).
- **Packing (2026-12-28):** `trip_packing` (the list, what's offered, what was left out), `update_packing` (tick, take, decline, add; bags, laundry, activities), `packing_debrief`, `packing_setup` (which files, and the owner's answer to a proposed change).
- **Watches:** `list_watches` (every watch with latest, low, target and series tripwires), `price_history`, `set_target` (a watch's target, or a tripwire on one series or a `prefix*`, with a note), `pause_watch`, `check_now`.
- **Watching for Claude:** `changes_since` (everything the watches recorded since a time: new lows, moves, new and gone prices, top deals, alerts, with hotel cards), also `th changes --since`; `send_push`, also `th notify send`.
- **Alerts:** `list_alerts` (with `pushed` and `push_skipped`), `dismiss_alert`, `notify_test`.
- **The agency (2026-12-15):** `agency_work` (is there anything to do?), `agency_context` (everything a run needs in one call), `start_run` and `finish_run` (with the weekly-limit percent at each end), `save_finding`, `update_finding`, `ask_question`, `answer_question`, `handle_note`, `set_pick`, `hub_health`.
- **Pages (2026-12-18):** `watch_page` (watch a page's prices or chosen words; changes raise `page_change`, recorded but not pushed).
- **Bookings and feedback (2026-12-17):** `save_booking` (record, change or cancel a booking), `trip_plan` (bookings by day, the fit check, deadlines, the readiness list), `save_hotel_feedback` (an owner's verdict on a hotel); `set_hotel_info` also takes `refundable_pct` and `refundable_note`, and `trip_overview` shows what's booked, the fit check and each hotel's verdicts.

## Dashboard

Local at `http://127.0.0.1:5210`, and in a Mac window (`Travel Hub.app`, one Swift file like Finance Hub's). Light and dark mode, phone widths too.

- **Agency desk (the front page, 2026-12-15):** Needs you (findings with an action and open questions, answered in place), each trip's latest (brief written or not, the lead run's summary, findings), Coming up (deadlines and trip starts), Tell the team, health at a glance, and the team's week with what each role used of the weekly limit.
- **Health:** every watch's level, reasons and last 20 checks' result counts; the agent runs' problems.
- **Trip page tabs:** Prices (below), Bookings (the fit check, each booking with its confirmation and free-cancellation deadline, the trip day by day; 2026-12-17), Packing (2026-12-28), Plan & research (brief, journal, bookings, presentations, research notes rendered from Markdown, trip notes), Team (findings, questions, notes, runs). A hotel's details row also holds each owner's verdict buttons (love, like, maybe, no) and note.
- **Presentations (2026-12-28):** every trip's presentations, archived trips' too: the trip with the newest page first, newest first within it (`GET /api/presentations`, `allPresentations` in `core/notebook.ts`). Each opens as it does from its trip. On a phone it's a button on the Trips page.
- **Trips:** each trip's tiers ("Ways to do this trip"), its cheapest options, with the breakdown, deal marks and photo and map links for each hotel; the date grid (total by departure date and origin); each leg's latest prices per date; the stays comparison (hotel × check-in date, coloured by deal rating, with a details row per hotel: links and saved research); fares coloured the same way; recent alerts.
- **Watches:** every watch across all kinds, with last check, latest, low, target and errors. Opens a price-history chart per series.
- **Alerts:** newest first, dismissable; says when an alert was held back from the phone and why.
- **Settings:** ntfy setup (topic, subscribe link, test push), schedule status, Python helper status.

## Milestones

Each ends at a checkpoint where the owner uses it.

1. **M1: watching and dashboard.** Watch core, flight and stay providers, trips and their watches, ranking, ntfy alerts (`new_low`, `below_target`, `trip_best`, `watch_error`), the MCP tools above, launchd, the dashboard and the Mac app, then a `ui-qa` quality pass. Checkpoint: choosing and booking the first trip's flights with it.
2. **M2: more sources.** SerpApi fallback, offers recorded through MCP with page-change watches, a weekly summary push, another quality pass.
3. **Agency A (2026-12-15): the office.** Tiers, the health page and `results_drop` alerts, the agency tables and MCP tools, the agency desk, the trip page's Plan & research and Team tabs; quality pass.
4. **Agency B: the team.** Role instructions in the owner's notes (folding in the daily deal watch), the scheduled lead, weekly review and debrief tasks (registered with Mac Hub), the interview and debrief recipes, the brief and journal templates, the style profile, the usage budget.
5. **Agency C (2026-12-17):** bookings with booked parts fixed in the ranking, like-for-like alerts against a booked stay, refundable vs lowest price, the owners' hotel feedback, the plan and fit check (below). **Agency D (2026-12-18):** the private offline trip guide (below).
6. **Later, each approved separately:** activities and schedules (free time, transport), open-ended discovery (a rough month but no destination yet), cruises, a public demo on synthetic data, and moving the watch core into a shared package for a retail price tracker.

## The agency

Approved 2026-12-15. Shapes follow Finance Hub's advisor plan, so both hubs work alike.

- **The team:** scheduled Claude tasks on the owner's plan, on this Mac. A **trip lead** runs daily for each trip being planned: it calls `agency_context`, reads the brief and journal, checks `changes_since` its last run and the deadlines, decides whether there's real work, and hands it to **specialists** as subagents (deals, lodging, activities, logistics, itinerary check). A **weekly review** does a deeper research pass and writes the weekly digest. Lifecycle runs: an **interview** session that writes the brief with the owners, the pre-trip checkup, and a **debrief** two days after return that updates the journal and the style profile.
- **Is there anything to do? (2026-12-28)** Runs start on the clock, so the hub works out in code whether a run has work (`core/work.ts`), and a run asks `agency_work` before it loads anything else. Per trip: `full` (since the last full run: a target or deal that still stands, a price that beats a booking, a fare or stay on the best options' dates that moved 10% and $50, a new note, answer or booking, a "no" to the best-value pick; or a deadline within 7 days, a watch that isn't healthy, 7 days without a full run), `light` (none of those, flights still watched) or `none` (nothing at all: finish `quiet` at once). A question waiting on the owner isn't work. "Preferred dates" are those of the cheapest options per night and in total and of the team's pick, at the last full run and now; each price is compared only with itself. Runs record `work` in `start_run`/`finish_run`; only a trip lead's or weekly review's `full` run that didn't fail resets the count. `th agency work` shows it and changes the limits; the Health page shows it too.
- **Waking:** on the clock, not hourly. The hub's free checks (every 30 minutes) are the watchers; a price move that may vanish within a day is what should wake a run early. The team marks those moves with tripwires (targets). With `th agency wake on`, a `below_target` alert on a planning trip makes the scheduled check start a trip lead run through the `claude` command line (`claude -p` in the trips folder, a fixed tool allowlist, output in `logs/wake-<run>.log`), recorded first as an `urgent` run so a cooldown (12 hours per trip) holds even if it fails. Off by default; it needs the command line signed in to the owner's plan. Those runs don't show in the Claude app, only on the desk.
- **Memory:** the trip's `brief.md` and `journal.md` and a travel style profile live in the owner's private notes; the hub holds runs, findings, questions, notes and picks. Instructions for each role live with the notes too, not in this repo.
- **Reaching the owner:** a Mac Hub alert only when there's a decision or a booking; a phone push only if a price may vanish within a day; a weekly digest.
- **Usage:** every run records the weekly-limit percent at its start and end (the app's usage tool), and the desk shows the week's total by role. Start generous and trim from the numbers.

## Agency C: bookings, booked-stay alerts, refundable prices, the owners' feedback

Started 2026-12-17, when the first hotel was booked.

- **Bookings** live in the hub (`bookings` table, one row per booking, per trip): kind (flight, stay, car, transfer, activity, other), title, local start and end (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM` at that place), confirmation, provider, link, contact, all-in price paid, free-cancellation deadline, notes; a flight names its leg, airports, airline and flight numbers; a stay names its spec stay, Google hotel key and meal plan. A ticket that covers several legs is one row per leg, with the price on the first. Cancelled bookings stay on record. Claude records them (MCP `save_booking`) from the confirmation email; the trip's `bookings.md` in the owner's notes keeps the long form.
- **Other currencies (2026-12-28):** a booking paid in another currency than the trip's counts only at `trip_price_cents`, what it came to in the trip's currency. Without it the booking isn't in any total, raises no `beats_booking` and shows as a to-do in the fit check. The hub never converts.
- **Booked parts are fixed in the ranking.** A booked leg prices at its booked flight and a booked stay at its hotel, dates and price paid (taxes included), so whole-trip totals and `trip_best` alerts follow only what's still open, and the cheapest options are the ones that fit the bookings.
- **Like-for-like alerts while a stay can be cancelled.** The stay's watch keeps recording every hotel and date. Until the free-cancellation deadline, a `beats_booking` alert fires when a hotel on the same dates and meal plan (or the plans the booking lists), not ruled out by the owners, would cost less than what was paid by at least the booking's margin (default $50), counting estimated taxes and, for a refundable booking, the hotel's refundable premium where known. The booked hotel itself counts (rebook it cheaper). It repeats for a hotel only if the price falls further. The watch's other alerts (new lows, deals, targets) stay on record but don't push. The same goes for a booked flight's watch. On a trip set to `booked`, a stay's watch stays on through its booking's last day of free cancellation and then switches itself off; the other price watches are off. A `beats_booking` alert can wake the team early like a tripwire.
- **Refundable vs. lowest.** Google's lowest rate is usually non-refundable. Research records per hotel how much more its free-cancellation rate costs (`refundable_pct`, with a note), and a stay marked `refundable: true` prices each hotel with that premium where known and says where it isn't.
- **The owners' feedback** lives on the hotel's profile, apart from Claude's pros and cons, kept across trips: per person a verdict (love, like, maybe, no) and a note, from the dashboard's hotel details or saved by Claude (`save_hotel_feedback`, e.g. from a presentation's votes). A "no" from either rules the hotel out of rankings, tiers, deal alerts and `beats_booking`; "love" shows as a mark.
- **The plan and fit check** (MCP `trip_plan`, the trip page's Bookings tab): the bookings by day, each night's lodging, and checks: legs and stays not booked yet (with the date the bookings imply), a flight landing after check-in day or leaving before check-out (paid nights lost), nights with nowhere to stay (unless the spec says why), overlapping stays, connections between different airports with nothing between them, timed bookings that overlap, and free-cancellation deadlines coming up.

## Trip readiness (2026-12-28)

What ruins trips besides prices, as one list per trip (`core/readiness.ts`; the Bookings tab's "Ready to go?"; MCP `trip_readiness`, also in `trip_plan` and `agency_context`). Whether bookings fit together stays with the fit check.

- **Worked out, not typed in.** Code builds the items from the trip's airports, dates, travelers and bookings: each passport, entry form or visa per country, names on tickets, insurance within the insurers' window, rides between airport and stay, checked bags in the price, time zones and clock changes. Each has a status (`open`, `ok`, `not_needed`), who it's for, a due date and its sources. `waits` marks one with nothing to do until something is booked or priced.
- **Answers** (`readiness_answers`) keep what they answered. Later dates, another country or a new ticket open the item again. The owners tap one, or Claude records what they said with `answer_readiness`.
- **Passports:** the hub asks only whether one is valid past a date, and keeps that date. Never a number or an image; a note that looks like one is refused. A flight that touches another country has `ready_to_book: false` until every passport is confirmed.
- **Country rules** (`core/entryRules.ts`) name an official page and the day it was read. The hub ships three, for US passports: the Schengen area, the UK and Canada. Claude records others, or a fresh reading, with `save_entry_rule`; the newest reading wins. A rule that's missing or was read over six months ago makes its items say "Check this", never ok, unless whoever answers has read the rule themselves. Another passport country is set with `set_people`. Rules can't be told for people on different passports.
- **Findings:** an open item due within 14 days, or overdue, becomes a finding, and closes when it's settled. "Done" on the finding settles the item. They don't count as work for a scheduled run: they wait for the owner.
- **Not covered:** countries you only change planes in, and rules for children.
- **Airports** (`core/airports.ts`): country and time zone per code, generated by `scripts/make-airports.py` from the `airportsdata` package (MIT).

## What to pack (2026-12-28)

A list per trip, worked out in code (`core/packing.ts`; the trip's Packing tab; `docs/PACKING.md` has the file format, `docs/examples/` a made-up pair).

- **The owner's files** (`packing.md` and `gear.md` in the trips folder; paths in `settings`) are read through `notebook.shared` and never written. `core/packingFiles.ts` parses them: plain lists work, brackets add amounts and conditions.
- **Nothing goes quietly.** What a trip doesn't seem to need is under "left out" with the reason. "Want to bring these?" offers every optional thing on every trip: the "Consider" part and all gear that isn't on the list. What suits the trip comes first; none is ever dropped, not even for going unused.
- **Facts:** nights from bookings, else the cheapest trip now, else the widest window; countries; activities guessed from the trip's name, notes and booked activities, or set by the owner; bags from `bag_note`, or set by the owner; laundry counts five nights.
- **Weather** (`core/weather.ts`, `trip_weather`): Open-Meteo, no key, non-commercial. Refreshed after each price check: the same dates in the last five years once per place, and the forecast twice a day for days within ten. Every line says which it is. Unknown weather leaves nothing out.
- **Problems beside an item** name an official page and the day it was read (FAA, TSA), or say "Check this" when it depends on the country.
- **Learning:** `packing_trips.debrief` keeps what was brought, unused and missed, with the kind of trip (climate and activities). Trips are alike when they share one of those. A missed item joins the lists of trips alike; one unused on the last three alike is asked about. Changes to the file are proposals (`packing_proposals`): a yes changes the hub's lists at once, and the file when its owner edits it.
- **Not covered:** one list per trip, not one per traveler.

## Agency D: the offline trip guide

One HTML file per trip for the owner's phone, made from the bookings, the day plan, the airport transfers and the trip folder's `guide.md`. It holds confirmation numbers, so it is never published.

- **Plain on purpose:** no scripts and nothing loaded from outside, because phone file previews may run neither. Sections fold with `<details>`; phone numbers are call links.
- **`guide.md`:** `## YYYY-MM-DD · Title` sections join that day; other `##` sections become reference pages. Raw HTML shows as text.
- **Where it goes:** `th guide <trip>` writes it to the private data folder, and the Bookings tab opens it. `th guide sync on` keeps booked trips' guides in a synced folder (iCloud Drive by default), refreshed by the scheduled check; a guide already there is kept up to date even when nothing is booked any more. Off by default; the owner turned it on 2026-12-20.

## Leg time limits

A leg's `depart_after` and `arrive_by` (per airport, local "HH:MM") leave out flights that can't be reached from the stay. Like the layover limit, they apply in the watch and again when older checks are ranked.

## Next: work that needs no input (agreed 2026-12-20)

Saved for unattended cloud sessions. Everything here uses made-up data only; a clone has no real data, and none may be added. Pushing to `main` and publishing the demo are fine once `npm run check` passes.

1. **The public demo.** The whole dashboard on GitHub Pages, running in the browser on made-up data.
   - Copy Finance Hub's pattern (public repo `daniel-beachy/finance-hub`, `docs/APP.md`): `createApp(deps)` runs inside the page on sql.js, behind one switch in `packages/web/src/api.ts` and a `VITE_MODE=demo` build flag; the clock is pinned to the demo data's last day; a Pages workflow builds it.
   - A seed script builds the demo database from code. Invent the people, trips, dates, bookings and prices: don't adapt anything from the owner's trips, including the ones these docs hint at. Include one trip still being planned (weeks of price history, deals, hotel tiers, verdicts), one that's booked (bookings, fit check, day plan, guide) and one that's finished, plus agency runs, findings, questions and a brief and journal.
   - Live searches, checks and pushes are switched off in the demo and say so. The normal build must contain no demo code.
   - Done when every page works on the demo with no console errors, has had a `ui-qa` pass at desktop widths in light and dark, and the public link has been opened and checked.
2. **A Presentations tab.** Done (2026-12-28): the page is described under Dashboard; the demo's two are drawn in `packages/server/demo/presentations.ts`, single files with every price read from the hub. Trip pages already open a trip's presentations. Add one page that lists them all by trip, newest first, and opens each one. Add two made-up ones to the demo.
3. **Design drafts, documents only:** Written (2026-12-28), waiting for the owner: `docs/drafts/activities.md`, `docs/drafts/discovery.md`, and `docs/drafts/price-tracker.md` (is a retail price tracker worth building? No). The brief was: activities and schedules first, then open-ended discovery ("where should we go?"). Each says what it does, its data model, free data sources checked, and the questions for the owner. No code.

**How the demo works (2026-12-28):** `npm run build:demo` writes made-up data from code (`packages/server/demo/build.ts`, into the git-ignored `packages/web/demo-public/`) and builds the dashboard into `packages/web/dist-demo/`. The one switch is `DEMO` in `packages/web/src/api.ts`: the demo runs `createApp` in the page on sql.js (`src/demo/`), with the trips' folders in memory and the clock starting at the data's last moment (`lib/clock.ts`; dashboard code asks `nowMs()`, never `Date.now()`). Links to pages the API serves go through `docLink`. The three made-up trips are played through the hub's own code (`packages/server/demo/world.ts`): a simulated Google (`google.ts`, seeded, so the same seed gives the same file) answers its searches twice a day for eight weeks, and hotels are researched and booked on their days. Nothing the hub works out is typed in. `npm run check:demo` opens every page, allows no request beyond the demo's own files, and checks that the normal build has no demo code.

Needs Node 26 or newer. A Linux clone works (2026-12-28, checked by CI): Keychain, launchd, the Python tools and the Mac app aren't needed for any of this. Fix what stops `npm ci`, `npm run check` and `npm run build` there first.

**Not in this list: the interactive trip app.** The owner wants something closer to an app on the phone than the guide file. What it should do gets decided with them first, so don't design or build it unattended.

## When the plan is wrong

Build what this says. If something here turns out wrong or impossible, make the smallest change that keeps the design's intent, note it under Decisions in the project note with the date and reason, and mention it to the owner.
