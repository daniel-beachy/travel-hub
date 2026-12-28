import { type Alert, addAlert, first, getWatch, InvalidInput, type Provider, type SqlDriver, setPaused, setWanted, skipPush, upsertWatch, type Watch } from "@travel-hub/watch";
import { type Deps, NAMESPACE } from "./deps.ts";
import { type Trip, tripOwner } from "./trips.ts";

/**
 * Page watches: a shop, tour or course with no price feed, only a web page. Each
 * check keeps the lines that carry a price (or the words asked for), and a change
 * in those lines raises `page_change`. The rest of the page can change freely.
 */
export interface PageWatchParams {
  url: string;
  /** Also track lines holding any of these words, e.g. "closed", "spring break". */
  words?: string[];
}

export interface PageDetail {
  title: string | null;
  lines: string[];
}

export const PAGE_INTERVAL_MINUTES = 1440;
const MAX_LINES = 120;
const MAX_LINE = 400;
/** Versions a page's lines are compared with, so one that alternates (rotating offers) alerts once, not daily. */
const REMEMBER = 10;
export const PAGE_QUIET_REASON = "page changes are for the team to judge";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", euro: "€", pound: "£", rsquo: "’", lsquo: "‘", hellip: "…" };
function decode(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1]?.toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

/** A page's visible text, one line per block. */
export function pageText(html: string): { title: string | null; lines: string[] } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const body = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(?:br|\/?(?:p|div|li|ul|ol|tr|table|section|article|header|footer|main|nav|aside|h[1-6]|dt|dd|option|button|form|figure|figcaption|blockquote))\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]+>/g, "");
  const clean = (s: string) => decode(s).replace(/\s+/g, " ").trim();
  return { title: title ? clean(title) || null : null, lines: body.split("\n").map(clean).filter(Boolean) };
}

const MONEY = /(?:[$€£]\s?\d|\b(?:USD|MXN|EUR|GBP|CAD)\s?\$?\s?\d|\d[\d.,]*\s?(?:USD|MXN|EUR|GBP|CAD|dollars|pesos)\b)/i;

const CURRENCY = "USD|MXN|EUR|GBP|CAD";
const AMOUNTS = new RegExp(`(?:[$€£]|\\b(?:${CURRENCY}))\\s?\\$?\\s?[\\d.,]+|[\\d.,]+\\s?(?:${CURRENCY}|dollars|pesos)\\b`, "gi");
const BARE_PRICE = new RegExp(`^(?:from\\s)?(?:[$€£]|${CURRENCY}|[\\d.,\\s])+$`, "i");

/** The lines worth watching, each once, in page order. */
export function trackedLines(lines: string[], words: string[] = []): string[] {
  const want = words.map((w) => w.toLowerCase());
  const keep = lines.flatMap((l, i) => {
    if (want.some((w) => l.toLowerCase().includes(w))) return [clip(l)];
    // A line whose only amounts are zero is an empty cart, not a price.
    if (!MONEY.test(l) || !/[1-9]/.test((l.match(AMOUNTS) ?? []).join(""))) return [];
    // Prices on lines of their own say nothing without the line above them.
    let j = i - 1;
    while (j >= 0 && BARE_PRICE.test(lines[j]!)) j--;
    const above = lines[j];
    return [clip(BARE_PRICE.test(l) && above && !MONEY.test(above) && above.length <= 80 ? `${above} · ${l}` : l)];
  });
  return [...new Set(keep)].slice(0, MAX_LINES);
}

/** Cut a very long line at a word. */
function clip(l: string): string {
  return l.length <= MAX_LINE ? l : `${l.slice(0, MAX_LINE).replace(/\s+\S*$/, "")}…`;
}

export function pageProvider(deps: Pick<Deps, "fetchPage">): Provider {
  return async (raw) => {
    const p = raw as unknown as PageWatchParams;
    if (!deps.fetchPage) throw new Error("Page watches aren't available here");
    const { title, lines } = pageText(await deps.fetchPage(p.url));
    const tracked = trackedLines(lines, p.words);
    // An empty read is a failure, not a change: the page may have moved, or draw its prices with scripts.
    if (tracked.length === 0) throw new Error(`No prices${p.words?.length ? " or watched words" : ""} in the page's text; it may have moved or need a browser`);
    const detail: PageDetail = { title, lines: tracked };
    return { provider: "page", quotes: [{ series: "page", label: title ?? p.url, price_cents: null, currency: "USD", detail, url: p.url, quiet: true }] };
  };
}

const signature = (d: PageDetail) => [...d.lines].sort().join("\n");

/** After a page check: one alert when the tracked lines differ from the last check and weren't seen recently. */
export async function pageAlerts(db: SqlDriver, watch: Watch, now: Date): Promise<Alert[]> {
  if (watch.kind !== "page") return [];
  const rows = await db.all<{ detail: string | null }>("SELECT detail FROM observations WHERE watch_id = ? ORDER BY id DESC LIMIT ?", [watch.id, REMEMBER + 1]);
  const [cur, ...past] = rows.filter((r) => r.detail).map((r) => JSON.parse(r.detail!) as PageDetail);
  if (!cur || !past[0] || past.some((d) => signature(d) === signature(cur))) return [];
  const before = new Set(past[0].lines);
  const after = new Set(cur.lines);
  const added = cur.lines.filter((l) => !before.has(l));
  const removed = past[0].lines.filter((l) => !after.has(l));
  const some = (ls: string[]) => `${ls.slice(0, 3).map((l) => `“${l.length > 110 ? `${l.slice(0, 109)}…` : l}”`).join(", ")}${ls.length > 3 ? ` and ${ls.length - 3} more` : ""}`;
  const a = await addAlert(
    db,
    {
      namespace: NAMESPACE,
      watch_id: watch.id,
      series: "page",
      owner_ref: watch.owner_ref,
      kind: "page_change",
      title: `Page changed: ${watch.label}`,
      message: [added.length ? `Now: ${some(added)}.` : "", removed.length ? `Gone: ${some(removed)}.` : ""].filter(Boolean).join(" "),
      data: { added: added.slice(0, 20), removed: removed.slice(0, 20), url: (watch.params as unknown as PageWatchParams).url, watch_label: watch.label },
    },
    now,
  );
  await skipPush(db, [a.id], PAGE_QUIET_REASON);
  return [{ ...a, push_skipped: PAGE_QUIET_REASON }];
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

/** Watch a page for a trip, or change the watch with the same name. Reads the page once first, so a page that can't be tracked is refused. */
export async function savePageWatch(
  deps: Pick<Deps, "db" | "now" | "fetchPage">,
  trip: Trip,
  input: { name: string; url: string; words?: string[]; interval_hours?: number },
): Promise<{ watch: Watch; tracking: string[] }> {
  const name = input.name?.trim();
  if (!name || !slug(name) || name.length > 80) throw new InvalidInput("name is required, e.g. 'Reef Divers course price' (at most 80 characters)");
  const url = input.url?.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(url ?? "")) throw new InvalidInput("url must be an http(s) address");
  const words = [...new Set((input.words ?? []).map((w) => String(w).trim()).filter(Boolean))];
  if (words.length > 10 || words.some((w) => w.length > 60)) throw new InvalidInput("words: at most 10, each up to 60 characters");
  const hours = input.interval_hours ?? PAGE_INTERVAL_MINUTES / 60;
  if (!(hours >= 6 && hours <= 168)) throw new InvalidInput("interval_hours must be 6 to 168");
  const params: PageWatchParams = words.length ? { url, words } : { url };
  let tracking: string[];
  try {
    tracking = ((await pageProvider(deps)(params as unknown as Record<string, unknown>, {})).quotes[0]!.detail as PageDetail).lines;
  } catch (err) {
    throw new InvalidInput(`Can't watch that page: ${err instanceof Error ? err.message : String(err)}`);
  }
  const watch = await upsertWatch(
    deps.db,
    { namespace: NAMESPACE, kind: "page", label: `${trip.name}: ${name}`, params: params as unknown as Record<string, unknown>, owner_ref: `${tripOwner(trip.id)}page:${slug(name)}`, interval_minutes: Math.round(hours * 60), active: true },
    deps.now(),
  );
  // Asking for the page again is asking to watch it.
  return { watch: watch.paused ? await setPaused(deps.db, watch.id, false, deps.now()) : watch, tracking };
}

/** The trip's page watches survive spec changes and booking; they stop once it's done or archived, and start again if it goes back. Returns the ones to keep. */
export async function keepPageWatches(db: SqlDriver, trip: Trip, now: Date): Promise<string[]> {
  const rows = await db.all<{ id: number; owner_ref: string }>("SELECT id, owner_ref FROM watches WHERE namespace = ? AND kind = 'page' AND owner_ref LIKE ?", [NAMESPACE, `${tripOwner(trip.id)}%`]);
  const wanted = trip.status !== "done" && trip.status !== "archived";
  for (const r of rows) if ((await getWatch(db, r.id)).wanted !== wanted) await setWanted(db, r.id, wanted, now);
  return rows.map((r) => r.owner_ref);
}

/** What a page watch holds now, for the dashboard. */
export async function pageState(db: SqlDriver, watchId: number): Promise<PageDetail | null> {
  const w = await getWatch(db, watchId);
  if (w.kind !== "page") return null;
  const r = await first<{ last_detail: string | null }>(db, "SELECT last_detail FROM series WHERE watch_id = ? AND series = 'page'", [watchId]);
  return r?.last_detail ? (JSON.parse(r.last_detail) as PageDetail) : null;
}
