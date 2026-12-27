// Auto-generated.
// `fetch` for an address that came from outside: a webhook a user registered,
// an "import from this address" box.
//
// The server can reach what its users cannot: other containers, the database
// host, a cloud metadata address.  So such an address is resolved and checked
// before anything is sent, and the connection goes to the address that was
// checked: a name can answer differently the second time.  An address the model
// or the deployment sets needs none of this; call `fetch` for it.
import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import net, { type LookupFunction } from "node:net";
import { requestLog } from "~/platform/obs/als";

/** Why nothing was fetched.
 *  - `invalid-url`: no URL, not `http` or `https`, or one with a user name or password;
 *  - `internal-address`: the host is, or resolves to, an address that is not public;
 *  - `too-many-redirects`: more than `redirects` allows;
 *  - `too-large`: the answer's body is longer than `maxBytes`. */
export type OutsideRefusal =
  | "invalid-url"
  | "internal-address"
  | "too-many-redirects"
  | "too-large";

/** What the other server answered, its body read. */
export interface OutsideResponse {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
  text(): string;
  json(): unknown;
}

/** The answer, or why there is none.  A server that cannot be reached, or that
 *  takes too long, throws. */
export type OutsideAnswer =
  | { response: OutsideResponse; refused?: undefined }
  | { refused: OutsideRefusal; response?: undefined };

export interface OutsideInit {
  method?: string;
  headers?: HeadersInit;
  body?: string | Uint8Array;
  /** How many redirects to follow, each checked like the first address.  0 by
   *  default: the 3xx itself is the answer. */
  redirects?: number;
  /** For the whole call.  8 seconds, below the limit a port call has. */
  timeoutMs?: number;
  /** The longest body read, in bytes.  1 MB. */
  maxBytes?: number;
}

const NOT_PUBLIC_V4 = new net.BlockList();
for (const [range, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT, which some clouds use inside
  ["127.0.0.0", 8],
  ["168.63.129.16", 32], // Azure's host address, in a public range but reached from every VM
  ["169.254.0.0", 16], // link-local, the cloud metadata address among them
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  NOT_PUBLIC_V4.addSubnet(range, bits, "ipv4");

/** Public IPv6 addresses all lie in this one range … */
const PUBLIC_V6 = new net.BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");
/** … and these parts of it are not public, or hold an IPv4 address. */
const NOT_PUBLIC_V6 = new net.BlockList();
for (const [range, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  NOT_PUBLIC_V6.addSubnet(range, bits, "ipv6");
/** An IPv4 address as an IPv6-only network writes it (RFC 6052): the last 32
 *  bits say which one. */
const NAT64 = new net.BlockList();
NAT64.addSubnet("64:ff9b::", 96, "ipv6");

/** The last 32 bits of an IPv6 address, as an IPv4 one. */
function embeddedV4(address: string): string {
  // The URL parser writes every IPv6 address in hex groups.
  const [head = "", tail = ""] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const groups = [...head.split(":"), ...Array<string>(8).fill("0"), ...tail.split(":")];
  return groups
    .slice(-2)
    .flatMap((g) => {
      const n = Number.parseInt(g || "0", 16);
      return [n >> 8, n & 255];
    })
    .join(".");
}

/** Whether `address` is one anybody on the internet could reach. */
export function isPublicAddress(address: string): boolean {
  switch (net.isIP(address)) {
    case 4:
      return !NOT_PUBLIC_V4.check(address, "ipv4");
    case 6:
      if (address.includes("%")) return false; // a zone: link-local
      if (NAT64.check(address, "ipv6")) return isPublicAddress(embeddedV4(address));
      return PUBLIC_V6.check(address, "ipv6") && !NOT_PUBLIC_V6.check(address, "ipv6");
    default:
      return false;
  }
}

type Resolved = { address: string; family: number };

/** The hosts of `OUTSIDE_FETCH_ALLOW`, each `host` or `host:port`. */
function allowedOnPurpose(url: URL): boolean {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return (process.env.OUTSIDE_FETCH_ALLOW ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .some((h) => h !== "" && (h === url.hostname || h === `${url.hostname}:${port}`));
}

/** The addresses to connect to, or null when one of them is not public. */
async function checkedAddresses(url: URL): Promise<Resolved[] | null> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const family = net.isIP(host);
  const found = family ? [{ address: host, family }] : await lookup(host, { all: true });
  if (found.length === 0) throw new Error(`${host} has no address`);
  return allowedOnPurpose(url) || found.every((a) => isPublicAddress(a.address)) ? found : null;
}

function parsed(url: string, base?: URL): URL | null {
  if (!URL.canParse(url, base)) return null;
  const u = new URL(url, base);
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return u.username || u.password ? null : u;
}

/** One request to exactly the addresses given. */
function send(
  url: URL,
  to: Resolved[],
  init: { method: string; headers: Headers; body?: string | Uint8Array; signal: AbortSignal },
): Promise<IncomingMessage> {
  const pinned: LookupFunction = (_host, options, done) => {
    if (options.all) done(null, to);
    else done(null, to[0]!.address, to[0]!.family);
  };
  return new Promise((resolve, reject) => {
    const start = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = start(url, {
      method: init.method,
      headers: Object.fromEntries(init.headers),
      lookup: pinned,
      // Its own connection: a shared agent could hand over one it already has.
      agent: false,
      signal: init.signal,
    });
    req.once("response", resolve);
    req.once("error", reject);
    req.end(init.body);
  });
}

/** The body, or null when it is longer than `max`. */
async function bodyWithin(res: IncomingMessage, max: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) {
      res.destroy();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function asResponse(res: IncomingMessage, bytes: Uint8Array): OutsideResponse {
  const headers = new Headers();
  for (let i = 0; i < res.rawHeaders.length; i += 2)
    headers.append(res.rawHeaders[i]!, res.rawHeaders[i + 1]!);
  const text = () => new TextDecoder().decode(bytes);
  return { status: res.statusCode ?? 0, headers, bytes, text, json: () => JSON.parse(text()) };
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** The headers that say nothing about the caller, and so may follow a redirect
 *  to another origin.  Any other one may be a credential. */
const FOR_ANY_ORIGIN = ["accept", "accept-language", "content-type", "user-agent"];

/** `fetch` for an address a user gave.  Reads the whole body before it answers. */
export async function fetchOutside(url: string, init: OutsideInit = {}): Promise<OutsideAnswer> {
  const signal = AbortSignal.timeout(init.timeoutMs ?? 8000);
  const tooLate = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  // `lookup` takes no signal, so the limit is raced against the whole call.
  return Promise.race([fetchWithin(url, init, signal), tooLate]);
}

function refuse(reason: OutsideRefusal, host?: string): OutsideAnswer {
  requestLog().warn({ event: "outside_fetch_refused", reason, host });
  return { refused: reason };
}

async function fetchWithin(
  first: string,
  init: OutsideInit,
  signal: AbortSignal,
): Promise<OutsideAnswer> {
  let url = parsed(first);
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  let headers = new Headers(init.headers);
  headers.delete("host");
  if (!headers.has("accept-encoding")) headers.set("accept-encoding", "identity");
  for (let left = init.redirects ?? 0; ; left--) {
    if (!url) return refuse("invalid-url");
    const to = await checkedAddresses(url);
    if (!to) return refuse("internal-address", url.hostname);
    signal.throwIfAborted();
    const res = await send(url, to, { method, headers, body, signal });
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (!REDIRECTS.has(status) || location === undefined || !init.redirects) {
      const read = await bodyWithin(res, init.maxBytes ?? 1_000_000);
      return read ? { response: asResponse(res, read) } : refuse("too-large", url.hostname);
    }
    res.destroy();
    if (left === 0) return refuse("too-many-redirects", url.hostname);
    const next = parsed(location, url);
    if (next && next.origin !== url.origin) {
      const sent = headers;
      headers = new Headers({ "accept-encoding": "identity" });
      for (const name of FOR_ANY_ORIGIN) {
        const value = sent.get(name);
        if (value !== null) headers.set(name, value);
      }
    }
    if (status === 303 ? method !== "HEAD" : status < 303 && method === "POST") {
      method = "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    url = next;
  }
}
