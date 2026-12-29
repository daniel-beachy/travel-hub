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

## Bookings, readiness, packing, guide

- **R1. More travelers join and the list still says all is well.** Passports answered for one traveler, then `travelers: 4`: "All 4 passports are valid", `ok`, `ready_to_book: true` on both flights. The UK's ETA stays `ok` too. `readiness.ts`, `drafts`: `basis` has no traveler count.
- **R2. Shuttles at the home airport count as rides to and from the stay.** Booked: home to Logan before the flight out, Logan to home after the flight back. `transfer:town` is `ok`, "Rides to and from Town". `readiness.ts`, `ride()` matches the date only.
- **R3. "Checked bags are in the price" is said of a carry-on fee.** `bag_fees` with the note "Fee is for a carry-on. Checked bags are extra" gives `ok`. `readiness.ts`, `bagsOk`.
- **R4. The guide's call links dial wrong numbers.** `+39 06 555 01 23 (24 hours)` dials `+3906555012324`; opening hours and the next line are swallowed the same way. `guide.ts`, `withCalls`.
- **R5. Items with the same name but different brackets vanish.** "Charger (phone)" and "Charger (laptop)": only the first is on the list, and `left_out` is empty. Gear too. `packingFiles.ts`, `itemKey`, `parsePackingList`, `parseGear`.
- **R6. An item under two headings keeps only the first one's condition.** "Water bottle" under Hiking and under Everyday is left out: "No hiking planned". `packingFiles.ts`, `parsePackingList`.
- **R7. A "Warm clothes" heading works backwards.** Left out at -2 °C ("It won't be warm"), packed at 29 °C. `packingFiles.ts`, `parseTags`.
- **R8. Name rules leave out everyday things for the wrong reason.** Hair ties and zip ties ("Nothing dressy planned"), a laptop power adapter on domestic trips, snow goggles in snow ("No beach or swimming planned"), pajama shorts, a thermal mug. `packingFiles.ts`, `NAMED`.
- **R9. Front matter becomes things to pack.** `tags:` with `- travel` under it puts "travel" on every list; in `guide.md` it shows as text. `packingFiles.ts`, `lines`; `guide.ts`, `parseGuideNotes`.
- **R10. "No long flight" is said of 9 to 12 hour flights.** JFK to EZE or GRU, LHR to CPT: length is judged by the time difference. `packing.ts`, `far`.
- **R11. A comma in a condition drops the rest.** "Boots (if cold, rain or snow)" is left out on a rainy trip and renamed "Boots (rain or snow)". `packingFiles.ts`, `hints`.
- **R12. A visa answer survives new dates.** Answered for March, still `ok` when the trip moves to June or doubles in length; the plan says later dates open the item again. `readiness.ts`, `drafts`.
- **R13. A second ticket on the same leg is ignored.** Names answered after Ana's ticket stay `ok` when Bo's is added. Split tickets: the clock item takes the first landing for the destination. `bookings.ts`, `bookedParts`; `readiness.ts`.
- **R14. Towns whose country differs from the airport's get no weather, or another town's.** Chamonix by way of Geneva: "doesn't know a place called Chamonix. A plainer name for the stay fixes it", which it doesn't. San Juan is looked up in the US. `weather.ts`; `packing.ts`.
- **R15. The guide on the phone stops updating during the trip.** Return watched for Apr 14, booked for Apr 24: a hotel swapped on Apr 17 never reaches the phone. `server/guideFiles.ts`, `guideTrips`.
- **R16. The clock-change reminder closes before the clocks change.** Trip from Mar 20, change on Mar 28: the finding is `done` on Mar 21. `readiness.ts`, `gone`.
- **R17. The insurance window ignores a booking without a price, and restarts when the first booking is replaced.** Booked without a price: "That starts with the first booking", no date. First booking of Jan 4 cancelled and replaced on Feb 10: the deadline moves from Jan 18 to Feb 24. `readiness.ts`.
- **R18. The plan misreads nights and order around odd landings.** (a) Landing 00:40 on Apr 11 with a hotel from Apr 10: "Problem, 1 night paid but unused". (b) A night ferry saved as a transfer: "nowhere to stay booked". (c) AKL 19:30 to LAX 12:30 the same day: the landing is listed before the take-off. (d) An onward flight with only a date "leaves before" the first one lands. `bookings.ts`.
- **R19. A packing debrief can't be corrected.** "Missed: Sweater" saved by mistake can't be changed to unused, and clearing doesn't bring it back. A missed item that later goes unused on four trips is never asked about. `packing.ts`.
- **R20. "Leave out" on something added removes it for good.** It isn't under "left out", and undoing says "No item". `packing.ts`.
- **R21. Battery notes are wrong for some gear.** A 288 Wh power station is "better in your carry-on"; a "power bank cable" is a spare battery; "10,000 mAh" becomes "10, 000 mAh"; prescription glasses are "Enough for 8 days". `packing.ts`, `packingFiles.ts`.
- **R22. An emoji or a colon in a heading takes its meaning away.** "Cold weather:" packs at 29 °C; "🤔 Consider" packs its items. `packingFiles.ts`.
- **R23. Small wording.** "Book: Inn was paid in EUR" in the guide; "we only take carry-ons" in `bag_note` read as checking a bag; a trip that ended but is still `booked` says "Don't book yet"; a same-day trip has "1 night".

## In the browser

- **W1. One failed refresh in the background replaces the page and throws away what was being typed.** A note half written on the desk, the hub down for a moment, the window focused again: the page becomes "Something went wrong. Failed to fetch", with no way to retry, and when it comes back the field is empty. "Tell the team" with the hub down loses the note the same way; on Setup one failed `/status` poll wipes typed names. `web/pages/*.tsx`, `web/components/TripTabs.tsx`, `Packing.tsx`: `if (error)` comes before the data; `web/lib/hooks.ts`, `useSend`.
- **W2. Failed saves say nothing in four places.** A finding's buttons, Dismiss on an alert, "Who's traveling" on Setup and "Tell the team": with a 500 on the save the page reads the same as before. `web/components/Team.tsx`, `AlertList.tsx`, `web/pages/Setup.tsx`.
- **W3. The watch page shows prices that are gone as "Now", cheapest first.** Demo data, `/watches/7`, "All 80": Fourteen Steps Pension "Now $640", last listed Feb 9, last check Feb 12; the Watches page says the cheapest is $792. `api/app.ts`, `/watches/:id` skips `watchFreshness`; `web/pages/Watch.tsx`.
- **W4. A double click on Dismiss, or on a finding's button, hits the next one too.** 11 open alerts become 9. There is no undo. `web/components/AlertList.tsx`, `Team.tsx`.
- **W5. A page visited before opens partway down.** Desk scrolled to 551 px, click a trip opened earlier: it opens at 477 px, its title out of sight. `web/main.tsx`.
- **W6. A flight booked without times shows "12:undefined AM – 12:undefined AM".** The same row leaves out "+1" for a booked overnight flight. `web/pages/Trip.tsx`, `RankedRow`.
- **W7. Enter in "Target price" saves nothing, and a real save isn't confirmed.** `web/pages/Watch.tsx`.
- **W8. A "Why?" typed without a verdict can't be saved, and nothing says so.** `web/components/Bookings.tsx`, `FeedbackRow`.
- **W9. A trip that's over says "under way" while its status is `booked`.** Clock at Apr 20, trip Mar 7 to 15. `web/pages/Desk.tsx`; `desk.ts` sends no end date.
- **W10. "Answered" dates are the UTC day.** 7:30 pm on Feb 12 in Los Angeles shows "Answered Feb 13". `web/components/Readiness.tsx`, `Packing.tsx`.
- **W11. A long note is cut at 4,000 characters without a word,** and ten names on Setup become eight with "Saved." `agency.ts`, `text` and `setPeople`; `web/components/Team.tsx`, `web/pages/Setup.tsx`.
- **W12. A long link in a note or an answer makes the page scroll sideways at 375 px.** 635 px wide with a Booking.com link. `web/components/Team.tsx`.
- **W13. A chart whose history fails to load says "Loading…" forever.** `web/pages/Watch.tsx`.
- **W14. "next 25 min ago".** Shown while a check is due, on the watch page and on Setup. `web/pages/Watch.tsx`, `Setup.tsx`.
- **W15. "Check prices now" on a finished trip does nothing and doesn't say so.** `api/app.ts`, `POST /check`; `web/components/CheckNow.tsx`.
