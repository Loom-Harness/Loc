// ---------------------------------------------------------------------------
// `QueryView { of: <Api>.get<Agg>ById(id: id), data: row => … }` types its
// data-lambda binding.
//
// Without the binding's aggregate, `childParamTypes` falls back to the parent
// map, and every `OperationForm { row.<op> }` / `Action { row.<op> }` inside the
// lambda degrades to
//     Form(row.<op>): 'row' is not an in-scope aggregate instance
// with no `loom.*` raised: the operation simply vanishes from the page.  React
// on the shadcn pack is the frontend that renders the read.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

/** One by-id read of `agg`, whose loaded record hosts a form for its operation. */
const sys = (agg: string) =>
  bindUiApis(`
system QvSingle {
  subdomain S {
    context Ops has handlers {
      aggregate ${agg} {
        name: string
        active: bool
        operation activate(reason: string) { active := true }
      }
    }
  }
  ui App {
    framework: react
    page Kitchen(id: ${agg} id) {
      route: "/kitchen/:id"
      body: Stack {
        QueryView {
          of: OpsApi.get${agg}ById(id: id),
          single: true,
          loading: Skeleton { count: 1 },
          error: Alert { "err" },
          empty: Empty { "none" },
          data: row => OperationForm { row.activate }
        }
      }
    }
  }
  api OpsApi has routes(of: S)
  storage primary { type: postgres }
  resource st { for: Ops, kind: state, use: primary }
  deployable api { platform: node contexts: [Ops] dataSources: [st] serves: OpsApi port: 4400 }
  deployable app { platform: web design: shadcn targets: api ui: App port: 3007 }
}`);

/** The PAGE — not the whole project: the generated api module declares
 *  `useActivateItem` whatever the page does with it. */
async function rendered(agg: string): Promise<string> {
  const files = await generateSystemFiles(sys(agg));
  const page = [...files].find(([p]) => p.endsWith("src/pages/kitchen.tsx"))?.[1] ?? "";
  expect(page, "no Kitchen page emitted").not.toBe("");
  return page;
}

// The degradation wording `emitFormOfOperation` falls back to.
const NOT_IN_SCOPE = /is not an in-scope aggregate instance/;

describe("react — a single QueryView types its data-lambda binding", () => {
  it("resolves the by-id read's aggregate, so the operation form survives", async () => {
    const src = await rendered("Item");
    expect(src, "the op form degraded to a comment").not.toMatch(NOT_IN_SCOPE);
    // …and the operation actually reached the page.
    expect(src).toContain("useActivateItem(");
  });

  it("does not mistake an aggregate named like a list verb for the verb", async () => {
    // An aggregate named `All` resolves as the aggregate.
    const src = await rendered("All");
    expect(src).not.toMatch(NOT_IN_SCOPE);
    expect(src).toContain("useActivateAll(");
  });
});
