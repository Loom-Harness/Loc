// `Dropdown` — the menu-button primitive's source shape and its capability row.
//
// The AST gate (`checkDropdownShape`) refuses a dropdown the renderer could not
// give a trigger, an accessible name or an item; the capability table refuses
// it on a frontend with no renderer yet (`loom.target-unsupported#dropdown`).

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { uiCapability } from "../../src/util/target-capabilities.js";
import { parseString, parseValid } from "../_helpers/index.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const sys = (body: string, framework = "react"): string => `
system W {
  subdomain Sales {
    context Orders with scaffoldHandlers {
      aggregate Customer { name: string }
      repository Customers for Customer { }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui WebApp {
    framework: ${framework}
    api Sales: SalesApi
    page Dash { route: "/dash"  title: "Dashboard"  body: ${body} }
  }
  deployable api { platform: node, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 3000 }
  deployable web { platform: web${designClauseFor(framework)}, targets: api, port: 3001, ui: WebApp { Sales: api } }
}
`;

const codes = async (body: string): Promise<string[]> =>
  (await parseString(sys(body))).diagnostics.map((d) => String(d.code));

describe("Dropdown source shape", () => {
  it("accepts trigger + label + items", async () => {
    const c = await codes(
      `Dropdown { trigger: Avatar { decorative: true }, label: "Account", Text { "Profile" } }`,
    );
    expect(c.filter((x) => x.startsWith("loom.dropdown"))).toEqual([]);
  });

  it("requires trigger: and label:", async () => {
    const c = await codes(`Dropdown { Text { "Profile" } }`);
    expect(c.filter((x) => x === "loom.dropdown-arg-missing")).toHaveLength(2);
  });

  it("requires at least one item", async () => {
    const c = await codes(`Dropdown { trigger: Text { "Me" }, label: "Account" }`);
    expect(c).toContain("loom.dropdown-no-items");
  });

  it("accepts empty: over a single For", async () => {
    const c = await codes(
      `Dropdown { trigger: Text { "Me" }, label: "Inbox", empty: Empty { "Nothing" }, For { each: ["a"], s => Text { s } } }`,
    );
    expect(c).not.toContain("loom.dropdown-empty-needs-for");
  });

  it("refuses empty: beside static items — it could never show", async () => {
    const c = await codes(
      `Dropdown { trigger: Text { "Me" }, label: "Inbox", empty: Empty { "Nothing" }, Text { "One" } }`,
    );
    expect(c).toContain("loom.dropdown-empty-needs-for");
  });
});

describe("loom.target-unsupported#dropdown", () => {
  it("fires on a frontend whose Dropdown row is refused", async () => {
    // Pick whichever framework still refuses it; once all seven render it the
    // table test's witness is the proof and this case has nothing to check.
    const refusing = ["react", "vue", "svelte", "angular"].find(
      (fw) => uiCapability(fw, "primitive:Dropdown@body").verdict === "refused",
    );
    if (refusing === undefined) return;
    const ir = enrichLoomModel(
      lowerModel(
        await parseValid(
          sys(
            `Dropdown { trigger: Text { "Me" }, label: "Account", Text { "Profile" } }`,
            refusing,
          ),
        ),
      ),
    );
    const hit = validateLoomModel(ir).find((d) => d.code === "loom.target-unsupported");
    expect(hit?.message).toContain("'Dropdown'");
  });
});
