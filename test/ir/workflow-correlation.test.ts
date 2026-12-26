// Workflow `on(e: Event) by <expr>` correlation typing (workflow-and-applier.md
// A2-S3).  Covers lowering the `by` routing expression, the type-mismatch rule,
// and name-match inference when `by` is omitted.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/index.js";

function src(reactors: string): string {
  return `
    system S { subdomain M { context C {
      aggregate Order { total: int }
      aggregate Payment { amount: int }
      event PaymentReceived { order: Order id, amount: int, payment: Payment id }
      event OrderConfirmed { orderId: Order id }
      workflow Fulfillment {
        orderId: Order id
        ${reactors}
      }
    }}}`;
}

async function lowerFirstWorkflow(reactors: string) {
  const { model } = await parseString(src(reactors), { validate: false });
  return allContexts(lowerModel(model))[0].workflows[0];
}

/** Correlation diagnostics (by code) from the IR validator. */
async function diagsFor(reactors: string): Promise<string[]> {
  const { model } = await parseString(src(reactors), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)))
    .filter(
      (d) =>
        (d.code ?? "").startsWith("loom.correlation") ||
        (d.code ?? "").startsWith("loom.workflow-correlation"),
    )
    .map((d) => d.code ?? "");
}

describe("workflow by-correlation — lowering", () => {
  it("lowers `by paid.order` into the reactor's correlation expr", async () => {
    const wf = await lowerFirstWorkflow(
      `on(paid: PaymentReceived) by paid.order { let x = paid.amount }`,
    );
    const corr = wf.subscriptions?.[0].correlation;
    expect(corr?.kind).toBe("member");
    if (corr?.kind === "member") {
      expect(corr.member).toBe("order");
      expect(corr.receiverType).toEqual({
        kind: "entity",
        name: "PaymentReceived",
        declKind: "event",
      });
      expect(corr.memberType).toEqual({ kind: "id", targetName: "Order" });
    }
  });

  it("leaves correlation undefined when `by` is omitted", async () => {
    const wf = await lowerFirstWorkflow(`on(c: OrderConfirmed) { let x = c.orderId }`);
    expect(wf.subscriptions?.[0].correlation).toBeUndefined();
  });
});

describe("workflow by-correlation — validation", () => {
  it("accepts a `by` expr whose id type matches the correlation field", async () => {
    const diags = await diagsFor(`on(paid: PaymentReceived) by paid.order { let x = paid.amount }`);
    expect(diags).toEqual([]);
  });

  it("rejects a `by` expr of a different id type (rule 12)", async () => {
    const diags = await diagsFor(
      `on(paid: PaymentReceived) by paid.payment { let x = paid.amount }`,
    );
    expect(diags).toContain("loom.correlation-type-mismatch");
  });

  it("rejects a `by` expr that is not an id value", async () => {
    const diags = await diagsFor(
      `on(paid: PaymentReceived) by paid.amount { let x = paid.amount }`,
    );
    expect(diags).toContain("loom.correlation-type-mismatch");
  });

  it("rejects an omitted `by` even when the event has a name-matching field", async () => {
    // OrderConfirmed has `orderId`, matching the correlation field name.
    const diags = await diagsFor(`on(c: OrderConfirmed) { let x = c.orderId }`);
    expect(diags).toContain("loom.correlation-uninferrable");
  });

  it("rejects an omitted `by` when no event field name-matches the correlation field", async () => {
    // PaymentReceived has `order`, not `orderId` — routing can't be inferred.
    const diags = await diagsFor(`on(paid: PaymentReceived) { let x = paid.amount }`);
    expect(diags).toContain("loom.correlation-uninferrable");
  });
});

/** Every diagnostic code from the IR validator for a workflow built around the
 *  injected members. */
async function codesFor(members: string): Promise<string[]> {
  const { model } = await parseString(src(members), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
}

describe("event-triggered create — correlation + overlap", () => {
  it("validates an event-create `by` against the correlation field, same as a reactor", async () => {
    const ok = await diagsFor(
      `create(paid: PaymentReceived) by paid.order { let x = paid.amount }`,
    );
    expect(ok).toEqual([]);
  });

  it("rejects an event-create `by` of a different id type (rule 24 via the uniform check)", async () => {
    const diags = await diagsFor(
      `create(paid: PaymentReceived) by paid.payment { let x = paid.amount }`,
    );
    expect(diags).toContain("loom.correlation-type-mismatch");
  });

  it("flags two event-triggered creates on the same event (rule 23)", async () => {
    const codes = await codesFor(
      `create a(paid: PaymentReceived) by paid.order { let x = paid.amount }
       create b(p2: PaymentReceived) by p2.order { let x = p2.amount }`,
    );
    expect(codes).toContain("loom.event-create-overlap-workflow");
  });

  it("requires a correlation field when a workflow has only an event-create (rule 10)", async () => {
    const noIdField = `
      system S { subdomain M { context C {
        aggregate Order is optimisticallyConcurrent { total: int }
        event PaymentReceived { order: Order id, amount: int }
        workflow W {
          count: int
          create(paid: PaymentReceived) by paid.order { let x = paid.amount }
        }
      }}}`;
    const { model } = await parseString(noIdField, { validate: false });
    const codes = validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
    expect(codes).toContain("loom.workflow-correlation-required");
  });
});

// RETIRED (**D-PROJECTION-IMPLICIT-SUB**).  Four cases lived here asserting that
// `loom.reactor-event-uncarried` / `loom.projection-event-uncarried` fire for a
// consumer whose event no `channel` carries, and are silent when one does.  Both
// codes are gone: `on(e: E)` IS the subscription, and `deriveEventSubscriptions`
// now yields an implicit in-process subscription for every consumer, so the
// warnings had become false statements about the emitted code.  What replaced
// them is a POSITIVE gate — `test/generator/projection-implicit-sub.test.ts`
// asserts, over the shared corpus fixture, that all five backends emit the fold
// and the reactor for events nothing carries, which is the fact the two
// warnings used to deny.  The channel-AMBIGUITY rule below is unaffected.

describe("ambiguous channel routing (channel-routed dispatch)", () => {
  // Two channels carrying the same consumed event: the enrich records the first
  // by declaration order, so the binding is ambiguous (no `via` to disambiguate).
  const twoChannels = (reactor: string, first = "work") => `
    system S { subdomain M { context C {
      aggregate Order { total: int }
      event PaymentReceived { order: Order id, amount: int }
      channel Pay   { carries: PaymentReceived  delivery: queue  retention: ${first} }
      channel Audit { carries: PaymentReceived  delivery: broadcast  retention: log }
      workflow W {
        orderId: Order id
        ${reactor}
      }
    }}}`;

  async function codes(srcText: string): Promise<string[]> {
    const { model } = await parseString(srcText, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
  }

  it("warns when a reactor's event is carried by more than one channel", async () => {
    const got = await codes(
      twoChannels(`on(paid: PaymentReceived) by paid.order { let x = paid.amount }`),
    );
    expect(got).toContain("loom.reactor-channel-ambiguous");
  });

  it("warns for an event-triggered create carried by more than one channel", async () => {
    const got = await codes(
      twoChannels(`create(paid: PaymentReceived) by paid.order { let x = paid.amount }`),
    );
    expect(got).toContain("loom.reactor-channel-ambiguous");
  });

  it("is silent for one durable channel beside an ephemeral one", async () => {
    const got = await codes(
      twoChannels(`on(paid: PaymentReceived) by paid.order { let x = paid.amount }`, "ephemeral"),
    );
    expect(got).not.toContain("loom.reactor-channel-ambiguous");
    expect(got).not.toContain("loom.listener-at-most-once");
  });

  it("is silent when exactly one channel carries the subscribed event", async () => {
    const oneChannel = `
      system S { subdomain M { context C {
        aggregate Order is optimisticallyConcurrent { total: int }
        event PaymentReceived { order: Order id, amount: int }
        channel Pay { carries: PaymentReceived  delivery: broadcast  retention: ephemeral }
        workflow W {
          orderId: Order id
          on(paid: PaymentReceived) by paid.order { let x = paid.amount }
        }
      }}}`;
    expect(await codes(oneChannel)).not.toContain("loom.reactor-channel-ambiguous");
  });
});

describe("at-most-once listeners", () => {
  const model = (channel: string, members: string) => `
    system S { subdomain M { context C {
      aggregate Order { total: int }
      event Paid { order: Order id, amount: int }
      ${channel}
      ${members}
    }}}`;
  const reactor = `workflow W {
    orderId: Order id
    on(paid: Paid) by paid.order { let x = paid.amount }
  }`;
  const fold = `projection Totals keyed by order {
    order: Order id
    amount: int
    on(e: Paid) { amount := e.amount }
  }`;
  const lossy = "channel Live { carries: Paid  retention: ephemeral }";

  async function warnings(srcText: string) {
    const { model: ast } = await parseString(srcText, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(ast))).filter(
      (d) => d.code === "loom.listener-at-most-once",
    );
  }

  it.each([
    ["a workflow reactor", reactor],
    ["a projection fold", fold],
  ])("warns for %s of an event only ephemeral channels carry", async (_name, members) => {
    const got = await warnings(model(lossy, members));
    expect(got.map((d) => d.severity)).toEqual(["warning"]);
  });

  it("is silent for a durable channel, no channel, and an event nothing listens to", async () => {
    const durable = "channel Work { carries: Paid  delivery: queue  retention: work }";
    expect(await warnings(model(durable, reactor))).toEqual([]);
    expect(await warnings(model("", reactor))).toEqual([]);
    expect(await warnings(model(lossy, ""))).toEqual([]);
  });
});
