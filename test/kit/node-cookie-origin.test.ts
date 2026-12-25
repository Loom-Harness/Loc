// The node kit's cookie origin check (`kit/node/platform/auth/cookie-origin`),
// run as the real source the generated project ships.  The browser proof is the
// auth UI leg (`test/behavioral/run-ui-auth.mjs`).
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { cookieOriginGuard } from "~/platform/auth/cookie-origin";
import { requestIdMiddleware } from "~/platform/obs/request-id";

const ENV = {
  CORS_ORIGIN: "https://app.example.com, https://admin.example.com",
  OIDC_REDIRECT_URI: "https://api.example.com/api/auth/callback",
};
const COOKIE = "session=token";

function send(
  headers: Record<string, string>,
  {
    method = "POST",
    url = "http://10.0.0.7:3000/api/items/1/confirm",
    env = ENV as Record<string, string>,
  } = {},
): Promise<number> {
  const app = new Hono();
  app.use("*", requestIdMiddleware);
  app.use("*", cookieOriginGuard(env));
  app.all("*", (c) => c.body(null, 204));
  return Promise.resolve(app.request(url, { method, headers })).then((r) => r.status);
}

describe("node kit: a cookie request must come from the app's own page", () => {
  it("refuses another origin, whatever the content type", async () => {
    for (const origin of [
      "https://blog.example.com",
      "https://app.example.com.evil.test",
      "https://app.example.com:8443",
      "http://app.example.com",
      "null",
      "not a url",
    ]) {
      expect(await send({ cookie: COOKIE, origin }), origin).toBe(403);
      expect(await send({ cookie: COOKIE, origin, "sec-fetch-site": "same-site" }), origin).toBe(
        403,
      );
    }
    expect(
      await send({
        cookie: COOKIE,
        origin: "https://blog.example.com",
        "content-type": "text/plain",
      }),
    ).toBe(403);
  });

  it("covers every method that can change something, and the refresh cookie", async () => {
    const origin = "https://blog.example.com";
    for (const method of ["POST", "PUT", "PATCH", "DELETE"])
      expect(await send({ cookie: COOKIE, origin }, { method }), method).toBe(403);
    for (const method of ["GET", "HEAD", "OPTIONS"])
      expect(await send({ cookie: COOKIE, origin }, { method }), method).toBe(204);
    expect(await send({ cookie: "refresh=token", origin })).toBe(403);
  });

  it("admits the frontends, the declared public address and the address the request was sent to", async () => {
    for (const origin of [
      "https://app.example.com",
      "https://admin.example.com",
      "https://api.example.com",
    ])
      expect(await send({ cookie: COOKIE, origin, "sec-fetch-site": "same-site" }), origin).toBe(
        204,
      );
    const url = "http://shop.example.com/api/items/1/confirm"; // TLS ends at the proxy
    expect(await send({ cookie: COOKIE, origin: "https://shop.example.com" }, { url })).toBe(204);
  });

  it("a page behind a proxy that rewrites Host is known by Sec-Fetch-Site", async () => {
    const origin = "http://localhost:5173"; // the vite dev server
    expect(await send({ cookie: COOKIE, origin, "sec-fetch-site": "same-origin" })).toBe(204);
  });

  it("over plain http, the request's own address counts only without TLS or on this machine", async () => {
    const url = "http://shop.example.com/api/items/1/confirm";
    const h = { cookie: COOKIE, origin: "http://shop.example.com" };
    expect(await send(h, { url })).toBe(403);
    expect(await send(h, { url, env: { SECURE_TRANSPORT: "false" } })).toBe(204);
    expect(
      await send(
        { cookie: COOKIE, origin: "http://localhost:3000" },
        { url: "http://localhost:3000/api/x" },
      ),
    ).toBe(204);
  });

  it("without Origin, only a browser's cross-origin request is refused", async () => {
    expect(await send({ cookie: COOKIE })).toBe(204);
    expect(await send({ cookie: COOKIE, "sec-fetch-site": "none" })).toBe(204);
    expect(await send({ cookie: COOKIE, "sec-fetch-site": "same-site" })).toBe(403);
    expect(await send({ cookie: COOKIE, "sec-fetch-site": "cross-site" })).toBe(403);
  });

  it("does not check a request that no cookie signs in", async () => {
    const origin = "https://blog.example.com";
    expect(await send({ origin })).toBe(204);
    expect(await send({ origin, cookie: "theme=dark" })).toBe(204);
    expect(await send({ origin, cookie: COOKIE, authorization: "Bearer abc" })).toBe(204);
    expect(await send({ origin, cookie: COOKIE, authorization: "Basic abc" })).toBe(403);
    expect(await send({ origin, cookie: COOKIE, authorization: "Bearer " })).toBe(403);
  });

  it("answers the api's problem envelope", async () => {
    const app = new Hono();
    app.use("*", requestIdMiddleware);
    app.use("*", cookieOriginGuard(ENV));
    const res = await app.request("/api/items", {
      method: "POST",
      headers: { cookie: COOKIE, origin: "https://blog.example.com" },
    });
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(await res.json()).toMatchObject({ status: 403, code: "problem.forbidden" });
  });
});
