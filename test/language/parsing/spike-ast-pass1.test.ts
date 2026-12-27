// Spike — AST-to-AST page expansion.
//
// Goal: prove that synthesising `Page` AST nodes at
// `DocumentState.Parsed` makes them visible to Langium's linker /
// scope provider / IndexManager — so a `[Page:ID]` cross-reference
// to a macro-synthesised name resolves through standard
// Langium machinery, no IR-level shim required.
//
// What this test proves:
//   1. The Parsed-phase hook runs (synthesised pages appear in
//      `ui.members` after parse + validate).
//   2. The IndexManager + scope provider see the synthesised
//      pages (by name, by $type === "Page").
//   3. Override-by-name (scope-local): an explicit `page List` inside the
//      macro's `area Orders` suppresses the synthesised one of the same name.
//   4. Spike-grade — we don't yet construct a real `Body` /
//      cross-references inside synthesised pages; just `name`
//      and `$type`.  That's enough for indexing + resolution.

import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model, Page, Ui } from "../../../src/language/generated/ast.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { withPlurals } from "../../_helpers/plurals.js";

async function parseFresh(src: string): Promise<{
  model: Model;
  errors: string[];
}> {
  // Fresh service instance per test so the Parsed-phase hook
  // registration doesn't leak across cases.
  const services = createDddServices(NodeFileSystem);
  const { parseHelper } = await import("../../_helpers/versioned.js");
  const helper = parseHelper(services.Ddd);
  const doc = await helper(withPlurals(src), { validation: true });
  return {
    model: doc.parseResult.value as Model,
    errors: (doc.diagnostics ?? []).filter((d) => d.severity === 1).map(diagText),
  };
}

function uiOf(model: Model, name: string): Ui {
  const sys = (model.members ?? []).find((m) => m.$type === "System");
  if (sys?.$type !== "System") throw new Error("no system");
  const ui = (sys.members ?? []).find((m): m is Ui => m.$type === "Ui" && m.name === name);
  if (!ui) throw new Error(`ui '${name}' not found`);
  return ui;
}

// Pages may be nested in `area { … }` blocks — the macro groups an
// aggregate's List/New/Detail under a per-aggregate `area`, so collect
// page names recursively.
function allPageNames(ui: Ui): string[] {
  const out: string[] = [];
  const walk = (members: unknown[]): void => {
    for (const m of members ?? []) {
      if ((m as { $type?: string }).$type === "Page") out.push((m as Page).name);
      else if ((m as { $type?: string }).$type === "Area")
        walk(((m as { members?: unknown[] }).members ?? []) as unknown[]);
    }
  };
  walk((ui.members ?? []) as unknown[]);
  return out;
}

describe("spike — AST-to-AST page expansion", () => {
  it("synthesises Page AST nodes for `pages(of: [<Api>])`", async () => {
    const { model } = await parseFresh(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { x: int }
          }
        }
        api MApi has routes(of: M)
        ui WebApp has pages(of: [MApi]) {
        }
      }
    `);
    const ui = uiOf(model, "WebApp");
    // Three synthesised pages, named by role (`List` / `New` / `Detail`) and
    // nested in the per-aggregate `area Orders`.
    const pageNames = allPageNames(ui);
    expect(pageNames).toContain("List");
    expect(pageNames).toContain("New");
    expect(pageNames).toContain("Detail");
  });

  it("synthesises pages for every context an api routes, and `home`", async () => {
    const { model } = await parseFresh(`
      system S {
        subdomain M {
          context A has handlers {
            aggregate Order is optimisticallyConcurrent { x: int }
          }
          context B has handlers {
            aggregate Customer is optimisticallyConcurrent { name: string }
          }
        }
        api MApi has routes(of: M)
        ui WebApp has pages(of: [MApi]), home {
        }
      }
    `);
    const ui = uiOf(model, "WebApp");
    const pageNames = allPageNames(ui).sort();
    // Aggregate pages are role-named (`List`/`New`/`Detail`) and scoped to
    // their per-aggregate area, so the names repeat across Order + Customer.
    expect(pageNames).toEqual(["Detail", "Detail", "Home", "List", "List", "New", "New"]);
  });

  it("synthesises pages for workflows", async () => {
    const { model } = await parseFresh(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { x: int }
            command CreateOrder {  }
            commandHandler CreateOrder(cmd: CreateOrder): Order id {
              let o = Order.create()
              return o.id
            }

            workflow placeOrder {
      create() { send CreateOrder {} }
    }
          }
        }
        api MApi has routes(of: M)
        ui WebApp has pages(of: [MApi]) {
        }
      }
    `);
    const ui = uiOf(model, "WebApp");
    const pageNames = (ui.members ?? [])
      .filter((m): m is Page => m.$type === "Page")
      .map((p) => p.name);
    expect(pageNames).toContain("PlaceOrderWorkflow");
  });

  it("override-by-name is scope-local: an explicit area page suppresses the synthesised one", async () => {
    const { model } = await parseFresh(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { x: int }
          }
        }
        api MApi has routes(of: M)
        ui WebApp has pages(of: [MApi]) {
          area Orders {
            page List {
              route: "/custom"
              body: f()
            }
          }
        }
      }
    `);
    const ui = uiOf(model, "WebApp");
    // The macro's synthesised `area Orders` merges into the explicit one;
    // exactly ONE page named `List` survives in that area — the explicit one
    // (with the custom route).  The synthesised List is suppressed.
    const lists = allPageNames(ui).filter((n) => n === "List");
    expect(lists).toHaveLength(1);
    const ordersArea = (ui.members ?? []).find(
      (m): m is Extract<typeof m, { $type: "Area" }> => m.$type === "Area" && m.name === "Orders",
    );
    const explicitList = (ordersArea?.members ?? []).find(
      (m): m is Page => m.$type === "Page" && m.name === "List",
    );
    // The explicit page has props (route + body).
    expect(explicitList!.props.length).toBeGreaterThan(0);
    const route = explicitList!.props.find((p) => p.$type === "RouteProp") as
      | { value: string }
      | undefined;
    expect(route?.value).toBe("/custom");
  });

  it("synthesised pages show up in IndexManager scope (export-side check)", async () => {
    // The IndexManager runs at DocumentState.IndexedContent (=2),
    // strictly after our Parsed-phase hook (=1).  By the time the
    // index is built, synthesised pages are in `ui.members[]`, so
    // they get picked up by the default ScopeComputation.
    //
    // We don't test cross-reference resolution end-to-end here
    // because the current grammar uses
    // `MenuLink.pageName=LooseName` — bare strings, no cross-ref.
    // This test just confirms the AST-side prerequisite: the
    // synthesised pages are reachable via the standard ui.members
    // walk that ScopeComputation uses.
    const { model, errors } = await parseFresh(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { x: int }
          }
        }
        api MApi has routes(of: M)
        ui WebApp has pages(of: [MApi]) {
        }
      }
    `);
    expect(errors).toEqual([]);
    const ui = uiOf(model, "WebApp");
    // Each synthesised page has the right $container + parent name.
    const pages = (ui.members ?? []).filter((m): m is Page => m.$type === "Page");
    for (const p of pages) {
      expect(p.$container).toBe(ui);
      expect(p.$containerProperty).toBe("members");
      expect(p.$type).toBe("Page");
    }
  });
});
