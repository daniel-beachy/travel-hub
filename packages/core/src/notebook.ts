import { InvalidInput, NotFound } from "@travel-hub/watch";
import type { Trip } from "./trips.ts";

/**
 * A trip's notebook: the Markdown files its planning sessions and agents keep in
 * the trip's own folder (outside this repo): brief.md, journal.md, bookings.md,
 * README.md, research/*.md and presentation/. The hub reads them; it never writes them.
 */
export interface NotebookStore {
  /** Folder names under the trips root. */
  folders(): Promise<string[]>;
  /** Files in one folder and its subfolders (one level), as relative paths. */
  list(folder: string): Promise<{ path: string; size: number; modified: string }[]>;
  /** A file's text, or null if it doesn't exist. Paths are relative to the folder. */
  read(folder: string, path: string): Promise<string | null>;
  /** The folder's absolute path, for agents. */
  where(folder: string): string;
  /** A presentation's other file (an image, style sheet or script) as bytes, or null. Only the types in ASSET_TYPES. */
  asset?(folder: string, path: string): Promise<Uint8Array | null>;
  /** Markdown files that belong to no trip, in the trips root itself or one folder down: the packing list, the gear list. */
  shared?: {
    read(path: string): Promise<string | null>;
    where(path: string): string;
  };
}

/** Files a presentation may load beside its page, with the content type to serve them as. */
export const ASSET_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  woff2: "font/woff2",
  woff: "font/woff",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
};

/** The content type for a presentation file, or null when it isn't one the hub serves. */
export function assetType(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ASSET_TYPES[ext] ?? null;
}

export interface NotebookFile {
  path: string;
  /** The first heading, else the file name. */
  title: string;
  /** The first paragraph under the title, trimmed. */
  summary: string;
  size: number;
  modified: string;
}

/** A page made for showing a trip's options, in a folder of its own beside the notes: <folder>/index.html. */
export interface Presentation {
  folder: string;
  title: string;
  summary: string;
  artifact_url: string | null;
  has_html: boolean;
  modified: string;
}

export interface Notebook {
  folder: string | null;
  /** Absolute path of the trip's folder (for agents and "open in Finder"). */
  path: string | null;
  /** The main files' text, when present. */
  brief: string | null;
  journal: string | null;
  bookings: string | null;
  readme: string | null;
  research: NotebookFile[];
  /** Newest first. */
  presentations: Presentation[];
  other: NotebookFile[];
}

/** A file in the trip's folder or one folder down, by any name that isn't hidden and has no slash, backslash or control character. */
const SAFE = /^(?!\.)[^/\\\p{Cc}]+(\/(?!\.)[^/\\\p{Cc}]+)?$/u;

/** Can this be a folder in the trip's folder? The same rule, for one name. */
export const safeFolder = (name: string): boolean => SAFE.test(name) && !name.includes("/");

export function safePath(path: string): string {
  if (!SAFE.test(path) || !/\.(md|html|json)$/.test(path)) throw new InvalidInput("Only .md, .html and .json files in the trip's folder can be read");
  return path;
}

/** A Markdown file beside the trips' folders, or in one of them. */
export function sharedPath(path: unknown): string {
  const p = typeof path === "string" ? path.trim() : "";
  if (!SAFE.test(p) || !p.endsWith(".md")) throw new InvalidInput("That must be a Markdown file in the trips folder or one folder down, e.g. packing.md");
  return p;
}

function describe(path: string, text: string, size: number, modified: string): NotebookFile {
  const lines = text.split("\n");
  const h = lines.find((l) => /^#\s/.test(l));
  const title = h ? h.replace(/^#\s+/, "").trim() : (path.split("/").pop() ?? path).replace(/\.md$/, "").replace(/[-_]/g, " ");
  const after = h ? lines.slice(lines.indexOf(h) + 1) : lines;
  const para = after.find((l) => l.trim() && !/^(#|\||-{3}|```|>)/.test(l.trim())) ?? "";
  const summary = para
    .replace(/^\s*\d{4}-\d{2}-\d{2}\s*·\s*/, "")
    .replace(/\*\*|`|_/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s*\((?:\.\.?\/|~\/)[^)]*\)/g, "")
    .replace(/(?:\.\.?\/)+(?:[\w-]+\/)*[\w-]+(?:\.md)?\/?/g, (m) => (m.replace(/\/$/, "").split("/").pop() ?? m).replace(/\.md$/, "").replace(/[-_]/g, " "))
    .replace(/\s+([,.;:])/g, "$1")
    .trim()
    .slice(0, 240);
  return { path, title, summary, size, modified };
}

/** Which folder holds this trip: spec.folder, a folder named like the slug, or one whose travel-hub-trip.json names the trip (slug or name). */
export async function tripFolder(store: NotebookStore, trip: Trip): Promise<string | null> {
  const folders = await store.folders();
  if (trip.spec.folder && folders.includes(trip.spec.folder)) return trip.spec.folder;
  if (folders.includes(trip.slug)) return trip.slug;
  for (const f of folders) {
    const raw = await store.read(f, "travel-hub-trip.json");
    if (!raw) continue;
    try {
      const j = JSON.parse(raw) as { slug?: string; id_or_slug?: string | number; name?: string };
      if (j.slug === trip.slug || j.id_or_slug === trip.slug || j.id_or_slug === trip.id || (j.name && j.name === trip.name)) return f;
    } catch {
      // Not JSON: skip it.
    }
  }
  return null;
}

export async function tripNotebook(store: NotebookStore | undefined, trip: Trip): Promise<Notebook> {
  const empty: Notebook = { folder: null, path: null, brief: null, journal: null, bookings: null, readme: null, research: [], presentations: [], other: [] };
  if (!store) return empty;
  const folder = await tripFolder(store, trip);
  if (!folder) return empty;
  const files = await store.list(folder);
  const read = (p: string) => (files.some((f) => f.path === p) ? store.read(folder, p) : Promise.resolve(null));
  const nb: Notebook = { ...empty, folder, path: store.where(folder), brief: await read("brief.md"), journal: await read("journal.md"), bookings: await read("bookings.md"), readme: await read("README.md") };
  const main = new Set(["brief.md", "journal.md", "bookings.md", "README.md"]);
  for (const f of files) {
    if (!f.path.endsWith(".md") || main.has(f.path)) continue;
    const text = (await store.read(folder, f.path)) ?? "";
    const d = describe(f.path, text, f.size, f.modified);
    if (f.path.startsWith("research/")) nb.research.push(d);
    else if (!f.path.endsWith("/README.md") || !files.some((x) => x.path === f.path.replace("README.md", "index.html"))) nb.other.push(d);
  }
  // The research folder's own README is its index: list it first.
  nb.research.sort((a, b) => Number(b.path === "research/README.md") - Number(a.path === "research/README.md") || a.path.localeCompare(b.path));
  nb.presentations = await presentationsIn(store, folder, files);
  return nb;
}

/** The presentations in one trip's folder, newest first. */
async function presentationsIn(store: NotebookStore, folder: string, files: Awaited<ReturnType<NotebookStore["list"]>>): Promise<Presentation[]> {
  const out: Presentation[] = [];
  for (const html of files) {
    if (!html.path.endsWith("/index.html")) continue;
    const dir = html.path.split("/")[0]!;
    const readme = files.find((f) => f.path === `${dir}/README.md`);
    const text = readme ? ((await store.read(folder, readme.path)) ?? "") : "";
    const d = describe(`${dir}/README.md`, text, readme?.size ?? 0, readme?.modified ?? html.modified);
    const url = /https:\/\/claude\.ai\/artifact\/[\w-]+/.exec(text)?.[0] ?? null;
    out.push({ folder: dir, title: readme ? d.title : dir, summary: d.summary, artifact_url: url, has_html: true, modified: html.modified });
  }
  return out.sort((a, b) => b.modified.localeCompare(a.modified) || a.folder.localeCompare(b.folder));
}

export interface TripPresentations {
  trip: { id: number; slug: string; name: string; status: Trip["status"] };
  presentations: Presentation[];
}

/** Every trip that has presentations, the trip with the newest one first. */
export async function allPresentations(store: NotebookStore | undefined, trips: Trip[]): Promise<TripPresentations[]> {
  const out: TripPresentations[] = [];
  for (const trip of store ? trips : []) {
    const folder = await tripFolder(store!, trip);
    const presentations = folder ? await presentationsIn(store!, folder, await store!.list(folder)) : [];
    if (presentations.length) out.push({ trip: { id: trip.id, slug: trip.slug, name: trip.name, status: trip.status }, presentations });
  }
  return out.sort((a, b) => b.presentations[0]!.modified.localeCompare(a.presentations[0]!.modified) || a.trip.name.localeCompare(b.trip.name));
}

/** One file from the trip's folder, for the dashboard. */
export async function notebookFile(store: NotebookStore | undefined, trip: Trip, path: string): Promise<{ path: string; text: string }> {
  if (!store) throw new NotFound("No trips folder is set up");
  const folder = await tripFolder(store, trip);
  if (!folder) throw new NotFound(`No folder found for ${trip.slug}`);
  const text = await store.read(folder, safePath(path));
  if (text === null) throw new NotFound(`No file ${path}`);
  return { path, text };
}
