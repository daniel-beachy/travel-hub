import { type LookupAddress, lookup } from "node:dns";
import { type IncomingMessage, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { pipeline, type Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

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

/** Tests swap these; everything else uses the defaults. */
export interface FetchOptions {
  resolve?: (host: string) => Promise<LookupAddress[]>;
  isPrivate?: (ip: string) => boolean;
}

const systemResolve = (host: string) =>
  new Promise<LookupAddress[]>((resolve, reject) => lookup(host, { all: true }, (err, found) => (err ? reject(err) : resolve(found))));

const notPublic = (host: string) => new Error(`${host} isn't a public site`);

/** What the address itself shows. A host name is checked when it's looked up, in `publicLookup`. */
export function checkAddress(url: URL, isPrivate = isPrivateAddress): void {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http(s) pages can be watched");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isPrivate(host)) throw notPublic(host);
}

/**
 * The connection's own lookup, so the address that's checked is the one that's used.
 * Looking the name up separately would let its answer change in between.
 */
function publicLookup({ resolve = systemResolve, isPrivate = isPrivateAddress }: FetchOptions): LookupFunction {
  return (host, options, done) => {
    resolve(host).then(
      (found) => {
        const first = found[0];
        if (!first || found.some((a) => isPrivate(a.address))) done(notPublic(host), "", 0);
        else if (options.all) done(null, found);
        else done(null, first.address, first.family);
      },
      (err) => done(err, "", 0),
    );
  };
}

function open(url: URL, signal: AbortSignal, options: FetchOptions): Promise<IncomingMessage> {
  const request = url.protocol === "https:" ? httpsRequest : httpRequest;
  const headers = { Accept: "text/html,application/xhtml+xml", "Accept-Encoding": "gzip, deflate, br", "Accept-Language": "en-US,en;q=0.8", "User-Agent": "Mozilla/5.0 (compatible; travel-hub page watch)" };
  return new Promise((resolve, reject) => {
    request(url, { signal, headers, agent: false, lookup: publicLookup(options) }, resolve).on("error", reject).end();
  });
}

function unpacked(res: IncomingMessage): Readable {
  const encoding = (res.headers["content-encoding"] ?? "").trim().toLowerCase();
  const unzip = /^(x-)?gzip$/.test(encoding) ? createGunzip() : encoding === "br" ? createBrotliDecompress() : encoding === "deflate" ? createInflate() : null;
  // A broken download reaches the reader as an error on `unzip`.
  return unzip ? pipeline(res, unzip, () => {}) : res;
}

export async function fetchPage(address: string, options: FetchOptions = {}): Promise<string> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = new URL(address);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      checkAddress(url, options.isPrivate);
      const res = await open(url, signal, options);
      const status = res.statusCode ?? 0;
      const next = status >= 300 && status < 400 ? res.headers.location : null;
      if (next) {
        res.destroy();
        url = new URL(next, url);
        continue;
      }
      const type = res.headers["content-type"] ?? "";
      const problem = status < 200 || status >= 300 ? `${url.hostname} answered ${status}` : /html|text\/plain/i.test(type) ? null : `${url.hostname} sent ${type || "no content type"}, not a page`;
      if (problem) {
        res.destroy();
        throw new Error(problem);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of unpacked(res)) {
        size += chunk.byteLength;
        if (size > MAX_BYTES) throw new Error("The page is too big to watch");
        chunks.push(chunk);
      }
      const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? "utf-8";
      return new TextDecoder(charset).decode(Buffer.concat(chunks));
    }
  } catch (err) {
    if (signal.aborted) throw new Error(`${url.hostname} took too long to answer`);
    throw err;
  }
  throw new Error("Too many redirects");
}
