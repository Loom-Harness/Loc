// Macro expansion under an LSP INCREMENTAL REBUILD (M-T5.16 (c) /
// full-code-review #22).
//
// `registerMacroExpander` hangs expansion off
// `DocumentBuilder.onDocumentPhase(DocumentState.IndexedContent, …)`, which is
// the right hook for a first build and an open question for every build after
// it.  A Langium rebuild does NOT always re-parse: a document rebuilt because
// a *dependency* changed has its state reset and its phases re-run over the
// SAME AST object.  If the expander re-runs on an AST it has already expanded,
// every scaffolded page / operation / repository is spliced in twice — and the
// duplicates are structurally valid, so nothing downstream complains. It shows
// up in the editor as a page that silently doubles on the second keystroke.
//
// Nothing pinned that. These tests drive the real `DocumentBuilder` through the
// three rebuild shapes an editor session actually produces and assert the
// expansion is IDEMPOTENT in each:
//
//   1. the host document itself re-opened / edited (a re-parse — the easy case);
//   2. a SIBLING document changed, with the host untouched (the case that
//      rebuilds without re-parsing, and the one #22 was about);
//   3. a sibling REMOVED and re-added, which flips the macro's ref resolution
//      from unresolved to resolved and back.
//
// The invariant is a count, not a snapshot: the number of members the macro
// splices must be the same after N rebuilds as after one.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AstUtils, type LangiumDocument, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { isAggregate, isOperation, isPage, type Model } from "../../src/language/generated/ast.js";
import { diagText } from "../_helpers/diagnostics.js";

describe("macro expansion is idempotent across LSP rebuilds", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-macro-rebuild-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function harness() {
    const shared = createDddServices(NodeFileSystem).shared;
    const uri = (rel: string): URI => URI.file(path.join(dir, rel));
    const write = async (rel: string, text: string): Promise<void> => {
      fs.writeFileSync(path.join(dir, rel), text);
      const existing = shared.workspace.LangiumDocuments.getDocument(uri(rel));
      if (existing) {
        await shared.workspace.DocumentBuilder.update([uri(rel)], []);
        return;
      }
      const doc = shared.workspace.LangiumDocumentFactory.fromString(text, uri(rel));
      shared.workspace.LangiumDocuments.addDocument(doc);
      await shared.workspace.DocumentBuilder.update([uri(rel)], []);
    };
    /** Several files announced in one update. */
    const update = async (files: Record<string, string>): Promise<void> => {
      for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), text);
      await shared.workspace.DocumentBuilder.update(Object.keys(files).map(uri), []);
    };
    const remove = async (rel: string): Promise<void> => {
      fs.rmSync(path.join(dir, rel));
      await shared.workspace.DocumentBuilder.update([], [uri(rel)]);
    };
    const doc = (rel: string): LangiumDocument | undefined =>
      shared.workspace.LangiumDocuments.getDocument(uri(rel));
    /** What the macro spliced, counted by shape. */
    const shape = (rel: string): Record<string, number> => {
      const root = doc(rel)?.parseResult.value as Model | undefined;
      if (!root) return {};
      const out: Record<string, number> = { pages: 0, operations: 0, aggregates: 0 };
      for (const node of AstUtils.streamAllContents(root)) {
        if (isPage(node)) out.pages!++;
        else if (isOperation(node)) out.operations!++;
        else if (isAggregate(node)) out.aggregates!++;
      }
      return out;
    };
    const ast = (rel: string): object | undefined =>
      doc(rel)?.parseResult.value as object | undefined;
    /** Every member the document's own ui reads, as one text. */
    const text = (rel: string): string => {
      const root = doc(rel)?.parseResult.value as Model;
      return [...AstUtils.streamAllContents(root)]
        .flatMap((n) => (n.$type === "MemberSuffix" ? [(n as { member?: string }).member] : []))
        .join(" ");
    };
    const errors = (rel: string): string[] =>
      (doc(rel)?.diagnostics ?? []).filter((d) => d.severity === 1).map(diagText);
    return { write, update, remove, shape, ast, text, errors };
  }

  const SALES = `subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent { name: string  qty: int }
    }
  }
  api SalesApi has routes(of: Sales)`;
  const HOST = `import "./sales.ddd"
system S { }
ui Web has pages(of: [SalesApi]) { }
`;

  it("re-editing the macro host does not splice the expansion twice", async () => {
    const { write, shape } = harness();
    await write("sales.ddd", SALES);
    await write("main.ddd", HOST);
    const first = shape("main.ddd");
    expect(
      first.pages,
      "the scaffold macro spliced nothing — the test proves nothing",
    ).toBeGreaterThan(0);

    // Two more builds of the SAME text: an editor saves far more often than it
    // changes anything.
    await write("main.ddd", HOST);
    await write("main.ddd", HOST);
    expect(shape("main.ddd")).toEqual(first);
  });

  it("a SIBLING edit rebuilds the host without doubling its expansion", async () => {
    // This is #22's case: the host is never re-typed, so a rebuild that reuses
    // its AST would run the expander over already-expanded members.
    const { write, shape, ast } = harness();
    await write("sales.ddd", SALES);
    await write("main.ddd", HOST);
    const first = shape("main.ddd");
    expect(first.pages).toBeGreaterThan(0);
    const beforeAst = ast("main.ddd");

    for (let i = 0; i < 3; i++) {
      await write("sales.ddd", `${SALES}\n// touch ${i}\n`);
    }

    // Compared by identity here: a matcher would walk both trees to print them.
    expect(ast("main.ddd") === beforeAst, "the host kept the AST of its first expansion").toBe(
      false,
    );
    expect(
      shape("main.ddd"),
      "the macro host's expansion changed when only a SIBLING file was edited",
    ).toEqual(first);
  });

  it("the pages follow a field added in, and a file taken out of, the files they read", async () => {
    const { write, remove, text, errors } = harness();
    // `orders.ddd` is imported by the api's file, not by the ui's own.
    await write("orders.ddd", SALES.slice(0, SALES.indexOf("api ")));
    await write("api.ddd", `import "./orders.ddd"\napi SalesApi has routes(of: Sales)`);
    await write(
      "main.ddd",
      `import "./api.ddd"\nsystem S { }\nui Web has pages(of: [SalesApi]) { }`,
    );
    expect(text("main.ddd")).toContain("qty");
    expect(text("main.ddd")).not.toContain("priority");

    const more = SALES.slice(0, SALES.indexOf("api ")).replace(
      "qty: int",
      "qty: int  priority: int",
    );
    await write("orders.ddd", more);
    expect(text("main.ddd")).toContain("priority");
    expect(errors("main.ddd")).toEqual([]);

    await remove("orders.ddd");
    expect(text("main.ddd")).not.toContain("priority");
    await write("orders.ddd", more);
    expect(text("main.ddd")).toContain("priority");
    expect(errors("main.ddd")).toEqual([]);
  });

  it("a half-typed field keeps the pages as they were, without an error of theirs", async () => {
    const { write, text, errors } = harness();
    await write("sales.ddd", SALES);
    await write("main.ddd", HOST);
    const typed = (field: string): string => SALES.replace("qty: int", `qty: int  ${field}`);
    await write("sales.ddd", typed("priority: "));
    expect(errors("sales.ddd")).not.toEqual([]);
    expect(errors("main.ddd")).toEqual([]);
    expect(text("main.ddd")).toContain("qty");
    await write("sales.ddd", typed("priority: int"));
    expect(text("main.ddd")).toContain("priority");
    expect(errors("main.ddd")).toEqual([]);
  });

  it("the pages follow when their own file is announced as changed too", async () => {
    const { write, update, text, errors } = harness();
    await write("sales.ddd", SALES);
    await write("main.ddd", HOST);
    await update({ "sales.ddd": SALES.replace("qty: int", "amount: int"), "main.ddd": HOST });
    expect(text("main.ddd")).toContain("amount");
    expect(text("main.ddd")).not.toContain("qty");
    expect(errors("main.ddd")).toEqual([]);
  });

  it("removing and restoring the sibling leaves one expansion, not two", async () => {
    const { write, remove, shape } = harness();
    await write("sales.ddd", SALES);
    await write("main.ddd", HOST);
    const first = shape("main.ddd");
    expect(first.pages).toBeGreaterThan(0);

    await remove("sales.ddd");
    await write("sales.ddd", SALES);
    expect(shape("main.ddd")).toEqual(first);
  });
});
