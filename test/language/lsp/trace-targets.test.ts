import { NodeFileSystem } from "langium/node";
import {
  clearDocuments,
  expectFindReferences,
  expectGoToDefinition,
  parseDocument,
} from "langium/test";
import { afterEach, describe, expect, it } from "vitest";
import type { TextEdit } from "vscode-languageserver";
import { createDddServices } from "../../../src/language/ddd-module.js";

// ---------------------------------------------------------------------------
// IDE support for the traceability targets a `covers` / `entitles` list can
// name: go-to-definition, find-references and rename on a field, a named
// invariant and a page — each referenced through its qualified name.  A
// rename rewrites only the last segment of a qualified reference.
// ---------------------------------------------------------------------------

const services = createDddServices(NodeFileSystem).Ddd;
const expectDef = expectGoToDefinition(services);
const expectRefs = expectFindReferences(services);

// Every parsed document joins one workspace; each case starts from an empty one.
afterEach(() => clearDocuments(services.shared));

const model = (body: { field: string; inv: string; page: string; refs: string; use?: string }) => `
system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order is optimisticallyConcurrent {
        ${body.field}: int
        invariant ${body.inv}: ${body.use ?? "total"} >= 0
      }
    }
  }
  ui Admin {
    page ${body.page} { route: "/orders" title: "Orders" }
  }
}
requirement US-1 { type: UserStory  title: "t" }
testCase TC-1 verifies US-1 {
  covers: [ ${body.refs} ]
}
`;

describe("traceability targets — go to definition", () => {
  it.each([
    ["field", "<|total|>", "nonNegative", "Home", "<|>Sales.Orders.Order.total"],
    ["invariant", "total", "<|nonNegative|>", "Home", "<|>Sales.Orders.Order.nonNegative"],
    ["page", "total", "nonNegative", "<|Home|>", "<|>Admin.Home"],
  ])("a covers entry jumps to the %s", async (_kind, field, inv, page, refs) => {
    await expectDef({ text: model({ field, inv, page, refs }), index: 0, rangeIndex: 0 });
  });
});

/** One operation on a part and one of the aggregate, sharing the name `change`. */
const withPart = (on: { part: string; root?: string; refs: string }) => `
system Shop {
  subdomain Sales {
    context Orders {
      aggregate Order is optimisticallyConcurrent {
        contains lines: Line[]
        entity Line {
          qty: int
          operation ${on.part}(q: int) { qty := q }
        }
        operation ${on.root ?? "change"}(line: Line id, q: int) { lines.get(line).change(q) }
      }
    }
  }
}
requirement US-1 { type: UserStory  title: "t" }
testCase TC-1 verifies US-1 {
  covers: [ ${on.refs} ]
}
`;

describe("traceability targets — an operation of a part", () => {
  it("is reached through its part", async () => {
    await expectDef({
      text: withPart({ part: "<|change|>", refs: "<|>Sales.Orders.Order.Line.change" }),
      index: 0,
      rangeIndex: 0,
    });
  });

  it("is not what the aggregate's own path names", async () => {
    await expectDef({
      text: withPart({
        part: "change",
        root: "<|change|>",
        refs: "<|>Sales.Orders.Order.change",
      }),
      index: 0,
      rangeIndex: 0,
    });
  });
});

describe("traceability targets — find references", () => {
  it("finds the covers entry from the field declaration", async () => {
    await expectRefs({
      text: model({
        field: "<|><|total|>",
        inv: "nonNegative",
        page: "Home",
        refs: "<|Sales.Orders.Order.total|>",
        use: "<|total|>",
      }),
      includeDeclaration: true,
    });
  });

  it("finds the covers entry from the page declaration", async () => {
    await expectRefs({
      text: model({
        field: "total",
        inv: "nonNegative",
        page: "<|><|Home|>",
        refs: "<|Admin.Home|>",
      }),
      includeDeclaration: true,
    });
  });
});

async function renameAt(text: string, newName: string): Promise<string> {
  const cursor = text.indexOf("<|>");
  const clean = text.replace("<|>", "");
  const doc = await parseDocument(services, clean);
  const edit = await services.lsp.RenameProvider!.rename(doc, {
    textDocument: { uri: doc.textDocument.uri },
    position: doc.textDocument.positionAt(cursor),
    newName,
  });
  const edits: TextEdit[] = edit?.changes?.[doc.textDocument.uri] ?? [];
  const resolved = edits
    .map((e) => ({
      start: doc.textDocument.offsetAt(e.range.start),
      end: doc.textDocument.offsetAt(e.range.end),
      text: e.newText,
    }))
    .sort((a, b) => b.start - a.start);
  let out = clean;
  for (const e of resolved) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

describe("traceability targets — rename", () => {
  it("renames a field and the last segment of its qualified covers entry", async () => {
    const out = await renameAt(
      model({
        field: "<|>total",
        inv: "nonNegative",
        page: "Home",
        refs: "Sales.Orders.Order.total",
      }),
      "amount",
    );
    expect(out).toContain("amount: int");
    expect(out).toContain("covers: [ Sales.Orders.Order.amount ]");
  });

  it("renames an invariant and its qualified covers entry", async () => {
    const out = await renameAt(
      model({
        field: "total",
        inv: "<|>nonNegative",
        page: "Home",
        refs: "Sales.Orders.Order.nonNegative",
      }),
      "positive",
    );
    expect(out).toContain("invariant positive:");
    expect(out).toContain("covers: [ Sales.Orders.Order.positive ]");
  });

  it("renames a page and its qualified covers entry", async () => {
    const out = await renameAt(
      model({ field: "total", inv: "nonNegative", page: "<|>Home", refs: "Admin.Home" }),
      "Start",
    );
    expect(out).toContain("page Start {");
    expect(out).toContain("covers: [ Admin.Start ]");
  });
});

describe("traceability targets — rename an enclosing declaration", () => {
  it("rewrites the aggregate's segment inside a field's qualified covers entry", async () => {
    const out = await renameAt(
      model({
        field: "total",
        inv: "nonNegative",
        page: "Home",
        refs: "Sales.Orders.Order.total",
      }).replace("aggregate Order", "aggregate <|>Order"),
      "Sale",
    );
    expect(out).toContain("aggregate Sale is optimisticallyConcurrent {");
    expect(out).toContain("covers: [ Sales.Orders.Sale.total ]");
  });
});
