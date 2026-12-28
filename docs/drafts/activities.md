# Draft: activities and schedules

A design to say yes, no or "change this" to (2026-12-28). Nothing here is built.

## What it does

Today a trip has bookings by day, and ideas for things to do sit in research notes. Nothing says that the museum is shut on the only day left for it, or that three plans on one day are too many. This adds two things to a trip:

1. **Ideas:** one shelf of things you might do. Claude adds them with a reason, you add your own, and each of you says love, like, maybe or no, as with hotels.
2. **Days:** ideas placed on days, next to the bookings. Claude drafts, you move things, and code checks every day.

**What code checks**, on every change: shut that day or on a public holiday; opening hours not known; overlaps with a booking; too little time to get from one to the next; outdoors after sunset; more plans than the trip's pace allows; no empty day left when the brief asks for one; rain likely, once the day is within ten days; needs booking ahead and isn't booked, which becomes a finding with a due date.

**What it leaves out:** booking anything, filling every hour, ranking places by stars, and a phone app (that gets decided with you first).

## Data model

- **`places`**, shared by every trip, like hotel profiles: `key`, `name`, `kind`, `lat`, `lon`, `outdoor`, `minutes` (a usual visit), `price_cents` and `currency`, `book_ahead_days`, `links`, each person's verdict, and `hours`: weekly times with exceptions, plus **the page they came from and the day it was read**. Hours older than 60 days, or none, show "Check this", never "open".
- **`trip_ideas`**: `trip_id`, `place_key` (or only a title, for "a long lunch"), `why`, `added_by`, `status` (`idea`, `planned`, `done`, `skipped`), `day`, `part` (morning, afternoon, evening) or `start`, `minutes`, `booking_id` once it's booked.
- **`travel_times`**: from, to, way (walk, transit, car), minutes, source, day read. Asked once, then kept.
- **On the trip's `spec`**: `pace` with `plans_per_day`, `empty_days` and `not_before`.

Tools for Claude: `save_idea`, `plan_day`, and the day checks inside `trip_plan`. After the trip, the debrief asks what was worth it, and the answers stay with the place.

## Free data sources

Each was sent one or two small requests from the cloud on 2026-12-28, with Ghent as the test town.

| Source | For | Result |
|---|---|---|
| [Wikivoyage's monthly dump](https://dumps.wikimedia.org/enwikivoyage/latest/) | Things to see and do | **Works, best start.** 133 MB, read in 17 seconds. 178,059 See and Do entries: 67% with coordinates, 24% with hours, 21% with a price. CC BY-SA |
| Wikivoyage's and Wikipedia's live APIs | The same, fresher | Refused: "too many requests" (429), tried twice. The cloud shares its address with others, so a Mac may fare better. The dump makes it unnecessary |
| [Overpass](https://overpass-api.de/) (OpenStreetMap) | Hours, coordinates | **Couldn't be reached**: connection cut twice, and a second server was overloaded (504). Try from the Mac. Asks for under 10,000 requests a day |
| [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) | A name to coordinates | Works. One request a second at most, answers must be kept |
| [routing.openstreetmap.de](https://routing.openstreetmap.de/about.html) | Walking times | Works: 2.3 km, 30 minutes. One request a second |
| router.project-osrm.org | Walking times | **Don't use.** It answers a walking request with driving times: 4 km in 8 minutes |
| [Transitous](https://transitous.org/api/) | Buses, trams, trains | Works: tram and bus options with walks. Non-commercial and open source only, wants a contact in the request, and to be asked first above about 720 a day. Coverage outside Europe not checked |
| [Nager.Date](https://date.nager.at/) | Public holidays | Works, no key |
| [Open-Meteo](https://open-meteo.com/en/terms) | Forecast, sunset, sea | Past weather and waves work. The forecast answered "daily limit exceeded" here (shared address again); the hub already uses it. Under 10,000 calls a day |
| OpenTripMap, Ticketmaster | Sights; concerts | Need a key (401), so an account. Not tried further |
| Viator, GetYourGuide | Tours, prices | Refuse programs (403, a bot check). Claude can only link to them |

**So:** ideas come from the Wikivoyage dump and Claude's own reading. **Hours come from each place's own page**, read by Claude and dated, because no free source has them reliably. Offline copies need "from Wikivoyage, CC BY-SA" and "© OpenStreetMap contributors" where their data shows.

## Three rough screens

```
IDEAS                          [+ Add an idea]    All | Loved | Not planned
┌──────────────────────────────────────────────────────────────────────────┐
│ Belfry and cloth hall     1.5 h · about $11 · 6 min walk from the hotel   │
│ "The view, before lunch, when it's quiet"           A: love   B: like    │
│ Open Tue 10-18, read Dec 28                            [Put on a day ▾]  │
├──────────────────────────────────────────────────────────────────────────┤
│ Canal by kayak            2 h · outdoors · book 3 days ahead             │
│ Check this: hours not known                            [Put on a day ▾]  │
└──────────────────────────────────────────────────────────────────────────┘

DAYS                                         Pace: 1 plan a day, 1 empty day
 Mon 7      Tue 8            Wed 9           Thu 10
 Arrive     am  Belfry       (empty,         am  Kayak   ! 70% rain; Fri is dry
 14:05      pm  ·             on purpose)    pm  Museum  ! Shut on Thursdays
            eve Good dinner                  eve ·         [Move to Friday]
            20 min on foot

ONE IDEA
 Museum on the quay                                    A: like   B: not said
 Tue to Sun 10-17, Thu shut · from the museum's own page, read Dec 28 [open]
 Closed on: Dec 25, Jan 1 · 2 h · about $14 each · no booking needed
 Fits: Tue afternoon, Fri morning      Doesn't: Mon (you land), Thu (shut)
```

## Questions for you

1. **Who fills the days?** Suggested: Claude drafts one plan a day, and you move or drop them. Nothing you placed is ever moved without asking.
2. **Exact times, or morning, afternoon and evening?** Suggested: parts of the day. Exact times only for what's booked.
3. **What pace, unless a brief says otherwise?** Suggested: one plan a day, one empty day a week, nothing before 9:00.
4. **Buses and trains through Transitous?** It asks for two things the hub lacks: an open-source licence on the project (this repo has no licence file, though it's public) and a contact in each request. Suggested: add the MIT licence and give the repo's address as the contact, not an email. Until you say so, walking times only.
5. **Concerts and matches too?** Suggested: not at first. It needs a Ticketmaster account and mostly covers big venues.
6. **Should days go into the phone guide?** Suggested: yes, beside the bookings, with the hours and the day they were read.

**A first slice**, if you say yes: ideas, days, and the checks that need no outside source (overlaps, pace, empty day, hours Claude has read). Holidays, walking times and the Wikivoyage shelf come after you've used it on one trip.
