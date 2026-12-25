// A diagnostic about an ungated member a macro wrote names a `requires:`
// argument only for the macros that declare one.  `src/ir/` cannot read the
// registry, so it holds the names; this holds the names to the registry.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { shippedMacros } from "../../src/macros/stdlib/index.js";
import { MACROS_WITH_REQUIRES_PARAM } from "../../src/util/macro-gate-params.js";
import { buildLoomModel } from "../_helpers/ir.js";

describe("MACROS_WITH_REQUIRES_PARAM", () => {
  it("lists exactly the stdlib macros that declare a `requires` parameter", () => {
    // `softDelete` is one name on two hosts, an aggregate and a context.
    const declared = [
      ...new Set(
        shippedMacros()
          .filter((m) => m.params && "requires" in m.params)
          .map((m) => m.name),
      ),
    ].sort();
    expect(declared.length).toBeGreaterThan(0);
    expect([...MACROS_WITH_REQUIRES_PARAM].sort()).toEqual(declared);
  });
});

describe("the hint for an ungated member of a macro with no `requires` parameter", () => {
  it("names no argument the macro does not take", async () => {
    const loom = await buildLoomModel(`
system S {
  user { id: string }
  auth { provider: keycloak  enforcement: denyByDefault  oidc { issuer: env("I")  clientId: env("C")  audience: env("A") } }
  subdomain D {
    context C has handlers {
      aggregate Note has crud { text: string }
      policy { read Note requires true }
    }
  }
  api A has routes(of: D)
  storage primary { type: postgres }
  resource state { for: C, kind: state, use: primary }
  deployable d { platform: node  contexts: [C]  dataSources: [state]  serves: A  port: 4000  auth: required }
}
language Domain { term Note { plural: Notes } }`);
    // Every shipped macro without the parameter gates what it writes, so the
    // arm is reached by relabelling a `crud` member's origin.
    const note = loom.systems[0]!.subdomains[0]!.contexts[0]!.aggregates[0]!;
    const update = note.operations.find((o) => o.name === "update")!;
    const hint = () =>
      validateLoomModel(loom).find((d) => d.source === "Note/update")?.message ?? "";
    expect(hint()).toContain("requires: <Policy>");
    (update.origin as { macro: string }).macro = "bareTouch";
    expect(hint()).toContain("takes no gate argument");
    expect(hint()).not.toContain("requires: <Policy>");
  });
});
