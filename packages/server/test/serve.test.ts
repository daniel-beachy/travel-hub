import { describe, expect, it } from "vitest";
import { setup } from "../../core/test/fixtures.ts";
import type { AppContext } from "../src/context.ts";
import { buildServerApp } from "../src/serve.ts";

async function app() {
  const s = await setup();
  return buildServerApp({ deps: s.deps } as unknown as AppContext, 5210);
}
const get = (host: string | null, headers: Record<string, string> = {}) => ({ headers: { ...(host ? { host } : {}), ...headers } });

describe("who may use the local dashboard", () => {
  it("answers on this Mac's own names", async () => {
    const a = await app();
    for (const host of ["127.0.0.1:5210", "localhost:5210", "localhost:5211"]) expect((await a.request("/api/trips", get(host))).status, host).toBe(200);
    expect((await a.request("/api/trips", get("127.0.0.1:5210", { origin: "http://127.0.0.1:5210" }))).status).toBe(200);
  });

  it("refuses any other host name, for reads and for pages, so another site can't point its name here", async () => {
    const a = await app();
    for (const host of ["rebind.example:5210", "rebind.example", "127.0.0.1:80", "127.0.0.1.rebind.example:5210", null]) {
      expect((await a.request("/api/trips", get(host))).status, `${host}`).toBe(403);
      expect((await a.request("/", get(host))).status, `${host} page`).toBe(403);
    }
  });

  it("refuses requests from another site's page, reads included", async () => {
    const a = await app();
    for (const origin of ["https://rebind.example", "null"]) {
      expect((await a.request("/api/trips", get("127.0.0.1:5210", { origin }))).status, origin).toBe(403);
      expect((await a.request("/api/trips", { method: "POST", ...get("127.0.0.1:5210", { origin }) })).status, origin).toBe(403);
    }
  });
});
