// The test-stub operation — `scaffoldTestStubs` in the toolkit, served as the
// `loom_scaffold_tests` agent tool and written by `ddd scaffold`.  A stub
// asserts nothing, so the model refuses it (`loom.test-verifies-without-expect`)
// until its `expect` is written; a test case that already has a test gets none.

import { describe, expect, it } from "vitest";
import { scaffoldTestStubs } from "../../src/api/index.js";
import { callTool } from "../../src/tools/catalog.js";
import { parseString } from "../_helpers/index.js";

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
  "deployable Api { platform: node  contexts: [Orders]  dataSources: [ordersState]  serves: none }";

describe("scaffoldTestStubs", () => {
  it("stubs only the test case with no executable test, against the only backend", async () => {
    const source = MODEL(ONE_BACKEND);
    const result = await scaffoldTestStubs(source);
    expect(result.ok).toBe(true);
    expect(result.stubs.map((s) => s.testCase)).toEqual(["TC-1"]);
    expect(result.stubs[0]!.patch).toMatchObject({
      op: "insert",
      target: "testCase TC-1",
      position: "after",
    });
    expect(result.source).toContain(
      'testCase TC-1 verifies AC-1 { title: "known total"  covers [ Sales.Orders.Order.total ] }\n\n' +
        'test e2e "TC-1: known total" against Api verifies TC-1 {\n' +
        "  // AC-1: Totals add up\n" +
        "  // TC-1: known total\n" +
        "  // Write the expect(…) that shows this holds.\n" +
        "}\n" +
        "testCase TC-2",
    );
    // The existing test is untouched.
    expect(result.source).toContain('test "a total is kept" verifies TC-2 { expect(');
  });

  it("writes a stub the model refuses until its expect is written", async () => {
    const result = await scaffoldTestStubs(MODEL(ONE_BACKEND));
    const { errors } = await parseString(result.source);
    expect(errors).toEqual([
      expect.stringContaining('test "TC-1: known total" verifies TC-1 but asserts nothing'),
    ]);
  });

  it("asks for an explicit deployable when the model has more than one backend", async () => {
    const source = MODEL(
      `${ONE_BACKEND}\n  deployable Api2 { platform: node  contexts: [Orders]  dataSources: [ordersState]  serves: none }`,
    );
    const result = await scaffoldTestStubs(source);
    expect(result).toMatchObject({ ok: false, source, stubs: [] });
    expect(result.reason).toContain("name the one the stubs run against with --against");
    const chosen = await scaffoldTestStubs(source, { against: "Api2" });
    expect(chosen.source).toContain("against Api2 verifies TC-1");
  });

  it("is served as the loom_scaffold_tests agent tool", async () => {
    const result = (await callTool("loom_scaffold_tests", { source: MODEL(ONE_BACKEND) })) as {
      ok: boolean;
      stubs: { testCase: string }[];
    };
    expect(result.ok).toBe(true);
    expect(result.stubs.map((s) => s.testCase)).toEqual(["TC-1"]);
  });
});
