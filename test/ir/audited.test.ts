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
    context C {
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
      repository Carts for Cart
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi from M
  deployable api { platform: ${platform}, ${targets || "contexts: [C], dataSources: [cState],"} port: 3000, serves: MApi }
}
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
    context C {
      aggregate Cart audited {
        label: string
        status: int = 0
        create(label: string) { label := label }
        operation cancel(reason: int) { status := reason }
        private operation recalc() { status := 0 }
        destroy { }
      }
      repository Carts for Cart
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi from M
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}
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
      "aggregate Cart audited crossTenant",
      "aggregate Cart crossTenant audited",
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
    context C {
      aggregate Cart audited {
        label: string
        private operation recalc() { label := "x" }
      }
      repository Carts for Cart { }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi from M
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}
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
    const schema = [...files.entries()].find(([p]) => p.endsWith("db/schema.ts"))?.[1] ?? "";
    expect(schema).toContain("audit_records");
    const routes = [...files.entries()].filter(([p]) => p.includes("routes"));
    expect(routes.some(([, c]) => c.includes("auditRecords"))).toBe(true);
  });

  it("an aggregate without the flag stays byte-identical (auditing off pays nothing)", async () => {
    const files = await generateSystemFiles(
      AGG_WIDE.replace("aggregate Cart audited", "aggregate Cart"),
    );
    const schema = [...files.entries()].find(([p]) => p.endsWith("db/schema.ts"))?.[1] ?? "";
    expect(schema).not.toContain("audit_records");
  });
});

describe("audited — TypeScript emission", () => {
  it("adds the audit_records table and writes a row transactionally with the save", async () => {
    const files = await generateSystemFiles(SYSTEM());

    // DB-only: the audit log is a Drizzle table, not an in-memory SDK file.
    expect(files.has("api/domain/audit.ts")).toBe(false);
    const schema = files.get("api/db/schema.ts")!;
    expect(schema).toContain('export const auditRecords = pgTable("audit_records"');
    expect(schema).toContain('jsonb("before")');

    // `api MApi from M` routes `cancel` to the handler `scaffoldHandlers`
    // emits; node renders it into the context's dispatch module.
    const dispatch = files.get("api/http/c-dispatch.ts")!;
    // The save and the audit insert share one transaction (atomic).
    expect(dispatch).toContain("await db.transaction(async (tx) => {");
    // The repo built on the handler's `tx` takes the DEFERRING dispatcher, not
    // the root one: dispatching inside the caller's open transaction
    // deadlocks an in-process subscriber on a single-connection driver
    // (see audited-route-dispatch.test.ts).
    expect(dispatch).toContain("const __deferred = deferredDispatcher(events);");
    expect(dispatch).toContain("const carts = new CartRepository(tx, __deferred);");
    expect(dispatch).toContain("await carts.save(o);");
    expect(dispatch).toContain("await tx.insert(schema.auditRecords).values({");
    expect(dispatch).toContain('operationId: "cancelCart",');
    expect(dispatch).toContain('action: "cancel",');
    expect(dispatch).toContain('targetType: "Cart",');
    expect(dispatch).toContain("targetId: o.id as string,");
    expect(dispatch).toContain("const __auditBefore0 = carts.toWire(o);");
    expect(dispatch).toContain("after: carts.toWire(o),");
    // The insert follows the save, inside the same transaction callback.
    const body = dispatch.slice(dispatch.indexOf("dispatchCancelCartCommand"));
    expect(body.indexOf("await carts.save(o);")).toBeLessThan(
      body.indexOf("await tx.insert(schema.auditRecords)"),
    );
  });

  it("stamps the request correlation id + scope id onto the audit row from the carrier", async () => {
    const files = await generateSystemFiles(SYSTEM());
    // audit_records carries the governance ids + a correlation index.
    const schema = files.get("api/db/schema.ts")!;
    expect(schema).toContain('correlationId: text("correlation_id")');
    expect(schema).toContain('scopeId: text("scope_id")');
    expect(schema).toContain('index("audit_records_correlation_idx").on(t.correlationId)');
    // The handler reads the ambient RequestContext and stamps both onto the row.
    const dispatch = files.get("api/http/c-dispatch.ts")!;
    expect(dispatch).toMatch(/import \{[^}]*\brequestContext\b[^}]*\} from "\.\.\/obs\/als";/);
    expect(dispatch).toContain("const __auditCtx0 = requestContext();");
    expect(dispatch).toContain("correlationId: __auditCtx0?.correlationId ?? null,");
    expect(dispatch).toContain("scopeId: __auditCtx0?.scopeId ?? null,");
  });

  it("instruments only the audited operation, not the plain one", async () => {
    const files = await generateSystemFiles(SYSTEM());
    const http = [...files.entries()]
      .filter(([p]) => p.startsWith("api/http/"))
      .map(([, c]) => c)
      .join("\n");
    // Exactly one audit insert site (cancel); touch is uninstrumented.
    expect(http.match(/tx\.insert\(schema\.auditRecords\)/g)).toHaveLength(1);
    expect(files.get("api/http/c-dispatch.ts")).toContain("dispatchTouchCartCommand");
  });

  it("emits no audit table or transaction when no operation is audited (toggle off)", async () => {
    const src = SYSTEM().replace(
      "operation cancel(reason: int) audited {",
      "operation cancel(reason: int) {",
    );
    const files = await generateSystemFiles(src);
    expect(files.get("api/db/schema.ts")).not.toContain("auditRecords");
    expect(files.get("api/http/cart.routes.ts")).not.toContain("tx.insert(schema.auditRecords)");
    expect(files.get("api/http/c-dispatch.ts")).not.toContain("tx.insert(schema.auditRecords)");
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
    context C {
      aggregate Cart {
        label: string
        status: int
        operation cancel(reason: int) audited { status := reason }
        operation touch(n: int) { status := n }
      }
      repository Carts for Cart { }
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
  api MApi from M
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}
`;

describe("audited — workflow capture", () => {
  it("stages an audit_records row for an audited op invoked inline in a workflow", async () => {
    const wf = (await generateSystemFiles(SYSTEM_WF)).get("api/http/workflows.ts")!;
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
    expect(wf).toContain("const __auditAfterSave: (() => Promise<void>)[] = [];");
    const save = wf.indexOf("await carts.save(cart);");
    const drain = wf.indexOf("for (const __audit of __auditAfterSave) await __audit();");
    expect(save, "exit save").toBeGreaterThan(-1);
    expect(drain, "audit drain after the exit save").toBeGreaterThan(save);
    expect(wf).toContain("await db.insert(schema.auditRecords).values({");
    expect(wf).toContain('action: "cancel",');
    expect(wf).toContain('targetType: "Cart",');
    expect(wf).toContain("targetId: (__auditAfter0 as { id: string }).id,");
    expect(wf).toContain("actor: auditActor(),");
    expect(wf).toContain('import { auditActor } from "../audit/actor";');
    expect(wf).toContain("parentId: __auditCtx0?.parentId ?? null,");
    // Only the audited op is instrumented — the plain `touch` stays a bare call.
    expect(wf.match(/insert\(schema\.auditRecords\)/g)).toHaveLength(1);
    expect(wf).toContain("cart.touch(1);");
  });

  it("leaves audit-free workflows without an insert or child frame", async () => {
    // Drop `audited` → no audited op-call → no audit insert, no child frame.
    const src = SYSTEM_WF.replace("audited ", "");
    const wf = (await generateSystemFiles(src)).get("api/http/workflows.ts")!;
    expect(wf).not.toContain("schema.auditRecords");
    expect(wf).not.toContain("runInChildContext");
  });
});

// An event-triggered reactor invokes ops inline too, so an audited op it calls
// must stage an audit_records row (the reactor sibling of the workflow case).
const SYSTEM_REACTOR = `
system S {
  subdomain M {
    context C {
      aggregate Order { customerId: string  status: string }
      repository Orders for Order { }
      aggregate Shipment {
        orderRef: Order id
        status: string
        operation markTracked() audited { status := "Tracked" }
      }
      repository Shipments for Shipment { }
      event OrderPlaced { order: Order id, at: datetime }
      event ShipmentRequested { shipment: Shipment id, order: Order id, at: datetime }
      channel Lifecycle { carries: OrderPlaced, ShipmentRequested  delivery: broadcast  retention: ephemeral }
      workflow Fulfillment {
        orderId: Order id
        create(p: OrderPlaced) by p.order {
          let ship = Shipment.create(orderRef: p.order, status: "Pending")
          emit ShipmentRequested { shipment: ship.id, order: p.order, at: now() }
        }
        on(s: ShipmentRequested) by s.order {
          let ship = Shipments.get(s.shipment)
          ship.markTracked()
        }
      }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  api MApi from M
  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: MApi }
}
`;

describe("audited — reactor capture", () => {
  it("stages an audit_records row for an audited op invoked inline in a reactor", async () => {
    const wf = (await generateSystemFiles(SYSTEM_REACTOR)).get("api/http/workflows.ts")!;
    expect(wf).toBeDefined();
    // The reactor body runs in a child frame; the audited op stages a row
    // bracketed by before/after wire snapshots, exactly like the workflow path.
    expect(wf).toContain("await runInChildContext(async () => {");
    expect(wf).toContain("const __auditBefore0 = shipments.toWire(ship);");
    expect(wf).toContain("const __auditAfter0 = shipments.toWire(ship);");
    expect(wf).toContain("await db.insert(schema.auditRecords).values({");
    expect(wf).toContain('action: "markTracked",');
    expect(wf).toContain('targetType: "Shipment",');
    expect(wf).toContain("parentId: __auditCtx0?.parentId ?? null,");
  });

  it("leaves an audit-free reactor without an insert or child frame", async () => {
    const src = SYSTEM_REACTOR.replace("audited ", "");
    const wf = (await generateSystemFiles(src)).get("api/http/workflows.ts")!;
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
