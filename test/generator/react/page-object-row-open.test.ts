import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// A list page object's `open(id)` clicks something the list page renders.  No
// booted tier calls `open()`, so the two emitted files are held together here.

const src = `
  system S {
    subdomain M { context C has handlers { aggregate Note is optimisticallyConcurrent, has crud { title: string } } }
    api A has routes(of: M)
    ui W has scaffold(subdomains: [M], api: [A]) { }
    storage db { type: postgres }
    resource st { for: C, kind: state, use: db }
    deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
    deployable web { platform: web design: shadcn, targets: api, ui: W { A: api }, port: 3001 }
  }

  language Domain {
    term Note { plural: Notes }
  }
`;

describe("list page object open(id)", () => {
  it("clicks the row's link to the detail page the list renders", async () => {
    const files = await generateSystemFiles(src);
    const list = files.get("web/src/pages/notes/list.tsx")!;
    const pageObject = files.get("web/e2e/pages/note.ts")!;
    expect(list).toContain("<RouterLink to={`/notes/${ row.id }`}>");
    expect(pageObject).toContain('this.row(id).locator(`a[href$="/notes/${id}"]`)');
  });
});
