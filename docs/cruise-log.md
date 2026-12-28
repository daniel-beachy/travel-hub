# Cruise log

Newest last. One line per event: `YYYY-MM-DD HH:MM UTC | lock, done or blocked | item | note`.

## Log

2026-12-28 03:06 UTC | lock | T1
2026-12-28 03:08 UTC | done | T1 | Checks, build and server already worked on Linux as they were; added a CI workflow (checks, build, and the server started with no data), green on main. Every page opened empty in Chromium with no errors. Subagents: none
2026-12-28 03:08 UTC | lock | B1
2026-12-28 03:11 UTC | done | B1 | A changed party, stops, layover limit, times or currency starts that watch's prices over; any change to a trip, a booking or a hotel's yes/no sets a new whole-trip baseline, so nothing alerts unless a price moved. Also drops a check that was running while the search changed. 7 tests that failed on the old code. The Watch page seen at 1440, 1024 and 375 px, light and dark. Subagents: none
2026-12-28 03:11 UTC | lock | B2
2026-12-28 03:15 UTC | done | B2 | Each check records which of its searches failed; the prices those would have refreshed stand, with their age, for two days, and the whole-trip baseline isn't raised or first set meanwhile. A hotel a working search no longer lists still goes at once. 6 of 7 new tests failed on the old code; the seventh is a guard. Subagents: none
2026-12-28 03:15 UTC | done | B3 | Built with B2, same code: after two days (or three checks) a fare goes to missing and out of the totals, ratings and lists; kept prices show their age on the trip page and in trip_overview, and Health names failed searches. The old-code run covered only B2's tests, not B3's three. Trip and Health pages looked at (1440, 1024 and 375 px, a mix of light and dark). Subagents: none
2026-12-28 03:15 UTC | lock | B4
2026-12-28 03:16 UTC | done | B4 | A booking can carry trip_price_cents, what it came to in the trip's currency; without it a foreign price is left out of totals and alerts, and the fit check asks for it. Prices show in their own currency on the Bookings tab. The new tests fail on the old code. Seen at 1024 px light and 375 px dark, the rest only checked for errors and overflow. Subagents: none
2026-12-28 03:16 UTC | lock | T12
2026-12-28 03:21 UTC | done | T12 | New tool agency_work and a work field in agency_context: none, light or full per trip, with reasons, worked out in code. Runs record it; the Health page shows it now and on each run; th agency work shows it and changes the limits. 19 tests: each reason, its boundary, and a price that moves back. Health page seen at 1440 px light and 375 px dark. Subagents: none
2026-12-28 03:21 UTC | lock | T2
2026-12-28 03:23 UTC | done | T2 | npm run build:demo builds the dashboard to run the hub's own API in the page on sql.js, with an empty database for now, folders in memory and a pinned clock. npm run check:demo opened every page with no errors and no requests beyond its own files, and found no demo code in the normal build. Next is T3, the made-up trips. Subagents: none
2026-12-28 03:25 UTC | lock | T3
2026-12-28 03:29 UTC | done | T3 | Three made-up trips (Athens and Crete being planned, northern lights booked, Cape Breton finished), played through the hub's own code against a seeded pretend Google: same seed, same data, 1.7 MB. Tests cover that and what each trip must show. check:demo opened 29 pages with no errors. Trip, bookings and trips pages looked at in a mix of 1440, 1024 and 375 px, light and dark; the guide and presentations weren't opened. Next is T4. Subagents: none
2026-12-28 04:06 UTC | lock | T4
2026-12-28 04:15 UTC | done | T4 | The demo has a team: 100-odd runs over eight weeks, findings, questions, notes with replies, a brief and journal per trip, research notes, and one health warning (a flight search that stopped answering). Every price in them is read from the hub on the day it "happens"; 5 new tests hold them to the prices and bookings. Also fixed on the real pages: "4 opens", wrapped dates in Coming up, trip tabs 2 px too wide on a phone. CI green. Desk, Health, Team and Plan pages opened at 1440, 1024 and 375 px, light and dark; about half of those screenshots looked at, all checked for overflow. Next is T5. Subagents: none
2026-12-28 04:15 UTC | lock | T5
2026-12-28 04:20 UTC | done | T5 | Price checks and links to outside sites are off in the demo and say so; Setup says what each part does; a line on every page says it is made up and links to the code and More projects. check:demo now presses every button (824) and tries every menu at 1440 and 375 px, checks where links lead, and walks through ten things a visitor can change: no errors, twice in a row. CI green. The Pages workflow is there but starts only by hand and has not run: T6 should look at the pages, then add the push trigger. Looked at Setup, trip, watch, trips and bookings pages in a mix of widths and themes; the guide only opened by the script. check:demo is not part of CI (it needs Playwright). Subagents: none
2026-12-28 05:06 UTC | lock | T6

## For the owner

- **2026-12-28, all items:** merged `claude/wip-` branches can't be deleted from the cloud (the git server answers 403). An item logged `done` is finished even if its branch still exists; delete them on GitHub's branches page.
- **2026-12-28, B1:** a booking, or a hotel's "no" or its removal, also resets the whole-trip alert baseline, because it changes the total without any price moving. To reverse: take `rebaseTrip` out of `saveBooking` and `setHotelFeedback`.
- **2026-12-28, B2:** the whole-trip baseline waits only while failures are recent. If some search has failed for more than two days it moves again, or one route that never works would silence the alert for good. To reverse: `gaps` in `packages/watch/src/freshness.ts`.
- **2026-12-28, T12:** a price counts as moved at 10% and $50 (`th agency work --move-pct --move-dollars`). "Preferred dates" are those of the cheapest options and of the team's pick. Runs get `none` or `light` only after a trip lead or weekly review has recorded a run with `work: full`, so the run instructions outside this repo need two lines: ask `agency_work` first, and pass its answer as `work` to `start_run`. A Mac that slept over 12 hours makes the flight watches late, which counts as not healthy and gives `full` until the next check has run.
- **2026-12-28, T3:** playing the made-up trips through the hub showed two real bugs, fixed on the way with tests: a booked "Q8 418, K9 902" counted as 3 stops, and a rental car "overlapped" every activity during it. Also seen and left alone: with two or more stays, a meal-plan tier ("All-inclusive") only shows a price if every stay has such a hotel.
- **2026-12-28, for T5:** the demo's hotels don't exist, so their Photos, Map and TripAdvisor links lead to real sites that know nothing about them. T5 should turn them off in the demo or say so. "Check prices now" isn't switched off yet either.
- **2026-12-28, T5:** the demo has no booking, photo, map or review links, since its flights and hotels do not exist. To reverse: `HotelLinks` in `packages/web/src/components/Deal.tsx` and `booking_url` in `packages/server/demo/google.ts`.
