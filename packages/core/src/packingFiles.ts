/**
 * Reads the owner's two Markdown lists: what they pack, and the gear they own. Plain lists work as they are;
 * a few words in brackets say more. docs/PACKING.md has the format. Nothing here ever writes a file.
 */

/** What an item can depend on. A trip has some of these, each with a reason (`packing.ts`). */
export const TAGS = ["cold", "cool", "warm", "hot", "rain", "snow", "beach", "hiking", "dressy", "sport", "camping", "work", "abroad", "home", "long_flight", "carry_on", "checked"] as const;
export type Tag = (typeof TAGS)[number];

/** Words an owner may use for a tag, alone or after "if" or "for". */
const WORDS: [Tag, RegExp][] = [
  ["cold", /^(cold|freezing|winter|frost)$/],
  ["cool", /^(cool|chilly)$/],
  ["warm", /^(warm|summer|sun|sunny)$/],
  ["hot", /^(hot|heat)$/],
  ["rain", /^(rain|rains|rainy|wet)$/],
  ["snow", /^(snow|snowy|ski|skiing)$/],
  ["beach", /^(beach|beaches|swim|swimming|pool|sea|snorkeling|snorkelling)$/],
  ["hiking", /^(hike|hikes|hiking|trail|trails|trekking)$/],
  ["dressy", /^(dressy|formal|wedding)$/],
  ["sport", /^(sport|sports|gym|running|tennis)$/],
  ["camping", /^(camp|camping)$/],
  ["work", /^(work|business|meetings)$/],
  ["abroad", /^(abroad|international|overseas|foreign)$/],
  ["home", /^(domestic)$/],
  ["long_flight", /^(long flight|long flights)$/],
  ["carry_on", /^(carry-on only|carry on only|carry-on|hand luggage)$/],
  ["checked", /^(checked bag|checked bags|checking a bag)$/],
];

const tagOf = (word: string): Tag | null => WORDS.find(([, re]) => re.test(word))?.[0] ?? null;

/** "cold", "rain or snow", "a beach trip": the tags, or null when any part isn't one the hub knows. */
export function parseTags(text: string): Tag[] | null {
  const parts = text
    .toLowerCase()
    .split(/\s*(?:,|\/|&|\bor\b|\band\b)\s*/)
    .map((p) => p.replace(/^(?:(?:if|for|when|only|it's|it|its|a|an|the)\s+)+/, "").replace(/\s+(?:weather|trips?|days?|gear|clothes|clothing|places|things|stuff)$/, "").trim())
    .filter(Boolean);
  const tags = parts.map(tagOf);
  return parts.length && tags.every((t) => t !== null) ? [...new Set(tags as Tag[])] : null;
}

/**
 * What an item's own name says about when it's needed, for lists without brackets. Only names that leave little
 * doubt; an item left out because of this is still shown, with the reason, one tap from coming back.
 */
const NAMED: [RegExp, Tag[]][] = [
  [/\b(swim\w*|bathing suit|bikini|snorkel\w*|goggles|flip.?flops|beach\w*|rash guard)\b/, ["beach"]],
  [/\b(gloves?|mittens?|thermals?|long johns|beanie|wool\w* hat|warm hat|winter \w+|hand warmers?|base layers?)\b/, ["cold"]],
  [/\b(sweaters?|jumpers?|fleece|hoodie|scarf|warm (layer|jacket))\b/, ["cool"]],
  [/\b(umbrella|rain ?(jacket|coat|shell|pants|gear)|poncho)\b/, ["rain"]],
  [/\b(sun ?hat|shorts|sandals|insect repellent|bug spray)\b/, ["warm"]],
  [/\b(sun ?screen|sun ?cream)\b/, ["warm", "beach", "snow"]],
  [/\b(passports?|(plug|travel|power) adapters?)\b/, ["abroad"]],
  [/\b(hiking|trekking)\b/, ["hiking"]],
  [/\b(ski|skis|snowshoes|crampons|ice cleats)\b/, ["snow"]],
  [/\b(tent|sleeping bag|camping)\b/, ["camping"]],
  [/\b(ties?|dress shoes|cufflinks|blazer)\b/, ["dressy"]],
];

/** For optional things only: what they'd be good for. Never a reason to leave one out. */
const GOOD_FOR: [RegExp, Tag[]][] = [
  [/\b(chess|cards|card game|board game|puzzles?)\b/, ["rain", "long_flight"]],
  [/\b(books?|e-?reader|headphones|neck pillow|eye mask|knitting)\b/, ["long_flight"]],
  [/\b(kite|frisbee)\b/, ["beach"]],
  [/\b(binoculars)\b/, ["hiking"]],
  [/\b(racket|racquet|running shoes)\b/, ["sport"]],
];

const byName = (table: [RegExp, Tag[]][], name: string) => [...new Set(table.filter(([re]) => re.test(name.toLowerCase())).flatMap(([, t]) => t))];

export interface Amount {
  /** `n` for every `per` nights. */
  n: number;
  per: number;
  max: number | null;
}

const PIECE = "(?:socks|underwear|undershirts|t-?shirts|tee shirts|shirts|tops|blouses)";
const DAILY_CLOTHES = new RegExp(`^(?:pairs? of )?${PIECE}(?:(?:,| and| &| \\/|\\/)\\s*${PIECE})*$`);
const WORN_LONGER = /^(?:trousers|pants|jeans|shorts|skirts)$/;

/** Clothes that run out, when the list doesn't say how many. */
function usualAmount(name: string): Amount | null {
  const n = name.toLowerCase();
  if (DAILY_CLOTHES.test(n)) return { n: 1, per: 1, max: null };
  return WORN_LONGER.test(n) ? { n: 1, per: 4, max: null } : null;
}

/** The same thing written two ways gets one key: "The Swim Goggles" and "swim goggle". */
export function itemKey(name: string): string {
  const words = name
    .normalize("NFC")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(?:a|an|the|my|some|our|pairs? of)\s+/, "")
    .split(" ");
  const last = words.at(-1)!;
  words[words.length - 1] = /[^s]s$/.test(last) && last.length > 3 ? last.slice(0, -1) : last;
  return words.join("-").slice(0, 80);
}

export interface ListItem {
  key: string;
  name: string;
  section: string;
  /** In a "Consider" section: offered, never packed unasked. */
  consider: boolean;
  /** Pack it when the trip has any of these. Empty: always. */
  when: Tag[];
  /** Did the owner write the condition, or does the name just suggest it? */
  told: boolean;
  amount: Amount | null;
}

export interface GearItem {
  key: string;
  name: string;
  charge: boolean;
  battery: boolean;
  /** Watt-hours, when the list says. */
  wh: number | null;
  /** A battery that isn't inside a device: a power bank, a spare. */
  spare: boolean;
  carry_on: boolean;
  bulky: boolean;
  /** Names of what has to come along. */
  goes_with: string[];
  good_for: Tag[];
  /** Whatever else the owner wrote. */
  note: string | null;
}

const plain = (s: string) =>
  s
    .replace(/<!--.*?-->/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .trim();

type Line = { heading: string; level: number } | { bullet: string };

function lines(text: string): Line[] {
  const out: Line[] = [];
  let fenced = false;
  for (const raw of text.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced) continue;
    const h = /^(#{1,6})\s+(.+?)\s*#*$/.exec(raw);
    if (h) out.push({ heading: plain(h[2]!), level: h[1]!.length });
    const b = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?(.+)$/.exec(raw);
    if (b && plain(b[1]!)) out.push({ bullet: plain(b[1]!) });
  }
  return out;
}

const CONSIDER = /^(consider|optional|maybe|nice to have|want to bring)\b/i;

/** The brackets at the end of a line: "(1 per night, max 7)", "(if cold or snow)". What it can't read stays in the name. */
function hints(text: string): { name: string; amount: Amount | null; when: Tag[] | null } {
  const m = /^(.*\S)\s*\(([^()]*)\)$/.exec(text);
  if (!m) return { name: text, amount: null, when: null };
  let amount: Amount | null = null;
  let max: number | null = null;
  let when: Tag[] | null = null;
  const rest: string[] = [];
  for (const part of m[2]!.split(/[,;]/).map((p) => p.trim()).filter(Boolean)) {
    const p = part.toLowerCase();
    const per = /^(?:(\d{1,2}|one|two) )?(?:per|a|each|every) (?:(\d{1,2}) )?(?:nights?|days?)$/.exec(p);
    const cap = /^(?:max|at most|up to) (\d{1,2})$/.exec(p);
    const cond = /^(?:only )?(?:if|for|when) /.test(p) ? parseTags(p) : null;
    if (per) amount = { n: per[1] === "two" ? 2 : Number(per[1]) || 1, per: Number(per[2]) || 1, max: null };
    else if (cap) max = Number(cap[1]);
    else if (cond) when = [...(when ?? []), ...cond];
    else rest.push(part);
  }
  if (max !== null) amount = { ...(amount ?? usualAmount(m[1]!) ?? { n: 1, per: 1 }), max };
  return { name: rest.length ? `${m[1]} (${rest.join(", ")})` : m[1]!, amount, when };
}

export function parsePackingList(text: string): ListItem[] {
  const items = new Map<string, ListItem>();
  let section = "Everything";
  let consider: number | null = null;
  let under: Tag[] | null = null;
  for (const l of lines(text)) {
    if ("heading" in l) {
      if (consider !== null && l.level <= consider) consider = null;
      if (consider === null && CONSIDER.test(l.heading)) consider = l.level;
      const h = hints(l.heading);
      section = h.name;
      under = h.when ?? parseTags(h.name);
      continue;
    }
    const h = hints(l.bullet);
    const key = itemKey(h.name);
    if (!key || items.has(key)) continue;
    const when = h.when ?? under;
    items.set(key, { key, name: h.name, section, consider: consider !== null, when: when ?? byName(NAMED, h.name), told: when !== null, amount: h.amount ?? usualAmount(h.name) });
  }
  return [...items.values()];
}

/** A battery that isn't inside anything. */
export const SPARE = /\b(power ?banks?|spare (\w+ )?batter(y|ies)|portable chargers?|battery (pack|case)s?|charging case)\b/;

export function parseGear(text: string): GearItem[] {
  const items = new Map<string, GearItem>();
  for (const l of lines(text)) {
    if ("heading" in l) continue;
    const m = /^(.*?\S)\s*(?::\s+|\s[–—-]\s)(.+)$/.exec(l.bullet) ?? /^(.*\S)\s*\((.+)\)$/.exec(l.bullet);
    const name = m ? m[1]! : l.bullet;
    const key = itemKey(name);
    if (!key || items.has(key)) continue;
    const g: GearItem = { key, name, charge: false, battery: false, wh: null, spare: SPARE.test(name.toLowerCase()), carry_on: false, bulky: false, goes_with: [], good_for: [], note: null };
    const rest: string[] = [];
    for (const part of (m?.[2] ?? "").split(/[,;]/).map((p) => p.trim().replace(/\.$/, "")).filter(Boolean)) {
      const p = part.toLowerCase();
      const wh = /(\d+(?:\.\d+)?)\s*wh\b/.exec(p);
      const good = /^(?:good )?(?:for|if) /.test(p) ? parseTags(p.replace(/^good /, "")) : null;
      const along = /^(?:goes )?with (.+)$/i.exec(part);
      // First: "with camera charger and spare battery" is about those, not about this.
      if (along) g.goes_with.push(...along[1]!.split(/\s*(?:&|\+|\band\b)\s*/i).map((s) => s.replace(/^(?:its|the|a|an)\s+/i, "").trim()).filter(Boolean));
      else if (wh) {
        g.wh = Number(wh[1]);
        g.battery = true;
        g.spare ||= SPARE.test(p);
      } else if (/^(?:needs? )?(?:charging|a charge|recharging)$|^charge$|^rechargeable$/.test(p)) g.charge = true;
      else if (/^(?:has a |has |a )?(?:spare |lithium )?batter(?:y|ies)$/.test(p) || SPARE.test(p)) {
        g.battery = true;
        g.spare ||= SPARE.test(p);
      } else if (/^(?:carry.?on|cabin|hand luggage)(?: only)?$/.test(p)) g.carry_on = true;
      else if (/^(?:bulky|big|large|oversized?)$/.test(p)) g.bulky = true;
      else if (good) g.good_for.push(...good);
      else rest.push(part);
    }
    g.battery ||= g.spare;
    g.note = rest.join(", ") || null;
    items.set(key, g);
  }
  return [...items.values()];
}

/** What an optional thing is good for: what the owner wrote, else what its name suggests. */
export const goodFor = (name: string, item?: ListItem, gear?: GearItem): Tag[] => (gear?.good_for.length ? gear.good_for : item?.told ? item.when : [...new Set([...byName(NAMED, name), ...byName(GOOD_FOR, name)])]);

/** Does the name alone say it only makes sense on some trips? For things that were missed on one before. */
export const whenByName = (name: string): Tag[] => byName(NAMED, name);
