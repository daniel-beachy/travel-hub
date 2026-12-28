/**
 * Opens every page of the built demo in Chromium and fails on a console error, a failed load or a request
 * to anywhere but the demo's own files. Also checks that the normal build has no demo code.
 *
 *   npm run build && npm run build:demo && npm run check:demo
 *
 * Needs Playwright, which isn't a dependency: install it anywhere Node finds it, or set NODE_PATH.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const web = join(dirname(fileURLToPath(import.meta.url)), "..", "packages", "web");
const site = join(web, "dist-demo");
const base = "/travel-hub";
const problems = [];

// ---- the normal bundle ----
const DEMO_MARKS = ["sql-wasm", "demo.sqlite", "demo-notebook", "demo.invalid", "off in the demo"];
const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile());
const demoText = files(site).map((f) => readFileSync(f, "latin1")).join("\n");
for (const mark of DEMO_MARKS) if (!demoText.includes(mark)) problems.push(`"${mark}" isn't in the demo build either, so looking for it in the normal one proves nothing`);
if (!existsSync(join(web, "dist"))) problems.push("no normal build to check: run npm run build");
else
  for (const f of files(join(web, "dist"))) {
    const text = readFileSync(f, "latin1");
    for (const mark of DEMO_MARKS) if (text.includes(mark)) problems.push(`the normal build has demo code: "${mark}" in ${f}`);
  }

// ---- the demo, served the way GitHub Pages does it ----
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm" };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const rel = path.startsWith(`${base}/`) ? path.slice(base.length + 1) || "index.html" : null;
  const hit = rel !== null && !rel.includes("..") && existsSync(join(site, rel)) && statSync(join(site, rel)).isFile();
  res.writeHead(hit ? 200 : 404, { "Content-Type": hit ? (TYPES[extname(rel)] ?? "application/octet-stream") : TYPES[".html"] });
  res.end(readFileSync(join(site, hit ? rel : "404.html")));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

async function newPage(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  const where = () => page.url().replace(origin, "");
  page.on("console", (m) => {
    // A deep link is served by 404.html with status 404, as on GitHub Pages; the browser logs that.
    if (m.type() === "error" && !(m.text().includes("404") && m.location().url === page.url())) problems.push(`${where()}: console error: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`${where()}: ${e}`));
  page.on("request", (r) => {
    if (!r.url().startsWith(`${origin}${base}/`) && !/^(data|blob|about):/.test(r.url())) problems.push(`${where()}: asked ${r.url()}`);
  });
  return page;
}

const settle = async (page) => {
  await page.locator("main h1, main p").first().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(250);
};

const page = await newPage();
const api = (path) => page.evaluate(async (p) => (await window.__demo(p)).json(), path);
await page.goto(`${origin}${base}/`);
await settle(page);
const { trips } = await api("/api/trips?archived=1");
const { watches } = await api("/api/watches");
const routes = ["/", "/trips", "/watches", "/health", "/alerts", "/setup", "/no-such-page"];
for (const t of trips) routes.push(`/trips/${t.slug}`, ...["bookings", "plan", "team"].map((tab) => `/trips/${t.slug}?tab=${tab}`));
for (const w of watches) routes.push(`/watches/${w.id}`);
await page.context().close();

const visit = async (route) => {
  const p = await newPage();
  try {
    await p.goto(`${origin}${base}${route}`);
    await settle(p);
    if (route !== "/no-such-page" && /Something went wrong|doesn't exist/.test((await p.textContent("main")) ?? "")) problems.push(`${route}: shows an error`);
  } catch (err) {
    problems.push(`${route}: ${err.message.split("\n")[0]}`);
  }
  await p.context().close();
};
const queue = [...routes];
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await visit(queue.shift()); }));

await browser.close();
server.close();
console.log(`${routes.length} pages opened`);
if (problems.length) {
  console.error([...new Set(problems)].map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
console.log("No problems.");
