// A declared `error` record's fields ride the problem body as extension
// members, beside the RFC 7807 core and the `code` / `params` members every
// refusal carries (#4473).  A field named like one of those is overwritten on
// the wire by the problem member, so the published arm schema must not declare
// it (its value still reaches the client through `params`).  One shared set,
// `RFC7807_MEMBERS`, decides it for every backend.

import { describe, expect, it } from "vitest";
import { opUnionResponses } from "../../src/generator/_payload/union-wire.js";
import { buildLoomModel } from "../_helpers/index.js";

const SOURCE = `
system RM {
  subdomain D {
    context Shop with scaffoldHandlers {
      error Rejected { code: string, params: string, reason: string }
      aggregate Order {
        sku: string
        operation reject(): string or Rejected { return Rejected { code: sku, params: sku, reason: sku } }
      }
      repository Orders for Order { }
    }
  }
  api A with scaffoldApi(of: D)
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable d {
    platform: node
    contexts: [Shop]
    dataSources: [st]
    serves: A
    port: 4000
  }
}`;

describe("problem body reserved members", () => {
  it("an error record field named code or params is not published as an arm field", async () => {
    const model = await buildLoomModel(SOURCE);
    const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
    const op = ctx.aggregates[0]!.operations.find((o) => o.name === "reject")!;
    if (op.returnType?.kind !== "union") throw new Error("reject() must return a union");
    const split = opUnionResponses(op.returnType.variants, ctx);
    const rejected = split.errors.find((e) => e.tag === "Rejected")!;
    expect(rejected.fields.map((f) => f.name)).toEqual(["reason"]);
  });
});
