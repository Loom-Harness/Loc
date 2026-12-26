// `loom.contract-name-taken`: a value object or enum may not take the name of
// a component the generator derives for the API contract.

import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const model = (type: string, field = "string") => `
system S {
  subdomain D {
    context C has handlers {
      ${type}
      error Closed { why: string }
      event Gone { h: H id }
      channel Feed { carries: Gone  delivery: queue  retention: work }
      aggregate H has crud {
        f: ${field}
        contains lines: Line[]
        entity Line { n: int }
        operation go() { emit Gone { h: id } }
        operation close(why: string): H or Closed { fail Closed { why: why } }
      }
      workflow W { h: H id  create(e: Gone) by e.h { h := e.h } }
      projection Seen keyed by h { h: H id  n: int  on(e: Gone) { n += 1 } }
    }
  }
  api A has routes(of: D) { httpStatus Closed -> 409 }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [s], serves: A, port: 4000 }
}
language D { term H { plural: Hs } term Line { plural: Lines } term W { plural: Ws } term Seen { plural: Seens } }`;

const errors = async (source: string): Promise<string[]> =>
  (await validate(source)).diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

describe("loom.contract-name-taken", () => {
  it("accepts the model the cases vary", async () => {
    expect(await errors(model("", "string"))).toEqual([]);
  });

  it.each([
    "CreateHRequest",
    "UpdateHRequest",
    "CloseHRequest",
    "CreateHResponse",
    "HPaged",
    "HListResponse",
    "WInstanceResponse",
    "WInstanceListResponse",
    "SeenResponse",
    "SeenListResponse",
    "HOrClosedSuccess",
    "ClosedProblem",
  ])("refuses a value object and an enum named %s", async (name) => {
    expect(await errors(model(`valueObject ${name} { x: int }`, name))).toEqual([
      "loom.contract-name-taken",
    ]);
    expect(await errors(model(`enum ${name} { Red }`, name))).toEqual(["loom.contract-name-taken"]);
  });

  it.each([
    "HRepository",
    "WState",
    "HRow",
    "SeenRow",
  ])("accepts %s, a name only the generated code uses", async (name) => {
    expect(await errors(model(`valueObject ${name} { x: int }`, name))).toEqual([]);
  });

  it("refuses an aggregate that takes the name of a part's response record", async () => {
    expect(await errors(model("aggregate LineResponse has crud { n: int }"))).toContain(
      "loom.scaffold-name-taken",
    );
  });
});
