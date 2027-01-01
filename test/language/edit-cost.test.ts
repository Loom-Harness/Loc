// What an edit costs grows with the project, not with the project times what a page or a
// context says.  A whole-tree walk reads the `$type` of every node, so the walks over an
// unchanged file are counted at a node deep in a body of it: the count must not depend on
// how many calls, ids and operations the rest of the project has.

import { AstUtils, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { isIntLit } from "../../src/language/generated/ast.js";

const range = (n: number): number[] => [...Array(n).keys()];

const STOCK = `subdomain Stock { context Shelves has handlers {
  aggregate Shelf has crud { label: string  size: int  operation growNow() { size := size + 7177 } }
} }
api StockApi has routes(of: Stock)
`;

/** A project whose ui and context say `n` things of each kind. */
const main = (n: number, extra = ""): string => `import "./stock.ddd"
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order has crud { title: string ${extra}
      ${range(n)
        .map((i) => `operation setTitle${i}(to: string) { title := to }`)
        .join("\n      ")}
    }
  } }
  function twice(x: int): int = x + x
  api SalesApi has routes(of: Sales)
  ui Web has pages(of: [SalesApi, StockApi]) {
    ${range(n)
      .map(
        (i) =>
          `page P${i}(order: Order id) { route: "/p${i}/:order" body: Text { string(twice(${i})) } }`,
      )
      .join("\n    ")}
  }
}
`;

/** How often the tree of the unchanged file is walked while `main.ddd` goes from
 *  `before` to `after`. */
async function walks(before: string, after: string): Promise<number> {
  const files = new Map<string, string>();
  const provider = new Proxy(NodeFileSystem.fileSystemProvider(), {
    get: (real, key) =>
      key === "readFile" ? async (uri: URI) => files.get(uri.toString()) : Reflect.get(real, key),
  });
  const { shared } = createDddServices({ fileSystemProvider: () => provider });
  const open = (name: string, text: string) => {
    const uri = URI.parse(`file:///edit-cost/${name}`);
    files.set(uri.toString(), text);
    const doc = shared.workspace.LangiumDocumentFactory.fromString(text, uri);
    shared.workspace.LangiumDocuments.addDocument(doc);
    return doc;
  };
  const docs = [open("main.ddd", before), open("stock.ddd", STOCK)];
  await shared.workspace.DocumentBuilder.build(docs, { validation: true });
  expect(docs.flatMap((d) => d.diagnostics ?? []).filter((d) => d.severity === 1)).toEqual([]);

  const deep = AstUtils.streamAllContents(docs[1]!.parseResult.value).find(
    (n) => isIntLit(n) && String(n.value) === "7177",
  )!;
  let read = 0;
  Object.defineProperty(deep, "$type", {
    configurable: true,
    enumerable: true,
    get: () => {
      read++;
      return "IntLit";
    },
  });
  files.set(docs[0]!.uri.toString(), after);
  await shared.workspace.DocumentBuilder.update([docs[0]!.uri], []);
  expect(read).toBeGreaterThan(0);
  return read;
}

describe("the walks an edit makes over an unchanged file", () => {
  it("do not grow with what the edited file says, for an edit inside a body", async () => {
    const at = (n: number) => walks(main(n), main(n).replace("twice(0)", "twice(5)"));
    expect(await at(12)).toBe(await at(3));
  });

  it("do not grow with what the edited file says, for an edit of a declaration", async () => {
    const at = (n: number) => walks(main(n), main(n, " note: string?"));
    expect(await at(12)).toBe(await at(3));
  });
});
