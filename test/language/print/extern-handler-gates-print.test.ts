// An `extern` handler's header gates survive printing: a bodyless handler
// prints `;`, a gated one prints its `requires` clauses before `extern`, and
// the printed form re-parses to the same gates.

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
    context C has handlers {
      aggregate Order is optimisticallyConcurrent { code: string }
      command Place { code: string }
      commandHandler Place(cmd: Place): Order id extern requires cmd.code != "";
      query Quote { code: string }
      queryHandler Quote(q: Quote): string extern requires true;
      command Plain { code: string }
      commandHandler Plain(cmd: Plain): Order id extern;
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none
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
  it("prints the header gates before `extern` and a bodyless handler as `;`", async () => {
    const { model, errors } = await parseString(SRC);
    expect(errors).toEqual([]);
    const printed = handlers(model).map((h) => printStructural(h));
    expect(printed[0]).toBe(
      'command Place { code: string }  commandHandler Place(cmd: Place): Order id extern requires cmd.code != "";',
    );
    expect(printed[1]).toBe(
      "query Quote { code: string }  queryHandler Quote(q: Quote): string extern requires true;",
    );
    expect(printed[2]).toBe(
      "command Plain { code: string }  commandHandler Plain(cmd: Plain): Order id extern;",
    );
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
    expect(handlers(again)[0]!.gates).toHaveLength(1);
    expect(handlers(again)[0]!.body).toEqual([]);
  });
});
