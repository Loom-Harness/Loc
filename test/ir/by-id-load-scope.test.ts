// `byIdLoadScope`: a by-id load reads through the write scope exactly when the
// body changes the loaded row (src/ir/plan/load-scope.ts).  The booted half is
// the `workflow-read-only-load` corpus fixture.

import { describe, expect, it } from "vitest";
import { byIdLoadScope } from "../../src/ir/plan/index.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../_helpers/ir.js";

async function scopes(members: string): Promise<Record<string, string>> {
  const model = await buildLoomModel(`
context C has handlers {
  aggregate Doc has crud { name: string  open: bool  operation close() { open := false } }
  criterion Open() of Doc = this.open
  ${members}
}
language Domain { term Doc { plural: Docs } }`);
  const ctx = allContexts(model)[0]!;
  const body =
    [...ctx.commandHandlers, ...ctx.queryHandlers].find((h) => h.name === "H") ?? ctx.workflows[0]!;
  const scopeOf = byIdLoadScope(body, ctx);
  return { a: scopeOf("a"), b: scopeOf("b") };
}

describe("byIdLoadScope", () => {
  it("reads a row a workflow loads: the commands it sends load for themselves", async () => {
    expect(
      await scopes(
        "workflow W { create(x: Doc id) { let a = Doc.get(x)  if a.open { send CloseDoc { id: x } } } }",
      ),
    ).toMatchObject({ a: "read" });
  });

  it("writes the row a handler changes, and only that one", async () => {
    expect(
      await scopes(
        "command H { x: Doc id  y: Doc id }  commandHandler H(cmd: H) { let a = Doc.get(cmd.x)  let b = Doc.get(cmd.y)  if a.open { b.close() } }",
      ),
    ).toEqual({ a: "read", b: "write" });
  });

  it("writes a row the handler deletes", async () => {
    expect(
      await scopes(
        "command H { x: Doc id }  commandHandler H(cmd: H) { let a = Doc.get(cmd.x)  a.destroy() }",
      ),
    ).toMatchObject({ a: "write" });
  });

  it("writes a row that may be the one changed under a name nothing loads", async () => {
    expect(
      await scopes(
        "command H { x: Doc id }  commandHandler H(cmd: H) { let a = Doc.get(cmd.x)  let ds = Doc.all(Open())  for d in ds { d.close() } }",
      ),
    ).toMatchObject({ a: "write" });
  });

  it("reads the row a query handler answers", async () => {
    expect(
      await scopes(
        "query H { x: Doc id }  queryHandler H(q: H): string { let a = Doc.get(q.x)  return a.name }",
      ),
    ).toMatchObject({ a: "read" });
  });
});
