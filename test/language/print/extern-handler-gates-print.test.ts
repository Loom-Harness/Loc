// An `extern` handler's gates-only body survives printing: a bodyless handler
// prints `;`, a gated one prints its `requires` statements, and the printed
// form re-parses to the same gates.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import {
  isCommandHandler,
  isQueryHandler,
  type Model,
} from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseString } from "../../_helpers/index.js";

const SRC = `system S {
  subdomain M {
    context C {
      aggregate Order { code: string }
      repository Orders for Order { }
      commandHandler Place(code: string): Order id extern { requires code != "" }
      queryHandler Quote(code: string): string extern { requires true }
      commandHandler Plain(code: string): Order id extern;
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000   serves: none
}
}
`;

function handlers(model: Model) {
  return AstUtils.streamAllContents(model)
    .filter((n) => isCommandHandler(n) || isQueryHandler(n))
    .toArray()
    .map((n) => n as import("../../../src/language/generated/ast.js").CommandHandler);
}

describe("printing an extern handler", () => {
  it("keeps a gates-only body and prints a bodyless one as `;`", async () => {
    const { model, errors } = await parseString(SRC);
    expect(errors).toEqual([]);
    const printed = handlers(model).map((h) => printStructural(h));
    expect(printed[0]).toContain('requires code != ""');
    expect(printed[1]).toContain("requires true");
    expect(printed[2]).toBe("commandHandler Plain(code: string): Order id extern;");
  });

  it("re-parses to the same gates", async () => {
    const { model } = await parseString(SRC);
    const original = handlers(model);
    const reprinted = SRC.replace(
      /commandHandler Place[^\n]*/,
      printStructural(original[0]!).replace(/\n\s*/g, " "),
    );
    const { model: again, errors } = await parseString(reprinted);
    expect(errors).toEqual([]);
    expect(handlers(again)[0]!.body.map((s) => s.$type)).toEqual(["RequiresStmt"]);
  });
});
