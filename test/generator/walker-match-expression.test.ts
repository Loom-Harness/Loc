import { describe, expect, it } from "vitest";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

// ---------------------------------------------------------------------------
// M-T9.24 F2 — `match { … }` used as a VALUE.
//
// The shared walker handled `match` in markup-CHILD position (`renderMatchChild`
// picks an element branch) but not in EXPRESSION position — a Text / Heading /
// Button label, a `Field error:`, the RHS of `state := …`, an operand of a
// string concat.  Those hit `emitExpr`'s default arm and emitted
// `{/* unsupported expr: match */ undefined}`: valid code, wrong value, on
// every frontend.  Silent, because it compiles.
//
// The fix folds the arms right into nested `exprTernary`s, which every target
// already implements in its own language — so one arm in the shared core lands
// the fix on all six frontends, in idiomatic form each (JSX/Vue/Svelte/Angular
// ternary, F# `if/then/else`, Dart conditional).  That breadth is the point of
// this test: it drives the same page through every frontend.
// ---------------------------------------------------------------------------

/** The static-bundle frameworks render on `platform: web`, named by the ui's
 *  `framework:`; feliz and flutter are their own platforms. */
const isWeb = (framework: string): boolean => framework !== "feliz" && framework !== "flutter";

const source = (framework: string) =>
  bindUiApis(`
system MatchExpr {
  subdomain Ops {
    context Ops has handlers {
      aggregate Task has crud {
        title: string
        score: int
      }
    }
  }
  api OpsApi has routes(of: Ops)
  ui Web {
    ${isWeb(framework) ? `framework: ${framework}` : ""}
    page Board {
      route: "/board"
      state { score: int = 0 }
      body: Stack {
        Text { match {
          score > 10 => "hot"
          score > 5 => "warm"
          else => "cold"
        } }
      }
    }
  }
  storage primary { type: postgres }
  resource opsState { for: Ops, kind: state, use: primary }
  deployable svc {
    platform: node
    contexts: [Ops]
    dataSources: [opsState]
    serves: OpsApi
    port: 4000
  }
  deployable web {
    platform: ${isWeb(framework) ? "web" : framework}${designClauseFor(framework)}
    targets: svc
    ui: Web
    port: 3000
  }
}
`);

async function pageFor(framework: string, match: (path: string) => boolean): Promise<string> {
  const files = await generateSystemFiles(source(framework));
  const hit = [...files].find(([p]) => match(p));
  if (!hit) throw new Error(`no page file for ${framework} in:\n${[...files.keys()].join("\n")}`);
  return hit[1];
}

describe("`match` in expression position", () => {
  it("folds into a ternary chain on every JSX-family frontend", async () => {
    const react = await pageFor("react", (p) => p.endsWith("src/pages/board.tsx"));
    // The reference pair translates each arm's text.
    expect(react).toMatch(
      /\(\(score > 10\) \? t\("[\w.]+", "hot"\) : \(\(score > 5\) \? t\("[\w.]+", "warm"\) : t\("[\w.]+", "cold"\)\)\)/,
    );

    const vue = await pageFor("vue", (p) => p.endsWith("src/pages/board.vue"));
    expect(vue).toContain(`((score > 10) ? "hot" : ((score > 5) ? "warm" : "cold"))`);

    const svelte = await pageFor("svelte", (p) => p.endsWith("board/+page.svelte"));
    expect(svelte).toContain(`((score > 10) ? "hot" : ((score > 5) ? "warm" : "cold"))`);

    // Angular reads signals, so the operands carry the call.
    const angular = await pageFor("angular", (p) => p.includes("board") && p.endsWith(".ts"));
    expect(angular).toContain(`((score() > 10) ? "hot" : ((score() > 5) ? "warm" : "cold"))`);
  });

  it("no longer emits the unsupported-expression marker", async () => {
    for (const framework of ["react", "vue", "svelte", "angular", "feliz", "flutter"]) {
      for (const [path, content] of await generateSystemFiles(source(framework))) {
        expect(content, `${framework}: ${path}`).not.toContain("unsupported expr: match");
      }
    }
  });
});
