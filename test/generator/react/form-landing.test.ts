// Where the React app goes when the ui has no page to go to: a form's default
// landing after it saves, and "/" itself.  String tier: neither has a wire
// effect, and the behavioural legs drive the server.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = (pages: string, design = "shadcn"): string => `
system L {
  subdomain S { context C has handlers {
    enum Color { Red, Green }
    aggregate Tag has crud { name: string  derived display: string = name }
    aggregate Item has crud { title: string  sizes: int[]  words: string[]  colors: Color[]  tags: Tag id[] }
    workflow note { create(title: string) { precondition titled: title != "" } }
  } }
  api Api has routes(of: S)
  ui Web { framework: react ${pages} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: Api port: 4000 }
  deployable w { platform: web targets: d ui: Web ${design === "shadcn" ? "{ Api: d }" : ""} design: ${design} port: 4001 }
}
language Domain { term Tag { plural: Tags } term Item { plural: Items } term note { plural: notes } }
`;
const NEW = `page NewItem { route: "/items/new" body: CreateForm { Api.createItem } }`;
const LIST = `page ItemList { route: "/items" body: Heading { "Items" } }`;
const DETAIL = `page ItemDetail(id: Item id) { route: "/items/:id" body: DestroyForm { Api.destroyItem } }`;
const NOTE = `page Note { route: "/note" body: WorkflowForm { Api.startNote } }`;

const appOf = async (pages: string, design?: string) => {
  const files = await generateSystemFiles(SRC(pages, design));
  return (name: string): string => {
    const hit = [...files].find(([p]) => p.startsWith("w/src/") && p.endsWith(name));
    expect(
      hit,
      `${name} in ${[...files.keys()].filter((p) => p.includes("/pages/"))}`,
    ).toBeDefined();
    return hit![1];
  };
};

describe("where a form lands", () => {
  it("opens the record's page where there is one", async () => {
    const at = await appOf(NEW + LIST + DETAIL);
    expect(at("new-item.tsx")).toContain("navigate(`/items/${created.id}`)");
    expect(at("item-detail.tsx")).toContain('navigate("/items")');
  });

  it("opens each aggregate's own page where generated pages share a name", async () => {
    const files = await generateSystemFiles(
      SRC("").replace("ui Web { framework: react ", "ui Web has pages(of: [Api]), home { "),
    );
    for (const list of ["items", "tags"])
      expect(files.get(`w/src/pages/${list}/new.tsx`)).toContain(
        `navigate(\`/${list}/\${created.id}\`)`,
      );
  });

  it("goes to the list without a record page", async () => {
    const page = (await appOf(NEW + LIST))("new-item.tsx");
    expect(page).toContain('navigate("/items")');
    expect(page).not.toContain("created.id");
  });

  it("stays and empties the form without either", async () => {
    const at = await appOf(NEW + NOTE);
    for (const page of [at("new-item.tsx"), at("note.tsx")]) {
      expect(page).toContain("form.reset();");
      expect(page).not.toContain("navigate(");
    }
  });

  it("goes home after a delete without a list", async () => {
    expect((await appOf(DETAIL))("item-detail.tsx")).toContain('navigate("/")');
  });

  it("is unchanged on a frozen pack", async () => {
    const at = await appOf(
      NEW.replace("Api.createItem", "of: Item") + NOTE.replace("Api.startNote", "runs: note"),
      "mantine",
    );
    expect(at("new-item.tsx")).toContain("navigate(`/items/${created.id}`)");
    expect(at("note.tsx")).toContain('navigate("/workflows")');
  });
});

describe('an app with no page at "/"', () => {
  it("opens on its first page with a fixed route", async () => {
    expect((await appOf(DETAIL + NEW + LIST))("App.tsx")).toContain(
      '<Route path="/" element={<Navigate to="/items/new" replace />} />',
    );
  });

  it("keeps its own home page", async () => {
    const app = (await appOf(`page Start { route: "/" body: Heading { "Hi" } }${NEW}`))("App.tsx");
    expect(app).not.toContain("Navigate");
  });
});

describe("a list field in a create form", () => {
  it("draws the pack's input and shows its error", async () => {
    const page = (await appOf(NEW))("new-item.tsx");
    for (const name of ["sizes", "words", "colors", "tags"]) {
      const at = page.indexOf(`name="${name}"`);
      expect(at, name).toBeGreaterThan(-1);
      expect(page.slice(at, page.indexOf("</FormItem>", at)), name).toContain("<FormMessage />");
    }
    expect(page).toMatch(/import \{[^}]*\bInput\b/);
  });
});
