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
- **A trip can't have a number for a name.** `save_trip` with the name "2030" fails with "No trip 2030". `trips.ts`, `getTrip` reads a slug of digits as an id.
