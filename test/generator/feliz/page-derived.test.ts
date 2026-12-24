// Feliz frontend — PAGE-level `derived name: T = expr` bindings (M-T1.20).
//
// #2602 threaded component-level `derived` through the `renderDerivedRead`
// seam; the page walk still got an EMPTY `derivedNames`, so a body read of a
// page derived fell through to the walker's unresolved-ref path and rendered a
// `(* ref: <name> *)` give-up comment — the value silently vanished from the
// render, and `dotnet fable` stayed green because a comment compiles.
//
// The fix mirrors the component shape exactly: one `let <name> = <F#>` per
// derived, in declaration order (so a later one may read an earlier), placed in
// the view's preamble after the dispatch / store wrappers, with the bound names
// handed to the walk as its `derivedNames`.
//
// A derived whose expression reaches OUTSIDE that scope (an api read's
// `Remote<'T>` envelope, `currentUser`, a resource handle) keeps the old
// behaviour rather than emitting F# that names something absent — an unbound
// derived is a missing value, an unbound NAME is a build break.

import { describe, expect, it } from "vitest";
import { giveUpText } from "../../../src/generator/_walker/give-up.js";
import { generateFelizForContexts } from "../../../src/generator/feliz/index.js";
import { buildFrontendContract } from "../../../src/ir/contract/frontend-contract.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const sys = (pageBody: string) => `
system P {
  user { id: string }
  subdomain S { context C { } }
  ui WebApp {
${pageBody}
  }
  deployable api { platform: node contexts: [C] port: 3000  serves: none }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp port: 3005 }
}`;

async function app(pageBody: string): Promise<string> {
  const model = await buildLoomModel(sys(pageBody));
  const system = theSystem(model);
  const web = system.deployables.find((d) => d.name === "web")!;
  return generateFelizForContexts([], system, web, {
    frontendContract: buildFrontendContract(model, system),
  }).get("src/App.fs")!;
}

describe("feliz page-level `derived`", () => {
  it("a derived reaching OUTSIDE page scope stays unbound rather than emitting a bare name", async () => {
    // `currentUser` is only bound under the UI-gate machinery; a page view
    // without one has no such local, so a `let` here would name nothing.
    const fs = await app(`
    page Home {
      route: "/"
      derived who: string = currentUser.id
      body: Stack { Text { who } }
    }`);
    expect(fs).not.toContain("let who =");
    // The sentinel is part of the assertion on purpose: this give-up used to
    // reach `renderComment` directly and was therefore invisible to the
    // cross-frontend matrix (audit F63).
    // Built through `giveUpText` rather than re-spelled: the marker carries
    // the give-up's `loom.*` code as well as the sentinel (M-T9.55), and
    // reading it from the emitter side is what keeps this pin from drifting.
    expect(fs).toContain(`(* ${giveUpText("loom.unresolved-page-ref", "ref: who")} *)`);
  });
});
