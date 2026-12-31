// The node runtime kit's request context (`kit/node/platform/obs`), run as the
// real source the generated project ships.
import { describe, expect, it } from "vitest";
import {
  type RequestContext,
  requestContext,
  requestContextStore,
  requestLog,
  runInChildContext,
  runInOwnContext,
  traceIds,
} from "~/platform/obs/als";
import { baseLogger } from "~/platform/obs/log";

const frame = (over: Partial<RequestContext> = {}): RequestContext => ({
  correlationId: "c1",
  actorId: null,
  locale: "en",
  startedAt: 0,
  scopeId: "root",
  parentId: null,
  traceId: "t",
  spanId: "s",
  log: baseLogger.child({ request_id: "c1" }),
  ...over,
});

describe("node kit: request context", () => {
  it("names the ids of the running frame, and no caller", () => {
    const ids = requestContextStore.run(frame({ actorId: "ann" }), traceIds);
    expect(ids).toEqual({ correlationId: "c1", scopeId: "root", parentId: null });
    expect(traceIds()).toEqual({ correlationId: null, scopeId: null, parentId: null });
  });

  it("is absent outside a request and the logger falls back to the base logger", () => {
    expect(requestContext()).toBeUndefined();
    expect(requestLog()).toBe(baseLogger);
  });

  it("a child frame chains parentId to the caller's scope and inherits the rest", async () => {
    const root = frame();
    const seen = await requestContextStore.run(root, () =>
      runInChildContext(async () => requestContext()),
    );
    expect(seen?.parentId).toBe("root");
    expect(seen?.scopeId).not.toBe("root");
    expect(seen?.correlationId).toBe("c1");
    expect(seen?.log).toBe(root.log);
  });

  it("runInChildContext outside a request just runs the function", async () => {
    expect(await runInChildContext(async () => requestContext())).toBeUndefined();
  });

  it("has no place for a caller", () => {
    // @ts-expect-error: who the work runs for stands on the `work`.
    expect(frame().currentUser).toBeUndefined();
  });

  it("a frame of its own takes nothing from the one it was opened in", async () => {
    const asked = frame({ actorId: "ann", locale: "de" });
    const seen = await requestContextStore.run(asked, () =>
      runInOwnContext("sam", async () => requestContext()!),
    );
    expect(seen).toMatchObject({ actorId: "sam", locale: "en", parentId: null });
    expect([seen.correlationId, seen.scopeId]).not.toContain("c1");
    expect(seen.traceId).toBe("");
  });
});
