// A bare number sent to an api takes the type the operation declares (`sentNumbers`,
// src/ir/lower/lower-expr.ts).  The slots of the domain are the corpus fixture
// `number-slots`; a page's call is compiled by no fixture, so its literal is read here.

import { expect, it } from "vitest";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { ExprIR } from "../../src/ir/types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../src/ir/util/walk.js";
import { parseString } from "../_helpers/parse.js";

const model = (arg: string) => `system S {
  subdomain D { context C has handlers {
    aggregate Bill has crud { total: money  operation set(to: money, n: int) { total := to } }
  } }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web { page P(id: Bill id) {
    route: "/p/:id"
    state { bad: bool = false }
    action go() { match await A.setBill(id: id, to: ${arg}, n: 4) { Ok => bad := false else => bad := true } }
    body: Button { "Go", onClick: go }
  } }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
  deployable w { platform: web, targets: d, ui: Web { A: d }, port: 3000, design: shadcn }
}
language L { term Bill { plural: Bills } }`;

it.each([
  ["5", "5"],
  ["1.5", "1.5"],
  ["-5", "-5"],
])("a page sends %s as a money", async (arg, value) => {
  const { model: ast, errors } = await parseString(model(arg));
  expect(errors).toEqual([]);
  const go = lowerModel(ast).systems[0]!.uis[0]!.pages[0]!.actions![0]!;
  const sent: ExprIR[] = [];
  for (const s of go.body)
    walkStmtExprsDeep(s, (e) =>
      walkExprDeep(e, (x) => {
        if (x.kind === "call" && x.callKind === "page-api-op") sent.push(...x.args.slice(1));
      }),
    );
  expect(sent.slice(0, 2)).toMatchObject([
    { kind: "literal", lit: "money", value },
    { kind: "literal", lit: "int", value: "4" },
  ]);
});
