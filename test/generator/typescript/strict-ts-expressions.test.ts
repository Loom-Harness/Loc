// Two expressions TypeScript's checker refuses in their naive spelling, though
// they run correctly: asking a literal list for a member of the wider enum
// (`includes` takes only the union of the members written), and ordering a
// `string?` / `datetime?`.  A compile-only claim: the behaviour is asserted in
// `test/behavioral/node-data-safety.ddd`, whose boot does not typecheck.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system S {
  subdomain M { context C has handlers {
    enum Kind { Start, Action, End }
    aggregate Flow has crud {
      kind: Kind
      note: string?
      other: string?
      derived edge: bool = [Start, End].contains(kind)
      derived after: bool = note > other
    }
  } }
  api A has routes(of: M)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable d { platform: node  contexts: [C]  dataSources: [st]  serves: A  port: 3000 }
}`;

describe("expressions strict TypeScript accepts", () => {
  it("compares against a literal list's members and guards an absent ordering", async () => {
    const files = await generateSystemFiles(SRC);
    const flow = [...files].find(([p]) => p.endsWith("/flow.ts"))![1];
    expect(flow).toContain(".some((item) => item === this._kind)");
    expect(flow).not.toContain(".includes(this._kind)");
    expect(flow).toContain("left !== null && right !== null && left > right");
  });
});
