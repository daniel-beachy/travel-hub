import { Marked } from "marked";
import { type Booking, listBookings, type PlanDay, type TripPlan, tripPlan } from "./bookings.ts";
import { dateSpan, isDate, today } from "./dates.ts";
import type { Deps } from "./deps.ts";
import { tripFolder } from "./notebook.ts";
import type { Trip } from "./trips.ts";

/**
 * The offline trip guide: one HTML file with everything needed on the trip, for a
 * phone with no signal. It holds confirmation numbers, so it is never published:
 * the owner keeps it in their own files. Phone file previews don't run scripts or
 * load neighbours, so it has neither: plain HTML, inline CSS, <details> to fold.
 *
 * Bookings, days and transfers come from the hub. guide.md in the trip's folder
 * adds the rest: "## 2030-03-04 Title" sections join that day, others follow the days.
 */
export interface GuideInput {
  trip: Trip;
  plan: TripPlan;
  /** guide.md's text, when the trip has one. */
  markdown: string | null;
  /** ISO time the guide was made. */
  made: string;
  /** Time zone for the "made" line (default: the machine's). */
  timeZone?: string;
}

export interface GuideNotes {
  intro: string;
  days: Map<string, { title: string; text: string }>;
  sections: { title: string; text: string }[];
}

/** Split guide.md at its "## " headings. Fenced code is left alone. */
export function parseGuideNotes(markdown: string | null): GuideNotes {
  const out: GuideNotes = { intro: "", days: new Map(), sections: [] };
  if (!markdown) return out;
  const parts: { head: string | null; lines: string[] }[] = [{ head: null, lines: [] }];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const h = fenced ? null : /^##\s+(.+?)\s*$/.exec(line);
    if (h) parts.push({ head: h[1]!, lines: [] });
    else parts.at(-1)!.lines.push(line);
  }
  for (const { head, lines } of parts) {
    const text = lines.join("\n").trim();
    if (head === null) {
      out.intro = text.replace(/^#\s+.*(\n|$)/, "").trim();
      continue;
    }
    const d = /^(\d{4}-\d{2}-\d{2})\b[\s·:–-]*(.*)$/.exec(head);
    if (d && isDate(d[1]!)) {
      const cur = out.days.get(d[1]!);
      out.days.set(d[1]!, cur ? { title: cur.title || d[2]!, text: `${cur.text}\n\n${text}` } : { title: d[2]!, text });
    } else if (text) out.sections.push({ title: head, text });
  }
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The notes come partly from web pages: raw HTML shows as text, images are dropped (they'd need a signal), and only safe links stay.
const md = new Marked({
  gfm: true,
  renderer: {
    html: ({ text }) => esc(text),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      return /^(https?:|mailto:|tel:)/i.test(href) ? `<a href="${esc(href)}">${label}</a>` : label;
    },
    image: ({ text }) => esc(text),
    table(token) {
      const row = (cells: typeof token.header, tag: "th" | "td") => `<tr>${cells.map((c) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`).join("")}</tr>`;
      return `<div class="scroll"><table><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((r) => row(r, "td")).join("")}</tbody></table></div>`;
    },
    checkbox: ({ checked }) => (checked ? "☑ " : "☐ "),
  },
});
const render = (text: string) => md.parse(text, { async: false }) as string;

/** Phone numbers with a country code become call links. */
function withCalls(text: string): string {
  return esc(text).replace(/\+\d[\d\s().-]{7,18}\d/g, (n) => `<a href="tel:${n.replace(/[^\d+]/g, "")}">${n}</a>`);
}

const dayLong = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const dayMid = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
function clock(t: string): string {
  const [h, m] = t.split(":").map(Number);
  return `${h! % 12 || 12}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`;
}
const at = (s: string) => `${dayMid(s)}${s.length > 10 ? `, ${clock(s.slice(11, 16))}` : ""}`;

const KIND: Record<Booking["kind"], string> = { flight: "Flight", stay: "Stay", car: "Car", transfer: "Transfer", activity: "Activity", other: "Booking" };
const WHEN: Record<Booking["kind"], [string, string]> = {
  flight: ["Leaves", "Lands"],
  stay: ["Check in", "Check out"],
  car: ["Pick up", "Return"],
  transfer: ["Starts", "Ends"],
  activity: ["Starts", "Ends"],
  other: ["Starts", "Ends"],
};

function bookingCard(b: Booking): string {
  const rows: [string, string][] = [];
  if (b.from && b.to) rows.push(["Route", esc([`${b.from} → ${b.to}`, b.flight_numbers].filter(Boolean).join(" · "))]);
  rows.push([WHEN[b.kind][0], esc(at(b.starts))]);
  if (b.ends) rows.push([WHEN[b.kind][1], esc(at(b.ends))]);
  if (b.room) rows.push(["Room", esc(b.room)]);
  if (b.provider) rows.push(["Booked with", esc(b.provider)]);
  if (b.contact) rows.push(["Contact", withCalls(b.contact)]);
  if (b.refundable_until) rows.push(["Free to cancel", `through ${esc(dayMid(b.refundable_until))}`]);
  if (b.notes) rows.push(["Notes", withCalls(b.notes)]);
  return `<article class="card" id="b${b.id}">
<p class="kind">${KIND[b.kind]}</p>
<h3>${esc(b.title)}</h3>
${b.confirmation ? `<p class="conf"><span>Confirmation</span><strong>${esc(b.confirmation)}</strong></p>` : ""}
<dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
</article>`;
}

function dayBlock(date: string, plan: PlanDay | undefined, note: { title: string; text: string } | undefined, bookings: Map<number, Booking>): string {
  const items = (plan?.items ?? [])
    .map((it) => {
      const b = it.booking_id === null ? undefined : bookings.get(it.booking_id);
      // The number is asked for at the start (the desk, the gate), not on the way out.
      const conf = b?.confirmation && b.starts.slice(0, 10) === date && (it.time === null || it.time === b.starts.slice(11, 16)) ? `<p>Confirmation <strong>${esc(b.confirmation)}</strong></p>` : "";
      const text = it.booking_id === null ? esc(it.text) : `<a href="#b${it.booking_id}">${esc(it.text)}</a>`;
      return `<li${it.booked ? "" : ' class="open"'}><span class="time">${it.time ? clock(it.time) : "Any time"}</span><div>${text}${it.booked ? "" : " <em>not booked yet</em>"}${it.detail && it.booked ? `<p>${esc(it.detail)}</p>` : ""}${conf}</div></li>`;
    })
    .join("");
  return `<details class="day" id="d${date}" open>
<summary><span>${esc(dayLong(date))}</span>${note?.title ? `<small>${esc(note.title)}</small>` : ""}</summary>
${items ? `<ul class="items">${items}</ul>` : ""}
${note?.text ? `<div class="md">${render(note.text)}</div>` : ""}
${!items && !note?.text ? `<p class="quiet">Nothing planned.</p>` : ""}
${plan?.night ? `<p class="night">Tonight: ${esc(plan.night.label)}</p>` : ""}
</details>`;
}

/** How to get between each stay and the airports in use: the booked ones, else every one the trip allows. */
function transfers(trip: Trip, plan: TripPlan): { title: string; text: string }[] {
  const booked = new Set(plan.bookings.flatMap((b) => (b.kind === "flight" ? [b.from, b.to] : [])));
  return trip.spec.stays.flatMap((s) => {
    const all = Object.entries(s.ground_notes ?? {});
    const used = all.filter(([ap]) => booked.has(ap));
    return (used.length ? used : all).map(([ap, how]) => ({ title: `${ap} airport and ${s.label}`, text: how }));
  });
}

const CSS = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--ink:#14181f;--muted:#566070;--line:#dde2e8;--accent:#0b6390;--wash:#e6f1f7}
@media(prefers-color-scheme:dark){:root{--bg:#0e1013;--card:#171a20;--ink:#eceef1;--muted:#a3acb9;--line:#2a2f38;--accent:#6cc0ea;--wash:#16303e}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-padding-top:4rem}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.5 -apple-system,system-ui,sans-serif;overflow-wrap:break-word}
main,header{max-width:42rem;margin:0 auto;padding:0 1rem}
header{padding-top:1.75rem}
h1{font:600 1.9rem/1.15 ui-serif,Georgia,serif;margin:0 0 .25rem;text-wrap:balance}
h2{font:600 1.35rem/1.2 ui-serif,Georgia,serif;margin:2.25rem 0 .75rem}
h3{font-size:1.1rem;line-height:1.3;margin:0}
p{margin:.4rem 0}
a{color:var(--accent)}
.sub,.quiet,.night,footer{color:var(--muted)}
nav{position:sticky;top:0;z-index:1;background:var(--bg);border-bottom:1px solid var(--line);margin-top:1rem}
nav div{max-width:42rem;margin:0 auto;display:flex;padding:0 .5rem;overflow-x:auto}
nav a{flex:none;padding:.7rem .5rem;min-height:44px;text-decoration:none;font-weight:600;font-size:.95rem}
.card,.day,.more{background:var(--card);border:1px solid var(--line);border-radius:14px;margin:0 0 .75rem}
.card{padding:1rem}
.kind{margin:0;color:var(--muted);font-size:.85rem}
.conf{display:flex;flex-wrap:wrap;align-items:baseline;gap:.15rem .6rem;background:var(--wash);border-radius:10px;padding:.6rem .75rem;margin:.75rem 0}
.conf span{font-size:.9rem;color:var(--muted)}
.conf strong{font:600 1.2rem/1.3 ui-monospace,Menlo,monospace;-webkit-user-select:all;user-select:all}
dl{margin:.5rem 0 0}
dl div{padding:.5rem 0;border-top:1px solid var(--line)}
dl div:first-child{border-top:0}
dt{color:var(--muted);font-size:.85rem}
dd{margin:0}
.items a{display:inline-block;padding:.15rem 0}
a[href^="tel:"]{padding:.8rem 0}
summary{cursor:pointer;min-height:44px;padding:.75rem 1rem;font-weight:600;list-style-position:inside}
summary small{display:block;color:var(--muted);font-weight:400;font-size:.95rem}
.day>:not(summary),.more>:not(summary){margin-left:1rem;margin-right:1rem}
.day>:last-child,.more>:last-child{margin-bottom:1rem}
.items{list-style:none;padding:0;margin-top:0}
.items li{display:grid;grid-template-columns:5.2rem 1fr;gap:.5rem;padding:.4rem 0}
.items p{margin:.1rem 0 0;color:var(--muted);font-size:.95rem}
.items em{font-style:normal;color:var(--muted);font-size:.9rem}
.time{color:var(--muted);font-variant-numeric:tabular-nums;font-size:.95rem;padding-top:.1rem}
.md ul,.md ol{padding-left:1.2rem;margin:.4rem 0}
.md li{margin:.25rem 0}
.md>:first-child{margin-top:0}
.md h3,.md h4{margin:1rem 0 .25rem;font-size:1rem}
.scroll{overflow-x:auto}
table{border-collapse:collapse;font-size:.95rem}
th,td{text-align:left;vertical-align:top;padding:.45rem .9rem .45rem 0;border-bottom:1px solid var(--line)}
.left li{margin:.35rem 0}
footer{font-size:.9rem;padding:1.5rem 0 3rem}
@media(max-width:350px){nav a{font-size:.85rem;padding:.8rem .35rem}}
.items strong{font-family:ui-monospace,Menlo,monospace;color:var(--ink);-webkit-user-select:all;user-select:all}
@media print{nav{display:none}.card,.day{break-inside:avoid}}
`;

/** The guide as one HTML document. Pure. */
export function buildGuide({ trip, plan, markdown, made, timeZone }: GuideInput): string {
  const notes = parseGuideNotes(markdown);
  const planned = new Map(plan.days.map((d) => [d.date, d]));
  const dates = [...new Set([...planned.keys(), ...notes.days.keys()])].sort();
  const legs = trip.spec.legs;
  const first = dates[0] ?? legs[0]!.dates.from;
  const last = dates.at(-1) ?? legs.at(-1)!.dates.to;
  const left = plan.checks.filter((c) => c.level !== "info");
  const how = transfers(trip, plan);
  const byId = new Map(plan.bookings.map((b) => [b.id, b]));
  const sections = [
    ...(how.length ? [{ id: "around", title: "Airport transfers", html: how.map((h) => `<h3>${esc(h.title)}</h3><p>${withCalls(h.text)}</p>`).join("") }] : []),
    ...notes.sections.map((s, i) => ({ id: `s${i + 1}`, title: s.title, html: render(s.text) })),
  ];
  const nav = [
    left.length ? `<a href="#left">To do</a>` : "",
    dates.length ? `<a href="#days">Days</a>` : "",
    plan.bookings.length ? `<a href="#bookings">Bookings</a>` : "",
    sections.length ? `<a href="#more">Good to know</a>` : "",
  ].join("");
  const stamp = new Date(made).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="format-detection" content="telephone=no">
<title>${esc(trip.name)}: trip guide</title>
<style>${CSS}</style>
</head>
<body>
<header>
<h1>${esc(trip.name)}</h1>
<p class="sub">${esc(dateSpan(first, last))} · works with no signal</p>
${notes.intro ? `<div class="md">${render(notes.intro)}</div>` : ""}
</header>
${nav ? `<nav aria-label="Sections"><div>${nav}</div></nav>` : ""}
<main>
${left.length ? `<section id="left"><h2>Still to do</h2><ul class="left">${left.map((c) => `<li>${c.level === "todo" ? "Book: " : ""}${esc(c.text)}</li>`).join("")}</ul></section>` : ""}
${dates.length ? `<section id="days"><h2>Day by day</h2>${dates.map((d) => dayBlock(d, planned.get(d), notes.days.get(d), byId)).join("\n")}</section>` : ""}
${plan.bookings.length ? `<section id="bookings"><h2>Bookings</h2>${plan.bookings.map(bookingCard).join("\n")}</section>` : ""}
${sections.length ? `<section id="more"><h2>Good to know</h2>${sections.map((s) => `<details class="more" id="${s.id}"><summary>${esc(s.title)}</summary><div class="md">${s.html}</div></details>`).join("\n")}</section>` : ""}
<footer>${guideStamp(stamp)} Private: it has your confirmation numbers, so don't post it anywhere public.</footer>
</main>
</body>
</html>
`;
}

const guideStamp = (when: string) => `<span data-made>Made ${esc(when)}. Anything changed since then isn't here.</span>`;

/** Whether two guides say the same thing, whenever each was made. */
export function sameGuide(a: string, b: string): boolean {
  const strip = (s: string) => s.replace(/<span data-made>.*?<\/span>/, "");
  return strip(a) === strip(b);
}

/** Build a trip's guide from the hub and the trip's guide.md. */
export async function tripGuide(deps: Pick<Deps, "db" | "now" | "timeZone" | "notebook">, trip: Trip): Promise<string> {
  const now = deps.now();
  const plan = tripPlan(trip, await listBookings(deps.db, trip.id), today(deps));
  const folder = deps.notebook ? await tripFolder(deps.notebook, trip) : null;
  const markdown = folder ? await deps.notebook!.read(folder, "guide.md") : null;
  return buildGuide({ trip, plan, markdown, made: now.toISOString() });
}
