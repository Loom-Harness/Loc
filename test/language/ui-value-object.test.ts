// A page, component or store builds a value object of a context: by its bare
// name when one context declares it, otherwise as `Context.Name`.  The names
// are the ones a type in the same place takes.

import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { parseDocument } from "langium/test";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const system = (ui: string, two = "", root = "") => `${root}
system S {
  subdomain D { context Seats has handlers {
    valueObject Place { row: string  number: int = 3 }
    aggregate Seat has crud { at: Place }
  } }
  subdomain E { context Shelves has handlers { ${two} aggregate Shelf has crud { name: string } } }
  api SeatApi has routes(of: D)
  api ShelfApi has routes(of: E)
  storage pg { type: postgres }
  resource st { for: Seats, kind: state, use: pg }
  resource sh { for: Shelves, kind: state, use: pg }
  deployable api { platform: node, contexts: [Seats], resources: [st], serves: SeatApi, port: 3000 }
  deployable other { platform: node, contexts: [Shelves], resources: [sh], serves: ShelfApi, port: 3002 }
  ui WebApp { ${ui} }
  deployable web { platform: web, design: shadcn, targets: api, ui: WebApp, port: 3001 }
}
language Domain { term Seat { plural: Seats } term Shelf { plural: Shelves } }`;

const page = (state: string, extra = "") =>
  `${extra} page Now { route: "/now" state { ${state} } body: Text { place.row } }`;

const errors = async (text: string): Promise<string[]> => (await parseString(text)).errors;
const SHELF_PLACE = "valueObject Place { shelf: string }";

describe("a context's value object in a ui", () => {
  it("is built by its bare name and by its context's, with the same output", async () => {
    const built = async (name: string) =>
      (await generateSystemFiles(system(page(`place: Place = ${name} { row: "A" }`)))).get(
        "web/src/pages/now.tsx",
      );
    const bare = await built("Place");
    // Spelling: the booted tier (`state-now-ui`) reads the value back.
    expect(bare).toContain('({ row: "A", number: 3 })');
    expect(await built("Seats.Place")).toBe(bare);
  });

  it("has its fields checked as a root-level one has", async () => {
    const found = await errors(system(page(`place: Place = Place { rox: "A" }`)));
    expect(found.join("\n")).toContain("'Place' has no field 'rox'");
    expect(found.join("\n")).toContain("missing required field: row");
  });

  it("is built with its context named when two contexts declare the name", async () => {
    const found = await errors(
      system(page(`place: Seats.Place = Place { row: "A" }`), SHELF_PLACE),
    );
    expect(found.join("\n")).toContain(
      "'Place' is a value object of several contexts ('Seats', 'Shelves'). " +
        "Name the context: `Seats.Place { … }` or `Shelves.Place { … }`.",
    );
    expect(
      await errors(system(page(`place: Seats.Place = Seats.Place { row: "A" }`), SHELF_PLACE)),
    ).toEqual([]);
  });

  it("gives way to a root-level one and to a component of the ui", async () => {
    expect(
      await errors(
        system(
          page(`place: Place = Place { shelf: "A" }`).replace("place.row", '"x"'),
          "",
          SHELF_PLACE,
        ),
      ),
    ).toEqual([]);
    // Written after the contexts, it still comes first.
    const rootLast = page(`place: Place = Place { shelf: "A" }`).replace("place.row", '"x"');
    expect(await errors(`${system(rootLast)} ${SHELF_PLACE}`)).toEqual([]);
    const component = `component Place(row: string) { body: Text { row } }`;
    expect(
      await errors(
        system(`${component} page Now { route: "/now" body: Stack { Place { row: "A" } } }`),
      ),
    ).toEqual([]);
  });

  it("is unknown under a context that does not declare it", async () => {
    const found = await errors(system(page(`place: Place = Shelves.Place { row: "A" }`)));
    expect(found.join("\n")).toContain("Unknown builder type 'Shelves.Place'");
  });

  it("is renamed at its builders, and its fields show in the editor", async () => {
    const { Ddd } = createDddServices(NodeFileSystem);
    const text = system(
      page(`place: Place = Seats.Place { row: "A" }, other: Place = Place { row: "B" }`),
    );
    const doc = await parseDocument(Ddd, text);
    const uri = doc.textDocument.uri;
    expect(URI.parse(uri).path).toBeTruthy();
    const edit = await Ddd.lsp.RenameProvider!.rename(doc, {
      textDocument: { uri },
      position: doc.textDocument.positionAt(text.indexOf("Place { row: string")),
      newName: "Spot",
    });
    const at = (needle: string) => text.indexOf(needle);
    const starts = (edit?.changes?.[uri] ?? []).map((e) => [
      doc.textDocument.offsetAt(e.range.start),
      e.newText,
    ]);
    expect(starts).toContainEqual([at('Seats.Place { row: "A"'), "Seats.Spot"]);
    expect(starts).toContainEqual([at('Place { row: "B"'), "Spot"]);
    const help = await Ddd.lsp.SignatureHelp!.provideSignatureHelp(doc, {
      textDocument: { uri },
      position: doc.textDocument.positionAt(at('"A"')),
    });
    expect(help?.signatures[0]?.label).toBe("Place { row: string, number: int }");
  });
});

describe("a gate that ends in a name, before the body it guards", () => {
  const context = (member: string, more = "") => `system S {
  user { id: guid  admin: bool }
  subdomain D { context C has handlers {
    aggregate Seat has crud { name: string  open: bool  operation go() { } ${member} }
    ${more}
  } }
}
language Domain { term Seat { plural: Seats } }`;

  it.each([
    "operation x() when open { go() }",
    "operation x() when open { }",
    "operation x() when currentUser.admin { go() }",
    "operation x() requires currentUser.admin when currentUser.admin { }",
  ])("%s", async (operation) => {
    expect(await errors(context(operation))).toEqual([]);
  });

  it("a header gate", async () => {
    expect(await errors(context("", "projection P requires currentUser.admin { }"))).toEqual([]);
    expect(await errors(context("", "workflow w requires currentUser.admin { }"))).toEqual([]);
  });

  it("asks for parentheses around a ternary", async () => {
    const found = await errors(context("operation x() when open ? true : false { go() }"));
    expect(found.join("\n")).toContain("The condition of 'when' ends at the first `{`");
    expect(await errors(context("operation x() when (open ? true : false) { go() }"))).toEqual([]);
  });
});
