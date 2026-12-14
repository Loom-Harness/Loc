// The node kit's request-id middleware (`kit/node/platform/obs/request-id`),
// run as the real source the generated project ships.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { requestContext } from "~/platform/obs/als";
import { CORRELATION_ID_HEADER, requestIdMiddleware } from "~/platform/obs/request-id";

const app = new Hono();
app.use("*", requestIdMiddleware);
app.get("/ping", (c) =>
  c.json({ id: requestContext()?.correlationId, ctxScope: requestContext()?.scopeId }),
);

describe("node kit: request-id middleware", () => {
  it("honours an inbound correlation id, echoes it and opens the ambient context", async () => {
    const res = await app.request("/ping", { headers: { [CORRELATION_ID_HEADER]: "abc-123" } });
    expect(res.headers.get("X-Correlation-Id")).toBe("abc-123");
    expect(res.headers.get("X-Request-Id")).toBe("abc-123");
    expect(await res.json()).toMatchObject({ id: "abc-123" });
  });

  it("mints a correlation id when none arrives", async () => {
    const res = await app.request("/ping");
    expect(res.headers.get("X-Correlation-Id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});
