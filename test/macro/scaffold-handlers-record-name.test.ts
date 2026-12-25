// A minted handler binds the record it works on under the aggregate's own
// name.  `unfold` writes that name into the model, so it has to be one `let`
// accepts and one the handler's parameter does not already take.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isCommandHandler, isLetStmt } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { parseString } from "../_helpers/parse.js";

const NAMES = ["Order", "DeadLetter", "Cmd", "Query", "Match", "Event"];

describe("handlers — the record a handler binds", () => {
  it("is named after its aggregate, or `record` where that word is taken", async () => {
    const { model } = await parseString(
      `context C has handlers { ${NAMES.map((n) => `aggregate ${n} has crud { code: string }`).join("\n")} }`,
      { validate: false },
    );
    const bound = Object.fromEntries(
      NAMES.map((n) => {
        const handler = [...AstUtils.streamAllContents(model)]
          .filter(isCommandHandler)
          .find((h) => h.name === `Update${n}`);
        expect(handler, `Update${n}`).toBeDefined();
        return [n, [...AstUtils.streamAllContents(handler!)].find(isLetStmt)!.name];
      }),
    );
    expect(bound).toEqual({
      Order: "order",
      DeadLetter: "deadLetter",
      Cmd: "record",
      Query: "record",
      Match: "record",
      Event: "event",
    });
  });

  it("parses again once unfolded", async () => {
    const { model } = await parseString(
      `context C has handlers { ${NAMES.map((n) => `aggregate ${n} has crud { code: string }`).join("\n")} }`,
      { validate: false },
    );
    const handlers = [...AstUtils.streamAllContents(model)].filter(isCommandHandler);
    expect(handlers.length).toBe(NAMES.length * 3);
    const { doc } = await parseString(`context D { ${handlers.map(printStructural).join("\n")} }`, {
      validate: false,
    });
    expect(doc.parseResult.parserErrors.map((e) => e.message)).toEqual([]);
  });
});
