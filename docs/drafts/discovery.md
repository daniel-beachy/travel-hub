# Draft: "Where should we go?"

A design to say yes, no or "change this" to (2026-12-28). Nothing here is built.

## What it does

The hub starts once a place is chosen. This helps with the step before: you have a rough month, a number of nights and a budget, but no destination.

1. **You say what you want**, in a sentence or a short form: when, how long, how much, from which airports, what for ("warm sea, good food, no car"), and what to skip.
2. **Code makes a long list** of about 40 places from facts it can check: usual weather that month, how far, how dear the country is, how much there is to see, and what governments warn about.
3. **Claude cuts it to about eight** with a reason each, and says what it dropped and why. It uses your past trips and verdicts: loved the porch, hated the long drive.
4. **The hub prices those eight for real:** the cheapest flights in the window and a middling hotel, so each has an honest whole-trip range.
5. **You say yes, maybe or no.** A no needs a word on why, and the next round learns from it. A yes becomes a trip, watched like any other.

**Rules it keeps:** every number says where it's from and how old it is. An estimate looks different from a price. No secret score: you see each reason, and can sort by any of them. At least one of the eight is a surprise, marked as one.

**What it leaves out:** "trending" lists, paid placements, and anything that needs an account.

## Data model

- **`destinations`**, built from the sources below and refreshed monthly: `key`, `name`, `country`, `lat`, `lon`, `airports` (within about 150 km), `sights` (how many are listed), `summary`, `guide_url`.
- **`destination_facts`**: `destination_key`, `kind` (`weather`, `price_level`, `advisory`, `holidays`), `month` where it matters, `value` JSON, `source`, `read_on`. Weather is asked once per place and kept.
- **`searches`**: what you asked for (`window`, `nights`, `budget_cents`, `from`, `wants`, `avoid`), `status`, and the trip it became.
- **`candidates`**: `search_id`, `destination_key`, `stage` (`long`, `short`, `priced`, `dropped`), `why`, `flight_cents`, `stay_cents`, `priced_on`, each person's verdict and reason, `surprise`.

Tools for Claude: `start_search`, `long_list` (code, no live prices), `shortlist`, `price_shortlist`, and `save_trip` for the one that wins. Prices come from `compare_destinations` and `search_stays`, which exist.

## Free data sources

Each was opened and tried from the cloud on 2026-12-28, unless it says otherwise.

| Source | For | Result |
|---|---|---|
| [Wikivoyage's monthly dump](https://dumps.wikimedia.org/enwikivoyage/latest/) | The places themselves | **Works, best start.** 24,301 towns, cities and parks, nearly all with coordinates. 1,840 have a usable guide and at least 15 things to see or do: a good pool to choose from. CC BY-SA |
| [Open-Meteo's archive](https://open-meteo.com/en/docs/historical-weather-api) | Usual weather by month | Works for three days of one town. Five years at once answered "daily limit exceeded" (the cloud shares its address). The hub already uses it for packing. 1,840 places would need spreading over days, so ask only for the long list |
| [World Bank](https://data.worldbank.org/indicator/PA.NUS.PPP) | How dear a country is | Works, no key; 2024 figures for 195 countries and groups. Against US prices: Belgium 76%, Japan 62%, Portugal 56%. Whole countries, all goods: a hint, not a hotel price |
| [Canada](https://data.international.gc.ca/travel-voyage/index-alpha-eng.json), [UK](https://www.gov.uk/api/content/foreign-travel-advice/belgium) and [US](https://travel.state.gov/_res/rss/TAsTWs.xml) travel advice | Warnings | All three work, no key. Canada's is one file with a level per country, the easiest. The US feed has its level in the title |
| [UNESCO's list](https://whc.unesco.org/en/list/xml/) | Famous sights | Works: 1,273 sites with coordinates. Terms of reuse not checked |
| [Nager.Date](https://date.nager.at/) | Holidays, when towns are full or shut | Works, no key |
| [Frankfurter](https://frankfurter.dev/) | Exchange rates | Works, no key |
| REST Countries | Languages, currency | **Don't use as it was:** the free version answers "deprecated, please migrate" |
| Wikipedia page views | How well known a place is | Refused here (429). Not needed: the count of sights does nearly the same |
| Google Flights and Hotels, through the hub's own tools | Real prices | **Not tried:** cloud runs make no live searches. `compare_destinations` takes 10 places and 20 airport pairs a call and gives one-way fares, so eight places from two airports are two calls, there and back |

**Crowds** have no free source that says anything about a given week. Holidays are the honest substitute.

## Three rough screens

```
WHERE SHOULD WE GO?
 When  [Any 10 days in October ▾]   From [Chicago, Milwaukee]   Budget [$4,500 for two]
 What for  [warm sea, good food, no car                 ]   Skip [anywhere we've been]
                                                                     [Find places]

EIGHT PLACES                     Sort: Our order ▾   Dropped: 32 (see why)
┌───────────────────────────────────────────────────────────────────────────┐
│ 1  Town A        $3,900 to 4,400     24° by day, a wet day in four        │
│    "Swim until late October; the old town is all on foot."                │
│    Flight 1 stop, $1,310 (found today) · hotels about $120 a night        │
│    Prices there: about 60% of home · Advice: take normal care             │
│                                              [Yes] [Maybe] [No, because…] │
├───────────────────────────────────────────────────────────────────────────┤
│ 2  Town B        about $4,000, not priced yet            ★ The surprise   │
└───────────────────────────────────────────────────────────────────────────┘

SIDE BY SIDE            Town A          Town B          Town C
 Whole trip             $3,900-4,400    $4,100-4,900    $3,300-3,800
 Usual day in October   24°             21°             27°
 Door to door           14 h            11 h            19 h
 Things to see and do   62              38              25
 You said               A: yes B: maybe A: maybe        B: no, "too far"
                        [Make it a trip]
```

## Questions for you

1. **How many places at the end?** Suggested: eight, then a side-by-side of up to three.
2. **What may rule a place out by itself?** Suggested: only your own skips, and a "do not travel" warning from any of the three governments. Everything else is shown, not hidden.
3. **Should it search by itself?** Suggested: no, only when you ask. A monthly "places on sale from home" would be the first extra, if you miss it.
4. **May it use past trips?** Suggested: yes, the debriefs and hotel verdicts. They stay on your Mac, as now.
5. **Is a rough hotel price enough at this stage?** Suggested: yes, the middle price of what one search finds for your dates, marked "about".
6. **Trips with more than one stop?** Suggested: not at first. Pick one place, then plan the rest as a trip.

**A first slice**, if you say yes: the place list from Wikivoyage, Claude's shortlist with reasons, and real prices for eight. That is enough to choose one trip with. Weather and price levels come next, then the side-by-side.
