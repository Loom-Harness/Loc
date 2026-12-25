// Gate for D-FINDDECL-REMOVED (docs/decisions).
// There is no `find` declaration: an aggregate is read through its own name, so
// a `find` in a body is a parse error at the `find`, naming what reads instead.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const DECLARATIONS = ["find byCode(c: string): Order? where this.code == c", "find all(): Order[]"];

describe("a `find` declaration does not parse", () => {
  it.each(DECLARATIONS)("%s", async (decl) => {
    const { errors } = await parseString(
      `context A {\n  aggregate Order {\n    code: string\n    ${decl}\n  }\n}`,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^4:5 There is no `find` declaration/);
  });
});
