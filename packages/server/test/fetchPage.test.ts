import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { checkAddress, type FetchOptions, fetchPage, isPrivateAddress } from "../src/fetchPage.ts";

const open: Array<() => void> = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

/** A page server on this machine. `hits` shows whether anything reached it. */
async function site(answer: RequestListener) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.headers.host} ${req.url}`);
    answer(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  open.push(() => server.close());
  return { port: (server.address() as AddressInfo).port, hits };
}
const html: RequestListener = (_req, res) => res.setHeader("content-type", "text/html").end("<p>$120</p>");
const here = async () => [{ address: "127.0.0.1", family: 4 }];
/** Lets a made-up name reach the test server. */
const allowLocal: FetchOptions = { resolve: here, isPrivate: () => false };

describe("fetching watched pages", () => {
  it("never reaches this Mac or the home network", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "172.32.0.1", "2606:2800:220:1::1"]) expect(isPrivateAddress(ip), ip).toBe(false);
    await expect(fetchPage("http://127.0.0.1:5210/api/trips")).rejects.toThrow(/public site/);
    await expect(fetchPage("http://[::1]/")).rejects.toThrow(/public site/);
    await expect(fetchPage("http://[::ffff:127.0.0.1]/")).rejects.toThrow(/public site/);
    expect(() => checkAddress(new URL("file:///etc/hosts"))).toThrow(/http/);
  });

  it("checks the address it connects to, looking the name up only once", async () => {
    const s = await site(html);
    let lookups = 0;
    // The answer changes after the first lookup, the way a hostile site's would.
    const resolve = async () => (lookups++ === 0 ? here() : [{ address: "93.184.216.34", family: 4 }]);
    await expect(fetchPage(`http://trips.example:${s.port}/`, { resolve })).rejects.toThrow(/trips\.example isn't a public site/);
    expect(lookups).toBe(1);
    const mixed = async () => [{ address: "93.184.216.34", family: 4 }, ...(await here())];
    await expect(fetchPage(`http://trips.example:${s.port}/`, { resolve: mixed })).rejects.toThrow(/public site/);
    await expect(fetchPage(`http://trips.example:${s.port}/`, { resolve: async () => [] })).rejects.toThrow(/public site/);
    expect(s.hits).toEqual([]);
  });

  it("checks every redirect", async () => {
    const inside = await site(html);
    const s = await site((_req, res) => res.writeHead(302, { location: `http://inside.example:${inside.port}/` }).end());
    const names: string[] = [];
    const resolve = async (host: string) => {
      names.push(host);
      return host === "inside.example" ? [{ address: "127.0.0.2", family: 4 }] : here();
    };
    await expect(fetchPage(`http://trips.example:${s.port}/`, { resolve, isPrivate: (ip) => ip === "127.0.0.2" })).rejects.toThrow(/inside\.example isn't a public site/);
    expect(names).toEqual(["trips.example", "inside.example"]);
    expect(inside.hits).toEqual([]);
  });

  it("reads a page: redirects, zipped pages, other character sets", async () => {
    const s = await site((req, res) => {
      if (req.url === "/old") return res.writeHead(301, { location: "/new" }).end();
      if (req.url === "/latin") return res.setHeader("content-type", "text/html; charset=iso-8859-1").end(Buffer.from("caf\u00e9", "latin1"));
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" }).end(gzipSync("<p>\u20ac90</p>"));
    });
    expect(await fetchPage(`http://trips.example:${s.port}/old`, allowLocal)).toBe("<p>\u20ac90</p>");
    expect(s.hits).toEqual([`trips.example:${s.port} /old`, `trips.example:${s.port} /new`]);
    expect(await fetchPage(`http://trips.example:${s.port}/latin`, allowLocal)).toBe("caf\u00e9");
  });

  it("refuses errors, files, oversized pages, broken zips and endless redirects", async () => {
    const s = await site((req, res) => {
      if (req.url === "/gone") return res.writeHead(404).end();
      if (req.url === "/pdf") return res.setHeader("content-type", "application/pdf").end("%PDF");
      if (req.url === "/loop") return res.writeHead(302, { location: "/loop" }).end();
      if (req.url === "/bad") return res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end("not a zip");
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" }).end(gzipSync(Buffer.alloc(5 * 1024 * 1024)));
    });
    const at = (path: string) => fetchPage(`http://trips.example:${s.port}${path}`, allowLocal);
    await expect(at("/gone")).rejects.toThrow(/answered 404/);
    await expect(at("/pdf")).rejects.toThrow(/not a page/);
    await expect(at("/loop")).rejects.toThrow(/Too many redirects/);
    await expect(at("/bad")).rejects.toThrow();
    await expect(at("/big")).rejects.toThrow(/too big/);
  });
});
