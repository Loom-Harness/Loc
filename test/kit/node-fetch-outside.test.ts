// The node kit's guarded fetch (`kit/node/platform/fetch-outside`), run as the
// real source the generated project ships, against servers on this machine and
// a resolver the test answers for.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchOutside, isPublicAddress } from "~/platform/fetch-outside";
import { requestContextStore } from "~/platform/obs/als";

const names = new Map<string, string[]>();
const lookups: string[] = [];
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => {
    lookups.push(host);
    const found = names.get(host);
    if (!found)
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  },
}));

const logged: unknown[] = [];
const log = { warn: (e: unknown) => logged.push(e) };
const call: typeof fetchOutside = (url, init) =>
  requestContextStore.run({ log } as never, () => fetchOutside(url, init));

const seen: { method?: string; url?: string; headers: IncomingMessage["headers"]; body: string }[] =
  [];
let server: Server;
let port: number;
let answer: (req: IncomingMessage, res: ServerResponse) => void;

beforeEach(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    answer(req, res);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  answer = (_req, res) => res.end("hello");
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
  names.clear();
  vi.unstubAllEnvs();
  for (const list of [logged, seen, lookups]) list.length = 0;
});

describe("node kit: a fetch for an address a user gave", () => {
  it("tells public addresses from the rest", () => {
    for (const a of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "127.8.8.8",
      "168.63.129.16",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.1",
      "192.168.1.1",
      "198.18.0.1",
      "203.0.113.7",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::7f00:1",
      "fc00::1",
      "fd00:ec2::254",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "2001:db8::1",
      "2001::1",
      "2002:7f00:1::",
      "64:ff9b::7f00:1",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b::",
      "64:ff9b:1::1",
      "not an address",
      "",
    ])
      expect(isPublicAddress(a), a).toBe(false);
    for (const a of [
      "168.63.129.17",
      "1.1.1.1",
      "8.8.8.8",
      "100.63.255.255",
      "100.128.0.0",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "223.255.255.255",
      "2606:4700:4700::1111",
      "2a00:1450:4001:831::200e",
      "64:ff9b::808:808",
    ])
      expect(isPublicAddress(a), a).toBe(true);
  });

  it("refuses an address that is not public, however it is written", async () => {
    names.set("inside.example", ["10.0.0.5"]);
    names.set("both.example", ["93.184.216.34", "127.0.0.1"]);
    names.set("six.example", ["::1"]);
    for (const url of [
      `http://127.0.0.1:${port}/`,
      `http://2130706433:${port}/`,
      `http://0x7f.1:${port}/`,
      "http://169.254.169.254/latest/meta-data/",
      `http://[::1]:${port}/`,
      `http://[::ffff:127.0.0.1]:${port}/`,
      `http://inside.example:${port}/`,
      `http://both.example:${port}/`,
      `http://six.example:${port}/`,
    ])
      expect(await call(url), url).toEqual({ refused: "internal-address" });
    expect(seen).toEqual([]);
    expect(logged).toContainEqual({
      event: "outside_fetch_refused",
      reason: "internal-address",
      host: "inside.example",
    });
  });

  it("takes http and https only, and no user name or password", async () => {
    for (const url of [
      "",
      "/orders",
      "file:///etc/passwd",
      "ftp://a.example/",
      "http://u:p@a.example/",
    ])
      expect(await call(url), url).toEqual({ refused: "invalid-url" });
    expect(lookups).toEqual([]);
  });

  it("connects to the address it checked, asking the resolver once", async () => {
    // Allowed on purpose, so the public name may lead to this machine.
    vi.stubEnv("OUTSIDE_FETCH_ALLOW", `db.internal, hooks.example:${port}`);
    names.set("hooks.example", ["127.0.0.1"]);
    const { response } = await call(`http://hooks.example:${port}/in?a=1`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "elsewhere.example" },
      body: '{"a":1}',
    });
    expect(response!.status).toBe(200);
    expect(response!.text()).toBe("hello");
    expect(lookups).toEqual(["hooks.example"]);
    expect(seen).toMatchObject([
      {
        method: "POST",
        url: "/in?a=1",
        headers: { host: `hooks.example:${port}`, "content-type": "application/json" },
        body: '{"a":1}',
      },
    ]);
  });

  it("an allowed host is allowed by its whole name, and by its port when one is given", async () => {
    vi.stubEnv("OUTSIDE_FETCH_ALLOW", "hooks.example:1,other.example");
    for (const host of ["hooks.example", "sub.other.example", "other.example.evil.example"]) {
      names.set(host, ["127.0.0.1"]);
      expect(await call(`http://${host}:${port}/`), host).toEqual({ refused: "internal-address" });
    }
    names.set("other.example", ["127.0.0.1"]);
    expect((await call(`http://OTHER.example:${port}/`)).response?.status).toBe(200);
  });

  describe("a redirect", () => {
    beforeEach(() => {
      vi.stubEnv("OUTSIDE_FETCH_ALLOW", "a.example,b.example");
      names.set("a.example", ["127.0.0.1"]);
      names.set("b.example", ["127.0.0.1"]);
      names.set("inside.example", ["10.0.0.5"]);
    });
    const redirect = (status: number, to: () => string) => {
      answer = (req, res) =>
        req.url === "/start"
          ? res.writeHead(status, { location: to() }).end()
          : res.end(`at ${req.url}`);
    };

    it("is the answer itself unless the caller asks for more", async () => {
      redirect(302, () => "/next");
      const { response } = await call(`http://a.example:${port}/start`);
      expect([response!.status, response!.headers.get("location")]).toEqual([302, "/next"]);
      expect(seen).toHaveLength(1);
    });

    it("is checked like the first address", async () => {
      for (const [to, refused] of [
        [`http://127.0.0.1:${port}/`, "internal-address"],
        ["http://inside.example/", "internal-address"],
        ["http://169.254.169.254/", "internal-address"],
        ["file:///etc/passwd", "invalid-url"],
      ] as const) {
        redirect(302, () => to);
        expect(await call(`http://a.example:${port}/start`, { redirects: 3 }), to).toEqual({
          refused,
        });
      }
    });

    it("takes the caller's credentials to no other origin", async () => {
      const init = {
        method: "POST",
        headers: { authorization: "Bearer t", "x-api-key": "k", accept: "text/plain" },
        body: "x",
        redirects: 1,
      };
      redirect(307, () => `http://b.example:${port}/next`);
      const { response } = await call(`http://a.example:${port}/start`, init);
      expect(response!.text()).toBe("at /next");
      expect(seen[1]).toMatchObject({
        method: "POST",
        body: "x",
        headers: { accept: "text/plain" },
      });
      expect(seen[1]!.headers).not.toHaveProperty("authorization");
      expect(seen[1]!.headers).not.toHaveProperty("x-api-key");

      redirect(303, () => "/next");
      await call(`http://a.example:${port}/start`, init);
      expect(seen[3]).toMatchObject({ method: "GET", body: "", headers: { "x-api-key": "k" } });
    });

    it("is followed as often as asked", async () => {
      answer = (_req, res) => res.writeHead(302, { location: "/again" }).end();
      expect(await call(`http://a.example:${port}/`, { redirects: 2 })).toEqual({
        refused: "too-many-redirects",
      });
      expect(seen).toHaveLength(3);
    });
  });

  it("reads no more than the longest body it was given", async () => {
    vi.stubEnv("OUTSIDE_FETCH_ALLOW", "a.example");
    names.set("a.example", ["127.0.0.1"]);
    answer = (_req, res) => res.end("x".repeat(100));
    const url = `http://a.example:${port}/`;
    expect((await call(url, { maxBytes: 100 })).response?.status).toBe(200);
    expect(await call(url, { maxBytes: 99 })).toEqual({ refused: "too-large" });
  });

  it("throws when the time is up, the server cannot be reached or the name is unknown", async () => {
    vi.stubEnv("OUTSIDE_FETCH_ALLOW", "a.example");
    names.set("a.example", ["127.0.0.1"]);
    answer = (_req, res) => void res.write("slow"); // the head comes, the body never ends
    await expect(call(`http://a.example:${port}/`, { timeoutMs: 100 })).rejects.toThrow(/timeout/);
    await expect(call("http://a.example:1/")).rejects.toThrow(/ECONNREFUSED|bad port/);
    await expect(call("http://nowhere.example/")).rejects.toThrow(/ENOTFOUND/);
  });
});
