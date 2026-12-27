import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// A component's `action` and `slot` params where a body uses them.  A dropped
// handler compiles, and no booted tier clicks it, so the emitted files are read.

const src = `
  system S {
    subdomain M { context C { } }
    ui W {
      component Panel(onDone: action) {
        action fin() { onDone() }
        body: Stack { Button { "Done", onClick: onDone }, Button { "Fin", onClick: fin } }
      }
      component Flip(footer: slot) {
        state { open: bool = true }
        body: Stack { open ? footer : Text { "Hidden" } }
      }
      page Home {
        route: "/"
        action go() { toast("x") }
        body: Stack { Panel { onDone: go }, Flip { footer: Text { "f" } } }
      }
    }
    deployable api { platform: node, contexts: [C], port: 3000, serves: none }
    deployable web { platform: web design: shadcn, targets: api, ui: W, port: 3001 }
  }
`;

describe("component params in a react page", () => {
  it("binds an action param, and declares the page action handed to it", async () => {
    const files = await generateSystemFiles(src);
    const panel = files.get("web/src/components/Panel.tsx")!;
    expect(panel).toContain(
      "<Button onClick={onDone} disabled={onDone?.busy} aria-busy={onDone?.busy}>",
    );
    expect(panel).toContain("const fin = () => { onDone(); };");
    expect(files.get("web/src/pages/home.tsx")).toContain("const go = () => ");
  });

  it("puts a slot in a ternary arm as an expression", async () => {
    const files = await generateSystemFiles(src);
    expect(files.get("web/src/components/Flip.tsx")).toContain("<>{footer}</>");
  });
});
