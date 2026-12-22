// A `provenanced` operation that declares a return type takes the returning
// route, not the void-204 one: the transaction block the void handler uses
// carries the tagged result out, so the ProblemDetails translation runs on the
// committed value.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const fileEnding = (files: Map<string, string>, suffix: string): string => {
  const hit = [...files.entries()].find(([p]) => p.endsWith(suffix));
  expect(hit, `no ${suffix} emitted`).toBeDefined();
  return hit![1];
};

/** The api's router (the declared 200 and the answer) and the context's
 *  dispatch module (the transaction, the audit write). */
async function emittedFor(src: string): Promise<{ routes: string; dispatch: string }> {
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

describe("a provenanced operation that returns a value gets the returning route", () => {
  it("provenanced: a returning operation flushes its provenance rows in the same transaction", async () => {
    // The second half of the retired gate — `provenanced` took the identical
    // void-204 fall-through, so it is pinned on the identical route.
    const { routes, dispatch } = await emittedFor(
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
}`,
    );
    const start = routes.indexOf('operationId: "retotalParcel"');
    expect(start, "no retotalParcel route emitted").toBeGreaterThan(-1);
    const end = routes.indexOf("app.openapi(", start);
    const handler = routes.slice(start, end === -1 ? routes.length : end);
    const fn = dispatchFn(dispatch, "RetotalParcel");
    expect(fn).toContain("await db.transaction(async (tx) => {");
    expect(fn).toContain("for (const t of o.drainProv()) {");
    expect(fn).toContain("await tx.insert(schema.provenanceRecordsOf.Yard.Parcel).values({");
    expect(fn).toContain("return handlerResult;");
    expect(handler).toContain("200);");
    expect(handler).not.toContain("return httpCtx.body(null, 204);");
  });
});
