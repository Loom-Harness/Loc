// A `QueryView` branch that renders a JSX BRACE BLOCK.
//
// Every `QueryView` branch is spliced into a JS EXPRESSION slot: the pack
// template emits `{ <query>.data && … && ( <branch> ) }`.  Most primitives put
// an element there and are fine.  `For` does not — its child form is
// `{rows.map((r, i) => …)}`, and in expression position that leading `{` opens
// an OBJECT LITERAL, so the page does not parse.  The branch therefore goes
// through the `wrapMultiRoot` seam (`<>…</>`), the same one a multi-root `Table`
// uses in this slot.  The walker tells the target which SLOT a child lands in —
// `ChildSlot` in `_walker/target.ts`, gated by
// `test/generator/_walker/for-value-slot.test.ts`.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/index.js";

async function pageFor(body: string): Promise<string> {
  const files = await generateSystemFiles(
    bindUiApis(`
    system Demo {
      subdomain S {
        context C has handlers {
          aggregate Item { name: string }
        }
      }
      api Api has routes(of: S)
      ui Web {
        page P1 { route: "/p1" body: ${body} }
      }
      storage loomDb { type: postgres }
      resource st { for: C, kind: state, use: loomDb }
      deployable api { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 3000 }
      deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
    }
  `),
  );
  for (const [path, src] of files) {
    if (!path.startsWith("web/src")) continue;
    if (/p1/.test(path)) return src;
  }
  throw new Error("no page emitted");
}

const FOR_BODY = `QueryView { of: Api.listItem(), data: rows => For { each: rows, r => Text { r.name } } }`;
const ELEMENT_BODY = `QueryView { of: Api.listItem(), data: rows => Text { "ok" } }`;

describe("QueryView branch in expression position", () => {
  it("a `For` data branch is fragment-wrapped so the page parses", async () => {
    const tsx = await pageFor(FOR_BODY);
    expect(tsx).toContain("<>{item.data.items.map((r, rIdx) => (");
    expect(tsx).toContain("))}</>");
    // The bare brace block in expression position is what did not parse:
    // `&& (` on one line followed by a line whose first non-space char is `{`.
    expect(tsx).not.toMatch(/&&\s*\(\s*\n\s*\{[A-Za-z_$]/);
  });

  it("an ELEMENT data branch is untouched (no gratuitous fragment)", async () => {
    const tsx = await pageFor(ELEMENT_BODY);
    // (the literal rides the i18n catalog, hence the `t(…)` hole)
    expect(tsx).toMatch(/<p [^>]*>\{t\("\w+\.page\.P1\.text\.[a-z0-9]+", "ok"\)}<\/p>/);
    expect(tsx).not.toMatch(/<><p/);
  });
});
