/**
 * Opens every page of the built demo in Chromium, presses every button on it at desktop and phone width, tries
 * every choice in every menu, and walks through what a visitor can change. Fails on a console error, an error
 * on the page, a page wider than its window, a link that leads nowhere or outside, or a request to anywhere but
 * the demo's own files. Also checks that the normal build has no demo code. Takes under a minute.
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
const DEMO_MARKS = ["sql-wasm", "demo.sqlite", "demo-notebook", "demo.invalid", "off in the demo", "None of it runs in this demo", "Changes last until you reload"];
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
const routes = ["/", "/trips", "/presentations", "/watches", "/health", "/alerts", "/setup", "/no-such-page"];
for (const t of trips) routes.push(`/trips/${t.slug}`, ...["bookings", "packing", "plan", "team"].map((tab) => `/trips/${t.slug}?tab=${tab}`));
for (const w of watches) routes.push(`/watches/${w.id}`);
await page.context().close();

/** Outside pages the demo may link to: the project's own, and the sources of the readiness and packing lists. */
const OUTSIDE = new Set([
  "https://europa.eu/youreurope/citizens/travel/entry-exit/non-eu-nationals/index_en.htm",
  "https://www.usa.gov/renew-adult-passport",
  "https://www.squaremouth.com/travel-insurance-benefits/pre-existing-condition",
  "https://www.faa.gov/hazmat/packsafe/lithium-batteries",
  "https://www.faa.gov/hazmat/packsafe/portable-electronic-devices-with-batteries",
  "https://www.tsa.gov/travel/security-screening/liquids-aerosols-gels-rule",
  "https://github.com/daniel-beachy/travel-hub",
  "https://daniel-beachy.github.io/",
]);
const linked = new Set();
let pressed = 0;
let chosen = 0;

/** The next button not pressed yet on this page, or null. Tabs are left to their own routes. */
const nextButton = (p) =>
  p.evaluateHandle(() => {
    window.__seen ??= new Set();
    for (const b of document.querySelectorAll("button:not([role=tab]):not(:disabled)")) {
      if (!b.checkVisibility()) continue;
      const near = (b.closest("li, tr, form, section") ?? b.parentElement).innerText.slice(0, 80);
      const name = `${b.innerText}|${b.getAttribute("aria-label") ?? ""}|${near}`;
      if (window.__seen.has(name)) continue;
      window.__seen.add(name);
      // A wide table scrolls under its first column; bring the button out from behind it, as a visitor would.
      b.scrollIntoView({ block: "center", inline: "end" });
      return b;
    }
    return null;
  });

const lookFor = async (p, what) => {
  const text = (await p.textContent("main")) ?? "";
  if (/Something went wrong|doesn't exist|Request failed/.test(text)) problems.push(`${what}: shows an error`);
  if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) problems.push(`${what}: wider than the window`);
};

const visit = async ([route, width]) => {
  const p = await newPage({ viewport: { width, height: 900 } });
  const here = `${route} at ${width} px`;
  try {
    await p.goto(`${origin}${base}${route}`);
    await settle(p);
    if (route !== "/no-such-page") await lookFor(p, here);
    for (const href of await p.locator("a[href]").evaluateAll((all) => all.map((a) => a.href))) linked.add(href);
    for (const menu of await p.locator("main select:visible").all()) {
      const values = await menu.locator("option").evaluateAll((all) => all.map((o) => o.value));
      for (const v of [...values.slice(1), values[0]]) {
        await menu.selectOption(v);
        await p.waitForTimeout(40);
        await lookFor(p, `${here}, choosing "${v}"`);
        chosen++;
      }
    }
    for (let n = 0; n < 400; n++) {
      const button = (await nextButton(p)).asElement();
      if (!button) break;
      const name = (await button.innerText()).replace(/\s+/g, " ").trim() || (await button.getAttribute("aria-label"));
      await button.click({ timeout: 5000 }).catch((err) => {
        throw new Error(`can't press "${name}": ${/<.*intercepts.*/.exec(err.message)?.[0] ?? err.message.split("\n")[0]}`);
      });
      await p.waitForTimeout(25);
      pressed++;
      if (route !== "/no-such-page") await lookFor(p, `${here}, after "${name}"`);
    }
  } catch (err) {
    problems.push(`${here}: ${err.message.split("\n")[0]}`);
  }
  await p.context().close();
};
const queue = routes.flatMap((r) => [[r, 1440], [r, 375]]);
await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await visit(queue.shift()); }));

// ---- where the links lead ----
for (const href of linked) {
  if (OUTSIDE.has(href) || href === `${origin}${base}`) continue;
  const path = href.startsWith(`${origin}${base}/`) ? href.slice(origin.length + base.length) : null;
  if (path === null && !href.startsWith(`${origin}/api/`)) problems.push(`links outside the demo: ${href}`);
  else if (path !== null && !routes.includes(path.replace(/#.*$/, ""))) problems.push(`links to a page this script didn't open: ${path}`);
}

// ---- what a visitor can change ----
const walk = async (name, route, steps) => {
  const p = await newPage();
  try {
    await p.goto(`${origin}${base}${route}`);
    await settle(p);
    await steps(p);
  } catch (err) {
    problems.push(`${name}: ${err.message.split("\n").slice(0, 3).join(" ")}`);
  }
  await p.context().close();
};
const sees = (p, text) => p.locator("main").getByText(text).first().waitFor({ timeout: 5000 });
await Promise.all([
  walk("answer a question", "/", async (p) => {
    const card = p.locator("li", { hasText: "Fly home on May 22 or May 24?" }).last();
    await card.getByRole("textbox").fill("May 24, please");
    await card.getByRole("button", { name: "Answer" }).click();
    await card.waitFor({ state: "detached", timeout: 5000 });
    await sees(p, "3 items");
  }),
  walk("leave a note", "/trips/athens-and-crete?tab=team", async (p) => {
    await p.getByLabel("Note for the team").fill("We both like early swims");
    await p.getByRole("button", { name: "Tell the team" }).click();
    await sees(p, "We both like early swims");
  }),
  walk("finish a finding", "/trips/northern-lights?tab=team", async (p) => {
    await p.locator("li", { hasText: "You land in Oslo" }).last().getByRole("button", { name: "Done", exact: true }).click();
    await sees(p, "2 open");
  }),
  walk("say no to a hotel", "/trips/athens-and-crete", async (p) => {
    const row = p.locator("tr", { hasText: "The Lemon Astronomer" }).first();
    await row.getByRole("button", { name: /^Details/ }).click();
    await p.locator("tr[id^=hotel-]").getByRole("button", { name: "No", exact: true }).first().click();
    await row.getByText("Ruled out").waitFor({ timeout: 5000 });
  }),
  walk("set a target and pause a watch", `/watches/${watches.find((w) => w.active).id}`, async (p) => {
    await p.getByLabel("Target price in USD").fill("900");
    await p.getByRole("button", { name: "Save target" }).click();
    await p.getByRole("button", { name: "Pause this watch" }).click();
    await p.getByRole("button", { name: "Resume this watch" }).waitFor({ timeout: 5000 });
    if ((await p.getByLabel("Target price in USD").inputValue()) !== "900") throw new Error("the target wasn't kept");
  }),
  walk("type a target with cents, then one that can't be read", `/watches/${watches.find((w) => w.active).id}`, async (p) => {
    const field = p.getByLabel("Target price in USD");
    const save = p.getByRole("button", { name: "Save target" });
    const saved = () => p.evaluate(async (id) => (await (await window.__demo(`/api/watches/${id}`)).json()).watch.target_cents, watches.find((w) => w.active).id);
    await field.fill("450.50");
    await save.click();
    await p.waitForTimeout(300);
    if ((await saved()) !== 45050) throw new Error(`450.50 was saved as ${await saved()}`);
    if ((await field.inputValue()) !== "450.50") throw new Error("the field lost the cents");
    await field.fill("abc");
    await save.click();
    await sees(p, "That isn't a price this can read");
    if ((await saved()) !== 45050) throw new Error("a target that can't be read changed the saved one");
  }),
  walk("change who's traveling", "/setup", async (p) => {
    await p.getByLabel("Who's traveling").fill("Maya, Theo, Juno");
    await p.getByRole("button", { name: "Save" }).click();
    await sees(p, "Saved.");
    await p.locator("nav a:visible", { hasText: "Desk" }).first().click();
    await p.getByLabel("Who's answering").first().locator("option", { hasText: "Juno" }).waitFor({ state: "attached", timeout: 5000 });
  }),
  walk("dismiss an alert", "/alerts", async (p) => {
    await p.getByRole("button", { name: "Dismiss" }).first().waitFor({ timeout: 5000 });
    const before = await p.getByRole("button", { name: "Dismiss" }).count();
    await p.getByRole("button", { name: "Dismiss" }).first().click();
    await p.waitForFunction((n) => [...document.querySelectorAll("main button")].filter((b) => b.innerText === "Dismiss" && b.checkVisibility()).length < n, before, { timeout: 5000 });
  }),
  walk("settle a passport, and take it back", "/trips/athens-and-crete?tab=bookings", async (p) => {
    await sees(p, "Don't book yet");
    await p.locator("li", { hasText: "Is Theo's passport valid" }).last().getByRole("button", { name: "Yes, it's valid" }).click();
    await p.getByText("Don't book yet").waitFor({ state: "detached", timeout: 5000 });
    await p.getByRole("button", { name: /^Show \d+ settled items$/ }).click();
    await p.locator("li", { hasText: "Theo's passport is valid past" }).last().getByRole("button", { name: "Ask again" }).click();
    await sees(p, "Don't book yet");
  }),
  walk("pack: tick, decide, add, switch to a carry-on", "/trips/athens-and-crete?tab=packing", async (p) => {
    await p.getByRole("checkbox", { name: "Passport" }).check();
    await p.getByRole("status").filter({ hasText: /^1 of \d+ packed$/ }).waitFor({ timeout: 5000 });
    await p.getByRole("group", { name: "Bring Camera?" }).getByRole("button", { name: "Yes" }).click();
    await sees(p, "Goes with the camera");
    await p.getByLabel("Add something for this trip").fill("birthday card");
    await p.getByRole("button", { name: "Add", exact: true }).click();
    await p.getByRole("checkbox", { name: /^Birthday card/ }).waitFor({ timeout: 5000 });
    await p.getByRole("button", { name: "Carry-on only" }).click();
    await sees(p, "In a carry-on, bottles of 3.4 oz");
    await sees(p, "Laundry soap");
    if (!(await p.getByRole("checkbox", { name: "Passport" }).isChecked())) throw new Error("the tick was lost");
  }),
  walk("change a packing debrief", "/trips/cape-breton-in-the-fall?tab=packing", async (p) => {
    await p.getByRole("button", { name: "Change the answers" }).click();
    await p.getByRole("button", { name: "Pajamas" }).click();
    await p.getByLabel("What did you wish you had?").fill("Thermos, a good map");
    await p.getByRole("button", { name: "Save" }).click();
    await sees(p, "Thermos, A good map");
    await sees(p, "Add “A good map” to your packing list?");
  }),
  walk("choose what reaches the phone", "/trips/athens-and-crete", async (p) => {
    await p.getByLabel("To your phone").selectOption({ label: "Only what's urgent" });
    await sees(p, "Only what can't wait until tomorrow morning");
  }),
  walk("open the guide", "/trips/northern-lights?tab=bookings", async (p) => {
    const [tab] = await Promise.all([p.waitForEvent("popup"), p.getByRole("link", { name: "Open the guide" }).click()]);
    await tab.getByText("Hotel Polar Teacup").first().waitFor({ timeout: 5000 });
  }),
  walk("open a presentation from the page that lists them, and use it", "/presentations", async (p) => {
    await p.setViewportSize({ width: 375, height: 800 }); // where the links are closest together
    const open = async (title) => {
      const [tab] = await Promise.all([p.waitForEvent("popup"), p.locator("li", { hasText: title }).getByRole("link", { name: "Open the saved copy" }).click()]);
      await tab.getByRole("heading", { level: 1, name: title }).waitFor({ timeout: 5000 });
      tab.on("pageerror", (e) => problems.push(`${title}: ${e}`));
      for (const width of [375, 1440]) {
        await tab.setViewportSize({ width, height: 900 });
        if (await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth)) problems.push(`${title}: wider than the window at ${width} px`);
      }
      return tab;
    };
    const hotels = await open("Four places to sleep in Chania");
    await hotels.getByRole("button", { name: "Walk to the old town" }).click();
    await hotels.getByText("Harbour Thimble House and Salt Button Hotel have that.").waitFor({ timeout: 5000 });
    await hotels.getByRole("link", { name: /Tortoise Moon/ }).click();
    const lights = await open("Three ways to see the northern lights");
    await lights.getByRole("button", { name: "Overcast" }).click();
    await lights.getByText("Stay in the sauna.").waitFor({ timeout: 5000 });
  }),
  walk("start over with a reload", "/", async (p) => {
    await p.getByRole("button", { name: "Skip" }).first().click();
    await sees(p, "3 items");
    await p.reload();
    await sees(p, "4 items");
  }),
  walk("keep the theme", "/", async (p) => {
    const theme = () => p.evaluate(() => document.documentElement.dataset.theme);
    const was = await theme();
    await p.getByRole("button", { name: /^(Dark|Light) mode$/ }).click();
    await p.reload();
    await settle(p);
    if ((await theme()) === was) throw new Error("the choice was lost");
  }),
]);

await browser.close();
server.close();
console.log(`${routes.length} pages opened at two widths, ${pressed} buttons pressed, ${chosen} menu choices tried`);
if (problems.length) {
  console.error([...new Set(problems)].map((p) => `- ${p}`).join("\n"));
  process.exit(1);
}
console.log("No problems.");
