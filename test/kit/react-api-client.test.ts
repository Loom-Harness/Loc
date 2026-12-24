// The React kit's API client run as the real source the project ships.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  api,
  CORRELATION_ID,
  ifMatch,
  pathSegment,
} from "../../kit/react/src/api/client";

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

  it("reads a find's miss token as words", async () => {
    vi.stubGlobal("fetch", reply(404, JSON.stringify({ detail: "not_found" })));
    await expect(api.get("/orders/by_code")).rejects.toMatchObject({
      message: "No matching record was found.",
    });
  });

  it("refuses a file over the limit without sending it", async () => {
    // The kit's stand-in limit is 1 MB (`config.params.ts`).
    const fetch = reply(201, "{}");
    vi.stubGlobal("fetch", fetch);
    const file = (bytes: number) => new File([new Uint8Array(bytes)], "f.bin");
    await expect(api.uploadFile(file(1024 * 1024 + 1))).rejects.toMatchObject({
      status: 413,
      message: "This file is larger than 1 MB, the most you can upload.",
    });
    expect(fetch).not.toHaveBeenCalled();
    await api.uploadFile(file(1024 * 1024));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("says a file is too large when a proxy answers 413", async () => {
    vi.stubGlobal("fetch", reply(413, "<html>Request Entity Too Large</html>"));
    await expect(api.uploadFile(new File(["x"], "f.txt"))).rejects.toMatchObject({
      status: 413,
      message: "This file is too large to upload.",
    });
  });

  it("keeps the status when an error body is not JSON", async () => {
    vi.stubGlobal("fetch", reply(502, "<html>bad gateway</html>"));
    const err = await api.get("/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(502);
    expect((err as ApiError).message).toBe("Conflict");
  });

  it("sends this page load's correlation id on every request", async () => {
    const fetch = reply(200, "{}");
    vi.stubGlobal("fetch", fetch);
    await api.get("/orders/1");
    await api.post("/orders", { code: "a" });
    await api.upload("/files", new FormData());
    expect(CORRELATION_ID).toMatch(/^[0-9a-z-]{8,}$/);
    for (const [, init] of fetch.mock.calls) {
      expect((init as RequestInit).headers).toMatchObject({ "x-correlation-id": CORRELATION_ID });
    }
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("encodes path segments and quotes the If-Match version", () => {
    expect(pathSegment("a/b?c")).toBe("a%2Fb%3Fc");
    expect(ifMatch(3)).toEqual({ "If-Match": '"3"' });
    expect(ifMatch(undefined)).toBeUndefined();
  });
});
