// menu emitter.
//
// Tests `deriveSidebarFromUi`: it returns `undefined` when the ui has no custom
// page (the caller keeps the legacy hardcoded sidebar — byte-equivalence
// guarantee, exercised separately by `test/page-emitter-equivalence.test.ts`),
// and merges the caller's default sections with the ui's own pages otherwise.

import { describe, expect, it } from "vitest";
import { deriveSidebarFromUi } from "../../../src/generator/react/menu-emitter.js";
import type { LoomModel, UiIR } from "../../../src/ir/types/loom-ir.js";
import { parseString, toLoomModel } from "../../_helpers/index.js";

async function buildLoom(src: string): Promise<LoomModel> {
  return toLoomModel((await parseString(src, { validate: false })).model);
}

function uiOf(loom: LoomModel, name: string): UiIR {
  const ui = loom.systems[0]!.uis.find((u) => u.name === name);
  if (!ui) throw new Error(`ui '${name}' not found`);
  return ui;
}

function nameCtxOf(loom: LoomModel) {
  const sys = loom.systems[0]!;
  return {
    aggregateNames: sys.subdomains.flatMap((m) =>
      m.contexts.flatMap((c) => c.aggregates.map((a) => a.name)),
    ),
    workflowNames: sys.subdomains.flatMap((m) =>
      m.contexts.flatMap((c) => c.workflows.map((w) => w.name)),
    ),
  };
}

describe("menu emitter", () => {
  it("returns undefined when the ui has no custom page", async () => {
    const loom = await buildLoom(`
      system S {
        subdomain M {
          context C has handlers {
            aggregate Order is optimisticallyConcurrent { x: int }
          }
        }
        api MApi has routes(of: M)
        ui WebApp has pages(of: [MApi]), home { }
      }
    `);
    const sidebar = deriveSidebarFromUi(uiOf(loom, "WebApp"), nameCtxOf(loom));
    expect(sidebar).toBeUndefined();
  });

  describe("the caller's defaults merge with the ui's own pages", () => {
    /** What the react/vue/svelte app-shells hand in as their own grouping. */
    const DEFAULTS = [
      {
        label: "Aggregates",
        entries: [
          { to: "/orders", label: "Orders", testId: "nav-orders", activeArgs: '"/orders"' },
        ],
      },
    ];

    it("keeps the default sections AND gives a custom page a link of its own", async () => {
      const loom = await buildLoom(`
        system S {
          subdomain M {
            context C has handlers {
              aggregate Order is optimisticallyConcurrent { x: int }
            }
          }
          ui WebApp has pages(of: [MApi]), home {
            page Board {
              route: "/board"
              body: Stack { Heading { "Board" } }
            }
          }
        }
      `);
      const sidebar = deriveSidebarFromUi(uiOf(loom, "WebApp"), nameCtxOf(loom), false, DEFAULTS)!;
      expect(sidebar.map((s) => [s.label, s.entries.map((e) => e.to)])).toEqual([
        ["Aggregates", ["/orders"]],
        ["Pages", ["/board"]],
      ]);
    });

    it("drops a default entry whose route a custom page claims", async () => {
      const loom = await buildLoom(`
        system S {
          subdomain M {
            context C has handlers {
              aggregate Order is optimisticallyConcurrent { x: int }
            }
          }
          ui WebApp has pages(of: [MApi]), home {
            page Board {
              route: "/orders"
              title: "Board"
              body: Stack { Heading { "Board" } }
            }
          }
        }
      `);
      const sidebar = deriveSidebarFromUi(uiOf(loom, "WebApp"), nameCtxOf(loom), false, DEFAULTS)!;
      expect(sidebar.flatMap((s) => s.entries.map((e) => e.to))).toEqual(["/orders"]);
      expect(sidebar.flatMap((s) => s.entries.map((e) => e.label))).toEqual(["Board"]);
    });
  });
});
