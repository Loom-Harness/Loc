// `routes` sends a workflow's start the record its `create` catches.  A
// `command` written at the root of the project is visible in every context, so
// the start sends that record, as for one written in the context; only a
// parameter list gets the implicit `Start<W>`.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { validate } from "../../src/api/index.js";
import { isRoute } from "../../src/language/generated/ast.js";
import { parseString } from "../_helpers/parse.js";

const COMMAND = "command Ping { note: string }";

const model = (atRoot: string, inContext: string) => `
${atRoot}
system M { subdomain D { context C has handlers {
  ${inContext}
  aggregate Item has crud { name: string }
  workflow Flow { create(c: Ping) { send CreateItemCommand { name: c.note } } } } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 } }`;

async function errors(src: string): Promise<string[]> {
  const report = await validate(src);
  return report.diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
}

/** The record the workflow's start route sends. */
async function startRecord(src: string): Promise<string | undefined> {
  const { model: ast } = await parseString(src, { validate: false });
  return [...AstUtils.streamAllContents(ast)]
    .filter(isRoute)
    .find((r) => r.method === "POST" && r.path === "/workflows/flow")?.sends?.record;
}

describe("a workflow start over a `command` record", () => {
  it.each([
    ["at the root", COMMAND, ""],
    ["in the context", "", COMMAND],
  ])("sends one written %s", async (_, atRoot, inContext) => {
    expect(await startRecord(model(atRoot, inContext))).toBe("Ping");
    expect(await errors(model(atRoot, inContext))).toEqual([]);
  });

  it("does not take a context's other declaration of the name for the root command", async () => {
    const src = model(COMMAND, "valueObject Ping { note: string }");
    expect(await startRecord(src)).toBe("StartFlow");
  });
});
