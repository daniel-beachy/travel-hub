# Travel Hub: instructions for agents

A local travel hub: price watching and trip research, with an MCP server so Claude sessions can use it. Public repo, private data.

## Read first

- Project note (status, design agreed, decisions): `/Users/dbeachy/Library/Mobile Documents/iCloud~md~obsidian/Documents/obsidian-vault/70 Claude/AI Projects/Travel Hub.md`
- Playbook: `AI Projects Playbook.md` in the same vault folder.
- The working example of a local hub: `~/AI_PROJECTS/finance-hub` (`CLAUDE.md`, `docs/APP.md`).

## Hard rules

- This repo is public. Never commit real trip data, itineraries, bookings, prices gathered for real trips, personal details, or secrets. Fixtures are synthetic only.
- Real data lives outside the repo, in the owner's private brain repo (`~/brain/travel/hub/`, gitignored there). Nothing from `~/brain` ever goes into this repo.
- This repo gets only sessions that build or fix the hub. Trip planning happens in sessions in `~/brain/travel` through the hub's MCP tools.
- Free data sources by default. Never sign up for, or add a key for, a paid or metered service without Dan's go-ahead.

## How it's built

- Design, data model and milestones: `docs/PLAN.md`. Build from it; if it's wrong, follow its "When the plan is wrong".
- `packages/watch`: generic price watching (watches, series, rules, alerts, scheduler). Keep it free of travel concepts so a retail Price Tracker can reuse it.
- `packages/core`: travel layer (providers, trips, ranking, trip alerts), the Hono API `createApp(deps)` and the MCP tools.
- `packages/server`: the `th` CLI, `node:sqlite`, the Python tools in `.venv`, ntfy, Keychain, launchd, the Mac app.
- `packages/web`: React dashboard.

## Commands

- `npm run check` before every commit (lint, typecheck, tests).
- `npm run th -- serve` serves the dashboard on 127.0.0.1:5210 using the owner's real data. Stop it when you're done.
- `npm run th -- check <watch ids>` calls Google for real; don't run broad checks just to test. Use the fake tools in `packages/core/test` for tests.
- After dashboard changes: `npm run build`, then `npm run th -- app` to rebuild the Mac app.
