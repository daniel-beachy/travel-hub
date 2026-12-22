import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "@travel-hub/core";
import { Hono } from "hono";
import type { AppContext } from "./context.ts";
import { hubStatus, sendTestPush } from "./status.ts";

export const DEFAULT_PORT = 5210;
export const DEV_WEB_PORT = 5211;

export function buildServerApp(ctx: AppContext, port: number) {
  const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://127.0.0.1:${DEV_WEB_PORT}`, `http://localhost:${DEV_WEB_PORT}`]);
  const api = createApp({ ...ctx.deps, status: () => hubStatus(ctx), notifyTest: ctx.deps.notifier ? () => sendTestPush(ctx) : undefined });
  const hosts = new Set([...allowed].map((o) => new URL(o).host));
  const root = new Hono();
  // There is no login, so only pages served from this Mac's own address may use it. The Host check
  // stops a site that points its own name at 127.0.0.1; the Origin check stops other sites' pages.
  root.use("*", async (c, next) => {
    if (!hosts.has(c.req.header("host") ?? "")) return c.json({ error: "Host not allowed" }, 403);
    const origin = c.req.header("origin");
    if (origin && !allowed.has(origin)) return c.json({ error: "Origin not allowed" }, 403);
    await next();
  });
  root.route("/", api);
  const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
  if (existsSync(dist)) {
    root.use("*", async (c, next) => {
      await next();
      if (c.req.path.startsWith("/assets/")) c.header("Cache-Control", "public, max-age=31536000, immutable");
      else if (!c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-cache");
    });
    root.use("*", serveStatic({ root: dist }));
    root.get("*", serveStatic({ path: join(dist, "index.html") }));
  } else {
    root.get("/", (c) => c.text("The dashboard is not built yet. Run: npm run build", 503));
  }
  return root;
}

export function startServer(ctx: AppContext, port = DEFAULT_PORT): Promise<{ close(): void }> {
  const app = buildServerApp(ctx, port);
  return new Promise((resolve, reject) => {
    // Loopback only: there is no login, so it must never be reachable from another machine.
    const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => resolve({ close: () => server.close() }));
    server.on("error", reject);
  });
}
