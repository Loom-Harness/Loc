import { describe, expect, it } from "vitest";
import { generateSystemFiles, generateSystemFilesUnchecked } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// User (non-`extern`) components — Feliz flavour (`feliz/component-emit.ts`).
//
// Until this shipped, a walked `component TierBadge(…) { body: … }` produced NO
// output on Feliz and every use site rendered `(* unknown layout component:
// TierBadge *)` — the declaration and its uses vanished together (the last two
// rows of the `KNOWN_DEGRADATIONS` ratchet in
// `test/generator/_walker/render-degradation.test.ts`).
//
// Feliz has no per-component FILE, so each component becomes an F# function of
// its props record, declared in a nested `Components` module (then `open`ed)
// AHEAD of the page views — F# is order-sensitive, and the module is what makes a
// name collision with an App.fs member (a wire record, `Model`, `Api`, a hoisted
// grid child) impossible rather than enumerated: Fable rejects two members of the
// same name in one module.  The props record is what keeps ONE call form for both
// flavours — the extern seam's `Name {| … |}` call already matches it.
//
// The Feliz mirror of react's `walker-user-components.test.ts` and vue's
// `vue-user-components.test.ts`, plus the shape pins the other frontends don't
// need.  A Feliz app is ONE Elmish program, so a component's `state {}` /
// `action`s FOLD into it (Model field + Msg case + update arm, exactly as a
// `store` does) and its `derived` becomes a plain `let` — the function gains
// `model` / `dispatch` as leading curried params where it needs them.  What
// still defers is what would name Msg/Model wiring nothing emits (a bare
// `model`, an async-effect action, a form / store read), and those call sites
// keep the honest comment rather than calling a function never written.
// ---------------------------------------------------------------------------

const sys = (uiBody: string) => `
  system S {
    subdomain M { context Sales with scaffoldHandlers {
      aggregate Order { customerId: string }
      repository Orders for Order { }
    } }
    api SalesApi with scaffoldApi(of: M)
    ui WebApp {
      api Sales: SalesApi
${uiBody}
    }
    storage primary { type: postgres }
    resource salesState { for: Sales, kind: state, use: primary }
    deployable api { platform: node contexts: [Sales] serves: SalesApi dataSources: [salesState] port: 3000 }
    deployable web { platform: feliz design: corporate targets: api ui: WebApp { Sales: api } port: 3005 }
  }
`;

async function appFs(source: string): Promise<string> {
  const files = await generateSystemFiles(source);
  return [...files.entries()].find(([p]) => p.endsWith("src/App.fs"))![1];
}

describe("user components — Feliz", () => {
  it("declares the component BEFORE the view that calls it (F# is order-sensitive)", async () => {
    const fs = await appFs(
      sys(`
      component TierBadge(label: string) { body: Text { label } }
      page Home { route: "/" body: Stack { TierBadge(label: "gold") } }`),
    );
    const decl = fs.indexOf("let TierBadge (props:");
    const open = fs.indexOf("open Components");
    const view = fs.search(/^let \w*[Vv]iew \(model: Model\)/m);
    expect(decl).toBeGreaterThan(-1);
    expect(view).toBeGreaterThan(-1);
    // module member, then the `open` that re-exposes it, then the caller.
    expect(decl).toBeLessThan(open);
    expect(open).toBeLessThan(view);
  });

  it("the CALLEE is declared first even when the .ddd declares the caller first", async () => {
    // F# resolves names top-to-bottom, so emitting in `.ddd` order would put
    // `Ribbon` after the `TierBadge` that calls it — "The value or constructor
    // 'Ribbon' is not defined".  Source order is not a compilability contract, so
    // the emitter sorts by the call graph.
    const fs = await appFs(
      sys(`
      component TierBadge(label: string) { body: Stack { Text { label }, Ribbon() } }
      component Ribbon() { body: Text { "sale" } }
      page Home { route: "/" body: Stack { TierBadge(label: "gold") } }`),
    );
    expect(fs.indexOf("let Ribbon () =")).toBeLessThan(fs.indexOf("let TierBadge (props:"));
  });

  it("a byId read in a component stays deferred — no page case fires its Cmd", async () => {
    // A `byId` read's fetch is issued by `pageCmd` on ROUTE entry, keyed to the
    // hosting page's `Page` case.  A component has none, so `collectComponentReads`
    // declines to declare the Model field — and the emitter must then decline the
    // component too, rather than emitting `model.OrderById` against a field the
    // record does not carry (which is exactly what an unguarded read path did).
    // `loom.user-component-deferred-target` rejects exactly this model — the
    // deferral behavior asserted here is what the gate documents, so the
    // emission from the rejected model IS the subject.
    const files = await generateSystemFilesUnchecked(
      sys(`
      component OneOrder() {
        body: QueryView { of: Sales.Order.byId(id), single: true, data: o => Text { o.customerId } }
      }
      page Detail { route: "/orders/:id" body: Stack { OneOrder() } }`),
      "the feliz emitter's defensive deferral of a byId-reading component is the subject; the gate that rejects this model documents that same deferral",
    );
    const fs = [...files.entries()].find(([p]) => p.endsWith("src/App.fs"))![1];
    expect(fs).not.toContain("let OneOrder");
    expect(fs).not.toContain("model.OrderById");
    expect(fs).toContain("unknown layout component: OneOrder");
  });
});
