// `bytes(max: N)` and a `send` route's binding block survive printing: the
// maximum keeps its spelling (named or positional), and the block keeps its
// `raw body` and `header "…"` entries.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isApi, isPayloadDecl } from "../../../src/language/generated/ast.js";
import { printStructural } from "../../../src/language/print/index.js";
import { parseString } from "../../_helpers/index.js";

const SRC = `system S {
  subdomain M {
    context C with scaffoldHandlers {
      command Hook { payload: bytes(max: 1024)  extra: bytes(16)?  signature: string }
      commandHandler OnHook(cmd: Hook): string extern { requires true }
    }
  }
  api A with scaffoldApi(of: M) {
    route POST "/hooks" send C.Hook { payload: raw body, signature: header "X-Sig" }
  }
}
`;

describe("printing bytes and a route binding block", () => {
  it("round-trips the maximum and the block", async () => {
    const { model, errors } = await parseString(SRC);
    expect(errors).toEqual([]);
    const nodes = AstUtils.streamAllContents(model).toArray();
    const record = printStructural(nodes.find(isPayloadDecl)!);
    expect(record).toContain("payload: bytes(max: 1024)");
    expect(record).toContain("extra: bytes(16)?");
    const api = printStructural(nodes.find(isApi)!);
    expect(api).toContain(
      'route POST "/hooks" send C.Hook { payload: raw body, signature: header "X-Sig" }',
    );
  });
});
