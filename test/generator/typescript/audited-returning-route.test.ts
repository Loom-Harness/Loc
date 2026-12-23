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
import { platformSource } from "../../fixtures/corpus/backends.js";

function source(persistence?: string): string {
  const platform = persistence ? `node { persistence: ${persistence} }` : "node";
  return `system Depot {
  subdomain Ops {
    context Yard has handlers {
      error NotFound { resource: string }
      aggregate Parcel audited has crud {
        code: string
        weight: int = 0
        operation settle(fee: int): int or NotFound {
          precondition fee >= 0
          weight := weight + fee
          return weight
        }
      }
    }
  }

  api YardApi has routes(of: Ops)
  storage primary { type: postgres }
  resource yardState { for: Yard, kind: state, use: primary }

  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Yard]
    dataSources: [yardState]
    serves: YardApi
    port: 4000
  }
}
language Domain { term Parcel { plural: Parcels } }
`;
}

const fileEnding = (files: Map<string, string>, suffix: string): string => {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(hit, `no ${suffix} emitted`).toBeDefined();
  return hit![1];
};

/** The api's router (the declared 200 and the answer) and the context's
 *  dispatch module (the transaction, the audit write). */
async function emittedFor(
  persistence?: string,
  src: string = source(persistence),
): Promise<{ routes: string; dispatch: string }> {
  const files = await generateSystemFiles(src);
  return {
    routes: fileEnding(files, "yard-api/routes.ts"),
    dispatch: fileEnding(files, "yard/dispatch.ts"),
  };
}

/** One dispatch function's body. */
function dispatchFn(dispatch: string, name: string): string {
  const start = dispatch.indexOf(`export async function dispatch${name}Command(`);
  expect(start, `no dispatch${name}Command emitted`).toBeGreaterThan(-1);
  const end = dispatch.indexOf("\n}\n", start);
  return dispatch.slice(start, end === -1 ? dispatch.length : end);
}

/** The emitted `settle` handler only — the file also carries the crud
 *  create/update/destroy routes, and an assertion that matched anywhere in the
 *  file would pass on THEIR audit block while `settle` stayed void (the
 *  §63 shape: a check that never reaches the thing it names). */
function settleHandler(src: string): string {
  const start = src.indexOf('operationId: "settleParcel"');
  expect(start, "no settleParcel route emitted").toBeGreaterThan(-1);
  const end = src.indexOf("app.openapi(", start);
  return src.slice(start, end === -1 ? src.length : end);
}

describe("an audited operation that returns a value gets the returning route", () => {
  it("drizzle: declares 200 with the union schema and keeps the audit write transactional", async () => {
    const { routes, dispatch } = await emittedFor();
    const handler = settleHandler(routes);
    const fn = dispatchFn(dispatch, "SettleParcel");

    // 1. The RETURNING route shape: a declared 200 carrying the tagged union,
    //    the error-variant translation, and the result on the success path.
    expect(handler, "the union's 200 must be declared").toContain(
      '200: { description: "OK", content: { "application/json": { schema: intOrNotFoundSuccess } } }',
    );
    expect(handler, "the error variant must translate to ProblemDetails").toContain(
      'if (handlerResult.type === "NotFound") {',
    );
    expect(handler, "the tagged result must reach the client").toContain(
      "return httpCtx.json(handlerResult as unknown as z.infer<typeof intOrNotFoundSuccess>, 200);",
    );
    // …and the void handler's terminal answer must NOT be what this route emits.
    expect(handler, "an operation with a declared return type must not answer 204").not.toContain(
      "return httpCtx.body(null, 204);",
    );

    // 2. The AUDIT half: one transaction around load → mutate → audit insert →
    //    save, the result carried out of it, dispatch after commit (D-WRITE-TX).
    expect(fn).toContain("await db.transaction(async (tx) => {");
    expect(fn).toContain("const parcels = new ParcelRepository(tx, deferredEvents);");
    expect(fn).toContain("const auditBefore = parcels.toWire(parcel);");
    expect(fn).toContain("const r = parcel.settle(cmd.fee);");
    expect(fn).toContain("after: parcels.toWire(parcel),");
    expect(fn).toContain("await tx.insert(schema.auditRecordsOf.Yard.Parcel).values({");
    expect(fn).toContain("await deferredEvents.flush();");
    expect(fn).toContain("return handlerResult;");

    // 3. Order matters: the audit insert is staged in the transaction, ahead of
    //    the error variant's rollback.
    expect(fn.indexOf("await tx.insert(schema.auditRecordsOf.Yard.Parcel).values({")).toBeLessThan(
      fn.indexOf("throw rollback;"),
    );
  });

  it("mikroorm: the same route on the other persistence adapter", async () => {
    const { routes, dispatch } = await emittedFor("mikroorm");
    const handler = settleHandler(routes);
    const fn = dispatchFn(dispatch, "SettleParcel");
    expect(fn).toContain("await db.transactional(async (tx) => {");
    expect(fn).toContain("await tx.insert(auditRecordRowOf.Yard.Parcel, {");
    expect(fn).toContain("return handlerResult;");
    expect(handler).toContain("200);");
    expect(handler).not.toContain("return httpCtx.body(null, 204);");
  });

  it("provenanced: a returning operation flushes its provenance rows in the same transaction", async () => {
    // The second half of the retired gate — `provenanced` took the identical
    // void-204 fall-through, so it is pinned on the identical route.
    const { routes, dispatch } = await emittedFor(
      undefined,
      `system Depot {
  subdomain Ops {
    context Yard has handlers {
      error NotFound { resource: string }
      aggregate Parcel has crud {
        weight: int
        total: int provenanced
        operation retotal(n: int): int or NotFound {
          total := n * weight
          return total
        }
      }
    }
  }

  api YardApi has routes(of: Ops)
  storage primary { type: postgres }
  resource yardState { for: Yard, kind: state, use: primary }

  deployable d {
    platform: node
    contexts: [Yard]
    dataSources: [yardState]
    serves: YardApi
    port: 4000
  }
}
language Domain { term Parcel { plural: Parcels } }
`,
    );
    const start = routes.indexOf('operationId: "retotalParcel"');
    expect(start, "no retotalParcel route emitted").toBeGreaterThan(-1);
    const end = routes.indexOf("app.openapi(", start);
    const handler = routes.slice(start, end === -1 ? routes.length : end);
    const fn = dispatchFn(dispatch, "RetotalParcel");
    expect(fn).toContain("await db.transaction(async (tx) => {");
    expect(fn).toContain("for (const entry of parcel.drainLineage()) {");
    expect(fn).toContain("await tx.insert(schema.provenanceRecordsOf.Yard.Parcel).values({");
    expect(fn).toContain("return handlerResult;");
    expect(handler).toContain("200);");
    expect(handler).not.toContain("return httpCtx.body(null, 204);");
  });

  it("an UNAUDITED returning operation writes no audit row", async () => {
    // The control: without `audited` the same operation must emit no audit
    // insert, so the assertions above are attributable to the audit crossing
    // rather than to the returning route in general.
    const { dispatch } = await emittedFor(
      undefined,
      source().replace("aggregate Parcel audited", "aggregate Parcel"),
    );
    const fn = dispatchFn(dispatch, "SettleParcel");
    expect(fn).toContain("const r = parcel.settle(cmd.fee);");
    expect(fn).toContain("await parcels.save(parcel);");
    expect(fn).not.toContain("auditRecordsOf");
  });
});
