import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, saveTrip, tripNotebook } from "@travel-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup, spec } from "../../core/test/fixtures.ts";
import { fsNotebookStore } from "../src/notebookStore.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "th-trips-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("files in a trip's folder", () => {
  it("open whatever they're called, and nothing outside the folder or hidden in it does", async () => {
    const { deps } = await setup();
    const { trip } = await saveTrip(deps.db, { name: "Test trip", spec }, deps.now());
    const write = (path: string, text: string) => {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const names = ["research/Dive shops.md", "research/café.md", "research/cafe\u0301 2.md", "research/島の宿.md", "research/Wait... what?.md", "research/100% sure & (maybe) #1.md", "Notes für später/Idee.md", "plain-name.md"];
    for (const n of names) write(`${trip.slug}/${n}`, `# ${n}`);
    write(`${trip.slug}/Três hotéis/index.html`, "<h1>Three</h1>");
    write(`${trip.slug}/Três hotéis/photos/a.svg`, "<svg/>");
    write(`${trip.slug}/.secret.md`, "hidden");
    write(`${trip.slug}/.hidden/x.md`, "hidden");
    write(`${trip.slug}/a/b/c.md`, "too deep");
    write("outside.md", "outside");
    write("other/x.md", "another trip");

    const app = createApp({ ...deps, notebook: fsNotebookStore(root) });
    const get = async (path: string) => {
      const r = await app.request(`/api/trips/${trip.slug}/file?path=${encodeURIComponent(path)}`);
      return { status: r.status, text: ((await r.json()) as { text?: string }).text };
    };
    const nb = await tripNotebook(fsNotebookStore(root), trip);
    const listed = [...nb.research, ...nb.other].map((f) => f.path);
    expect(listed.sort()).toEqual([...names].sort());
    for (const n of listed) expect(await get(n), n).toEqual({ status: 200, text: `# ${n}` });
    for (const bad of ["../outside.md", "..", "../other/x.md", "research/../../outside.md", "/etc/x.md", `/${trip.slug}/plain-name.md`, ".secret.md", ".hidden/x.md", "a/b/c.md", "a\\b.md", "..\\outside.md", "a\u0000.md", "a\nb.md", "research/", "/x.md", "research//x.md", "plain-name.txt", ""])
      expect((await get(bad)).status, JSON.stringify(bad)).toBe(400);

    // A presentation in a folder with such a name opens too, with its pictures.
    expect(nb.presentations.map((p) => p.folder)).toEqual(["Três hotéis"]);
    const page = (dir: string, rest = "") => app.request(`/api/trips/${trip.slug}/presentation/${encodeURIComponent(dir)}/${rest}`);
    expect(await (await page("Três hotéis")).text()).toBe("<h1>Three</h1>");
    expect((await page("Três hotéis", "photos/a.svg")).status).toBe(200);
    for (const bad of [".hidden", "../other", "a/b"]) expect((await page(bad)).status, bad).toBe(400);
  });
});
