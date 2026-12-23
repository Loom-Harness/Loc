import { AstUtils } from "langium";
import { NodeFileSystem } from "langium/node";
import { parseHelper } from "langium/test";
import { describe, expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import {
  type Aggregate,
  isOperation,
  type Model,
  type Operation,
} from "../../src/language/generated/ast.js";
import { diagText } from "../_helpers/diagnostics.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { nodeFile } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// `audited` operation modifier — per-invocation audit records instrumented
// on the TypeScript/Hono backend.  Covers the grammar flag, IR lowering, the
// validator warning on private operations, code emission + emission toggle,
// and no-crash safety on the non-TS backends.
// ---------------------------------------------------------------------------

const services = createDddServices(NodeFileSystem);
const parse = parseHelper<Model>(services.Ddd);

async function parseModel(
  src: string,
): Promise<{ model: Model; errors: string[]; warnings: string[] }> {
  const doc = await parse(src, { validation: true });
  const diags = doc.diagnostics ?? [];
  return {
    model: doc.parseResult.value,
    errors: diags.filter((d) => d.severity === 1).map(diagText),
    warnings: diags.filter((d) => d.severity === 2).map(diagText),
  };
}

// A Cart with an audited `cancel` op + a plain `touch` op, on a hono
// deployable.  `extra` is appended into the aggregate body verbatim.
const SYSTEM = (extra = "", platform = "node", targets = "") => `
system S {
  subdomain M {
    context C has handlers {
      aggregate Cart {
        label: string
        derived display: string = label
        status: int
        operation cancel(reason: int) audited {
          status := reason
        }
        operation touch(n: int) {
          status := n
        }
${extra}
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: ${platformSource(platform)}, ${targets || "contexts: [C], dataSources: [cState],"} port: 3000, serves: MApi }
}

language Domain { term Cart { plural: Carts } }
`;

describe("audited — grammar", () => {
  it("sets Operation.audited on an audited operation", async () => {
    const { model, errors } = await parseModel(SYSTEM());
    expect(errors).toEqual([]);
    expect(findOperation(model, "Cart", "cancel").audited).toBe(true);
    expect(findOperation(model, "Cart", "touch").audited).toBeFalsy();
  });

  it("coexists with `extern`", async () => {
    const src = SYSTEM().replace(
      "operation cancel(reason: int) audited {\n          status := reason\n        }",
      "operation cancel(reason: int) extern audited {\n          precondition reason > 0\n        }",
    );
    const { model, errors } = await parseModel(src);
    expect(errors).toEqual([]);
    const op = findOperation(model, "Cart", "cancel");
    expect(op.extern).toBe(true);
    expect(op.audited).toBe(true);
  });

  it("parses on a private operation", async () => {
    const src = SYSTEM("        private operation recalc() audited { status := 0 }\n");
    const { model, errors } = await parseModel(src);
    expect(errors).toEqual([]);
    const op = findOperation(model, "Cart", "recalc");
    expect(op.private).toBe(true);
    expect(op.audited).toBe(true);
  });
});

describe("audited — validation", () => {
  it("warns when `audited` is on a private operation", async () => {
    const src = SYSTEM("        private operation recalc() audited { status := 0 }\n");
    const { warnings } = await parseModel(src);
    expect(
      warnings.some((w) => /'audited' has no effect on private operation 'recalc'/.test(w)),
    ).toBe(true);
  });

  it("does not warn for a public audited operation", async () => {
    const { warnings } = await parseModel(SYSTEM());
    expect(warnings.some((w) => /'audited' has no effect/.test(w))).toBe(false);
  });
});

describe("audited — IR lowering", () => {
  it("flags the audited operation and leaves others unflagged", async () => {
    const { model, errors } = await parseModel(SYSTEM());
    expect(errors).toEqual([]);
    const cart = lowerModel(model).systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(cart.operations.find((o) => o.name === "cancel")?.audited).toBe(true);
    expect(cart.operations.find((o) => o.name === "touch")?.audited).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// `aggregate X audited { … }` — the aggregate-wide form.  Resolved during
// lowering into the per-command flags, so every existing backend gate keeps
// working unchanged and no consumer needs to know the aggregate form exists.
// ---------------------------------------------------------------------------

/** Cart with the aggregate-wide flag: a public op, a PRIVATE op, and both
 *  lifecycle actions — the full public/private split in one fixture. */
const AGG_WIDE = `
system S {
  subdomain M {
    context C has handlers {
      aggregate Cart is optimisticallyConcurrent is changeAudited {
        label: string
        status: int = 0
        create(label: string) { label := label }
        operation cancel(reason: int) { status := reason }
        private operation recalc() { status := 0 }
        destroy { }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Cart { plural: Carts } }
`;

describe("audited — aggregate-wide form", () => {
  it("parses in the header region and sets Aggregate.audited", async () => {
    const { model, errors } = await parseModel(AGG_WIDE);
    expect(errors).toEqual([]);
    const cart = AstUtils.streamAst(model).find(
      (n): n is Aggregate => n.$type === "Aggregate" && (n as Aggregate).name === "Cart",
    );
    expect(cart?.audited).toBe(true);
  });

  it("is order-independent against the other header modifiers", async () => {
    for (const header of [
      "aggregate Cart audited",
      "aggregate Cart audited",
      "aggregate Cart audited persistedAs: state",
    ]) {
      const { errors } = await parseModel(AGG_WIDE.replace("aggregate Cart audited", header));
      expect(errors, `must parse: ${header}`).toEqual([]);
    }
  });

  // The completeness guarantee: every PUBLIC command action is covered, so a
  // history view over this aggregate cannot silently omit a change.
  it("resolves onto every public command — operations, create AND destroy", async () => {
    const { model, errors } = await parseModel(AGG_WIDE);
    expect(errors).toEqual([]);
    const cart = lowerModel(model).systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(cart.operations.find((o) => o.name === "cancel")?.audited).toBe(true);
    expect(cart.creates?.every((c) => c.audited)).toBe(true);
    expect(cart.destroys?.every((d) => d.audited)).toBe(true);
  });

  // `private` IS the opt-out — an internal/high-churn command stays out of the
  // trail by not being API surface, rather than by a negation keyword.
  it("leaves PRIVATE operations unaudited", async () => {
    const { model } = await parseModel(AGG_WIDE);
    const cart = lowerModel(model).systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    expect(cart.operations.find((o) => o.name === "recalc")?.audited).toBe(false);
  });

  // An empty trail is worse than an absent one — a History view over it still
  // reads as authoritative. Surface the mistake at authoring time.
  it("warns when the aggregate declares no public command action", async () => {
    const src = `
system S {
  subdomain M {
    context C has handlers {
      aggregate Cart is optimisticallyConcurrent is changeAudited {
        label: string
        private operation recalc() { label := "x" }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Cart { plural: Carts } }
`;
    const { warnings } = await parseModel(src);
    expect(warnings.some((w) => w.includes("no public command action"))).toBe(true);
  });

  it("does NOT warn when a public command exists", async () => {
    const { warnings } = await parseModel(AGG_WIDE);
    expect(warnings.some((w) => w.includes("no public command action"))).toBe(false);
  });

  it("emits the same audit runtime the per-command form does", async () => {
    const files = await generateSystemFiles(AGG_WIDE);
    const schema = nodeFile(files, "api/db/schema.ts") ?? "";
    expect(schema).toContain("audit_records");
    const routes = [...files.entries()].filter(([p]) => p.includes("routes"));
    expect(routes.some(([, c]) => c.includes("auditRecords"))).toBe(true);
  });

  it("an aggregate without the flag stays byte-identical (auditing off pays nothing)", async () => {
    const files = await generateSystemFiles(
      AGG_WIDE.replace("aggregate Cart audited", "aggregate Cart"),
    );
    const schema = nodeFile(files, "api/db/schema.ts") ?? "";
    expect(schema).not.toContain("audit_records");
  });
});

describe("audited — TypeScript emission", () => {
  it("adds the audit_records table and writes a row transactionally with the save", async () => {
    const files = await generateSystemFiles(SYSTEM());

    // DB-only: the audit log is a Drizzle table, not an in-memory SDK file.
    expect([...files.keys()].some((p) => p.endsWith("/audit.ts"))).toBe(false);
    const schema = nodeFile(files, "api/db/schema.ts")!;
    // In context C's schema, behind the per-aggregate lookup the writers use.
    expect(schema).toContain('export const cAuditRecords = cSchema.table("audit_records"');
    expect(schema).toContain("export const auditRecordsOf = {\n  C: {\n    Cart: cAuditRecords,");
    expect(schema).toContain('jsonb("before")');

    // The scaffolded `cancel` command handler dispatches through the context's
    // dispatch module: the save and the audit insert share one transaction.
    const routes = files.get("api/c/dispatch.ts")!;
    expect(routes).toContain("await db.transaction(async (tx) => {");
    // The repo built on the dispatch's `tx` takes the DEFERRING dispatcher, not
    // the root one: dispatching inside the caller's open transaction
    // deadlocks an in-process subscriber on a single-connection driver
    // (see audited-route-dispatch.test.ts).
    expect(routes).toContain("const carts = new CartRepository(tx, __deferred);");
    expect(routes).toContain("await carts.save(o);");
    expect(routes).toContain("await tx.insert(schema.auditRecordsOf.C.Cart).values({");
    expect(routes).toContain('operationId: "cancelCart",');
    expect(routes).toContain('action: "cancel",');
    expect(routes).toContain('targetType: "Cart",');
    expect(routes).toContain("targetId: o.id as string,");
    expect(routes).toContain("const __auditBefore0 = carts.toWire(o);");
    expect(routes).toContain("after: carts.toWire(o),");
  });

  it("stamps the request correlation id + scope id onto the audit row from the carrier", async () => {
    const files = await generateSystemFiles(SYSTEM());
    // audit_records carries the governance ids + a correlation index.
    const schema = nodeFile(files, "api/db/schema.ts")!;
    expect(schema).toContain('correlationId: text("correlation_id")');
    expect(schema).toContain('scopeId: text("scope_id")');
    expect(schema).toContain('index("audit_records_correlation_idx").on(t.correlationId)');
    // The dispatch reads the ambient RequestContext and stamps both onto the row.
    const routes = files.get("api/c/dispatch.ts")!;
    expect(routes).toContain(
      'import {\n  requestContext,\n  requestLog,\n} from "../platform/obs/als";',
    );
    expect(routes).toContain("const __auditCtx0 = requestContext();");
    expect(routes).toContain("correlationId: __auditCtx0?.correlationId ?? null,");
    expect(routes).toContain("scopeId: __auditCtx0?.scopeId ?? null,");
  });

  it("instruments only the audited operation, not the plain one", async () => {
    const routes = (await generateSystemFiles(SYSTEM())).get("api/c/dispatch.ts")!;
    // Exactly one audit insert site (cancel); touch is uninstrumented.
    expect(routes.match(/tx\.insert\(schema\.auditRecordsOf\.C\.Cart\)/g)).toHaveLength(1);
  });

  it("emits no audit table or transaction when no operation is audited (toggle off)", async () => {
    const src = SYSTEM().replace(
      "operation cancel(reason: int) audited {",
      "operation cancel(reason: int) {",
    );
    const files = await generateSystemFiles(src);
    expect(nodeFile(files, "api/db/schema.ts")).not.toContain("auditRecords");
    expect(files.get("api/c/dispatch.ts")).not.toContain("tx.insert(schema.auditRecordsOf.C.Cart)");
  });
});

describe("audited — other-backend no-crash safety", () => {
  it("generates a dotnet deployable for an audited model with no audit code", async () => {
    const files = await generateSystemFiles(SYSTEM("", "dotnet"));
    // No TS audit artefacts leak into the .NET output.
    expect([...files.keys()].some((p) => p.endsWith("/domain/audit.ts"))).toBe(false);
    expect([...files.keys()].some((p) => /auditRecords/.test(files.get(p)!))).toBe(false);
  });
});

// An audited op invoked inline in a workflow step produced no audit row (only
// the per-operation HTTP route audited it) — an audit-completeness gap, the
// sibling of the workflow provenance gap.  It now stages a row, in a child
// frame so the row carries its call-structure scope (parentId).
const SYSTEM_WF = `
system S {
  subdomain M {
    context C has handlers {
      aggregate Cart is optimisticallyConcurrent is changeAudited {
        label: string
        status: int
        operation cancel(reason: int) { status := reason }
        operation touch(n: int) { status := n }
      }
      workflow buildCart {
        create(reason: int) {
          let cart = Cart.create(label: "seed", status: 0)
          cart.touch(1)
          cart.cancel(reason)
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Cart { plural: Carts } }
`;

describe("audited — workflow capture", () => {
  it("stages an audit_records row for an audited op invoked inline in a workflow", async () => {
    const wf = (await generateSystemFiles(SYSTEM_WF)).get("api/host/workflows.ts")!;
    expect(wf).toBeDefined();
    // The audited op runs inside a child frame so its row carries a distinct
    // scope under the request (parentId chains to the root).
    expect(wf).toContain("await runInChildContext(async () => {");
    // before/after wire snapshots bracket the audited call (via the repo).
    expect(wf).toContain("const __auditBefore0 = carts.toWire(cart);");
    expect(wf).toContain("const __auditAfter0 = carts.toWire(cart);");
    // The row is queued and written after the exit save, so its `after`
    // snapshot is the SAVED aggregate (the save advances its version), as the
    // per-operation route records it.
    expect(wf).toContain("const __auditAfterSave: ((tx: typeof db) => Promise<void>)[] = [];");
    const save = wf.indexOf("await new CartRepository(tx, __deferred).save(cart);");
    const drain = wf.indexOf("for (const __audit of __auditAfterSave) await __audit(tx);");
    expect(save, "exit save").toBeGreaterThan(-1);
    expect(drain, "audit drain after the exit save").toBeGreaterThan(save);
    expect(wf).toContain("await tx.insert(schema.auditRecordsOf.C.Cart).values({");
    expect(wf).toContain('action: "cancel",');
    expect(wf).toContain('targetType: "Cart",');
    expect(wf).toContain("targetId: (__auditAfter0 as { id: string }).id,");
    expect(wf).toContain("actor: auditActor(),");
    expect(wf).toContain(
      'import {\n  auditActor,\n  auditOperatingTenant,\n} from "../platform/audit/actor";',
    );
    expect(wf).toContain("parentId: __auditCtx0?.parentId ?? null,");
    // Only the audited op is instrumented — the plain `touch` stays a bare call.
    expect(wf.match(/insert\(schema\.auditRecordsOf\.C\.Cart\)/g)).toHaveLength(1);
    expect(wf).toContain("cart.touch(1);");
  });

  it("leaves audit-free workflows without an insert or child frame", async () => {
    // Drop `audited` → no audited op-call → no audit insert, no child frame.
    const src = SYSTEM_WF.replace("audited ", "");
    const wf = (await generateSystemFiles(src)).get("api/host/workflows.ts")!;
    expect(wf).not.toContain("schema.auditRecords");
    expect(wf).not.toContain("runInChildContext");
  });
});

// An event-triggered reactor invokes ops inline too, so an audited op it calls
// must stage an audit_records row (the reactor sibling of the workflow case).
const SYSTEM_REACTOR = `
system S {
  subdomain M {
    context C has handlers {
      aggregate Order is optimisticallyConcurrent { customerId: string  status: string }
      aggregate Shipment is optimisticallyConcurrent is changeAudited {
        orderRef: Order id
        status: string
        operation markTracked() { status := "Tracked" }
      }
      event OrderPlaced { order: Order id, at: datetime }
      event ShipmentRequested { shipment: Shipment id, order: Order id, at: datetime }
      channel Lifecycle { carries: [OrderPlaced, ShipmentRequested]  delivery: broadcast  retention: ephemeral }
      workflow Fulfillment {
        orderId: Order id
        create(p: OrderPlaced) by p.order {
          let ship = Shipment.create(orderRef: p.order, status: "Pending")
          emit ShipmentRequested { shipment: ship.id, order: p.order, at: now() }
        }
        on(s: ShipmentRequested) by s.order {
          let ship = Shipment.get(s.shipment)
          ship.markTracked()
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi has routes(of: M)
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}

language Domain { term Order { plural: Orders } term Shipment { plural: Shipments } term Fulfillment { plural: Fulfillments } }
`;

describe("audited — reactor capture", () => {
  it("stages an audit_records row for an audited op invoked inline in a reactor", async () => {
    const wf = (await generateSystemFiles(SYSTEM_REACTOR)).get("api/host/workflows.ts")!;
    expect(wf).toBeDefined();
    // The reactor body runs in a child frame; the audited op stages a row
    // bracketed by before/after wire snapshots, exactly like the workflow path.
    expect(wf).toContain("await runInChildContext(async () => {");
    expect(wf).toContain("const __auditBefore0 = shipments.toWire(ship);");
    expect(wf).toContain("const __auditAfter0 = shipments.toWire(ship);");
    expect(wf).toContain("await db.insert(schema.auditRecordsOf.C.Shipment).values({");
    expect(wf).toContain('action: "markTracked",');
    expect(wf).toContain('targetType: "Shipment",');
    expect(wf).toContain("parentId: __auditCtx0?.parentId ?? null,");
  });

  it("leaves an audit-free reactor without an insert or child frame", async () => {
    const src = SYSTEM_REACTOR.replace("audited ", "");
    const wf = (await generateSystemFiles(src)).get("api/host/workflows.ts")!;
    expect(wf).not.toContain("schema.auditRecords");
    expect(wf).not.toContain("runInChildContext");
  });
});

function findOperation(model: Model, agg: string, name: string): Operation {
  for (const node of AstUtils.streamAst(model)) {
    if (
      isOperation(node) &&
      node.name === name &&
      AstUtils.getContainerOfType(node, (n): n is Aggregate => n.$type === "Aggregate")?.name ===
        agg
    ) {
      return node;
    }
  }
  throw new Error(`operation ${agg}.${name} not found`);
}
