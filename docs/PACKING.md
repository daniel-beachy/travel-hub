# Packing lists

Each trip has a Packing tab. The hub makes its list from two Markdown files of yours, the trip, and the weather. It reads the files and never changes them; when a trip suggests a change, it shows you the line and you decide.

Both files go in your trips folder (`TH_TRIPS_DIR`, or the folder above the data folder's target). They are called `packing.md` and `gear.md` unless you say otherwise on the Setup page. `docs/examples/` has a made-up pair to copy.

## packing.md: what you pack

Any Markdown list works. Headings are the sections.

```markdown
## Clothes
- [ ] Socks (1 per night, max 8)
- [ ] Rain jacket
- [ ] Smart shoes (if dressy)

## Cold weather
- [ ] Gloves

## Consider
- [ ] Sketchbook
```

- **How many:** `(1 per night)`, `(1 per 4 nights)`, `(max 8)`. Without that, underwear, socks and tops go by the night and trousers by four nights. If you wash clothes on the way, the hub counts five nights.
- **When:** `(if cold)`, `(if rain or snow)`, or a heading that says it, such as `## Cold weather`. The words it knows: cold, cool, warm, hot, rain, snow, beach, hiking, sport, dressy, camping, work, abroad, domestic, long flight, carry-on only, checked bag. Some names speak for themselves: a rain jacket goes when rain is expected, a passport when you go abroad.
- **Consider:** things you might like to bring. They are offered on every trip and packed only when you say yes. `## Optional` works too.

What a trip doesn't seem to need is listed under "left out" with the reason, one tap from coming back.

## gear.md: what you own

One line each. After a colon, what's worth knowing, separated by commas. All of it is optional.

```markdown
- Camera: needs charging, battery, with camera charger and spare battery
- Power bank: 74 Wh, needs charging
- Kite: bulky, for beach
- Drone: 43 Wh, carry-on only
```

- `needs charging`, `battery`, `74 Wh`, `carry-on only`, `bulky`
- `with …`: what has to come along. Separate two things with "and".
- `for …`: what it suits, in the same words as "when" above. It moves up on trips like that.
- Anything else shows as a note beside it.

Everything here that isn't on your packing list is offered on every trip under "Want to bring these?", however unlikely.

## After a trip

The tab asks what went unused and what you missed. A missed thing goes on the lists of trips like that one: the same kind of weather, or the same kind of activity. Something you packed and didn't use on three such trips in a row gets a question. Nothing is dropped without asking.

## Weather

From [Open-Meteo](https://open-meteo.com/), free for non-commercial use and with no account. The hub sends the town's name, its position and the dates. Within ten days of a date it uses the forecast; before that, what those dates were like in the last five years. The tab says which.
