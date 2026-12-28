// The requirement property bag (`type`, `title`, `status`, `priority` and
// the long-form `description`, `rationale`, `source`, `owner`, `tags`), the
// `Quality` / `Constraint` types, and the rule that a `covers` / `entitles`
// name points at exactly one declaration.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/index.js";

const SYSTEM = `
system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order is optimisticallyConcurrent {
        total: int
        create(total: int) { precondition ship: total > 0 }
        operation ship() { total := total + 1 }
      }
    }
  }
}`;

describe("requirement long-form body", () => {
  it("accepts the five long-form keys and the Quality / Constraint types", async () => {
    const { errors } = await parseString(`
      requirement US-1 {
        type: UserStory
        title: "User can log in"
        description: "First line.

        Second paragraph."
        rationale: "Self-service replaces the support desk"
        source: ["https://tracker.example/T-112", "workshop 2026-11-03"]
        owner: "identity-team"
        tags: [auth, mvp]
      }
      requirement NFR-1 { type: Quality  title: "Pages answer in 200 ms"  source: "SLA v2" }
      requirement NFR-2 { type: Constraint  title: "Card numbers need billing.read"  tags: ["pci"] }
    `);
    expect(errors).toEqual([]);
  });

  it("still refuses an unknown key", async () => {
    const { errors } = await parseString(`
      requirement US-1 { type: UserStory  title: "t"  concerns: "x" }
    `);
    expect(errors.some((e) => /Unknown requirement property 'concerns'/.test(e))).toBe(true);
  });

  it.each([
    ["rationale: 3", /requirement rationale must be a string literal/],
    ["owner: team", /requirement owner must be a string literal/],
    ['description: ["a"]', /requirement description must be a string literal/],
    ["source: [1, 2]", /requirement source must be a string or a list of strings/],
    ["source: []", /requirement source must be a string or a list of strings/],
    ["tags: auth", /requirement tags must be a list of names or strings/],
    ["tags: [1]", /requirement tags must be a list of names or strings/],
  ])("refuses %s", async (prop, message) => {
    const { errors } = await parseString(`
      requirement US-1 { type: UserStory  title: "t"  ${prop} }
    `);
    expect(errors.some((e) => message.test(e))).toBe(true);
  });
});

describe("traceability targets", () => {
  it("resolves a field and an operation", async () => {
    const { errors } =
      await parseString(`${SYSTEM.replace("precondition ship", "precondition positive")}
      requirement US-1 { type: UserStory  title: "t" }
      testCase TC-1 verifies US-1 {
        covers: [ Sales.Orders.Order.total, Sales.Orders.Order.ship, Sales.Orders.Order.positive ]
      }
    `);
    expect(errors).toEqual([]);
  });

  it("refuses a name two declarations export", async () => {
    const { errors } = await parseString(`${SYSTEM}
      requirement US-1 { type: UserStory  title: "t" }
      testCase TC-1 verifies US-1 { covers: [ Sales.Orders.Order.ship ] }
    `);
    expect(errors.some((e) => /'Sales.Orders.Order.ship' names 2 declarations/.test(e))).toBe(true);
  });

  it("does not export an unnamed invariant under its aggregate's name", async () => {
    const { errors } =
      await parseString(`${SYSTEM.replace("total: int", "total: int\n        invariant total >= 0")}
      requirement US-1 { type: UserStory  title: "t" }
      testCase TC-1 verifies US-1 { covers: [ Sales.Orders.Order ] }
    `);
    expect(errors).toEqual([]);
  });
});
