// Ruling 783 — the api-call-step plan facts: which calls in a workflow body
// are durable steps and how their effect key is spelled, and which deployable
// keeps the callee's key store.  Pinned on the two-deployable `api-call`
// corpus fixture.  The runtime half (replay, 422, a crash between the call and
// the commit) is test/behavioral/api-call-steps.mjs.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  apiCallSteps,
  EFFECT_KEY_BASES,
  effectKeyBase,
  effectKeyOf,
  idempotentMethod,
  keepsIdempotencyStore,
  remoteCallRetry,
} from "../../../src/ir/plan/effect-key.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const SOURCE = readFileSync("test/fixtures/corpus/api-call.ddd", "utf8").replaceAll(
  "__PLATFORM__",
  "node",
);

describe("effect-key plan", () => {
  it("names every typed call in a workflow body as an api-call step, in source order", async () => {
    const model = await buildLoomModel(SOURCE);
    const sys = model.systems[0]!;
    const shipping = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === "Shipping")!;
    const steps = Object.fromEntries(
      shipping.workflows.map((wf) => [
        wf.name,
        apiCallSteps(wf.statements).map((s) => `${s.method} ${s.name}`),
      ]),
    );
    expect(steps).toEqual({
      fulfil: ["GET orders.getOrderById"],
      census: ["GET orders.allOrder"],
      placeOrder: ["POST orders.createOrder"],
    });
  });

  it("spells the key <base>:<step>:<position> and takes the message id first", () => {
    expect(effectKeyOf("run-1", "orders.createOrder", 0)).toBe("run-1:orders.createOrder:0");
    expect(EFFECT_KEY_BASES).toEqual(["message", "request-key", "execution"]);
  });

  it("tells a base apart by handler, and a request's by caller too", () => {
    const parts = { handler: "Shop/create/Pay", caller: "someone", id: "k1" };
    const spelled = (digested: readonly string[]) => digested.join("|");
    expect(effectKeyBase("message", parts, spelled)).toBe("message:Shop/create/Pay|k1");
    expect(effectKeyBase("request-key", parts, spelled)).toBe(
      "request-key:Shop/create/Pay|someone|k1",
    );
  });

  it("keeps the key store on every node deployable that serves; a frozen one only when called", async () => {
    const keeps = async (source: string) => {
      const sys = theSystem(await buildLoomModel(source));
      return Object.fromEntries(
        sys.deployables.map((d) => [d.name, keepsIdempotencyStore(d, sys)]),
      );
    };
    expect(await keeps(SOURCE)).toEqual({ ordersSvc: true, shippingSvc: true });
    expect(await keeps(SOURCE.replaceAll("platform: node", "platform: python"))).toEqual({
      ordersSvc: true,
      shippingSvc: false,
    });
  });

  it("guards the mutating methods only", () => {
    expect(["GET", "POST", "PUT", "PATCH", "DELETE"].filter(idempotentMethod)).toEqual([
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
    ]);
  });

  it("retries network errors, 5xx and 429 (row 787); a final 4xx is not retried", () => {
    expect(remoteCallRetry()).toEqual({ networkErrors: true, serverErrors: true, statuses: [429] });
  });
});
