# Bugs found

The extra bug hunt (Z1, 2026-12-29), on commit `d756411`. Draft: more finds are being added, and nothing here has had its second reader yet.

A bare file name means `packages/core/src/<name>`; `server/`, `watch/` and `web/` mean `packages/<name>/src/`.

## Hub, pages and agent tools

- **Pictures in a presentation break when its folder's name has a space, an accent or a `&`.** `test-trip/my deck/index.html` opens, but `img one.png` beside it answers with the page's HTML and status 200. Same for `50% off`, `café` and `a&b`; `what?` and `it's` work. `api/app.ts`, the `/presentation/:dir/*` route: `prefix` is built with `encodeURIComponent`, while Hono's `c.req.path` is partly decoded, so `indexOf` misses and `rest` is empty. B18 promised such names.
- **An agency that has stopped for two weeks looks healthy.** One trip lead run, then nothing: "late" after 36 hours, "bad: no trip lead run for 5 days" on day 4, and from day 15 no issue at all, with `team_started: false`. With a weekly review still running, it says "No trip lead run yet" at a lower level. `desk.ts`, `hubHealth`: it reads only 14 days of runs.
- **Prices written `450 €` can't be watched.** `watch_page` on a page with "Open Water 450,00 €" says "No prices in the page's text"; `€45` works. `pages.ts`, `MONEY` and `AMOUNTS` want the sign first.
- **Editing a page watch raises "Page changed" though the page didn't.** Adding the word `deposit` to a watch raises "Now: “Deposit needed”"; giving it a new address raises "Now $480, gone $495". `pages.ts`, `savePageWatch` keeps the old lines to compare with.
- **Two page watches whose names start alike become one.** "Reef Divers open water course price 2030 morning" and "... evening" share an id; the second replaces the first without a word. `pages.ts`, `slug` cuts the name at 40 characters, names may have 80.
- **The desk counts down to the window's first day, not the booked flight.** Window Mar 1 to 3, flight booked for Mar 3: "starts 2030-03-01", 30 days away. `desk.ts`, `agencyDesk`.
- **Findings take dates that don't exist.** `due_on: 2030-13-45` is saved and never shows as a deadline; `snoozed_until: 2030-99-99` hides a finding for good. `agency.ts`, `day`.
- **A page that names its encoding only in its HTML loses its £ or €.** `<meta charset="iso-8859-1">` with "£450" gives no price lines. `server/fetchPage.ts`.
- **A trip can't have a number for a name.** `save_trip` with the name "2030" (or "東京 2030") fails with "No trip 2030". `trips.ts`, `getTrip` reads a slug of digits as an id.

## Prices

- **P1. A flight that lands two days later leaves the trip without a total.** LAX to SYD leaves Mar 2 at 22:30, lands Mar 4; check-ins searched are Mar 2 and 3 only, so nothing can be ranked, and no note says why. Same for a flight that lands the calendar day before it leaves. A booked Sydney stay from Mar 4 never gets `beats_booking`. `trips.ts`, `stayPairs`; dropped in `ranking.ts`, `rankTrip`.
- **P2. With one flight booked, the open one may use an airport the stay has no transfer for.** Ground costs only for BCH, onward leg from BCH or BCX: after booking HMA to BCH the best trip leaves from BCX, $2,360 with one transfer; the cheapest that fits is $2,550. `ranking.ts`, `rankTrip`, `walk`.
- **P3. False "whole trip, down from" after two days off.** Six checks at $2,100, 60 hours off, one search fails on the first check back: the baseline goes to $2,350 and the next check pushes "down from $2,350". `watch/freshness.ts`, `priceFreshness`: one failed check counts as failing for longer than prices are kept.
- **P4. Changing a stay's town sends a false drop, then "price source may be breaking".** The old town's hotels stay in the total and become the baseline: "$1,775, down from $2,300". Moving to a smaller place alerts "Fewer results" four times in eight checks. `providers/stays.ts`, `STAY_TERMS` has no `query`; `watch/health.ts` ignores `prices_from`.
- **P5. A search changed during a check isn't run for 6 to 12 hours.** The running check overwrites `next_check_at`; a watch it hadn't reached is searched with the old terms. `watch/record.ts`, `recordQuotes` and `recordFailure`; `watch/scheduler.ts`.
- **P6. Saving something while searches fail sets the baseline the plan holds back.** A changed `bag_note`, or a "no" to a hotel of another trip, sets it to $2,350; the next good check pushes "$2,100, down from $2,350". `tripAlerts.ts`, `rebaseTrip` ignores `gaps`.
- **P7. Two booked flights that land at one airport and leave from another lose the total.** Land at HND, stay with family, leave from NRT: no option, `best_total_cents` null, no note, while `paid_cents` is $1,700. `ranking.ts`, `rankTrip`.
- **P8. Dates not on sale yet push "Fewer results" every day.** Every search works and finds nothing: 3 pushes in 4 days, "0 and 0 priced against about 4 usually". Health is bad, so `agency_work` says full every time. `watch/health.ts`, `resultDropAlerts` and `judgeWatch`.
- **P9. Trips and Desk keep showing a cheapest trip that no longer exists.** The way home sells out; the ranking is empty for six days and $2,300 stays beside a fresh "checked". `tripAlerts.ts`, `updateTripBest`.
- **P10. `changes_since` never mentions a fare that gets its first price.** Searched with no result, then $300 and the cheapest way out: `new` 0, `moves` 0. `changes.ts`.
- **P11. Dates and airports taken off a trip are reported as gone.** `agency_work` turns full with "No longer offered"; the hotel table keeps an empty column. `changes.ts`, `work.ts`, `overview.ts`.
