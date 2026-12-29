// The node kit's answer to a transaction the database refused
// (`kit/node/platform/refused-commit`), held to the plan's words.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { LostRow } from "~/platform/gate";
import { requestIdMiddleware } from "~/platform/obs/request-id";
import { mayHaveEffects, refusedCommit } from "~/platform/refused-commit";
import { CONCURRENT_WRITE, REFUSED_COMMIT_SQLSTATES } from "../../src/ir/plan/refused-commit.js";

const failing = (err: Error) => {
  const app = new Hono();
  app.use("*", requestIdMiddleware);
  app.post("/plain", () => {
    throw err;
  });
  app.post("/mails", mayHaveEffects("a mail was sent", "a job was queued"), () => {
    throw err;
  });
  app.onError((e, c) => refusedCommit(e, c) ?? c.text(e.message, 500));
  return (path: string) => app.request(path, { method: "POST" });
};
const pgError = (code: string) => Object.assign(new Error("refused"), { code });

describe("node kit: a transaction the database refused", () => {
  it.each(REFUSED_COMMIT_SQLSTATES)("%s answers 409 in the plan's words", async (code) => {
    // As drizzle does, the caller wraps the driver's error.
    const send = failing(new Error("Failed query", { cause: pgError(code) }));
    const { status, title, detail, detailAfter } = CONCURRENT_WRITE;
    const res = await send("/plain");
    expect(res.status).toBe(status);
    expect(res.headers.get("retry-after"), "nothing repeats it by itself").toBeNull();
    expect(await res.json()).toEqual({
      type: "about:blank",
      title,
      status,
      detail,
      instance: "/plain",
      code: CONCURRENT_WRITE.code,
    });
    expect(await (await send("/mails")).json()).toMatchObject({
      detail: detailAfter(["a mail was sent", "a job was queued"]),
      code: CONCURRENT_WRITE.code,
    });
  });

  it("a write that matched no row answers the same", async () => {
    const res = await failing(new LostRow("Order", "1"))("/plain");
    expect(res.status).toBe(CONCURRENT_WRITE.status);
    expect(await res.json()).toMatchObject({ code: CONCURRENT_WRITE.code });
  });

  it("any other database error stays the caller's", async () => {
    expect((await failing(pgError("23505"))("/plain")).status).toBe(500);
  });
});
