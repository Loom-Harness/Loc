import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { parseString } from "../../_helpers/parse.js";

// ---------------------------------------------------------------------------
// T2.c — operation `or`-union returns on the elixir vanilla foundation
// (exception-less.md A3).  `operation reserve(): Order or NotFound` produces a
// tagged result the controller translates to HTTP: success → 200, error variant
// → RFC-7807 ProblemDetails at the variant's mapped status.  Any returning op
// is accepted on vanilla (the only foundation).
// ---------------------------------------------------------------------------

const source = () => `
system L {
  subdomain Core {
    context Orders with scaffoldHandlers {
      error NotFound { resource: string }
      aggregate Order {
        code: string
        operation reserve(): Order or NotFound { return NotFound { resource: code } }
      }
      repository Orders for Order { }
    }
  }
  api A with scaffoldApi(of: Core)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api {
    platform: elixir
    design: coreComponents
    contexts: [Orders]
    dataSources: [st]
    serves: A
    port: 4000
  }
}
`;

async function diagnostics() {
  const { model } = await parseString(source(), { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

describe("vanilla — T2.c operation-return gate", () => {
  it("accepts an `or`-union operation return on foundation: vanilla", async () => {
    const diags = await diagnostics();
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});

describe("vanilla — T2.c operation-return emit", () => {
  const files = () => generateSystemFiles(source());
  const get = (m: Map<string, string>, suffix: string) =>
    m.get([...m.keys()].find((k) => k.endsWith(suffix))!)!;

  it("context fn returns a tagged result; error variant carries its fields", async () => {
    const ctx = get(await files(), "lib/api/orders.ex");
    expect(ctx).toContain(
      "def reserve_order(%Api.Orders.Order{} = record, params) when is_map(params) do",
    );
    expect(ctx).toContain('{:error, "NotFound", %{resource: record.code}}');
    // typed result spec
    expect(ctx).toContain("{:ok, term()} | {:error, binary(), map()}");
  });
});
