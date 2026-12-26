// `return match` in a union-returning operation: refused unless exhaustive.
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { diagCodes } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";

async function validateString(src: string) {
  const { model } = await parseString(src, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

const SRC = (ret: string) => `
system S { subdomain D { context C {
  payload Held { reason: string }
  aggregate Order is optimisticallyConcurrent, has crud {
    code: string
    operation decide(kind: string): Order or Held {
      ${ret}
    }
  }
} } }`;

describe("loom.union-return-match-nonexhaustive", () => {
  it("fires on a predicate match without else", async () => {
    const d = await validateString(SRC(`return match { kind == "x" => Held { reason: code } }`));
    expect(diagCodes(d)).toContain("loom.union-return-match-nonexhaustive");
  });
  it("is silent with an else", async () => {
    const d = await validateString(
      SRC(`return match { kind == "x" => Held { reason: code }, else => this }`),
    );
    expect(diagCodes(d)).not.toContain("loom.union-return-match-nonexhaustive");
  });
  it("fires on a nested match without else", async () => {
    const d = await validateString(
      SRC(`return match { kind == "x" => match { kind == "y" => this }, else => this }`),
    );
    expect(diagCodes(d)).toContain("loom.union-return-match-nonexhaustive");
  });
  it("fires on an arm whose variant cannot be told", async () => {
    const d = await validateString(
      SRC(`return match { kind == "x" => 3, else => Held { reason: code } }`),
    );
    expect(diagCodes(d)).toContain("loom.union-return-match-nonexhaustive");
  });
});

// A routed handler's answered value is tagged the same way.
const HANDLER = (ret: string) => `
system S { subdomain D { context C has handlers {
  payload Held { reason: string }
  error Rejected { reason: string }
  payload Other { reason: string }
  query Q { kind: string }
  queryHandler Q(q: Q): string or Held or Rejected {
    ${ret}
  }
} } }`;

describe("loom.union-return-match-nonexhaustive — handlers", () => {
  it.each([
    ["without else", `return match { kind == "x" => Held { reason: kind } }`],
    [
      "with an arm outside the union",
      `return match { kind == "x" => Other { reason: kind }, else => kind }`,
    ],
  ])("fires on a match %s", async (_what, ret) => {
    expect(diagCodes(await validateString(HANDLER(ret)))).toContain(
      "loom.union-return-match-nonexhaustive",
    );
  });
  it("is silent on a nested, fully tagged match", async () => {
    const d = await validateString(
      HANDLER(`return match {
        kind == "x" => match { kind == "y" => Held { reason: kind }, else => kind },
        else => kind
      }`),
    );
    expect(diagCodes(d)).not.toContain("loom.union-return-match-nonexhaustive");
  });
});

// A `function` block body answers with `return` too.
describe("loom.union-return-match-nonexhaustive — function bodies", () => {
  it("fires in an aggregate's function", async () => {
    const d = await validateString(`
system S { subdomain D { context C {
  error Rejected { reason: string }
  error Missing { reason: string }
  aggregate Order has crud {
    code: string
    function decide(kind: string): Rejected or Missing {
      return match { kind == "x" => Rejected { reason: code } }
    }
  }
} } }`);
    expect(diagCodes(d)).toContain("loom.union-return-match-nonexhaustive");
  });
});
