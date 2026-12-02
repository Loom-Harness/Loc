// M-T6.32 — an `audited` / `provenanced` operation that DECLARES a return type
// gets the returning route, not the void-204 one.
//
// The bug this pins: `emitOperationRoute` dispatched to
// `emitReturningOperationRoute` only when `!audit && !prov`, so
// `operation settle(fee: int): int or NotFound` marked `audited` fell into the
// void handler.  The route then DECLARED 204 only, threw the tagged result
// away, and audited every call — including one that returned its `error`
// variant — as a 204 that never carried the answer.  One keyword silently
// rewrote the HTTP contract, and `loom.audited-returning-operation-unsupported`
// was the honest-but-refusing stopgap (python, .NET, java and elixir all
// emitted both halves already; node was the only backend that could not).
//
// The fix composes the two shapes rather than duplicating either: the audit /
// provenance transaction block is emitted by the SAME helper the void handler
// uses, with `capture: true` carrying the operation's result out of the
// transaction so the ProblemDetails translation runs on the committed value.
// So this file asserts BOTH properties on one route — the 200 with the tagged
// union schema, and the transactional audit write around it.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

function source(persistence?: string): string {
  const platform = persistence ? `node { persistence: ${persistence} }` : "node";
  return `system Depot {
  subdomain Ops {
    context Yard {
      error NotFound { resource: string }
      aggregate Parcel audited with crudish {
        code: string
        weight: int = 0
        operation settle(fee: int): int or NotFound {
          precondition fee >= 0
          weight := weight + fee
          return weight
        }
      }
      repository Parcels for Parcel { }
    }
  }

  api YardApi from Ops
  storage primary { type: postgres }
  resource yardState { for: Yard, kind: state, use: primary }

  deployable d {
    platform: ${platform}
    contexts: [Yard]
    dataSources: [yardState]
    serves: YardApi
    port: 4000
  }
}`;
}

/** The emitted `settle` path under `api YardApi from Ops`: the api route and
 *  the scaffolded `SettleParcel` handler it dispatches to.  Each is sliced to
 *  `settle` alone — the files also carry the crudish create/update/destroy, and
 *  an assertion that matched anywhere would pass on THEIR audit block while
 *  `settle` stayed void (the §63 shape: a check that never reaches the thing it
 *  names). */
async function settlePath(src: string): Promise<{ route: string; handler: string }> {
  const files = await generateSystemFiles(src);
  return {
    route: opRoute(files, "settleParcel"),
    handler: opHandler(files, "dispatchSettleParcelCommand"),
  };
}

function fileEnding(files: Map<string, string>, suffix: string): string {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(hit, `no ${suffix} emitted`).toBeDefined();
  return hit![1];
}

function opRoute(files: Map<string, string>, operationId: string): string {
  const src = fileEnding(files, "http/yardApi-routes.ts");
  const start = src.indexOf(`operationId: "${operationId}"`);
  expect(start, `no ${operationId} route emitted`).toBeGreaterThan(-1);
  const end = src.indexOf("app.openapi(", start);
  return src.slice(start, end === -1 ? src.length : end);
}

function opHandler(files: Map<string, string>, fn: string): string {
  const src = fileEnding(files, "http/yard-dispatch.ts");
  const start = src.indexOf(`export async function ${fn}(`);
  expect(start, `no ${fn} emitted`).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf("\n}\n", start));
}

describe("an audited operation that returns a value gets the returning route", () => {
  it("drizzle: declares 200 with the union schema and keeps the audit write transactional", async () => {
    const { route, handler } = await settlePath(source());

    // 1. The RETURNING route shape: a declared 200 carrying the tagged union,
    //    the error-variant translation, and the result on the success path.
    expect(route, "the union's 200 must be declared").toContain(
      '200: { description: "OK", content: { "application/json": { schema: intOrNotFoundSuccess } } }',
    );
    expect(route, "the error variant must translate to ProblemDetails").toContain(
      'if (handlerResult.type === "NotFound") {',
    );
    expect(route, "the tagged result must reach the client").toContain(
      "return httpCtx.json(handlerResult as unknown as z.infer<typeof intOrNotFoundSuccess>, 200);",
    );
    // …and the void handler's terminal answer must NOT be what this route emits.
    expect(route, "an operation with a declared return type must not answer 204").not.toContain(
      "httpCtx.body(null, 204)",
    );

    // 2. The AUDIT half: one transaction around load → mutate → save → audit
    //    insert, the result carried out of it, dispatch after commit
    //    (D-WRITE-TX).
    expect(handler).toContain("await db.transaction(async (tx) => {");
    expect(handler).toContain("const parcels = new ParcelRepository(tx, __deferred);");
    expect(handler).toContain("const __auditBefore0 = parcels.toWire(o);");
    expect(handler).toContain("const r = o.settle(cmd.fee);");
    expect(handler).toContain("after: parcels.toWire(o),");
    expect(handler).toContain("await tx.insert(schema.auditRecords).values({");
    expect(handler, "the result must leave the transaction").toContain("return handlerResult;");
    expect(handler).toContain("await __deferred.flush();");

    // 3. Order: the audit row is staged inside the transaction, before the
    //    result is matched and carried out of it.
    expect(handler.indexOf("await tx.insert(schema.auditRecords).values({")).toBeLessThan(
      handler.indexOf("switch (r.type) {"),
    );
  });

  it("mikroorm: the same route on the other persistence adapter", async () => {
    const { route, handler } = await settlePath(source("mikroorm"));
    expect(handler).toContain("await db.transactional(async (tx) => {");
    expect(handler).toContain("await tx.insert(AuditRecordRow, {");
    expect(handler).toContain("return handlerResult;");
    expect(route).toContain(
      "return httpCtx.json(handlerResult as unknown as z.infer<typeof intOrNotFoundSuccess>, 200);",
    );
    expect(route).not.toContain("httpCtx.body(null, 204)");
  });

  it("provenanced: a returning operation flushes its provenance rows in the same transaction", async () => {
    // The second half of the retired gate — `provenanced` took the identical
    // void-204 fall-through, so it is pinned on the identical route.
    const files = await generateSystemFiles(`system Depot {
  subdomain Ops {
    context Yard {
      error NotFound { resource: string }
      aggregate Parcel with crudish {
        weight: int
        total: int provenanced
        operation retotal(n: int): int or NotFound {
          total := n * weight
          return total
        }
      }
      repository Parcels for Parcel { }
    }
  }

  api YardApi from Ops
  storage primary { type: postgres }
  resource yardState { for: Yard, kind: state, use: primary }

  deployable d {
    platform: node
    contexts: [Yard]
    dataSources: [yardState]
    serves: YardApi
    port: 4000
  }
}`);
    const route = opRoute(files, "retotalParcel");
    const handler = opHandler(files, "dispatchRetotalParcelCommand");
    expect(handler).toContain("await db.transaction(async (tx) => {");
    expect(handler).toContain("o.drainProv();");
    expect(handler).toContain("await tx.insert(schema.provenanceRecords).values({");
    expect(handler.indexOf("o.drainProv();")).toBeLessThan(
      handler.indexOf("return handlerResult;"),
    );
    expect(handler).toContain("return handlerResult;");
    expect(route).toContain(
      '200: { description: "OK", content: { "application/json": { schema: intOrNotFoundSuccess } } }',
    );
    expect(route).not.toContain("httpCtx.body(null, 204)");
  });

  it("an UNAUDITED returning operation keeps the plain shape", async () => {
    // The control: without `audited` the same operation writes no audit row,
    // so the assertions above are attributable to the audit crossing rather
    // than to the returning route in general.  (Every scaffolded write opens a
    // transaction, audited or not — D-WRITE-TX.)
    const { route, handler } = await settlePath(
      source().replace("aggregate Parcel audited", "aggregate Parcel"),
    );
    expect(handler).toContain("const r = o.settle(cmd.fee);");
    expect(handler).toContain("await parcels.save(o);");
    expect(handler).not.toContain("auditRecords");
    expect(handler).not.toContain("auditActor");
    expect(route).toContain(
      "return httpCtx.json(handlerResult as unknown as z.infer<typeof intOrNotFoundSuccess>, 200);",
    );
  });
});
