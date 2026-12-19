import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Fetches public web pages for page watches: http(s) only, never this Mac or the home network, with size and time limits. */
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) blocked.addSubnet(net, bits, "ipv6");

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  const a = mapped ?? ip;
  return blocked.check(a, isIP(a) === 6 ? "ipv6" : "ipv4");
}

export async function checkPublic(url: URL): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http(s) pages can be watched");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw new Error(`${host} isn't a public site`);
}

export async function fetchPage(address: string): Promise<string> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = new URL(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await checkPublic(url);
    const res = await fetch(url, { signal, redirect: "manual", headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-US,en;q=0.8", "User-Agent": "Mozilla/5.0 (compatible; travel-hub page watch)" } });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (next) {
      await res.body?.cancel();
      url = new URL(next, url);
      continue;
    }
    if (!res.ok) throw new Error(`${url.hostname} answered ${res.status}`);
    const type = res.headers.get("content-type") ?? "";
    if (!/html|text\/plain/i.test(type)) throw new Error(`${url.hostname} sent ${type || "no content type"}, not a page`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) throw new Error("The page is too big to watch");
      chunks.push(chunk);
    }
    const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? "utf-8";
    return new TextDecoder(charset).decode(Buffer.concat(chunks));
  }
  throw new Error("Too many redirects");
}
