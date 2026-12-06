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
