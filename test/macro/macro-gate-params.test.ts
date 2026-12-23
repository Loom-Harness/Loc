// A diagnostic about an ungated member a macro wrote names a `requires:`
// argument only for the macros that declare one.  `src/ir/` cannot read the
// registry, so it holds the names; this holds the names to the registry.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { defineMacro, operation } from "../../src/macros/api/index.js";
import { registerMacro } from "../../src/macros/registry.js";
import { shippedMacros } from "../../src/macros/stdlib/index.js";
import { MACROS_WITH_REQUIRES_PARAM } from "../../src/util/macro-gate-params.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";

describe("MACROS_WITH_REQUIRES_PARAM", () => {
  it("lists exactly the stdlib macros that declare a `requires` parameter", () => {
    const declared = shippedMacros()
      .filter((m) => m.params && "requires" in m.params)
      .map((m) => m.name)
      .sort();
    expect(declared.length).toBeGreaterThan(0);
    expect([...MACROS_WITH_REQUIRES_PARAM].sort()).toEqual(declared);
  });
});

describe("the hint for an ungated member of a macro with no `requires` parameter", () => {
  it("names no argument the macro does not take", async () => {
    registerMacro(
      defineMacro({
        name: "bareTouch",
        target: "aggregate",
        params: {},
        description: "one ungated operation",
        expand: () => [operation("touch", [], [])],
      }),
    );
    const loom = await buildLoomModel(
      withPlurals(`
system S {
  user { id: string }
  auth { provider: keycloak  enforcement: denyByDefault  oidc { issuer: env("I")  clientId: env("C")  audience: env("A") } }
  subdomain D {
    context C {
      aggregate Note has bareTouch { text: string }
      policy { read Note requires true }
    }
  }
  api A has routes(of: D)
  storage primary { type: postgres }
  resource state { for: C, kind: state, use: primary }
  deployable d { platform: node  contexts: [C]  dataSources: [state]  serves: A  port: 4000  auth: required }
}`),
    );
    const hints = validateLoomModel(loom)
      .filter((d) => d.source === "Note/touch")
      .map((d) => d.message);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toContain("takes no gate argument");
    expect(hints[0]).not.toContain("requires: <Policy>");
  });
});
