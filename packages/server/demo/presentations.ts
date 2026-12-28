import { chance } from "./google.ts";

/**
 * The demo's two presentations: pages a planning session makes to show a trip's options side by side.
 * Each is one file with nothing to load, since the demo opens it from memory. The pictures are drawn
 * here, in SVG. Prices are passed in, read from the hub; the tours are invented.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (x: number) => Math.round(x * 10) / 10;
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
/** The same scatter every time: a number from 0 to 1 for each name. */
const spot = (name: string, from: number, to: number) => n(from + chance(name) * (to - from));

const rect = (x: number, y: number, w: number, h: number, fill: string, more = "") => `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${more && ` ${more}`}/>`;
const circle = (x: number, y: number, r: number, fill: string, more = "") => `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="${fill}"${more && ` ${more}`}/>`;
const path = (d: string, fill: string, more = "") => `<path d="${d}" fill="${fill}"${more && ` ${more}`}/>`;
const line = (d: string, stroke: string, width: number, more = "") => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${more && ` ${more}`}/>`;
const stars = (seed: string, count: number, w: number, h: number, fill = "#fff8e6") => range(count).map((i) => circle(spot(`${seed}x${i}`, 4, w - 4), spot(`${seed}y${i}`, 4, h), spot(`${seed}r${i}`, 0.5, 1.6), fill, `opacity="${spot(`${seed}o${i}`, 0.4, 1)}"`)).join("");
const picture = (label: string, body: string, w = 480, h = 240, more = "") => `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid slice"${more}>${body}</svg>`;

const page = (title: string, css: string, body: string, script: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="icon" href="data:,">
<style>
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
h1,h2,h3,p,ul{margin:0}
svg{display:block;width:100%}
.wrap{max-width:1040px;margin:0 auto;padding:0 20px}
.small{font-size:13.5px;color:var(--soft)}
button{font:inherit;color:inherit;cursor:pointer}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
${css}
</style>
</head>
<body>
${body}
<script>
${script}
</script>
</body>
</html>
`;

// ==== Where to sleep in Chania ====

export interface HotelOption {
  name: "Olive Comet Resort" | "Harbour Thimble House" | "Salt Button Hotel" | "Tortoise Moon Apartments";
  /** Everything below comes from the hub: the cheapest whole trip with this hotel, on the day the page is made. */
  total: string;
  nightly: string;
  travel_cents: number;
  hotel_cents: number;
  food_cents: number;
  verdicts: { who: string; verdict: string; note: string | null }[];
}

const wave = (y: number, w: number, step: number, up: number) => `M0 ${y}${range(Math.ceil(w / step)).map(() => `q${step / 4} ${-up} ${step / 2} 0t${step / 2} 0`).join("")}`;
const parasol = (x: number, y: number, a: string, b: string) => `${line(`M${x} ${y}v26`, "#7a4b2a", 2)}${path(`M${x - 17} ${y + 3}a17 14 0 0 1 34 0z`, a)}${path(`M${x - 6} ${y + 3}a6 14 0 0 1 12 0z`, b)}`;
const windows = (x: number, y: number, cols: number, rows: number, dx: number, dy: number, fill: (i: number) => string, w = 8, h = 12) => range(cols * rows).map((i) => rect(x + (i % cols) * dx, y + Math.floor(i / cols) * dy, w, h, fill(i), 'rx="1"')).join("");

/** Midday on a cove: a low white resort, three pools' worth of blue, and the comet it's named for as a kite. */
const oliveComet = picture(
  "Drawing: a low white resort above a small cove, with parasols on the sand",
  [
    rect(0, 0, 480, 240, "#a9dcea"), circle(392, 44, 22, "#fff1c4"),
    path("M0 118 70 78l62 26 74-44 88 48 70-24 116 40v116H0z", "#7fa98a"), path("M0 132 96 104l110 22 130-30 144 32v112H0z", "#5f8f72"),
    rect(96, 92, 196, 44, "#fffaf0"), rect(124, 70, 92, 24, "#fff3df"), rect(96, 88, 196, 5, "#d9773f"), rect(124, 66, 92, 5, "#d9773f"),
    windows(108, 102, 11, 1, 16.5, 0, () => "#3f7f9c", 9, 13), windows(134, 76, 5, 1, 16.5, 0, () => "#3f7f9c", 9, 11), rect(96, 122, 196, 14, "#eadcc3"),
    // An olive tree on each side.
    ...[[62, 116], [322, 122]].map(([x, y]) => `${line(`M${x} ${y! + 30}q-5-12 0-24`, "#6b4a32", 5)}${circle(x! - 10, y!, 15, "#8fb08a")}${circle(x! + 9, y! - 5, 17, "#7fa37c")}${circle(x!, y! - 14, 13, "#a3bf98")}`),
    path("M0 152q120-24 240-10t240-4v102H0z", "#f3dfb3"),
    path("M0 190q130-34 250-18t230-14v82H0z", "#3fa9bd"), path("M0 204q130-28 250-14t230-12v62H0z", "#2b8ba6"),
    line("M0 190q130-34 250-18t230-14", "#fdfaf0", 3, 'opacity=".85"'), line(wave(222, 480, 60, 4), "#7fd0d8", 2, 'opacity=".6"'),
    parasol(176, 143, "#d9573f", "#fff3df"), parasol(228, 138, "#f0b83f", "#fff3df"), parasol(284, 141, "#d9573f", "#fff3df"), parasol(376, 136, "#f0b83f", "#fff3df"),
    line("M392 142q-10-30 16-52", "#ffffff", 1.2, 'opacity=".8"'), path("M408 90l14-14 5 18z", "#f0b83f"), line("M408 90l-22 5M408 90l-20-5M408 90l-16 14", "#f0b83f", 2.5),
  ].join(""),
);

/** Sunset in the old harbor: tall narrow houses, one with a roof terrace, and a lighthouse. */
const harbourThimble = picture(
  "Drawing: tall narrow houses along an old harbor at sunset, one with a roof terrace, and a lighthouse",
  [
    `<defs><linearGradient id="ht" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b4a7d"/><stop offset=".55" stop-color="#e08468"/><stop offset="1" stop-color="#f8cf8b"/></linearGradient></defs>`,
    rect(0, 0, 480, 240, "url(#ht)"), circle(398, 146, 30, "#ffe9b0"),
    path("M330 168h34l-4-10h-26zM338 158l4-62h10l4 62zM339 96h16v-5h-16zM342 91v-12h10v12zM340 79l7-9 7 9z", "#f6e3c5"), rect(343, 81, 8, 9, "#ffd25e"), path("M300 168h180v12H300z", "#8a5a5c"),
    ...([[0, 84, 46, "#d98a5f"], [46, 66, 40, "#e9c08a"], [86, 96, 44, "#b9615a"], [130, 48, 58, "#f3dcb4"], [188, 80, 42, "#cf7a63"], [230, 100, 48, "#e6b27c"], [278, 116, 34, "#a95b5f"]] as const).flatMap(([x, y, w, fill], i) => [
      rect(x, y, w, 180 - y, fill),
      i === 3 ? "" : path(`M${x - 2} ${y}l${w / 2 + 2}-14 ${w / 2 + 2} 14z`, "#7d3f45"),
      windows(x + 8, y + 12, w > 50 ? 3 : 2, Math.floor((150 - y) / 24), w > 50 ? 17 : w - 24, 24, (k) => (chance(`harbor${i}-${k}`) > 0.45 ? "#ffd98a" : "#5a4460")),
      rect(x + w / 2 - 5, 162, 10, 18, "#5a3440"),
    ]),
    // The terrace on the fourth roof, with string lights and a table for two.
    line("M130 48v-26M188 48v-26", "#5a3440", 2.5), line("M130 24q29 14 58 0", "#5a3440", 1.2), ...range(6).map((i) => circle(135 + i * 9.6, 26.5 + Math.sin(((i + 0.5) / 6) * Math.PI) * 5, 1.9, "#ffe9a8")),
    line("M130 40h58", "#5a3440", 1.6), line("M150 47v-9M144 38h12M168 47v-9M162 38h12", "#5a3440", 2),
    rect(0, 180, 480, 60, "#4d4a78"), rect(0, 180, 480, 5, "#c79a72"),
    ...range(22).map((i) => rect(spot(`hx${i}`, 0, 440), 192 + (i % 8) * 6, spot(`hw${i}`, 10, 44), 2, i % 3 ? "#f2a77a" : "#ffd98a", `opacity="${spot(`ho${i}`, 0.25, 0.7)}" rx="1"`)),
    ...([[96, 204, "#d9573f"], [232, 212, "#3f7f9c"]] as const).map(([x, y, fill]) => `${path(`M${x} ${y}h46q-6 12-14 12h-20q-9 0-12-12z`, fill)}${line(`M${x + 20} ${y}v-20`, "#2f2a48", 2)}${path(`M${x + 22} ${y - 19}l14 15h-14z`, "#fff3df")}`),
  ].join(""),
);

/** Morning on a side street: bicycles against a white wall, a blue door, a small pool behind. */
const saltButton = picture(
  "Drawing: two bicycles against a white wall, a blue door under pink flowers, and a small pool",
  [
    rect(0, 0, 480, 240, "#cfe9ee"), circle(66, 44, 18, "#fff3cf"),
    path("M330 92h150v110H330z", "#e7d3ae"), rect(330, 88, 150, 6, "#c9653f"), rect(118, 46, 212, 156, "#fffaf0"), rect(110, 40, 228, 9, "#c9653f"),
    rect(0, 104, 118, 98, "#f0dcb8"), rect(0, 98, 118, 7, "#c9653f"),
    ...[[142, 70], [212, 70], [282, 70], [282, 128]].map(([x, y]) => `${rect(x!, y!, 24, 32, "#2f6f94", 'rx="2"')}${rect(x! - 9, y!, 8, 32, "#5aa3c0")}${rect(x! + 25, y!, 8, 32, "#5aa3c0")}${line(`M${x! + 12} ${y}v32M${x} ${y! + 16}h24`, "#fffaf0", 2)}`),
    path("M205 202v-54a19 19 0 0 1 38 0v54z", "#2f6f94"), circle(236, 172, 2.4, "#ffd98a"), rect(196, 198, 56, 5, "#d9c39a"),
    // Bougainvillea over the door.
    ...range(46).map((i) => { const a = chance(`bx${i}`); return circle(178 + a * 92, 128 - Math.sin(a * Math.PI) * 24 + spot(`by${i}`, -10, 14), spot(`br${i}`, 3, 6.5), ["#c8437f", "#df6fa0", "#a53069", "#5f8f5f"][i % 4]!); }),
    rect(0, 200, 480, 40, "#d9c9a8"), ...range(12).map((i) => rect(i * 42 - (i % 2) * 8, 212 + (i % 3) * 8, 30, 3, "#c4b189", 'rx="1.5"')),
    path("M352 206h110l18 34H336z", "#eadcc3"), path("M362 211h92l13 25H350z", "#3fa9bd"), line("M364 220q12-4 24 0t24 0 24 0M360 229q13-4 26 0t26 0 26 0", "#a5e2e6", 2), line("M446 218v-16q0-5 5-5M436 216v-15q0-5 5-5", "#7b8c92", 2.4),
    ...([[52, "#d9573f"], [128, "#2f8f7a"]] as const).map(([x, c]) => `${[0, 44].map((d) => `<circle cx="${x + d}" cy="204" r="15" fill="none" stroke="#3b3a3f" stroke-width="2.4"/>${line(`M${x + d - 15} 204h30M${x + d} 189v30`, "#8b8a8f", 0.8)}`).join("")}${line(`M${x} 204l12-24h24l8 24M${x + 12} 180l10 24h-22M${x + 22} 204l14-24M${x + 36} 180l-2-9h8M${x + 12} 180l-2-7`, c, 3)}${line(`M${x + 4} 172h12`, "#3b3a3f", 4)}`),
  ].join(""),
);

/** Night in a hill village: a stone house, a lit window, and a moon patterned like a tortoise shell. */
const tortoiseMoon = picture(
  "Drawing: a stone house in the hills at night, under a moon patterned like a tortoise's shell",
  [
    `<defs><linearGradient id="tm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#141c3c"/><stop offset="1" stop-color="#3d4a7a"/></linearGradient><clipPath id="tc"><circle cx="352" cy="66" r="40"/></clipPath></defs>`,
    rect(0, 0, 480, 240, "url(#tm)"), stars("tortoise", 60, 480, 130), circle(352, 66, 52, "#ffeebb", 'opacity=".12"'), circle(352, 66, 40, "#f6dfa0"),
    `<g clip-path="url(#tc)">${range(5).flatMap((r) => range(5).map((c) => { const x = 304 + c * 25 + (r % 2) * 12.5; const y = 24 + r * 21; return line(`M${n(x)} ${y - 13}l11 6.500v13l-11 6.500-11-6.500v-13z`, "#d6b065", 2.4); })).join("")}</g>`,
    path("M0 150 84 104l70 34 92-58 92 56 60-22 82 38v88H0z", "#2a3563"), path("M0 176 110 142l130 30 120-34 120 30v72H0z", "#202a50"),
    ...range(9).map((i) => { const x = 20 + i * 56 + spot(`tx${i}`, -10, 10); return x > 110 && x < 320 ? "" : `${path(`M${n(x)} 214q-9-26 0-58 9 32 0 58z`, "#18213f")}`; }),
    rect(140, 128, 120, 82, "#b99f86"), rect(260, 150, 60, 60, "#a58b74"), path("M132 130l68-34 68 34z", "#7a4a44"), rect(256, 144, 70, 8, "#7a4a44"),
    ...range(26).map((i) => rect(144 + (i % 7) * 16.4 + (Math.floor(i / 7) % 2) * 5, 134 + Math.floor(i / 7) * 19, 10, 5, "#a58b74", 'rx="2"')),
    windows(160, 146, 2, 1, 58, 0, () => "#ffd77a", 22, 24), line("M171 146v24M160 158h22M229 146v24M218 158h22", "#7a4a44", 1.8), path("M190 210v-26a10 10 0 0 1 20 0v26z", "#5a3440"),
    rect(276, 166, 28, 20, "#ffd77a", 'rx="2"'), line("M272 164h36l4 8h-44z", "#d9573f", 3),
    path("M160 170l-30 44h80l-28-44z", "#ffd77a", 'opacity=".12"'), rect(0, 208, 480, 32, "#151c38"),
    // The tortoise on the path, on its way to the bakery.
    path("M362 214a21 15 0 0 1 42 0z", "#8a9a5a"), line("M372 211l6-9h10l6 9M378 202l-3-4M388 202l3-4", "#5f6f3f", 1.8), path("M403 214q2-9 9-9 6 1 5 6-1 4-8 4z", "#a9b478"), circle(412, 209, 1.2, "#151c38"), line("M369 215v4M396 215v4", "#a9b478", 4),
  ].join(""),
);

interface Told {
  slug: string;
  picture: string;
  line: string;
  good: string[];
  less: string[];
  where: string;
  meals: string;
  /** Ticks for "What matters most?". */
  has: ("pool" | "walk" | "nocar" | "quiet")[];
  /** Its place on the drawn map. */
  at: [x: number, y: number, label: "start" | "middle" | "end", dy: number];
}

const TOLD: Record<HotelOption["name"], Told> = {
  "Olive Comet Resort": {
    slug: "olive", picture: oliveComet, line: "Everything on a quiet cove, and nothing to decide.",
    good: ["All meals and local drinks are in the price", "Three pools, one for adults, and tennis for Theo"], less: ["The old town is 20 minutes away by shuttle", "Dinner is a buffet most nights"],
    where: "On a cove 9 km west of Chania", meals: "Everything", has: ["pool", "nocar", "quiet"], at: [150, 128, "middle", 34],
  },
  "Harbour Thimble House": {
    slug: "harbour", picture: harbourThimble, line: "The old harbor at your door, and breakfast on the roof.",
    good: ["In the middle of the old town", "Breakfast cooked to order, the best of the lot", "The terrace Maya loved"], less: ["No pool", "Four flights of stairs"],
    where: "Old harbor, two minutes from the lighthouse walk", meals: "Breakfast", has: ["walk", "nocar", "quiet"], at: [640, 96, "middle", -32],
  },
  "Salt Button Hotel": {
    slug: "salt", picture: saltButton, line: "Free bikes, a small pool, and a beach ten minutes away.",
    good: ["Ten minutes' walk to a sandy beach", "Bikes are free, and the old town is close"], less: ["Street noise at the front; ask for a room at the back"],
    where: "Between the old town and the beach", meals: "Breakfast", has: ["pool", "walk", "nocar"], at: [500, 128, "middle", 34],
  },
  "Tortoise Moon Apartments": {
    slug: "tortoise", picture: tortoiseMoon, line: "A kitchen of your own, with a bakery next door.",
    good: ["The lowest price a night", "Kitchen, shared pool and free parking"], less: ["Needs a car or the bus", "No meals, so food adds up"],
    where: "Village 5 km south of Chania", meals: "None", has: ["pool", "quiet"], at: [585, 226, "end", 5],
  },
};

const WISHES: [Told["has"][number], string][] = [["pool", "A pool"], ["walk", "Walk to the old town"], ["nocar", "No car or bus needed"], ["quiet", "Quiet at night"]];

/** A coast from the west cove to the old harbor, with a numbered pin for each hotel. */
const coast = (hotels: HotelOption[]) =>
  picture(
    `Drawn map, not to scale: ${hotels.map((h, i) => `${i + 1} ${h.name}, ${TOLD[h.name].where}`).join("; ")}`,
    [
      rect(0, 0, 800, 270, "var(--sea)"),
      ...range(16).map((i) => line(`M${spot(`cx${i}`, 10, 760)} ${spot(`cy${i}`, 12, 74)}q6-5 12 0t12 0`, "var(--ripple)", 2)),
      path("M0 118q50-6 78 14 20 26 66 24 44-2 60-30 40-20 96-10 40 14 88 8 60-14 118 0 44 10 70-8 14-16 40-12l6-12h30l4 14q30 4 50 0 50-10 94-2v166H0z", "var(--land)"),
      line("M0 118q50-6 78 14 20 26 66 24 44-2 60-30 40-20 96-10 40 14 88 8 60-14 118 0 44 10 70-8 14-16 40-12l6-12h30l4 14q30 4 50 0 50-10 94-2", "var(--sand)", 7),
      ...([[80, 214, 60], [250, 232, 80], [400, 210, 56], [730, 214, 70]] as const).map(([x, y, w]) => path(`M${x - w} ${y + 26}l${w}-40 ${w} 40z`, "var(--hill)")),
      line("M150 180q150 36 330 10 100-14 140-48M620 142q10 40-10 76", "var(--road)", 3, 'stroke-dasharray="1 8"'),
      ...range(7).map((i) => rect(604 + i * 11, 122 - (i % 3) * 5, 9, 14 + (i % 3) * 5, i % 2 ? "var(--roof)" : "var(--wall)")),
      `<text x="24" y="30" class="maplabel">Drawn from memory, not to scale</text>`,
      ...hotels.map((h, i) => {
        const [x, y, anchor, dy] = TOLD[h.name].at;
        return `<a href="#${TOLD[h.name].slug}" aria-label="${i + 1}, ${esc(h.name)}"><g class="mark">${circle(x, y - 8, 26, "transparent")}${path(`M${x} ${y + 16}q-15-15-15-24a15 15 0 0 1 30 0q0 9-15 24z`, "var(--pin)", 'stroke="var(--land)" stroke-width="2"')}<text x="${x}" y="${y - 3}" class="pin">${i + 1}</text></g><text x="${anchor === "end" ? x - 22 : x}" y="${y + dy}" text-anchor="${anchor}" class="mapname">${esc(h.name.replace(/ (Resort|House|Hotel|Apartments)$/, ""))}</text></a>`;
      }),
    ].join(""),
    800,
    270,
  ).replace('role="img"', 'role="group"');

export function hotelsPage(o: { day: string; dates: string; nights: number; hotels: HotelOption[]; usd: (cents: number) => string; left_out: string[] }): string {
  const { hotels, usd } = o;
  const sum = (h: HotelOption) => h.travel_cents + h.hotel_cents + h.food_cents;
  const most = Math.max(...hotels.map(sum));
  const parts = [["travel", "Flights, bags and rides", "travel_cents"], ["hotel", "Hotel with tax", "hotel_cents"], ["food", "Food that isn't included", "food_cents"]] as const;
  const [first, second] = [...hotels].sort((a, b) => sum(a) - sum(b)) as [HotelOption, HotelOption];
  if (first.name !== "Olive Comet Resort") throw new Error("The presentation recommends Olive Comet Resort as the cheapest whole trip, and it isn't");

  const body = `<header class="wrap top">
<p class="small">Athens and Crete, for Maya and Theo. Made on ${esc(o.day)}.</p>
<h1>Four places to sleep in Chania</h1>
<p class="lede">All four fit the brief and the same flights: ${esc(o.dates)}, ${o.nights} nights on Crete. <strong>We'd book Olive Comet Resort.</strong> It's on sale, and with every meal in the price the whole trip comes to ${esc(first.total)}, the least of the four.</p>
</header>
<div class="wrap map">${coast(hotels)}</div>
<main class="wrap">
<section aria-labelledby="wish">
<h2 id="wish">What matters most?</h2>
<div class="wishes">${WISHES.map(([id, label]) => `<button type="button" aria-pressed="false" data-wish="${id}">${label}</button>`).join("")}</div>
<p class="small" id="said" aria-live="polite">Tap what you won't do without. Hotels that don't have it fade.</p>
</section>
<div class="hotels">
${hotels
  .map((h, i) => {
    const t = TOLD[h.name];
    return `<article id="${t.slug}" data-has="${t.has.join(" ")}">
<div class="pic">${t.picture}</div>
<div class="told">
<h3><span class="no">${i + 1}</span>${esc(h.name)}</h3>
<p>${esc(t.line)}</p>
<p class="price"><strong>${esc(h.total)}</strong> <span class="small">the whole trip for two, <span class="nb">${esc(h.nightly)} a night</span></span></p>
<ul>${t.good.map((g) => `<li class="yes">${esc(g)}</li>`).join("")}${t.less.map((g) => `<li class="but">${esc(g)}</li>`).join("")}</ul>
${h.verdicts.length ? `<p class="small">${h.verdicts.map((v) => `${esc(v.who)}: ${esc(v.verdict)}${v.note ? `. “${esc(v.note)}”` : "."}`).join("<br>")}</p>` : ""}
</div>
</article>`;
  })
  .join("\n")}
</div>
<section aria-labelledby="money">
<h2 id="money">Where the money goes</h2>
<p>The flights cost the same whichever you pick. The cheap rooms lose their lead once you eat: we count $125 a day for food where it isn't included, and a quarter less with breakfast.</p>
<ul class="legend" aria-hidden="true">${parts.map(([id, label]) => `<li><i class="${id}"></i>${label}</li>`).join("")}</ul>
<table>
<thead><tr><th scope="col">Hotel</th>${parts.map(([, label]) => `<th scope="col">${label}</th>`).join("")}<th scope="col">Whole trip</th></tr></thead>
<tbody>
${[...hotels]
  .sort((a, b) => sum(a) - sum(b))
  .map((h) => `<tr><th scope="row">${esc(h.name)}</th>${parts.map(([id, label, k]) => `<td class="${id}" style="--share:${n((h[k] / most) * 1000) / 1000}"${h[k] ? ` title="${label}: ${esc(usd(h[k]))}"` : ""}><span>${esc(usd(h[k]))}</span></td>`).join("")}<td class="sum">${esc(h.total)}</td></tr>`)
  .join("\n")}
</tbody>
</table>
</section>
<section aria-labelledby="out">
<h2 id="out">What we left out</h2>
${o.left_out.map((l) => `<p>${esc(l)}</p>`).join("\n")}
</section>
<section aria-labelledby="next">
<h2 id="next">Next</h2>
<p>If Olive Comet isn't your kind of place, ${esc(second.name)} is the runner-up on price at ${esc(second.total)}, and Harbour Thimble House is the one Maya loved. Tell us which, and check Theo's passport before anything is booked.</p>
</section>
</main>
<footer class="wrap small">A made-up trip for the Travel Hub demo: the hotels and prices don't exist, and the pictures are drawn in code.</footer>`;

  const css = `:root{color-scheme:light;--page:#fbf6ea;--card:#fffdf8;--ink:#1d2a35;--soft:#5b6670;--edge:#e4dac4;--focus:#b5561f;--key:#1f6fb8;--key-ink:#fff;--sea:#bfe3e8;--ripple:#8fc9d2;--land:#e9e0bf;--sand:#f7e6b8;--hill:#cdcf9f;--road:#a4946a;--roof:#c9653f;--wall:#fff6e4;--pin:#b5422a;--travel:#69727b;--hotel:#1f6fb8;--food:#b5561f;--on:#fff}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--page:#101a23;--card:#16232e;--ink:#eee8da;--soft:#a5afb6;--edge:#293946;--focus:#f0a06c;--key:#4a96dd;--key-ink:#0d1418;--sea:#17394a;--ripple:#2a5a6c;--land:#3a4338;--sand:#6d6749;--hill:#48533f;--road:#8d8a68;--roof:#a5583c;--wall:#cbbf9f;--pin:#ec8a63;--travel:#94a0a8;--hotel:#4a96dd;--food:#dd7f48;--on:#0d1418}}
h1,h2,h3{font-family:"New York",ui-serif,"Iowan Old Style","Palatino Linotype",Georgia,serif;font-weight:600;line-height:1.15;text-wrap:balance}
h1{font-size:clamp(32px,6vw,54px);margin:6px 0 14px;letter-spacing:-.015em}
h2{font-size:26px;margin-bottom:10px}
h3{font-size:22px;display:flex;align-items:center;gap:10px}
.top{padding-top:44px;padding-bottom:30px}
.lede{font-size:18px;max-width:42em}
.map svg{border-radius:14px}
.mark{transform-box:fill-box;transform-origin:50% 92%}
.maplabel{font-size:13px;fill:var(--soft)}
.mapname{font-size:15px;font-weight:600;fill:var(--ink)}
.pin{font-size:15px;font-weight:700;fill:var(--land);text-anchor:middle}
section{margin-top:44px;max-width:46em}
section p+p{margin-top:8px}
.wishes{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.wishes button{border:1.5px solid var(--edge);background:var(--card);border-radius:99px;padding:9px 16px;min-height:44px}
.wishes button[aria-pressed=true]{background:var(--key);border-color:var(--key);color:var(--key-ink)}
.hotels{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:20px;margin-top:20px}
article{background:var(--card);border:1px solid var(--edge);border-radius:14px;overflow:hidden;scroll-margin-top:16px;transition:opacity .2s}
article.off{opacity:.38}
.pic svg{aspect-ratio:2/1}
.told{padding:18px 20px 20px;display:grid;gap:10px}
.no{flex:none;width:26px;height:26px;border-radius:50%;background:var(--pin);color:var(--card);font:700 14px/26px ui-sans-serif,system-ui,sans-serif;text-align:center}
.price strong{font-size:26px;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.nb{white-space:nowrap}
.told ul{list-style:none;padding:0;display:grid;gap:5px;font-size:15px}
.told li{padding-left:22px;position:relative}
.told li::before{position:absolute;left:2px;font-weight:700}
.yes::before{content:"+"}
.but::before{content:"\\2212"}
.but{color:var(--soft)}
.legend{list-style:none;display:flex;flex-wrap:wrap;gap:4px 18px;padding:0;margin:16px 0 4px;font-size:14px}
.legend i{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:7px;vertical-align:-1px}
i.travel,td.travel{background:var(--travel)}i.hotel,td.hotel{background:var(--hotel)}i.food,td.food{background:var(--food)}
table,tbody,tr{display:block}
thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
tbody tr{display:flex;flex-wrap:wrap;gap:0 2px;padding:9px 0;align-items:center}
tbody th{flex:1 0 auto;text-align:left;font-weight:600;font-size:15px}
td{padding:0;font-variant-numeric:tabular-nums}
td.travel,td.hotel,td.food{order:2;flex:0 0 calc((100% - 6px)*var(--share));height:26px;font-size:13px;line-height:26px;color:var(--on);text-align:center;white-space:nowrap;margin-top:4px}
td.food{border-radius:0 4px 4px 0}
td.food[style="--share:0"]{display:none}
td.sum{order:1;flex:0 0 auto;font-weight:700}
tbody tr::after{content:"";order:1;flex-basis:100%}
footer.wrap{margin-top:48px;padding-top:18px;padding-bottom:40px;border-top:1px solid var(--edge)}
@media(max-width:640px){.mapname{display:none}.maplabel{font-size:27px}.mark{transform:scale(1.7)}}
@media(prefers-reduced-motion:reduce){article{transition:none}}`;

  const script = `const said=document.getElementById("said"),was=said.textContent,wishes=[...document.querySelectorAll("[data-wish]")];
for(const b of wishes)b.addEventListener("click",()=>{
  b.setAttribute("aria-pressed",b.getAttribute("aria-pressed")!=="true");
  const want=wishes.filter(w=>w.getAttribute("aria-pressed")==="true").map(w=>w.dataset.wish),left=[];
  for(const a of document.querySelectorAll("article")){
    const ok=want.every(w=>a.dataset.has.split(" ").includes(w));
    a.classList.toggle("off",!ok);
    if(ok)left.push(a.querySelector("h3").lastChild.textContent);
  }
  said.textContent=!want.length?was:left.length?[left.slice(0,-1).join(", "),left.at(-1)].filter(Boolean).join(" and ")+(left.length>1?" have":" has")+(want.length>1?" all of that.":" that."):"None of the four has all of that. Take one back.";
});
// The map's pins: a page opened from memory can't follow "#name" links by itself in every browser.
for(const a of document.querySelectorAll('.map a'))a.addEventListener("click",e=>{e.preventDefault();document.getElementById(a.getAttribute("href").slice(1)).scrollIntoView({behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"auto":"smooth"})});`;
  return page("Four places to sleep in Chania", css, body, script);
}

// ==== Three ways to see the northern lights ====

const ridge = (seed: string, y: number, up: number, w: number, h: number, step: number) => `M0 ${h}V${y}${range(Math.ceil(w / step) + 1).map((i) => `L${i * step} ${n(y - chance(`${seed}${i}`) * up)}`).join("")}V${h}z`;
/** A curtain of light: upright rays, side by side along a slow wave, each fading upward. */
const curtain = (seed: string, y: number, tall: number, fill: string, cls: string) =>
  `<g class="${cls}">${range(76)
    .map((i) => {
      const x = i * 16 - 110;
      const foot = y + Math.sin(i * 0.11 + chance(seed) * 6) * 34 + Math.sin(i * 0.31) * 9;
      const h = tall * (0.45 + 0.55 * Math.abs(Math.sin(i * 0.17 + chance(`${seed}s`) * 6))) * (0.75 + chance(`${seed}${i}`) * 0.25);
      return rect(x, foot - h, 17, h, `url(#${fill})`, `opacity="${n(0.35 + 0.65 * chance(`${seed}o${i}`))}"`);
    })
    .join("")}</g>`;

const sky = picture(
  "Drawing: green and violet northern lights over snowy mountains and a small harbor town",
  [
    `<defs><linearGradient id="night" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#070b1d"/><stop offset="1" stop-color="#17324a"/></linearGradient>${([["green", "#5cf2a8"], ["teal", "#3fd0c4"], ["violet", "#a77bf0"]] as const).map(([id, c]) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity="0"/><stop offset=".6" stop-color="${c}" stop-opacity=".22"/><stop offset=".9" stop-color="${c}" stop-opacity=".85"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient>`).join("")}<filter id="soft" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="5 3"/></filter><filter id="fog" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="14"/></filter></defs>`,
    rect(0, 0, 1000, 420, "url(#night)"), `<g class="starry">${stars("polar", 130, 1000, 270)}</g>`,
    `<g class="aurora" filter="url(#soft)">${curtain("v", 175, 170, "violet", "c1")}${curtain("t", 270, 150, "teal", "c3")}${curtain("g", 235, 210, "green", "c2")}</g>`,
    `<g class="clouds" filter="url(#fog)">${range(18).map((i) => `<ellipse class="${i % 2 ? "some" : "more"}" cx="${spot(`kx${i}`, 0, 1000)}" cy="${spot(`ky${i}`, 20, 230)}" rx="${spot(`kr${i}`, 110, 210)}" ry="${spot(`kh${i}`, 28, 60)}" fill="#33435a"/>`).join("")}</g>`,
    path(ridge("far", 300, 90, 1000, 420, 62), "#24405a"), path(ridge("mid", 330, 70, 1000, 420, 48), "#c9dbe8", 'opacity=".9"'), path(ridge("near", 352, 46, 1000, 420, 40), "#8fb0c8"),
    rect(0, 356, 1000, 64, "#0d1c30"),
    ...range(26).map((i) => { const x = 130 + i * 29 + spot(`sx${i}`, -6, 6); const h = spot(`sh${i}`, 16, 34); const c = ["#8e3b36", "#d9b25f", "#3f6079", "#e8e2d2", "#5d7a58"][i % 5]!; return `${rect(x, 358 - h, 22, h, c)}${path(`M${n(x - 2)} ${n(358 - h)}l13-10 13 10z`, "#eef4f8")}${rect(x + 4, 363 - h, 5, 6, "#ffd77a")}${rect(x + 13, 363 - h, 5, 6, chance(`sl${i}`) > 0.4 ? "#ffd77a" : "#22303f")}`; }),
    ...range(30).map((i) => rect(spot(`rx${i}`, 120, 880), 366 + (i % 8) * 6, spot(`rw${i}`, 8, 30), 2, i % 4 ? "#ffd77a" : "#5cf2a8", `opacity="${spot(`ro${i}`, 0.15, 0.5)}"`)),
  ].join(""),
  1000,
  420,
);

const nightBase = (id: string, glow: string) => `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a1026"/><stop offset="1" stop-color="#1d3d55"/></linearGradient></defs>${rect(0, 0, 480, 240, `url(#${id})`)}${stars(id, 45, 480, 120)}${range(3).map((i) => line(`M-10 ${70 + i * 18}Q110 ${20 + i * 22} 240 ${66 + i * 14}T490 ${40 + i * 20}`, glow, 16 - i * 4, `opacity="${n(0.2 + i * 0.13)}"`)).join("")}`;

const minibus = picture(
  "Drawing: a small minibus parked on a snowy road under green light, its headlights on",
  [
    nightBase("mb", "#5cf2a8"), path(ridge("mbr", 160, 60, 480, 240, 44), "#35546d"), rect(0, 164, 480, 76, "#dbe8f0"), path("M0 214q180-22 480-6v32H0z", "#4a5a6a"), line("M20 226q180-20 460-8", "#e8d9a0", 3, 'stroke-dasharray="26 20"'),
    path("M338 184l130-16v56z", "#ffe9a8", 'opacity=".45"'),
    path("M150 202v-52q0-12 12-12h120q12 0 20 10l22 28q14 2 14 14v12z", "#c8473a"), path("M150 176h176q12 3 12 14v12H150z", "#a5352c"),
    ...[164, 200, 236].map((x) => rect(x, 148, 30, 22, "#ffe2a0", 'rx="3"')), path("M274 148h12l18 22h-30z", "#cfe6f0"), circle(334, 188, 4, "#fff6cf"), rect(158, 132, 116, 6, "#e8e2d2", 'rx="2"'),
    ...[188, 300].map((x) => `${circle(x, 204, 15, "#1b2430")}${circle(x, 204, 6, "#9fb0bd")}`),
    // Two people looking up.
    ...([[72, "#e0a33f"], [98, "#3f8fa9"]] as const).map(([x, c]) => `${path(`M${x - 9} 214v-24q0-10 9-10t9 10v24z`, c)}${circle(x, 172, 8, "#f0c9a5")}${path(`M${x - 9} 171q2-11 10-11t8 9z`, "#7a3f5a")}`),
  ].join(""),
);
const boat = picture(
  "Drawing: a small boat with lit windows on a dark fjord between steep mountains",
  [
    nightBase("fb", "#3fd0c4"), path("M0 176V84l54-36 46 52 40-20 60 96z", "#2b4a63"), path("M480 176V64l-60-24-50 62-34-14-66 88z", "#2b4a63"), path("M54 48l46 52-22-8-14 10-20-16z", "#dbe8f0"), path("M420 40l-50 62 26-10 16 10 24-20z", "#dbe8f0"),
    rect(0, 174, 480, 66, "#10293d"), ...range(20).map((i) => rect(spot(`bx${i}`, 0, 440), 182 + (i % 9) * 6, spot(`bw${i}`, 14, 50), 2, i % 3 ? "#3fd0c4" : "#ffd77a", `opacity="${spot(`bo${i}`, 0.15, 0.45)}" rx="1"`)),
    path("M132 178h210l-20 30q-4 5-11 5H166q-7 0-11-5z", "#e8e2d2"), path("M138 187h196l-6 9H144z", "#2f6f94"), rect(180, 148, 108, 30, "#f6f1e4", 'rx="3"'), rect(206, 130, 50, 18, "#e8e2d2", 'rx="3"'),
    ...range(5).map((i) => rect(188 + i * 20, 155, 13, 13, "#ffd77a", 'rx="2"')), rect(213, 134, 36, 9, "#ffd77a", 'rx="2"'), line("M231 130v-24M231 110l-46 38M231 110l70 66", "#9fb0bd", 1.6), circle(231, 104, 3, "#ff9d6b"),
  ].join(""),
);
const hill = picture(
  "Drawing: two people with a flask on a snowy hill above the lights of a town",
  [
    nightBase("hl", "#a77bf0"), path(ridge("hlr", 158, 50, 480, 240, 52), "#2b4a63"), rect(0, 160, 480, 80, "#14283c"),
    ...range(44).map((i) => circle(spot(`lx${i}`, 10, 330), spot(`ly${i}`, 164, 206), spot(`lr${i}`, 1, 2.4), i % 5 ? "#ffd77a" : "#ffb27a", `opacity="${spot(`lo${i}`, 0.5, 1)}"`)),
    path("M0 240v-14q120-6 220-34t260-52v100z", "#dbe8f0"), path("M0 240v-4q140-8 250-34t230-38v76z", "#b9cedc"),
    ...([[330, 176, "#c8473a"], [362, 168, "#3f8fa9"]] as const).map(([x, y, c]) => `${path(`M${x - 12} ${y + 22}v-22q0-12 12-12t12 12v22z`, c)}${circle(x, y - 20, 9, "#f0c9a5")}${path(`M${x - 10} ${y - 20}q1-12 10-12t10 12z`, "#e0a33f")}${circle(x, y - 33, 3, "#fff3df")}`),
    rect(384, 176, 8, 16, "#9fb0bd", 'rx="2"'), rect(384, 172, 8, 5, "#c8473a", 'rx="1"'), line("M388 168q-5-6 0-11t0-11", "#eef4f8", 2, 'opacity=".6"'),
    ...[[428, 140], [452, 132]].map(([x, y]) => `${path(`M${x} ${y! - 46}l16 26h-8l12 22h-40l12-22h-8z`, "#1f4a48")}${path(`M${x} ${y! - 46}l8 13h-16z`, "#eef4f8")}`),
  ].join(""),
);

type Night = "clear" | "patchy" | "overcast";
const NIGHTS: [Night, string][] = [["clear", "Clear"], ["patchy", "Patchy"], ["overcast", "Overcast"]];
const WAYS: { id: string; name: string; who: string; picture: string; line: string; facts: [string, string][]; nights: Record<Night, string> }[] = [
  {
    id: "minibus", name: "Chase them by minibus", who: "Made-up Night Tours", picture: minibus, line: "Eight seats, a driver who reads the clouds, and warm suits to borrow.",
    facts: [["How long", "18:30 to about half past midnight"], ["Keeps you warm", "Suits, boots and a warm bus"], ["If plans change", "Free to cancel until March 8"]],
    nights: { clear: "Stops outside town, away from the street lights.", patchy: "This is what it's for: it drives to the gap in the clouds.", overcast: "Drives as far as it takes, but some nights there's no gap to find." },
  },
  {
    id: "boat", name: "Watch from the fjord", who: "Made-up Fjord Boats", picture: boat, line: "Two calm hours on the water, with soup below deck.",
    facts: [["How long", "19:00 to 21:00"], ["Keeps you warm", "A heated cabin; the deck is cold"], ["If plans change", "Money back only if they don't sail"]],
    nights: { clear: "Dark water, no street lights, the lights twice over.", patchy: "It stays in the fjord, so you wait for a gap to come to you.", overcast: "Sails anyway, as a boat trip with soup." },
  },
  {
    id: "hill", name: "Walk up the hill", who: "On your own", picture: hill, line: "A bus to the last stop, a flask, and nobody else's schedule.",
    facts: [["How long", "As long as your toes allow"], ["Keeps you warm", "Whatever you packed"], ["If plans change", "Nothing to cancel"]],
    nights: { clear: "Go. The town glows below, so only the bright ones show.", patchy: "Look out of the window first, and go when it opens.", overcast: "Stay in the sauna. It costs nothing to try tomorrow." },
  },
];

export const LIGHTS_PICK = "minibus";

export function lightsPage(o: { day: string; prices: Record<string, string> }): string {
  const body = `<header>
<div class="sky">${sky}</div>
<div class="wrap over">
<p class="small">Northern lights, for Maya and Theo. Made on ${esc(o.day)}.</p>
<h1>Three ways to see the northern lights</h1>
</div>
</header>
<main class="wrap">
<p class="lede"><strong>We'd take the minibus on March 10.</strong> Clouds decide this more than anything, and it's the only one of the three that can drive out from under them. March 11, 13 and 14 stay open for the hill, which costs almost nothing.</p>
<section aria-labelledby="cloud">
<h2 id="cloud">How cloudy is it that night?</h2>
<div class="nights" role="group" aria-labelledby="cloud">${NIGHTS.map(([id, label]) => `<button type="button" data-night="${id}" aria-pressed="${id === "clear"}">${label}</button>`).join("")}</div>
</section>
<div class="ways" aria-live="polite">
${WAYS.map(
  (w) => `<article>
<div class="pic">${w.picture}${w.id === LIGHTS_PICK ? '<span class="pick">Our pick</span>' : ""}</div>
<div class="told">
<div><h3>${esc(w.name)}</h3><p class="small">${esc(w.who)}</p></div>
<p>${esc(w.line)}</p>
<p class="price"><strong>${esc(o.prices[w.id]!)}</strong> <span class="small">for two</span></p>
<div class="then">${NIGHTS.map(([id, label]) => `<p data-if="${id}"${id === "clear" ? "" : " hidden"}><b>${label}:</b> ${esc(w.nights[id])}</p>`).join("")}</div>
<dl>${w.facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
</div>
</article>`,
).join("\n")}
</div>
<section aria-labelledby="any">
<h2 id="any">Whichever you choose</h2>
<p>Nobody can promise the lights. Go early in the week, so a cloudy night leaves you others. Bring the tripod and a spare battery, kept warm in a pocket: cold empties them fast.</p>
</section>
</main>
<footer class="wrap small">A made-up trip for the Travel Hub demo: the tours and prices don't exist, and the pictures are drawn in code.</footer>`;

  // A night page: the same in light and dark mode.
  const css = `:root{color-scheme:dark;--page:#0d1c30;--card:#13263d;--ink:#eaf2f6;--soft:#a3b6c6;--edge:#24405a;--focus:#5cf2a8;--green:#5cf2a8}
h1,h2,h3{font-family:"Avenir Next","Segoe UI",ui-sans-serif,system-ui,sans-serif;line-height:1.15;text-wrap:balance}
header{position:relative}
.sky svg{height:clamp(340px,46vw,500px)}
.over{position:absolute;inset:0;padding-top:34px}
.over .small{color:#d5e3ec}
h1{font-size:clamp(34px,6.4vw,62px);font-weight:700;letter-spacing:-.025em;max-width:11em;margin-top:6px;text-shadow:0 1px 18px #070b1d}
h2{font-size:22px;font-weight:650;margin-bottom:12px}
h3{font-size:20px;font-weight:650}
.lede{font-size:18px;max-width:42em;margin-top:28px}
section{margin-top:38px;max-width:46em}
.nights{display:inline-flex;border:1px solid var(--edge);border-radius:12px;background:var(--card);padding:4px;gap:4px}
.nights button{border:0;background:none;border-radius:9px;padding:9px 18px;min-height:44px}
.nights button[aria-pressed=true]{background:var(--green);color:#062a1b;font-weight:600}
.ways{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:18px;margin-top:18px}
article{background:var(--card);border:1px solid var(--edge);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
.pic{position:relative}
.pic svg{aspect-ratio:2/1}
.pick{position:absolute;left:14px;bottom:-13px;background:var(--green);color:#062a1b;font-size:13px;font-weight:650;border-radius:99px;padding:3px 12px}
.told{padding:22px 18px 18px;display:grid;gap:12px;align-content:start}
.price strong{font-size:26px;letter-spacing:-.01em}
.then{border-left:3px solid var(--green);padding-left:12px;min-height:4.7em}
dl{margin:0;font-size:14px;display:grid;gap:8px;border-top:1px solid var(--edge);padding-top:12px}
dt{color:var(--soft)}
dd{margin:0}
footer.wrap{margin-top:44px;padding-top:18px;padding-bottom:40px;border-top:1px solid var(--edge)}
.aurora,.clouds ellipse,.starry{transition:opacity .8s}
.clouds ellipse{opacity:0}
[data-sky=patchy] .some,[data-sky=overcast] .clouds ellipse{opacity:.93}
[data-sky=patchy] .aurora{opacity:.75}
[data-sky=overcast] .aurora{opacity:.12}
[data-sky=overcast] .starry{opacity:.1}
@keyframes sway{from{transform:translateX(-26px) scaleY(.94)}to{transform:translateX(26px) scaleY(1.05)}}
.aurora g{animation:sway 11s ease-in-out infinite alternate;transform-origin:50% 60%}
.aurora .c2{animation-duration:15s;animation-direction:alternate-reverse}
.aurora .c3{animation-duration:19s}
@media(prefers-reduced-motion:reduce){.aurora g{animation:none}.aurora,.clouds ellipse,.starry{transition:none}}`;

  const script = `const all=[...document.querySelectorAll("[data-night]")];
for(const b of all)b.addEventListener("click",()=>{
  for(const x of all)x.setAttribute("aria-pressed",x===b);
  document.documentElement.dataset.sky=b.dataset.night;
  for(const p of document.querySelectorAll("[data-if]"))p.hidden=p.dataset.if!==b.dataset.night;
});`;
  return page("Three ways to see the northern lights", css, body, script);
}
