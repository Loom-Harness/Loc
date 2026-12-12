// `scaffoldHandlers` over an operation gated by a repository-reading `exists`:
// no `can<Op><Agg>` permission-query handler is minted for it, because a handler
// body cannot call a guarded operation (`loom.exists-outside-query`).  The
// derived `can_<op>` probe keeps serving it.

import { readFileSync } from "node:fs";
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isCommandHandler, isQueryHandler } from "../../src/language/generated/ast.js";
import { lspCodes } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const BASE = readFileSync("test/fixtures/corpus/scaffold-handlers-or-e.ddd", "utf8").replace(
  "__PLATFORM__",
  platformSource("node"),
);
const GATED = BASE.replace(
  "        operation close(): Order or Unsettled {",
  "        operation bump() when paid >= 0 { requires !exists Order as o where o.paid > 100  paid := paid + 1 }\n        operation close(): Order or Unsettled {",
);

const names = async (src: string) => {
  const { model } = await parseString(src, { validate: false });
  return [...AstUtils.streamAllContents(model)]
    .filter((n) => isCommandHandler(n) || isQueryHandler(n))
    .map((n) => (n as { name: string }).name);
};

describe("scaffoldHandlers over an exists-gated operation", () => {
  it("mints no permission query for it", async () => {
    expect(GATED).not.toBe(BASE);
    expect(await names(GATED)).not.toContain("canBumpOrder");
  });

  it("validates clean", async () => {
    const { diagnostics } = await parseString(GATED, { validate: true });
    expect(lspCodes(diagnostics)).not.toContain("loom.exists-outside-query");
  });
});
