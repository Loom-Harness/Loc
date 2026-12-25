// The node kit's calls to the identity provider (`kit/node/platform/auth/
// provider`), run as the real source the generated project ships.
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { askProvider, discover, ProviderUnavailable } from "~/platform/auth/provider";
import { requestContextStore } from "~/platform/obs/als";

const logged: unknown[] = [];
const log = { error: (e: unknown) => logged.push(e) };
const ISSUER = "https://id.example.test/realms/shop/";
const DISCOVERY = "https://id.example.test/realms/shop/.well-known/openid-configuration";

/** Runs `call` with a request's log bound, answering what it threw. */
async function failing(call: () => Promise<unknown>): Promise<unknown> {
  return requestContextStore.run({ log } as never, () =>
    call().then(
      () => expect.unreachable("it answered"),
      (e: unknown) => e,
    ),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  logged.length = 0;
});

describe("node kit: calls to the identity provider", () => {
  it("an unreachable provider is logged with its host and the innermost reason", async () => {
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND id.example.test"), {
      code: "ENOTFOUND",
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed", { cause })));
    expect(await failing(() => discover(ISSUER))).toBeInstanceOf(ProviderUnavailable);
    expect(logged).toEqual([
      {
        event: "identity_provider_unavailable",
        host: "id.example.test",
        path: "/realms/shop/.well-known/openid-configuration",
        reason: "getaddrinfo ENOTFOUND id.example.test",
      },
    ]);
  });

  it("names the error code a message leaves out", async () => {
    const cause = Object.assign(new Error("unable to verify the first certificate"), {
      code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed", { cause })));
    await failing(() => askProvider("https://id.example.test/token"));
    expect(logged).toEqual([
      expect.objectContaining({
        reason: "UNABLE_TO_VERIFY_LEAF_SIGNATURE: unable to verify the first certificate",
      }),
    ]);
  });

  it("a 5xx, an unknown realm and a page that is not the document are the same outage", async () => {
    for (const [answer, reason] of [
      [new Response("starting", { status: 503 }), "it answered 503"],
      [new Response("no realm", { status: 404 }), "it answered 404"],
      [new Response("<html>"), /JSON|token/],
    ] as const) {
      logged.length = 0;
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer));
      expect(await failing(() => discover(ISSUER))).toBeInstanceOf(ProviderUnavailable);
      expect(logged).toEqual([
        expect.objectContaining({
          reason: typeof reason === "string" ? reason : expect.stringMatching(reason),
        }),
      ]);
    }
  });

  it("a refusal is the caller's to read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 400 })));
    expect((await askProvider("https://id.example.test/token")).status).toBe(400);
    expect(logged).toEqual([]);
  });

  it("asks the issuer's discovery address and stops waiting", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ token_endpoint: "t" }));
    vi.stubGlobal("fetch", fetch);
    expect(await discover(ISSUER)).toEqual({ token_endpoint: "t" });
    expect(fetch).toHaveBeenCalledWith(DISCOVERY, { signal: expect.any(AbortSignal) });
  });

  it("answers 503 as a problem document that says when to retry", async () => {
    const app = new Hono();
    app.get("/api/items", (c) => new ProviderUnavailable().answer(c));
    const res = await app.request("/api/items");
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual({
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      detail: "The identity provider cannot be reached.",
      instance: "/api/items",
      code: "problem.unavailable",
    });
  });
});
