// Feliz frontend — the `persist: local|session|url` store lifetime ladder
// (M-T1.20, frontend-state-management.md §3.1).
//
// A Feliz store has no module of its own: it FOLDS into the single Elmish
// `Model`.  Persistence therefore rides the fold — `init` seeds each persisted
// field from its backing store, an `updateWithPersist` wrapper mirrors the
// Model back after every message, and the `url` tier additionally re-decodes on
// `popstate` through a real Elmish subscription.
//
// The keys and shapes match the four JS store builders byte-for-byte
// (`p.store.<Name>` + a JSON object keyed by the bare field name; one query
// param per bare field name, empties dropped), so the same blob and the same
// URL round-trip across frontends.  That agreement is what the assertions below
// pin — a change to either side has to change both.
//
// The emitted F# is proven to `dotnet fable`-compile by
// `generated-feliz-build.yml`, whose showcase now carries all four lifetimes.

import { describe, expect, it } from "vitest";
import { generateFelizForContexts } from "../../../src/generator/feliz/index.js";
import { buildFrontendContract } from "../../../src/ir/contract/frontend-contract.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const sys = (uiBody: string) => `
system P {
  subdomain S { context C { enum Status { open closed } } }
  ui WebApp {
${uiBody}
    page Home {
      route: "/"
      body: Stack { Heading { "Home", level: 1 } }
    }
  }
  deployable api { platform: node contexts: [C] port: 3000  serves: none }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp port: 3005 }
}`;

async function app(uiBody: string): Promise<string> {
  const model = await buildLoomModel(sys(uiBody));
  const system = theSystem(model);
  const web = system.deployables.find((d) => d.name === "web")!;
  return generateFelizForContexts([], system, web, {
    frontendContract: buildFrontendContract(model, system),
  }).get("src/App.fs")!;
}

const MEMORY_STORE = `
    store Cart {
      state { items: int = 0 }
      action add() { items := items + 1 }
    }`;

describe("feliz `persist:` — what it must NOT touch", () => {
  it("NEGATIVE CONTROL: a `memory` store emits no persistence at all", async () => {
    const fs = await app(MEMORY_STORE);
    expect(fs).not.toContain("StorePersist");
    expect(fs).not.toContain("updateWithPersist");
    // (`localStorage` itself appears in the i18n runtime's stored LOCALE choice;
    // the store key is what a persisting store would add.)
    expect(fs).not.toContain("loom.store");
    expect(fs).not.toContain("StoreUrlChanged");
    // The memory store still folds into the Model + init exactly as before.
    expect(fs).toContain("CartItems: int");
    expect(fs).toContain("CartItems = 0");
    expect(fs).toContain("Program.mkProgram init update safeView");
  });
});
