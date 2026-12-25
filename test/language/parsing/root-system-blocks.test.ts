// A block of a system may stand at the root of a project's file, where it folds
// into the project's one system (docs/language-reference/02-systems-and-topology.md).
// For every kind the grammar admits in both places, a model lowers to the same
// system wherever the block stands.

import { describe, expect, it } from "vitest";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { DddAstReflection } from "../../../src/language/generated/ast.js";
import { parseString } from "../../_helpers/parse.js";

/** One block of each kind. */
const BLOCKS: Record<string, string> = {
  UserBlock: "user { id: string  role: string }",
  AuthBlock:
    'auth { enforcement: opt  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") } }',
  ThemeBlock: 'theme { primary: "#123456" }',
  Capability: "capability named { name: string }",
  FunctionDecl: "function twice(n: int): int = n * 2",
  Subdomain:
    "subdomain Sales { context Orders has handlers { aggregate Order is named has crud { qty: int  derived pair: int = twice(qty) }  event Placed { order: Order id }  channel Feed { carries: Placed  delivery: broadcast  retention: ephemeral } } }",
  BoundedContext: "context Notes has handlers { aggregate Note has crud { text: string } }",
  Api: "api SalesApi has routes(of: Sales)",
  Storage: "storage pg { type: postgres }",
  Resource: "resource orders { for: Orders, kind: state, use: pg }",
  ChannelSource: "channelSource feed { for: Feed, use: bus }",
  Ui: 'ui Web { page Home { route: "/"  body: Stack { } } }',
  Deployable:
    "deployable api { platform: node  contexts: [Orders]  dataSources: [orders]  channels: [feed]  serves: SalesApi  port: 3000  auth: required }",
  TestE2E: 'test e2e "lists" against api { expect(SalesApi.listOrders().total).toBe(0) }',
};

const reflection = new DddAstReflection();
const kindsOf = (union: string) => new Set(reflection.getAllSubTypes(union));

/** The lowered model without its source positions. */
async function lowered(source: string): Promise<unknown> {
  const { model, parserErrors = [] } = (await parseString(source, {
    validate: false,
  })) as { model: Parameters<typeof lowerModel>[0]; parserErrors?: unknown[] };
  expect(parserErrors).toEqual([]);
  return JSON.parse(
    JSON.stringify(lowerModel(model), (key, value) => (key === "origin" ? undefined : value)),
  );
}

describe("a system's block at the root of a file", () => {
  it("has an example for every kind the grammar admits in both places", () => {
    const both = [...kindsOf("ModelMember")].filter(
      (k) => kindsOf("SystemMember").has(k) && k !== "SystemMember",
    );
    expect(Object.keys(BLOCKS).sort()).toEqual(both.sort());
  });

  const inside = (kinds: string[]) => kinds.map((k) => `  ${BLOCKS[k]}`).join("\n");
  const all = Object.keys(BLOCKS);
  for (const kind of all) {
    it(`${kind} lowers as inside the system`, async () => {
      const bus = "  storage bus { type: redis }";
      const rest = all.filter((k) => k !== kind);
      const whole = await lowered(`system S {\n${bus}\n${inside([...rest, kind])}\n}`);
      const split = await lowered(`system S {\n${bus}\n${inside(rest)}\n}\n${BLOCKS[kind]}`);
      expect(split).toEqual(whole);
      expect(await lowered(`system S {\n${bus}\n${inside(rest)}\n}`)).not.toEqual(whole);
    });
  }
});
