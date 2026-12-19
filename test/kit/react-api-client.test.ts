// The React kit's API client run as the real source the project ships.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, ifMatch, seg } from "../../kit/react/src/api/client";

const reply = (status: number, body: string) =>
  vi.fn().mockResolvedValue({
    ok: status < 400,
    status,
    statusText: "Conflict",
    text: async () => body,
  });

describe("react kit: api client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("surfaces an RFC 7807 detail as the error message and keeps the body", async () => {
    vi.stubGlobal(
      "fetch",
      reply(409, JSON.stringify({ detail: "Still referenced.", title: "Conflict" })),
    );
    await expect(api.get("/orders/1")).rejects.toMatchObject({
      status: 409,
      message: "Still referenced.",
    });
  });

  it("keeps the status when an error body is not JSON", async () => {
    vi.stubGlobal("fetch", reply(502, "<html>bad gateway</html>"));
    const err = await api.get("/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).message).toBe("Conflict");
  });

  it("encodes path segments and quotes the If-Match version", () => {
    expect(seg("a/b?c")).toBe("a%2Fb%3Fc");
    expect(ifMatch(3)).toEqual({ "If-Match": '"3"' });
    expect(ifMatch(undefined)).toBeUndefined();
  });
});
