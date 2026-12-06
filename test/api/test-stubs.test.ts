// `planTestStubs` — the `test e2e` stub `ddd scaffold` writes after each test
// case that has no executable test.  A stub asserts nothing, so the model
// refuses it (`loom.test-verifies-without-expect`) until its `expect` is
// written; a test case that already has a test gets none.

import { describe, expect, it } from "vitest";
import { planTestStubs, type TestStubInsertion } from "../../src/api/test-stubs.js";
import { buildLoomModel, parseString } from "../_helpers/index.js";

const MODEL = (deployables: string) => `
requirement US-1 { type: UserStory  title: "Orders keep a total" }
requirement AC-1 parent US-1 { type: AcceptanceCriteria  title: "Totals add up" }
system Shop {
  subdomain Sales { context Orders {
    aggregate Order with crudish {
      total: int
      test "a total is kept" verifies TC-2 { expect(Order.create(total: 1).total).toBe(1) }
    }
    repository Orders for Order {}
  } }
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg }
  ${deployables}
}
testCase TC-1 verifies AC-1 { title: "known total"  covers [ Sales.Orders.Order.total ] }
testCase TC-2 verifies AC-1 { covers [ Sales.Orders.Order ] }
`;

const ONE_BACKEND =
  "deployable Api { platform: node  contexts: [Orders]  dataSources: [ordersState] }";

function apply(source: string, insertions: TestStubInsertion[]): string {
  let out = source;
  for (const ins of [...insertions].sort((a, b) => b.offset - a.offset)) {
    out = out.slice(0, ins.offset) + ins.text + out.slice(ins.offset);
  }
  return out;
}

describe("planTestStubs", () => {
  it("stubs only the test case with no executable test, against the only backend", async () => {
    const source = MODEL(ONE_BACKEND);
    const plan = planTestStubs(await buildLoomModel(source), new Map([["m.ddd", source]]));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.insertions.map((i) => i.testCase)).toEqual(["TC-1"]);
    const out = apply(source, plan.insertions);
    expect(out).toContain(
      'testCase TC-1 verifies AC-1 { title: "known total"  covers [ Sales.Orders.Order.total ] }\n\n' +
        'test e2e "TC-1: known total" against Api verifies TC-1 {\n' +
        "  // AC-1: Totals add up\n" +
        "  // TC-1: known total\n" +
        "  // Write the expect(…) that shows this holds.\n" +
        "}\n\n" +
        "testCase TC-2",
    );
    // The existing test is untouched.
    expect(out).toContain('test "a total is kept" verifies TC-2 { expect(');
  });

  it("writes a stub the model refuses until its expect is written", async () => {
    const source = MODEL(ONE_BACKEND);
    const plan = planTestStubs(await buildLoomModel(source), new Map([["m.ddd", source]]));
    if (!plan.ok) throw new Error(plan.reason);
    const { errors } = await parseString(apply(source, plan.insertions));
    expect(errors).toEqual([
      expect.stringContaining('test "TC-1: known total" verifies TC-1 but asserts nothing'),
    ]);
  });

  it("asks for --against when the model has more than one backend", async () => {
    const source = MODEL(
      `${ONE_BACKEND}\n  deployable Api2 { platform: node  contexts: [Orders]  dataSources: [ordersState] }`,
    );
    const loom = await buildLoomModel(source);
    const plan = planTestStubs(loom, new Map([["m.ddd", source]]));
    expect(plan).toEqual({
      ok: false,
      reason: expect.stringContaining("name the one the stubs run against with --against"),
    });
    const chosen = planTestStubs(loom, new Map([["m.ddd", source]]), "Api2");
    expect(chosen.ok && chosen.insertions[0]!.text).toContain("against Api2 verifies TC-1");
  });
});
