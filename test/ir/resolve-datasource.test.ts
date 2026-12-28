// Unit tests for the per-aggregate resource resolver.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import {
  dataSourceKindForAggregate,
  isDocumentShaped,
  resolveDataSourceConfig,
  resolveDataSourceForAggregate,
  resolveWorkflowIsolation,
} from "../../src/ir/util/resolve-datasource.js";
import { parseValid } from "../_helpers/parse.js";

const SRC = `
system Sys {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent {
        name: string
      }
      aggregate Invoice persistedAs: eventLog {
        amount: int
      }
    }
    context Billing has handlers {
      aggregate Receipt is optimisticallyConcurrent {
        amount: int
      }
    }
  }
  storage primary { type: postgres }
  storage events { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary, schema: "orders" }
  resource ordersEventLog { for: Orders, kind: eventLog, use: events }
  resource receiptsState { for: Billing, kind: state, use: primary }
  deployable api {
    platform: dotnet
    contexts: [Orders, Billing]
    dataSources: [ordersState, ordersEventLog, receiptsState]
    port: 5000
    serves: none
}
}
`;

describe("dataSourceKindForAggregate", () => {
  it("maps stateBased + (default) to `state`", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
    const order = ctx.aggregates.find((a) => a.name === "Order")!;
    expect(dataSourceKindForAggregate(order)).toBe("state");
  });

  it("maps eventSourced to `eventLog`", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const ctx = loom.systems[0]!.subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
    const invoice = ctx.aggregates.find((a) => a.name === "Invoice")!;
    expect(dataSourceKindForAggregate(invoice)).toBe("eventLog");
  });
});

describe("resolveDataSourceForAggregate", () => {
  it("resolves a stateBased aggregate to its kind:state dataSource", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
    const order = ctx.aggregates.find((a) => a.name === "Order")!;
    const ds = resolveDataSourceForAggregate(order, ctx, sys);
    expect(ds?.name).toBe("ordersState");
    expect(ds?.schema).toBe("orders");
  });

  it("resolves an eventSourced aggregate to its kind:eventLog dataSource", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
    const invoice = ctx.aggregates.find((a) => a.name === "Invoice")!;
    const ds = resolveDataSourceForAggregate(invoice, ctx, sys);
    expect(ds?.name).toBe("ordersEventLog");
    // Its tables follow the context's state resource.
    expect(resolveDataSourceConfig(invoice, ctx, sys)?.schema).toBe("orders");
  });

  it("resolves a different context's aggregate to its own dataSource", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts.find((c) => c.name === "Billing")!;
    const receipt = ctx.aggregates.find((a) => a.name === "Receipt")!;
    const ds = resolveDataSourceForAggregate(receipt, ctx, sys);
    expect(ds?.name).toBe("receiptsState");
    // No schema declared on this binding → raw IR value is undefined.
    // (The defaulting to `snake(ctx.name)` lives in resolveDataSourceConfig,
    // not the raw resolver — see resolveDataSourceConfig tests below.)
    expect(ds?.schema).toBeUndefined();
  });

  it("returns undefined when the aggregate doesn't belong to the passed context", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const sys = loom.systems[0]!;
    const ordersCtx = sys.subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
    const billingCtx = sys.subdomains[0]!.contexts.find((c) => c.name === "Billing")!;
    const order = ordersCtx.aggregates.find((a) => a.name === "Order")!;
    // Order belongs to Orders, not Billing → no match.
    expect(resolveDataSourceForAggregate(order, billingCtx, sys)).toBeUndefined();
  });
});

describe("resolveDataSourceConfig (with implicit defaults)", () => {
  it("passes the DSL `schema:` through verbatim when set", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts.find((c) => c.name === "Orders")!;
    const order = ctx.aggregates.find((a) => a.name === "Order")!;
    const cfg = resolveDataSourceConfig(order, ctx, sys);
    expect(cfg?.schema).toBe("orders");
    expect(cfg?.name).toBe("ordersState");
  });

  it("defaults schema to snake(context.name) when DSL omits `schema:`", async () => {
    const loom = enrichLoomModel(lowerModel(await parseValid(SRC)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts.find((c) => c.name === "Billing")!;
    const receipt = ctx.aggregates.find((a) => a.name === "Receipt")!;
    const cfg = resolveDataSourceConfig(receipt, ctx, sys);
    // Billing context, no DSL schema → defaulted to "billing".
    expect(cfg?.schema).toBe("billing");
  });

  it("returns undefined when no resource matches (no implicit default)", async () => {
    // Construct a system whose deployable has no resource for the
    // hosted (context, kind) pair.  Resolver returns undefined; emitter
    // falls back to its pre-resource default shape.
    const noDsSrc = `
system Sys {
  subdomain Sales { context Orders has handlers { aggregate Order is optimisticallyConcurrent { name: string } } }
  storage primary { type: postgres }
  deployable api { platform: dotnet, contexts: [Orders], port: 5000, serves: none
}
}`;
    const loom = enrichLoomModel(lowerModel(await parseValid(noDsSrc)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts[0]!;
    const order = ctx.aggregates[0]!;
    expect(resolveDataSourceConfig(order, ctx, sys)).toBeUndefined();
  });

  it("snake-cases a multi-word context name for the default", async () => {
    const camelSrc = `
system Sys {
  subdomain S { context OrderHistory has handlers { aggregate Snapshot is optimisticallyConcurrent { tag: string } } }
  storage primary { type: postgres }
  resource oh { for: OrderHistory, kind: state, use: primary }
  deployable api {
    platform: dotnet, contexts: [OrderHistory], dataSources: [oh], port: 5000, serves: none
}
}`;
    const loom = enrichLoomModel(lowerModel(await parseValid(camelSrc)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts[0]!;
    const agg = ctx.aggregates[0]!;
    const cfg = resolveDataSourceConfig(agg, ctx, sys);
    // OrderHistory → order_history.
    expect(cfg?.schema).toBe("order_history");
  });
});

// ---------------------------------------------------------------------------
// resolveWorkflowIsolation — workflow.transactional: <level> overrides the
// state-kind dataSource's `isolationLevel:` default; otherwise the dataSource
// value flows through; otherwise undefined.
// ---------------------------------------------------------------------------

describe("resolveWorkflowIsolation", () => {
  async function build(src: string) {
    const loom = enrichLoomModel(lowerModel(await parseValid(src)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts[0]!;
    return { sys, ctx };
  }

  it("returns the workflow's explicit level when set", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers {
    aggregate A is optimisticallyConcurrent { x: int }
    workflow doIt transactional: serializable {
      create() { }
    }
  } }
  storage pg { type: postgres }
  resource cState {
    for: C, kind: state, use: pg, isolationLevel: readCommitted
  }
  deployable api {
    platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const wf = ctx.workflows[0]!;
    expect(resolveWorkflowIsolation(wf, ctx, sys)).toBe("serializable");
  });

  it("falls back to the resource isolationLevel when workflow has none", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers {
    aggregate A is optimisticallyConcurrent { x: int }
    workflow doIt transactional: default {
      create() { }
    }
  } }
  storage pg { type: postgres }
  resource cState {
    for: C, kind: state, use: pg, isolationLevel: repeatableRead
  }
  deployable api {
    platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const wf = ctx.workflows[0]!;
    expect(resolveWorkflowIsolation(wf, ctx, sys)).toBe("repeatableRead");
  });

  it("returns undefined when neither workflow nor resource sets a level", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers {
    aggregate A is optimisticallyConcurrent { x: int }
    workflow doIt transactional: default {
      create() { }
    }
  } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable api {
    platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const wf = ctx.workflows[0]!;
    expect(resolveWorkflowIsolation(wf, ctx, sys)).toBeUndefined();
  });

  it("only consults the state-kind dataSource, not eventLog/cache/etc.", async () => {
    // A source cannot say this: `isolationLevel:` on an event log is refused.
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers {
    aggregate A is optimisticallyConcurrent { x: int }
    aggregate B persistedAs: eventLog { y: int }
    workflow doIt transactional: default {
      create() { }
    }
  } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  resource cLog {
    for: C, kind: eventLog, use: pg
  }
  deployable api {
    platform: dotnet, contexts: [C], dataSources: [cState, cLog], port: 5000, serves: none
}
}`);
    const wf = ctx.workflows[0]!;
    const dataSources = sys.dataSources.map((d) =>
      d.kind === "eventLog" ? { ...d, isolationLevel: "serializable" as const } : d,
    );
    expect(dataSources.some((d) => d.isolationLevel)).toBe(true);
    expect(resolveWorkflowIsolation(wf, ctx, { dataSources })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// isDocumentShaped — per-aggregate saving-shape resolution
// (D-DOCUMENT-AXIS, D-BINDING-LAYOUT).  The state binding's `shape: { Agg: … }`
// entry decides; an aggregate it does not name is relational (false).
// ---------------------------------------------------------------------------

describe("isDocumentShaped", () => {
  async function build(src: string) {
    const loom = enrichLoomModel(lowerModel(await parseValid(src)));
    const sys = loom.systems[0]!;
    const ctx = sys.subdomains[0]!.contexts[0]!;
    return { sys, ctx };
  }
  const agg = (ctx: { aggregates: { name: string }[] }, name: string) =>
    ctx.aggregates.find((a) => a.name === name)! as never;

  it("defaults to relational when nothing declares a shape", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable api { platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const a = agg(ctx, "A");
    expect(isDocumentShaped(a, resolveDataSourceConfig(a, ctx, sys))).toBe(false);
  });

  it("is a document when the state binding names the aggregate `document`", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg, shape: { A: document } }
  deployable api { platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const a = agg(ctx, "A");
    expect(isDocumentShaped(a, resolveDataSourceConfig(a, ctx, sys))).toBe(true);
  });

  it("is a document through a binding no deployable lists", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
  storage pg { type: postgres }
  deployable api { platform: dotnet, contexts: [C], port: 5000, serves: none
}
  resource cState { for: C, kind: state, use: pg, shape: { A: document } }
}`);
    const a = agg(ctx, "A");
    expect(isDocumentShaped(a, resolveDataSourceConfig(a, ctx, sys))).toBe(true);
  });

  it("is relational when the binding's entry says `relational`", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int } } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg, shape: { A: relational } }
  deployable api { platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const a = agg(ctx, "A");
    expect(isDocumentShaped(a, resolveDataSourceConfig(a, ctx, sys))).toBe(false);
  });

  it("leaves an aggregate the map does not name relational", async () => {
    const { sys, ctx } = await build(`
system Sys {
  subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { x: int }  aggregate B is optimisticallyConcurrent { y: int } } }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg, shape: { A: document } }
  deployable api { platform: dotnet, contexts: [C], dataSources: [cState], port: 5000, serves: none
}
}`);
    const b = agg(ctx, "B");
    expect(isDocumentShaped(b, resolveDataSourceConfig(b, ctx, sys))).toBe(false);
  });
});
