import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel as build } from "../_helpers/index.js";

const SOURCE = `
  requirement US-001 { type: UserStory  title: "User can log in"  status: InProgress }
  requirement AC-001 parent US-001 { type: AcceptanceCriteria  title: "Valid credentials" }
  requirement US-002 { type: UserStory  title: "Uncovered story" }

  system Shop {
    subdomain Identity {
      context Auth {
        aggregate LoginSession {
          operation start() {}
          operation fail() {}
          test "start works" verifies TC-001 { expect(1 + 1).toBe(2) }
        }
      }
    }
    storage pg { type: postgres }
    resource authState { for: Auth, kind: state, use: pg }
    deployable AuthApi { platform: node  contexts: [Auth]  dataSources: [authState]  serves: none }
  }

  solution SOL-001 for US-001 {
    title: "Login via aggregate"
    entitles [ Identity.Auth.LoginSession.start, AuthApi ]
  }

  testCase TC-001 verifies AC-001 {
    title: "Successful login"
    covers [ Identity.Auth.LoginSession.start ]
  }
`;

describe("traceability IR", () => {
  it("lowers requirements / solutions / testCases", async () => {
    const loom = await build(SOURCE);
    expect(loom.requirements.map((r) => r.id).sort()).toEqual(["AC-001", "US-001", "US-002"]);
    expect(loom.requirements.find((r) => r.id === "AC-001")?.parentId).toBe("US-001");
    expect(loom.requirements.find((r) => r.id === "US-001")?.status).toBe("InProgress");

    const sol = loom.solutions[0]!;
    expect(sol.id).toBe("SOL-001");
    expect(sol.forRequirement).toBe("US-001");
    expect(sol.entitles).toEqual([
      { qualifiedName: "Identity.Auth.LoginSession.start", kind: "operation" },
      { qualifiedName: "AuthApi", kind: "deployable" },
    ]);

    const tc = loom.testCases[0]!;
    expect(tc.verifies).toBe("AC-001");
    expect(tc.covers).toEqual([
      { qualifiedName: "Identity.Auth.LoginSession.start", kind: "operation" },
    ]);
  });

  it("computes the traceability index", async () => {
    const t = (await build(SOURCE)).traceability!;
    expect(t).toBeDefined();

    // Hierarchy.
    expect(t.childrenOf["US-001"]).toEqual(["AC-001"]);

    // A test on a child requirement rolls up to the parent.
    expect(t.testsByRequirement["US-001"]).toEqual(["TC-001"]);
    expect(t.testsByRequirement["AC-001"]).toEqual(["TC-001"]);
    expect(t.testsByRequirement["US-002"]).toEqual([]);

    // Solution completeness.
    expect(t.solutionByRequirement["US-001"]).toBe("SOL-001");
    expect(t.solutionByRequirement["US-002"]).toBeNull();

    // Code coverage — `start` is covered, `AuthApi` is entitled-but-untested.
    expect(t.testsByCodeElement["Identity.Auth.LoginSession.start"]).toEqual(["TC-001"]);
    expect(t.testsByCodeElement.AuthApi).toBeUndefined();
    expect(t.codeElements.AuthApi).toBe("deployable");

    // Executable-test back-link reaches the covered code element.
    expect(t.execTestsByTestCase["TC-001"]).toEqual(["start works"]);
    expect(t.execTestsByCodeElement["Identity.Auth.LoginSession.start"]).toEqual(["start works"]);
  });

  it("emits .loom documentation artifacts", async () => {
    const files = await generateSystemFiles(SOURCE);
    for (const p of [
      "docs/traceability.md",
      "docs/coverage.md",
      "docs/gaps.md",
      "docs/traceability-matrix.md",
      "docs/diagrams/traceability.mmd",
      "docs/traceability.json",
    ]) {
      expect(files.has(p), `missing ${p}`).toBe(true);
    }

    expect(files.get("docs/coverage.md")).toContain(
      "Overall: **50%** (1/2 referenced code elements covered",
    );
    expect(files.get("docs/gaps.md")).toContain("`AuthApi` (deployable)");
    expect(files.get("docs/gaps.md")).toContain("`US-002` — Uncovered story");

    const json = JSON.parse(files.get("docs/traceability.json")!);
    expect(json.summary.codeCoverage).toEqual({ covered: 1, total: 2 });
    expect(json.summary.requirementCoverage).toEqual({ covered: 2, total: 3 });

    // Mermaid: each code node defined exactly once even when both
    // entitled and covered.
    const mmd = files.get("docs/diagrams/traceability.mmd")!;
    const defs = mmd.match(/Identity\.Auth\.LoginSession\.start/g) ?? [];
    // node defined exactly once; edges reference it by node id
    expect(defs.length).toBe(1);
    expect(mmd).toContain("-->|entitles|");
    expect(mmd).toContain("-.->|covers|");
  });

  it("emits no traceability artifacts when none are declared", async () => {
    const files = await generateSystemFiles(
      `system S { subdomain M { context C { aggregate A { name: string } repository As for A {} } } storage pg { type: postgres } resource cState { for: C, kind: state, use: pg } deployable D { platform: node  contexts: [C]  dataSources: [cState]   serves: none
} }`,
    );
    expect([...files.keys()].some((k) => k.startsWith("docs/traceability"))).toBe(false);
    expect(files.has("docs/coverage.md")).toBe(false);
  });

  it("traces named members and renders the requirement's long-form body", async () => {
    const source = `
      requirement US-1 {
        type: UserStory
        title: "Orders keep a total"
        description: "The total is
        the sum of the lines."
        rationale: "Finance reads it"
        source: ["https://tracker.example/T-1"]
        owner: "sales-team"
        tags: [orders, mvp]
      }
      requirement NFR-1 parent US-1 { type: Constraint  title: "Totals are never negative" }
      system Shop {
        subdomain Sales {
          context Orders {
            aggregate Order with crudish {
              total: int
              invariant nonNegative: total >= 0
            }
            repository Orders for Order {}
          }
        }
        ui Admin { page Home { title: "Home" } }
        storage pg { type: postgres }
        resource ordersState { for: Orders, kind: state, use: pg }
        deployable Api { platform: node  contexts: [Orders]  dataSources: [ordersState]  serves: none }
      }
      testCase TC-1 verifies NFR-1 {
        covers [ Sales.Orders.Order.total, Sales.Orders.Order.nonNegative, Admin.Home ]
      }
    `;
    const loom = await build(source);
    expect(loom.requirements.find((r) => r.id === "NFR-1")?.type).toBe("Constraint");
    expect(loom.requirements.find((r) => r.id === "US-1")).toMatchObject({
      rationale: "Finance reads it",
      source: ["https://tracker.example/T-1"],
      owner: "sales-team",
      tags: ["orders", "mvp"],
    });
    expect(loom.testCases[0]!.covers).toEqual([
      { qualifiedName: "Sales.Orders.Order.total", kind: "field" },
      { qualifiedName: "Sales.Orders.Order.nonNegative", kind: "invariant" },
      { qualifiedName: "Admin.Home", kind: "page" },
    ]);

    const files = await generateSystemFiles(source);
    const doc = files.get("docs/traceability.md")!;
    expect(doc).toContain("### US-1 — Orders keep a total");
    expect(doc).toContain("- tags: `orders`, `mvp`");
    expect(doc).toContain("The total is\nthe sum of the lines.");
    expect(doc).toContain("- `Sales.Orders.Order.nonNegative` (invariant)");
    expect(files.get("docs/coverage.md")).toContain("| `Admin.Home` | page | 1 | ✅ |");
    const json = JSON.parse(files.get("docs/traceability.json")!);
    expect(json.requirements.find((r: { id: string }) => r.id === "US-1").owner).toBe("sales-team");
    expect(json.index.codeElements["Sales.Orders.Order.total"]).toBe("field");
  });

  it("reports entitled code per requirement: another requirement's test does not clear it", async () => {
    const source = `
      requirement US-1 { type: UserStory  title: "Orders keep a total" }
      requirement AC-1 parent US-1 { type: AcceptanceCriteria  title: "Totals add up" }
      requirement US-2 { type: UserStory  title: "Orders ship" }
      system Shop {
        subdomain Sales {
          context Orders {
            aggregate Order with crudish {
              total: int
              operation ship() { total := total + 1 }
            }
            repository Orders for Order {}
          }
        }
        storage pg { type: postgres }
        resource ordersState { for: Orders, kind: state, use: pg }
        deployable Api { platform: node  contexts: [Orders]  dataSources: [ordersState]  serves: none }
      }
      solution S-1 for US-1 { entitles [ Sales.Orders.Order.total, Sales.Orders.Order.ship ] }
      solution S-2 for US-2 { entitles [ Sales.Orders.Order.ship ] }
      testCase TC-1 verifies AC-1 { covers [ Sales.Orders.Order.total ] }
      testCase TC-2 verifies US-2 { covers [ Sales.Orders.Order.ship ] }
    `;
    const t = (await build(source)).traceability!;
    // TC-2 covers `ship` but verifies US-2, so US-1's entitlement stays open;
    // TC-1 verifies a child of US-1, so it clears `total`.
    expect(t.untestedEntitlements).toEqual([
      {
        requirement: "US-1",
        solution: "S-1",
        target: "Sales.Orders.Order.ship",
        kind: "operation",
      },
    ]);
    const files = await generateSystemFiles(source);
    expect(files.get("docs/gaps.md")).toContain(
      "| `US-1` | `S-1` | `Sales.Orders.Order.ship` (operation) |",
    );
    expect(files.get("docs/coverage.md")).toContain("| `S-1` | `US-1` | 1/2 | 50% |");
    const json = JSON.parse(files.get("docs/traceability.json")!);
    expect(json.index.untestedEntitlements).toHaveLength(1);
  });
});
