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

## For the owner
