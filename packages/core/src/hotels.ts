import { first, InvalidInput, type SqlDriver } from "@travel-hub/watch";

/**
 * What a hotel is like, from planning research. Kept per hotel (Google's key),
 * not per trip, so it carries over to the next trip that looks at the same place.
 * What a rate includes (meals) and transfer costs stay per trip, in the stay's spec.
 */
export interface HotelProfile {
  key: string;
  name: string | null;
  /** What it has, e.g. "adults-only pool", "hot tub", "beach club", "dive shop on site". */
  offerings: string[];
  pros: string[];
  cons: string[];
  /** Bed types for a couple, e.g. "King or 2 doubles; king on request". Google's data only says "Standard Room". */
  bed: string | null;
  /** Where it is, in planning terms, e.g. "km 16.6 south, 32 min from CZM; taxi to town $25". */
  location: string | null;
  /** Free research notes. */
  notes: string | null;
  /** Extra links by label (the hotel's site, a review, a photo album). */
  links: Record<string, string>;
  updated_at: string | null;
}

export type HotelProfilePatch = Partial<Omit<HotelProfile, "key" | "updated_at">>;

interface ProfileRow {
  key: string;
  name: string | null;
  profile: string;
  updated_at: string;
}

const empty = (key: string): HotelProfile => ({ key, name: null, offerings: [], pros: [], cons: [], bed: null, location: null, notes: null, links: {}, updated_at: null });

function fromRow(r: ProfileRow): HotelProfile {
  const p = JSON.parse(r.profile) as Partial<HotelProfile>;
  return { ...empty(r.key), ...p, key: r.key, name: r.name, updated_at: r.updated_at };
}

export async function getHotelProfile(db: SqlDriver, key: string): Promise<HotelProfile | null> {
  const r = await first<ProfileRow>(db, "SELECT * FROM hotel_profiles WHERE key = ?", [key]);
  return r ? fromRow(r) : null;
}

export async function hotelProfiles(db: SqlDriver, keys?: string[]): Promise<Map<string, HotelProfile>> {
  const rows = await db.all<ProfileRow>("SELECT * FROM hotel_profiles");
  const wanted = keys ? new Set(keys) : null;
  return new Map(rows.filter((r) => !wanted || wanted.has(r.key)).map((r) => [r.key, fromRow(r)]));
}

const strList = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new InvalidInput(`${what} must be a list of short strings`);
  return v.map((x) => x.trim()).filter(Boolean).slice(0, 40);
};

/**
 * Merge a patch into a hotel's profile. Lists replace the old list; pass
 * `add_pros` etc. through `appendTo` to add instead. Null clears a text field.
 */
export async function setHotelProfile(db: SqlDriver, key: string, patch: HotelProfilePatch, now: Date, append: { offerings?: string[]; pros?: string[]; cons?: string[] } = {}): Promise<HotelProfile> {
  if (!key.trim()) throw new InvalidInput("key is required");
  const cur = (await getHotelProfile(db, key)) ?? empty(key);
  const next: HotelProfile = { ...cur };
  if (patch.name !== undefined) next.name = patch.name?.trim() || null;
  for (const f of ["offerings", "pros", "cons"] as const) {
    if (patch[f] !== undefined) next[f] = strList(patch[f], f);
    if (append[f]?.length) next[f] = [...new Set([...next[f], ...strList(append[f], f)])];
  }
  for (const f of ["bed", "location", "notes"] as const) if (patch[f] !== undefined) next[f] = patch[f]?.trim() || null;
  if (patch.links !== undefined) {
    if (!patch.links || typeof patch.links !== "object") throw new InvalidInput("links must be an object of label → URL");
    const links: Record<string, string> = { ...cur.links };
    for (const [label, url] of Object.entries(patch.links)) {
      if (url === null || url === "") delete links[label];
      else if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new InvalidInput(`links.${label} must be an http(s) URL, or null to remove it`);
      else links[label] = url;
    }
    next.links = links;
  }
  const { key: _k, name, updated_at: _u, ...rest } = next;
  await db.run(
    `INSERT INTO hotel_profiles (key, name, profile, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET name = excluded.name, profile = excluded.profile, updated_at = excluded.updated_at`,
    [key, name, JSON.stringify(rest), now.toISOString()],
  );
  return (await getHotelProfile(db, key))!;
}

/** Links for browsing a hotel's photos and reviews: Google Hotels, Google Maps and TripAdvisor. */
export function hotelLinks(h: { key: string; name: string; fid?: string | null; query?: string }): Record<string, string> {
  const links: Record<string, string> = {
    google_photos: `https://www.google.com/travel/hotels/entity/${encodeURIComponent(h.key)}/photos`,
    google_hotels: `https://www.google.com/travel/hotels/entity/${encodeURIComponent(h.key)}`,
  };
  const cid = h.fid ? /:0x([0-9a-f]+)$/i.exec(h.fid)?.[1] : undefined;
  links.google_maps = cid ? `https://maps.google.com/?cid=${BigInt(`0x${cid}`).toString()}` : `https://www.google.com/maps/search/${encodeURIComponent([h.name, h.query].filter(Boolean).join(" "))}`;
  links.tripadvisor = `https://www.tripadvisor.com/Search?q=${encodeURIComponent([h.name, h.query].filter(Boolean).join(" "))}`;
  return links;
}

/** Google descriptions that say all-inclusive (e.g. "Chic, all-inclusive resort…"): a hint to check, not proof. */
export const saysAllInclusive = (text: string | null | undefined): boolean => !!text && /all[\s-]*inclusive/i.test(text);
