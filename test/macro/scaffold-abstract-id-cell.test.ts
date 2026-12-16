// A `<Base> id` naming an `abstract` aggregate has no detail route (the base
// has no repository and the scaffold emits no page for it), so the scaffolded
// list/detail cell renders the id as plain text instead of `IdLink`.  This is
// an ABSENCE claim — no `/policies/…` link is emitted — which no booted tier
// observes; a concrete `Policy id` keeps its link.

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { isUi } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { parseString } from "../_helpers/parse.js";

const SRC = (policyDecl: string) => `
  system R {
    subdomain S {
      context C with scaffoldHandlers {
        ${policyDecl}
        aggregate AutoPolicy extends Policy with crudish { plate: string }
        aggregate Claim with crudish { policy: Policy id  amount: int }
        repository Claims for Claim { }
        repository AutoPolicies for AutoPolicy { }
      }
    }
    api A with scaffoldApi(of: S)
    ui W with scaffold(subdomains: [S]) { api S: A }
  }
`;

async function expanded(src: string): Promise<string> {
  const { model } = await parseString(src, { validate: false });
  const uis = [...AstUtils.streamAllContents(model)].filter(isUi);
  return uis.map((u) => printStructural(u)).join("\n");
}

describe("scaffold cell for a `<Base> id`", () => {
  it("renders an abstract base's id as text, not a dead link", async () => {
    const out = await expanded(
      SRC(
        "abstract aggregate Policy inheritanceUsing: sharedTable { policyNo: string  derived display: string = policyNo }",
      ),
    );
    expect(out).not.toMatch(/IdLink\([^)]*of: Policy\)/);
  });

  it("keeps the link for a concrete aggregate's id", async () => {
    const out = await expanded(
      SRC("aggregate Policy { policyNo: string  derived display: string = policyNo }")
        .replace("aggregate AutoPolicy extends Policy with crudish { plate: string }", "")
        .replace(
          "repository AutoPolicies for AutoPolicy { }",
          "repository Policies for Policy { }",
        ),
    );
    expect(out).toMatch(/IdLink\([^)]*of: Policy\)/);
  });
});
