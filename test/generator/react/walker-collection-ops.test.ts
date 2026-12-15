// Coverage for inline collection-op lambdas in page-body expression
// position — `orders.filter(o => o.active)`, `.map(o => o.name)`, etc.
//
// Before this, a lambda only ever rendered when a builder primitive
// (`For`, `Table` accessors, `onSubmit`) destructured its `.body` /
// `.block` itself.  A lambda reaching `emitExpr` directly — i.e. as the
// callback arg of a higher-order method-call — fell through to
// `/* unsupported expr: lambda */ undefined`, so list shaping inside a
// page body silently produced broken TSX (the data had to be pre-shaped
// in a backend view/find).  `emitExpr` now has a `lambda` arm, so the
// JS frontends (React/Vue/Svelte all share `walker-core`'s `emitExpr`)
// render the callback.

import { describe, expect, it } from "vitest";
import { generateSystemFilesUnchecked } from "../../_helpers/index.js";

/** `filter` is NOT a Loom collection op (Loom spells it `where`), so the AST
 *  refuses `[1, 2, 3].filter(…)` now that the single typing pass types the
 *  list literal (M-T5.47).  It is used here on purpose: the subject is the
 *  walker's VERBATIM `<recv>.<member>(<lambda>)` fall-through, which only a
 *  method off the catalogue reaches. */
const OFF_CATALOGUE =
  "the subject is the walker's verbatim lambda fall-through, reached only by a method off the collection-op catalogue (`filter`), which the AST refuses";
const generateSystemFiles = (src: string) => generateSystemFilesUnchecked(src, OFF_CATALOGUE);

async function reactPage(body: string): Promise<string> {
  const files = await generateSystemFiles(`
    system S {
      subdomain M { context C { } }
      ui WebApp {
        page P { route: "/p" body: ${body} }
      }
      deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
      deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
    }
  `);
  const tsx = files.get("web/src/pages/p.tsx");
  if (!tsx) throw new Error(`MISSING; keys = ${[...files.keys()].join(", ")}`);
  return tsx;
}

async function vuePage(body: string): Promise<string> {
  const files = await generateSystemFiles(`
    system S {
      subdomain M { context C { } }
      ui WebApp {
        framework: vue
        page P { route: "/p" body: ${body} }
      }
      deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
      deployable web { platform: web design: vuetify, targets: api, ui: WebApp, port: 3002 }
    }
  `);
  const vue = files.get("web/src/pages/p.vue");
  if (!vue) throw new Error(`MISSING p.vue; keys = ${[...files.keys()].join(", ")}`);
  return vue;
}

async function sveltePage(body: string): Promise<string> {
  const files = await generateSystemFiles(`
    system S {
      subdomain M { context C { } }
      ui WebApp {
        framework: svelte
        page P { route: "/p" body: ${body} }
      }
      deployable api { platform: node, contexts: [C], port: 3000   serves: none
}
      deployable web { platform: web design: shadcnSvelte, targets: api, ui: WebApp, port: 3004 }
    }
  `);
  for (const [path, content] of files) {
    if (path.endsWith("p/+page.svelte")) return content;
  }
  throw new Error(`MISSING +page.svelte; keys = ${[...files.keys()].join(", ")}`);
}

describe("walker — inline collection-op lambdas in expression position", () => {
  it("renders a `filter` callback inside a For each: (no unsupported stub)", async () => {
    const tsx = await reactPage(
      `Stack { For { each: [1, 2, 3].filter(n => n > 1), n => Heading { \`row {n}\` } } }`,
    );
    expect(tsx).toContain("[1, 2, 3].filter((n) => (n > 1))");
    expect(tsx).not.toContain("unsupported expr");
    expect(tsx).not.toContain("/* unsupported");
  });

  it("renders a `map` callback as a param-arrow (no unsupported stub)", async () => {
    // NB the PARENTHESISED receiver — `([1, 2]).map(…)`, not `[1, 2].map(…)`.
    // `map` is in `FRONTEND_RENDERED_COLLECTION_OPS`, so it routes through the
    // shared `renderJsCollectionOp` table rather than the walker's verbatim
    // `<recv>.<member>(<args>)` fall-through, and that table wraps the receiver
    // exactly as `typescript/render-expr.ts` does before calling the SAME
    // table.  That is the point of sharing it: `[1, 2].map(n => n + 1)` in a
    // page body and in an aggregate `derived` emit the same string.  The paren
    // is redundant on a list literal and load-bearing on a binary receiver;
    // the table does not try to tell them apart.
    //
    // `filter` is NOT in the catalogue (Loom spells it `where`), which is why
    // the sibling cases below still read `[1, 2, 3].filter(` unparenthesised —
    // they take the verbatim path.
    const tsx = await reactPage(
      `Stack { For { each: [1, 2].map(n => n + 1), n => Heading { "x" } } }`,
    );
    expect(tsx).toContain("([1, 2]).map((n) => (n + 1))");
    expect(tsx).not.toContain("unsupported expr");
  });

  it("binds the callback param so its body refs resolve to it (not `unresolved`)", async () => {
    const tsx = await reactPage(
      `Stack { For { each: [1, 2, 3].filter(n => n > 1), n => Heading { "y" } } }`,
    );
    // The `n` inside the filter body must resolve to the lambda param,
    // never the `/* unresolved: n */` sentinel.
    expect(tsx).not.toContain("unresolved: n");
  });

  it("chains filter+map and renders both callbacks", async () => {
    const tsx = await reactPage(
      `Stack { For { each: [1, 2, 3].filter(n => n > 1).map(n => n + 10), n => Heading { "z" } } }`,
    );
    expect(tsx).toContain("[1, 2, 3].filter((n) => (n > 1)).map((n) =>");
    expect(tsx).not.toContain("unsupported expr");
  });

  // The fix lives in the shared `emitExpr` (walker-core), so the same
  // source renders the same callback on every JS frontend.
  it("renders the same callback on Vue (`v-for` over the filtered list)", async () => {
    const vue = await vuePage(
      `Stack { For { each: [1, 2, 3].filter(n => n > 1), n => Heading { "x" } } }`,
    );
    expect(vue).toContain("[1, 2, 3].filter((n) => (n > 1))");
    expect(vue).not.toContain("unsupported expr");
  });

  it("renders the same callback on Svelte (`{#each}` over the filtered list)", async () => {
    const svelte = await sveltePage(
      `Stack { For { each: [1, 2, 3].filter(n => n > 1), n => Heading { "x" } } }`,
    );
    expect(svelte).toContain("[1, 2, 3].filter((n) => (n > 1))");
    expect(svelte).not.toContain("unsupported expr");
  });
});
