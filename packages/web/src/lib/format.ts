import { nowMs } from "./clock.ts";

const formats = new Map<string, Intl.NumberFormat>();

function formatIn(currency: string, notation: "standard" | "compact"): Intl.NumberFormat {
  const key = `${currency} ${notation}`;
  let f = formats.get(key);
  if (!f) {
    const how = { notation, maximumFractionDigits: notation === "compact" ? 1 : 0 } as const;
    try {
      f = new Intl.NumberFormat("en-US", { style: "currency", currency, ...how });
    } catch {
      f = new Intl.NumberFormat("en-US", how); // not a currency code: the number alone
    }
    formats.set(key, f);
  }
  return f;
}

/**
 * $1,234, or €1,234 or SEK 1,234 for another currency (travel prices read best without cents).
 * The currency is always asked for: on a trip's pages, take `useMoney()`, which knows the trip's.
 */
export function money(cents: number | null | undefined, currency: string): string {
  if (cents === null || cents === undefined) return "—";
  return formatIn(currency, "standard").format(Math.round(cents / 100));
}

/** "$", "€" or "SEK": what `money` writes before a price. */
export const currencySign = (currency: string): string => formatIn(currency, "standard").formatToParts(1).find((p) => p.type === "currency")?.value ?? currency;

/** Cents from a price someone typed ("450", "450.50", "$1,234.50"); null when it can't be read as one above zero. */
export function parsePrice(text: string, currency: string): number | null {
  let t = text.trim();
  for (const sign of [currencySign(currency), currency]) if (t.toUpperCase().startsWith(sign.toUpperCase())) t = t.slice(sign.length).trim();
  const m = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const cents = Number(m[1]!.replaceAll(",", "")) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return cents > 0 && Number.isSafeInteger(cents) ? cents : null;
}

/** A price as text for a field: "450" or "450.50". */
export const priceText = (cents: number): string => (cents % 100 ? (cents / 100).toFixed(2) : String(cents / 100));

/** $12.3K for tight spots. */
export const moneyCompact = (cents: number, currency: string): string => formatIn(currency, "compact").format(cents / 100);

/** "Out: fares for 2 travelers by day" */
export const fareTitle = (label: string, travelers: number): string => `${label}: fares for ${plural(travelers, "traveler")} by day`;

function parse(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}

/** Thu, Mar 4 */
export function day(date: string): string {
  return parse(date.slice(0, 10)).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

/** Mar 4 */
export function dayShort(date: string): string {
  return parse(date.slice(0, 10)).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** "3:15 PM" from a provider's local time string (no time zone conversion). */
export function clock(local: string): string {
  const [h, m] = local.slice(11, 16).split(":").map(Number);
  const hh = h! % 12 === 0 ? 12 : h! % 12;
  return `${hh}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`;
}

export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h${m ? ` ${m}m` : ""}` : `${m}m`;
}

/** "Dec 6, 3:04 PM" */
export function moment(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date(nowMs()).getFullYear();
  return d.toLocaleString("en-US", { month: "short", day: "numeric", year: sameYear ? undefined : "numeric", hour: "numeric", minute: "2-digit" });
}

/** "5 min ago", "3 hours ago", "in 2 hours" */
export function ago(iso: string | null | undefined, now = nowMs()): string {
  if (!iso) return "never";
  const diff = now - Date.parse(iso);
  const future = diff < 0;
  const m = Math.round(Math.abs(diff) / 60_000);
  const text = m < 1 ? "just now" : m < 60 ? `${m} min` : m < 60 * 36 ? `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? "" : "s"}` : `${Math.round(m / 1440)} days`;
  if (text === "just now") return text;
  return future ? `in ${text}` : `${text} ago`;
}

export function stopsLabel(stops: number): string {
  return stops === 0 ? "Nonstop" : `${stops} stop${stops > 1 ? "s" : ""}`;
}

/** "Mar 1 – 14, 2027" or "Dec 28, 2026 – Jan 3, 2027". */
export function tripRange(from: string, to: string): string {
  const a = parse(from.slice(0, 10));
  const b = parse(to.slice(0, 10));
  const md = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (a.getFullYear() !== b.getFullYear()) return `${md(a)}, ${a.getFullYear()} – ${md(b)}, ${b.getFullYear()}`;
  if (a.getMonth() === b.getMonth()) return `${md(a)} – ${b.getDate()}, ${b.getFullYear()}`;
  return `${md(a)} – ${md(b)}, ${b.getFullYear()}`;
}

/** Every day from `from` to `to`, inclusive (YYYY-MM-DD). */
export function daysIn(from: string, to: string): string[] {
  const out: string[] = [];
  const d = parse(from.slice(0, 10));
  const end = parse(to.slice(0, 10));
  while (d <= end) {
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    d.setDate(d.getDate() + 1);
  }
  return out;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
