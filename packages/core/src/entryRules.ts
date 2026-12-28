import { first, getSetting, InvalidInput, setSetting, type SqlDriver } from "@travel-hub/watch";
import { addMonths, isDate } from "./dates.ts";

/**
 * What a country asks of a visitor: how long a passport must stay valid, and whether a form or a visa
 * is needed. Each rule names the official page it was read on and the day it was read. A rule older than
 * six months, or a country with none, never counts as settled: the readiness list says "check this".
 * The team records newer ones with `save_entry_rule`; the newest reading of a place wins.
 */
export interface EntryRule {
  /** A country code, or an area that shares one rule ("SCHENGEN"). */
  area: string;
  /** Whose passport it's about, as a country code. */
  passport: string;
  /** Months the passport must stay valid, and counted from when. 0 from departure: for the stay only. */
  passport_months: number;
  counted_from: "arrival" | "departure";
  entry: "none" | "form" | "visa";
  /** What to get or do, e.g. "UK electronic travel authorisation (ETA)". Null when nothing is needed. */
  entry_name: string | null;
  /** A sentence or two for the owner. */
  detail: string;
  /** Longest stay this covers, in days; null when the page didn't say. */
  max_days: number | null;
  sources: { label: string; url: string }[];
  /** The day someone read the sources, YYYY-MM-DD. */
  checked_on: string;
}

/** Places that share one rule. Anything else is its own area. */
export const AREAS: Record<string, { name: string; countries: string[] }> = {
  SCHENGEN: { name: "the Schengen area", countries: "AT BE BG HR CZ DK EE FI FR DE GR HU IS IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE CH".split(" ") },
  GB: { name: "the UK", countries: ["GB", "GG", "JE", "IM"] },
};

/** The rules that come with the hub. Read in full on the day given; don't change one without opening its sources again. */
export const ENTRY_RULES: EntryRule[] = [
  {
    // "valid for at least 3 months after the date you intend to leave the EU and it must have been issued within the last 10 years" ·
    // "short stays (that is up to 90 days in any 180-day period)" · "To date, the EU has achieved visa reciprocity with all
    // visa-free non-EU countries, except the United States" · ETIAS "is currently not in operation".
    area: "SCHENGEN",
    passport: "US",
    passport_months: 3,
    counted_from: "departure",
    entry: "none",
    entry_name: null,
    detail: "No visa for up to 90 days in any 180, counting every Schengen country together. The passport must also be less than 10 years old on the day you arrive. A travel authorization called ETIAS is coming but hasn't started.",
    max_days: 90,
    sources: [
      { label: "European Union: travel documents", url: "https://europa.eu/youreurope/citizens/travel/entry-exit/non-eu-nationals/index_en.htm" },
      { label: "European Commission: visa policy", url: "https://home-affairs.ec.europa.eu/policies/schengen/schengen-visas/eu-visa-policy_en" },
      { label: "European Commission: ETIAS", url: "https://home-affairs.ec.europa.eu/policies/schengen/smart-borders/european-travel-information-authorisation-system_en" },
    ],
    checked_on: "2026-12-28",
  },
  {
    // "You must have a valid passport to enter the UK. It should be valid for the whole of your stay." · "You usually need an ETA rather
    // than a visa if you're from Europe, the USA, …" · "Each person travelling needs an ETA, including babies and children" ·
    // "It costs £20" · "usually … within a day, but it can take up to 3 working days".
    area: "GB",
    passport: "US",
    passport_months: 0,
    counted_from: "departure",
    entry: "form",
    entry_name: "an ETA (electronic travel authorisation)",
    detail: "Each person needs their own, children too, for visits of up to 6 months. It costs £20 and usually comes within a day, but can take 3 working days. It's tied to the passport you apply with.",
    max_days: null,
    sources: [
      { label: "GOV.UK: get an ETA", url: "https://www.gov.uk/eta/apply" },
      { label: "GOV.UK: who needs an ETA", url: "https://www.gov.uk/eta" },
      { label: "GOV.UK: before you leave for the UK", url: "https://www.gov.uk/uk-border-control/before-you-leave-for-the-uk" },
    ],
    checked_on: "2026-12-28",
  },
  {
    // "U.S. citizens are exempt from the eTA requirement and must carry proper identification such as a valid U.S. passport." The
    // second page says a passport must be valid and names no number of months.
    area: "CA",
    passport: "US",
    passport_months: 0,
    counted_from: "departure",
    entry: "none",
    entry_name: null,
    detail: "U.S. citizens need neither a visa nor an eTA, only a valid passport. The pages name no extra months.",
    max_days: null,
    sources: [{ label: "Canada.ca: who needs an eTA", url: "https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/eta/eligibility.html" }, { label: "Canada.ca: what you need to enter", url: "https://www.canada.ca/en/immigration-refugees-citizenship/services/visit-canada/entry-requirements-country.html" }],
    checked_on: "2026-12-28",
  },
];

/** A rule read longer ago than this has to be read again. */
export const RULE_MONTHS = 6;

/** Read recently enough to rely on: six months to the day still counts. A date still to come doesn't. */
export const isFresh = (checked_on: string | null | undefined, today: string): boolean => !!checked_on && checked_on <= today && addMonths(checked_on, RULE_MONTHS) >= today;

export const ENTRY_RULE_MIGRATIONS = [
  {
    id: "travel:0007_entry_rules",
    sql: `
CREATE TABLE entry_rules (
  area TEXT NOT NULL,
  passport TEXT NOT NULL,
  rule TEXT NOT NULL,
  checked_on TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (area, passport)
);
`,
  },
];

/** The area a country belongs to: itself, unless it shares its rule. */
export const areaOf = (country: string): string => Object.entries(AREAS).find(([, a]) => a.countries.includes(country))?.[0] ?? country;

const PASSPORT_KEY = "travel.passport_country";

/** Whose passport the travelers use. Only the country: never a number. */
export const getPassportCountry = async (db: SqlDriver): Promise<string> => (await getSetting<string>(db, PASSPORT_KEY)) ?? "US";

const country = (v: unknown, what: string): string => {
  const c = String(v ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) throw new InvalidInput(`${what} must be a two-letter country code, e.g. GR`);
  return c;
};

export async function setPassportCountry(db: SqlDriver, v: unknown): Promise<string> {
  const c = country(v, "passport_country");
  await setSetting(db, PASSPORT_KEY, c);
  return c;
}

/** Every rule for a passport, by area: the newest reading of each, whether shipped or saved. */
export async function entryRules(db: SqlDriver, passport: string): Promise<Map<string, EntryRule>> {
  const saved = (await db.all<{ rule: string }>("SELECT rule FROM entry_rules WHERE passport = ?", [passport])).map((r) => JSON.parse(r.rule) as EntryRule);
  const out = new Map<string, EntryRule>();
  for (const r of [...ENTRY_RULES.filter((x) => x.passport === passport), ...saved]) {
    const cur = out.get(r.area);
    if (!cur || r.checked_on >= cur.checked_on) out.set(r.area, r);
  }
  return out;
}

export interface EntryRuleInput {
  country?: unknown;
  passport?: unknown;
  passport_months?: unknown;
  counted_from?: unknown;
  entry?: unknown;
  entry_name?: unknown;
  detail?: unknown;
  max_days?: unknown;
  sources?: unknown;
  checked_on?: unknown;
}

/** Record what an official page says today, for a country or for the area it shares a rule with. */
export async function saveEntryRule(db: SqlDriver, input: EntryRuleInput, today: string, now: Date): Promise<EntryRule> {
  const named = String(input.country ?? "").trim().toUpperCase();
  const area = named in AREAS ? named : areaOf(country(input.country, "country"));
  const passport = input.passport === undefined || input.passport === null ? await getPassportCountry(db) : country(input.passport, "passport");
  const months = Number(input.passport_months);
  if (input.passport_months === undefined || input.passport_months === null || !Number.isInteger(months) || months < 0 || months > 12) throw new InvalidInput("passport_months must be 0 to 12: months the passport must stay valid (0: for the stay only)");
  const from = input.counted_from ?? "departure";
  if (from !== "arrival" && from !== "departure") throw new InvalidInput("counted_from must be arrival or departure");
  if (input.entry !== "none" && input.entry !== "form" && input.entry !== "visa") throw new InvalidInput("entry must be none, form or visa");
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const entry_name = input.entry === "none" ? null : text(input.entry_name, 120);
  if (input.entry !== "none" && !entry_name) throw new InvalidInput("entry_name is required for a form or a visa, e.g. 'the arrival card'");
  const detail = text(input.detail, 1000);
  if (!detail) throw new InvalidInput("detail is required: a sentence or two on what the page says");
  const max = input.max_days === undefined || input.max_days === null ? null : Number(input.max_days);
  if (max !== null && (!Number.isInteger(max) || max < 1 || max > 730)) throw new InvalidInput("max_days must be 1 to 730, or null when the page doesn't say");
  const sources = (Array.isArray(input.sources) ? input.sources : [])
    .filter((s): s is { label: string; url: string } => !!s && typeof s === "object" && typeof (s as { url?: unknown }).url === "string" && /^https:\/\/\S+$/.test((s as { url: string }).url))
    .slice(0, 5)
    .map((s) => ({ label: text(s.label, 120) ?? new URL(s.url).hostname, url: s.url }));
  if (!sources.length) throw new InvalidInput("sources is required: [{ label, url }] with the https page you read, the government's own where there is one");
  const checked_on = input.checked_on === undefined || input.checked_on === null ? today : String(input.checked_on);
  if (!isDate(checked_on) || checked_on > today) throw new InvalidInput("checked_on must be the day the page was read, YYYY-MM-DD, not in the future");
  const cur = await first<{ checked_on: string }>(db, "SELECT checked_on FROM entry_rules WHERE area = ? AND passport = ?", [area, passport]);
  if (cur && cur.checked_on > checked_on) throw new InvalidInput(`There's a newer reading of this rule, from ${cur.checked_on}`);
  const rule: EntryRule = { area, passport, passport_months: months, counted_from: from, entry: input.entry, entry_name, detail, max_days: max, sources, checked_on };
  await db.run("INSERT INTO entry_rules (area, passport, rule, checked_on, saved_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(area, passport) DO UPDATE SET rule = excluded.rule, checked_on = excluded.checked_on, saved_at = excluded.saved_at", [
    area,
    passport,
    JSON.stringify(rule),
    checked_on,
    now.toISOString(),
  ]);
  return rule;
}
