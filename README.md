# Travel Hub

A personal, local travel hub. It watches flight and hotel prices for a trip on a schedule, ranks every whole-trip combination door to door (fares, bag fees, ferries or transfers, hotel nights), pushes alerts to a phone when something drops, and gives Claude MCP tools to search, compare dates and places, and plan around the best deals.

**Demo:** https://daniel-beachy.github.io/travel-hub/ (the whole dashboard on three made-up trips; nothing in it is real)

Public code, private data: everything it records lives outside this repo on the owner's Mac and is never committed. One person uses it; there are no accounts.

The design and milestones are in [docs/PLAN.md](docs/PLAN.md).

## What works (Milestone 1)

- **Price watching:** flights from Google Flights and stays from Google Hotels, through the free, unofficial [`fli`](https://github.com/punitarani/fli) and [`stays`](https://pypi.org/project/stays/) libraries. Every route × date and every hotel × check-in/check-out is its own price series with a history.
- **Trips:** a trip is a JSON spec (legs with airport lists and date windows, stays between legs, ground costs, bag fees). Saving one creates its watches.
- **Whole-trip ranking:** the cheapest combinations across all dates and airports, plus a date grid (best total by departure day and origin).
- **Deal ratings:** each fare and hotel price is rated great, good, typical or high against Google's own usual price for that route or hotel and time of year, else the price's own history or nearby dates.
- **Alerts:** a meaningful new low, a deal well under the usual price (any hotel meeting the filters, not just the shortlist), crossing below a target or a per-date tripwire, the cheapest whole trip changing, and a watch that keeps failing. One ntfy push per run; a trip can push only targets and whole-trip changes.
- **Hotel research:** a profile per hotel (offerings, pros, cons, bed, location, notes) with photo, map and TripAdvisor links.
- **Packing:** a checklist per trip from your own Markdown lists, the nights and the weather, which learns from what you missed ([docs/PACKING.md](docs/PACKING.md)).
- **Schedule:** launchd runs due checks every 30 minutes; flights are rechecked every 6 hours, stays every 12. Checks pause while the Mac sleeps and catch up after.
- **MCP tools** for Claude Code (live searches, `flight_dates`, `compare_destinations`, trips, watches, history, alerts, `changes_since` and `send_push` for a scheduled Claude watcher).
- **Dashboard** at `http://127.0.0.1:5210` and in a small Mac app (`Travel Hub.app`, a Swift WebKit window).

## Run it

Needs macOS, Node 26 and Python 3.11+.

```bash
npm install
npm run th -- setup             # Python price tools into .venv, data folder, database
npm run th -- trip save trip.json
npm run th -- check --all       # first prices (a minute or two)
npm run th -- serve             # dashboard at http://127.0.0.1:5210
npm run th -- notify setup      # random ntfy topic, kept in the Keychain
npm run th -- schedule install  # launchd, every 30 minutes
npm run th -- mcp-register      # adds the travel-hub MCP server to Claude Code
npm run th -- app               # builds ~/Applications/Travel Hub.app
```

`npm run th -- --help` lists every command, including `th changes --since <time>` and `th notify send --title … --message …`. `TH_DATA_DIR` moves the data folder (default `~/Library/Application Support/travel-hub/`).

## Limits

- The price libraries use Google's own endpoints unofficially. They can break when Google changes something; a failing watch raises an alert after three tries and keeps its history.
- Flight prices are the total for all travelers. Google ignores the checked-bag filter, so bag fees come from the trip's own per-airline table.
- Hotel prices are Google's nightly price, usually before taxes and resort fees; the ranking uses Google's price with taxes where it gives one. At most 25 hotels per search. Google doesn't say what a rate includes (meals, bed type), so that comes from research saved with `set_hotel_info`.
- Prices are what Google showed at check time, not a quote. Always confirm on the booking site.

## Develop

```bash
npm run check    # lint, typecheck, tests
npm run dev      # Vite on 5211, proxying /api to th serve on 5210
npm run dev:demo -w @travel-hub/web   # the dashboard on made-up trips, no server
npm run build && npm run build:demo && npm run check:demo   # press every button in the demo (needs Playwright)
```

Tests use synthetic trips and a fake price tool; nothing calls Google. The checks, the build and `npm run serve` also work on Linux, without the Keychain, the schedule and the price tools; CI runs them on every push.
