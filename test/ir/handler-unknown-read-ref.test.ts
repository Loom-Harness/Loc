// `<Agg>.all(<Ref>)` in a handler body must name a criterion or retrieval: any
// other reference lowers to a run of a retrieval that no repository declares.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { diagCodes } from "../_helpers/diagnostics.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const source = (arg: string) => `
context C {
  aggregate Order has crud { code: string }
  criterion Coded of Order = code != ""
  command Pay { token: string }
  commandHandler Pay(cmd: Pay): string {
    let found = Order.all(${arg})
    for o in found { let c = o.code }
    return "x"
  }
}`;

async function errors(arg: string): Promise<string[]> {
  const diags = validateLoomModel(await buildLoomModel(source(arg)));
  return diagCodes(diags.filter((d) => d.severity === "error"));
}

describe("a handler read through a reference", () => {
  it("refuses a name nothing declares", async () => {
    expect(await errors("Nonsense")).toEqual(["loom.workflow-run-unknown-retrieval"]);
  });

  it("refuses an aggregate called like a criterion", async () => {
    const { diagnostics } = await parseString(source("Order()"));
    expect(diagnostics.filter((d) => d.severity === 1).map((d) => d.code)).toEqual([
      "loom.unknown-name",
    ]);
  });

  it("admits a criterion", async () => {
    expect(await errors("Coded")).toEqual([]);
  });
});
