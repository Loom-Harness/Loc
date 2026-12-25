// A scaffolded route declares exactly the statuses its handler can answer, and a
// derived route of the same shape declares the same set: 400 and 415 only where
// a JSON body is read, 404 only where the body loads a row, 403 only where a
// gate guards it, and a `versioned` row's conflict where it reads `If-Match`.

import { describe, expect, it } from "vitest";
import { resolveRoute } from "../../src/ir/plan/route-handler.js";
import type { ApiIR, BoundedContextIR, LoomModel } from "../../src/ir/types/loom-ir.js";
import { deriveContextOperations } from "../../src/ir/util/derived-operations.js";
import { routedErrorStatuses } from "../../src/ir/util/routed-handler.js";
import { buildLoomModel } from "../_helpers/ir.js";

const SRC = `
system Shop {
  subdomain Sales {
    context Ordering has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        code: string
        operation confirm() { code := "confirmed" }
        operation rename(to: string) { code := to }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource orderState { for: Ordering, kind: state, use: pg }
  deployable d { platform: node, contexts: [Ordering], dataSources: [orderState], serves: SalesApi }
}

language Domain { term Order { plural: Orders } }
`;

function statusesOf(model: LoomModel): Map<string, number[]> {
  const sys = model.systems[0]!;
  const api: ApiIR = sys.apis[0]!;
  const ctx: BoundedContextIR = sys.subdomains[0]!.contexts[0]!;
  const out = new Map<string, number[]>();
  for (const route of api.routes) {
    const resolved = resolveRoute(route, [ctx]);
    if (resolved) {
      out.set(
        `${route.method} ${route.path}`,
        routedErrorStatuses(route, resolved.routed.handler, ctx),
      );
    }
  }
  return out;
}

describe("routed route statuses", () => {
  it("a parameterless operation reads no body, so it declares neither 400 nor 415", async () => {
    const got = statusesOf(await buildLoomModel(SRC));
    // The load answers 404, the parsed `{id}` and the domain floor 422, and a
    // `versioned` row's stale tag 409.
    expect(got.get("POST /orders/{id}/confirm")).toEqual([404, 409, 422]);
    expect(got.get("POST /orders/{id}/rename")).toEqual([400, 404, 409, 415, 422]);
  });

  it("a read has no body and a create loads nothing", async () => {
    const got = statusesOf(await buildLoomModel(SRC));
    expect(got.get("GET /orders/{id}")).toEqual([404, 422]);
    expect(got.get("POST /orders")).toEqual([400, 415, 422]);
  });

  it("each declares the set the derived route of its slot declares", async () => {
    const model = await buildLoomModel(SRC);
    const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
    const derived = new Map(
      deriveContextOperations(ctx).map((op) => [
        `${op.method.toUpperCase()} ${op.path.replace(/^\/api/, "")}`,
        [...op.errorStatuses],
      ]),
    );
    for (const [slot, statuses] of statusesOf(model)) {
      const want = derived.get(slot);
      if (want) expect(statuses, slot).toEqual(want);
    }
  });
});
