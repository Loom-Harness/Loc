// The pages macros write follow the files they read (`ddd-document-builder.ts`): after
// the edit, without one build per key, and never from a half-typed file.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { AstUtils, DocumentState, type LangiumDocument, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import { TYPING_PAUSE_MS } from "../../../src/language/ddd-document-builder.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { isMemberSuffix, type Model } from "../../../src/language/generated/ast.js";
import { sameTree } from "../../../src/language/same-tree.js";
import { diagText } from "../../_helpers/diagnostics.js";
import { asRoot } from "../../_helpers/versioned.js";

const SALES = `subdomain Sales {
  context Orders has handlers {
    aggregate Order has crud {
      qty: int
      operation finish() { let extra = 1  qty := qty + extra }
    }
  }
}
api SalesApi has routes(of: Sales)
`;
const STOCK = `subdomain Stock {
  context Shelves has handlers { aggregate Shelf has crud { label: string } }
}
api StockApi has routes(of: Stock)
`;
const MAIN = `import "./sales.ddd"
import "./stock.ddd"
system S { }
ui Web has pages(of: [SalesApi, StockApi]) { }
`;
const FILES = { "sales.ddd": SALES, "stock.ddd": STOCK, "main.ddd": MAIN };

/** A connection that takes what the server registers and sends nothing. */
const editor = (): Connection => {
  const any: unknown = new Proxy(() => any, {
    get: (_, key) => (key === "then" ? undefined : any),
    apply: () => any,
  });
  return any as Connection;
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "loom-reexpansion-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

async function open(files: Record<string, string>, connection?: Connection) {
  const { shared, Ddd } = createDddServices(
    connection ? { connection, ...NodeFileSystem } : NodeFileSystem,
  );
  const { DocumentBuilder, LangiumDocuments, WorkspaceLock } = shared.workspace;
  const uri = (rel: string): URI => URI.file(join(dir, rel));
  const put = (texts: Record<string, string>): URI[] =>
    Object.entries(texts).map(([rel, text]) => {
      writeFileSync(join(dir, rel), asRoot(text));
      return uri(rel);
    });
  const docs: LangiumDocument[] = [];
  for (const u of put(files)) docs.push(await LangiumDocuments.getOrCreateDocument(u));
  DocumentBuilder.updateBuildOptions = { validation: true };
  await DocumentBuilder.build(docs, { validation: true });

  const checked: string[] = [];
  const validator = Ddd.validation.DocumentValidator;
  const check = validator.validateDocument.bind(validator);
  validator.validateDocument = (d, ...rest) => {
    checked.push(d.uri.path.split("/").pop()!);
    return check(d, ...rest);
  };
  const doc = (rel: string): LangiumDocument => LangiumDocuments.getDocument(uri(rel))!;
  const ast = (rel: string): Model => doc(rel).parseResult.value as Model;
  return {
    uri,
    put,
    ast,
    doc,
    DocumentBuilder,
    WorkspaceLock,
    lsp: Ddd.lsp,
    edit: (texts: Record<string, string>) => DocumentBuilder.update(put(texts), []),
    /** The files checked since the last call. */
    built: () => checked.splice(0).sort(),
    /** Every member the file reads, those its macros wrote included. */
    reads: (rel: string): string =>
      AstUtils.streamAllContents(ast(rel))
        .filter(isMemberSuffix)
        .map((m) => m.member)
        .join(" "),
    errors: (rel: string): string[] =>
      (doc(rel).diagnostics ?? []).filter((d) => d.severity === 1).map(diagText),
  };
}

/** A new aggregate half typed before `Order`: the recovered tree has no `Order`. */
const HALF_TYPED = SALES.replace("    aggregate", "    aggregate X\n    aggregate");

const withField = (field: string): string =>
  SALES.replace("qty: int\n", `qty: int\n      ${field}\n`);

describe("macros that read an edited file", () => {
  it("rebuild the document they write differently, and no other; all are checked again", async () => {
    const p = await open(FILES);
    const [main, stock] = [p.ast("main.ddd"), p.ast("stock.ddd")];
    await p.edit({ "sales.ddd": withField("priority: int") });
    expect(p.reads("main.ddd")).toContain("priority");
    expect(p.ast("main.ddd") === main).toBe(false);
    expect(p.ast("stock.ddd") === stock).toBe(true);
    expect(p.built()).toEqual(["main.ddd", "sales.ddd", "sales.ddd", "stock.ddd"]);
    expect(p.errors("main.ddd")).toEqual([]);
  });

  it("leave the project as a first build of the same files does", async () => {
    const p = await open(FILES);
    const edits: Record<string, string>[] = [
      { "sales.ddd": withField("priority: int") },
      { "sales.ddd": withField("priority:") },
      { "stock.ddd": STOCK.replace("label: string", "name: string  spare: bool?") },
      { "sales.ddd": withField("urgent: bool").replace("finish()", "finish(n: int)") },
      { "sales.ddd": withField("urgent: bool").replace("finish()", "close()"), "main.ddd": MAIN },
    ];
    const last: Record<string, string> = { ...FILES };
    for (const e of edits) {
      await p.edit(e);
      Object.assign(last, e);
    }
    const first = await open(last);
    for (const rel of Object.keys(FILES)) {
      expect(sameTree(p.ast(rel), first.ast(rel)), rel).toBe(true);
      expect(p.errors(rel), rel).toEqual(first.errors(rel));
    }
    expect(p.reads("main.ddd")).toContain("spare");
    const untouched = await open(FILES);
    expect(sameTree(p.ast("main.ddd"), untouched.ast("main.ddd"))).toBe(false);
  });

  it.each([
    ["a statement", SALES.replace("let extra = 1", "let extra = 2  let more = 3")],
    ["a comment", SALES.replace("qty: int", "qty: int // how many")],
    ["a test", `${SALES}test e2e "nothing" against Nowhere { }\n`],
  ])("do not run again for %s", async (_what, text) => {
    const p = await open(FILES);
    const main = p.ast("main.ddd");
    await p.edit({ "sales.ddd": text });
    expect(p.ast("main.ddd") === main).toBe(true);
  });

  it("run again for a statement they read", async () => {
    const flagged = (value: string): string =>
      SALES.replace(
        "aggregate Order has crud",
        "aggregate Order is softDeletable, has crud",
      ).replace("let extra = 1  qty := qty + extra", `isDeleted := ${value}`);
    const p = await open({ ...FILES, "sales.ddd": flagged("false") });
    const main = p.ast("main.ddd");
    await p.edit({ "sales.ddd": flagged("true") });
    expect(p.ast("main.ddd") === main).toBe(false);
    const first = await open({ ...FILES, "sales.ddd": flagged("true") });
    expect(sameTree(p.ast("main.ddd"), first.ast("main.ddd"))).toBe(true);
  });

  it("do not read a half-typed file: what it was before it broke is read", async () => {
    const p = await open(FILES);
    const main = p.ast("main.ddd");
    await p.edit({ "sales.ddd": HALF_TYPED });
    expect(p.errors("sales.ddd")).not.toEqual([]);
    expect(p.ast("main.ddd") === main).toBe(true);
    expect(p.errors("main.ddd")).toEqual([]);
    expect(p.built()).toEqual(["sales.ddd"]);
    // An edit of the ui's own file expands it again meanwhile.
    await p.edit({ "main.ddd": `${MAIN}// edited\n` });
    expect(p.ast("main.ddd") === main).toBe(false);
    expect(p.reads("main.ddd")).toContain("qty");
    await p.edit({ "sales.ddd": withField("priority: int") });
    expect(p.reads("main.ddd")).toContain("priority");
    expect(p.errors("main.ddd")).toEqual([]);
  });

  it("keep their errors when their document is only linked again", async () => {
    const p = await open({
      ...FILES,
      "main.ddd": `${MAIN}ui Other has nothing { }
`,
    });
    const before = p.errors("main.ddd");
    expect(before.join()).toContain("nothing");
    const main = p.ast("main.ddd");
    await p.edit({ "sales.ddd": SALES.replace("let extra = 1", "let extra = 2") });
    expect(p.ast("main.ddd") === main).toBe(true);
    expect(p.errors("main.ddd")).toEqual(before);
  });
});

describe("a page macro whose record an edit in a body parsed again", () => {
  const PAGES = `import "./sales.ddd"
import "./stock.ddd"
system S { }
ui Web {
  page Board {
    route: "/board"
    body: QueryView { of: SalesApi.listOrders(), paged: true, data: rows => Table { columns(of: Order, except: [qty]), rows: rows.items } }
  }
  component One(o: Order) { body: Stack { fields(of: Order, from: o) } }
}
`;
  const noted = SALES.replace("qty: int\n", "qty: int\n      note: string\n");

  it("is renamed with it, and its page is judged as before", async () => {
    const p = await open({ ...FILES, "sales.ddd": noted, "main.ddd": PAGES });
    const before = p.errors("main.ddd");
    const rename = async (token: string, newName: string) => {
      const sales = p.doc("sales.ddd");
      const edit = await p.lsp.RenameProvider!.rename(sales, {
        textDocument: { uri: sales.textDocument.uri },
        position: sales.textDocument.positionAt(
          sales.textDocument.getText().search(new RegExp(`\\b${token}\\b`)),
        ),
        newName,
      });
      return edit!.changes![p.doc("main.ddd").textDocument.uri]!.map((e) => e.range);
    };
    const first = { qty: await rename("qty", "amount"), order: await rename("Order", "Sale") };
    expect(first.qty).toHaveLength(1);

    await p.edit({ "sales.ddd": noted.replace("let extra = 1", "let extra = 2") });
    expect(await rename("qty", "amount")).toEqual(first.qty);
    expect(await rename("Order", "Sale")).toEqual(first.order);

    await p.DocumentBuilder.build([p.doc("main.ddd")], { validation: true });
    expect(p.errors("main.ddd")).toEqual(before);
  });
});

describe("a field read in another file than it is declared in", () => {
  const NOTED = SALES.replace("qty: int\n", "qty: int\n      note: string?\n");
  const TESTED = `import "./sales.ddd"
import "./stock.ddd"
system S {
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] resources: [st] serves: SalesApi port: 4000 }
  // This test reads the note and the quantity.
  test e2e "t" against d {
    let p = SalesApi.createOrder(qty: 1)
    let r = SalesApi.getOrderById(id: p.id)
    expect(r.note).toBe("a")
    expect(r.qty).toBe(1)
  }
}
`;
  const at = (doc: LangiumDocument, before: string) => ({
    textDocument: { uri: doc.textDocument.uri },
    position: doc.textDocument.positionAt(
      doc.textDocument.getText().indexOf(before) + before.length,
    ),
  });

  it.each([
    ["sales.ddd", "qty: int\n      ", "note"],
    ["main.ddd", "expect(r.", "note"],
    ["sales.ddd", "crud {\n      ", "qty"],
    ["main.ddd", 'toBe("a")\n    expect(r.', "qty"],
  ])("is renamed and found in both, from %s after `%s`", async (rel, before, name) => {
    const p = await open({ ...FILES, "sales.ddd": NOTED, "main.ddd": TESTED });
    const files = ["sales.ddd", "main.ddd"];
    const text = (f: string): string => p.doc(f).textDocument.getText();
    const edit = await p.lsp.RenameProvider!.rename(p.doc(rel), {
      ...at(p.doc(rel), before),
      newName: "memo",
    });
    for (const f of files)
      expect(
        TextDocument.applyEdits(
          p.doc(f).textDocument,
          edit!.changes![p.doc(f).textDocument.uri] ?? [],
        ),
      ).toBe(
        text(f)
          .replaceAll(new RegExp(`\\b${name}\\b(?=[:) ])`, "g"), "memo")
          .replace("reads the memo", "reads the note"),
      );
    const uses = await p.lsp.ReferencesProvider!.findReferences(p.doc(rel), {
      ...at(p.doc(rel), before),
      context: { includeDeclaration: true },
    });
    for (const f of files) {
      const here = uses!.filter((u) => u.uri === p.doc(f).textDocument.uri);
      expect(here.length).toBeGreaterThan(0);
      for (const u of here) expect(p.doc(f).textDocument.getText(u.range)).toBe(name);
    }
  });
});

describe("while the documents that read a file wait", () => {
  const USER = `import "./sales.ddd"
subdomain Notes { context Board { aggregate Note { about: Orders.Order id } } }
`;
  const above = (rest: string): string =>
    `${SALES.replace("    aggregate Order", "    aggregate Aaa has crud { k: int }\n    aggregate Order")}${rest}`;

  it.each([
    ["for the end of a syntax error", above("subdomain ")],
    ["for typing to pause", above("")],
  ])("%s, their links lead to the text as it is", async (_, edited) => {
    const p = await open({ ...FILES, "user.ddd": USER }, editor());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await p.edit({ "sales.ddd": edited });
    const [user, sales] = [p.doc("user.ddd"), p.doc("sales.ddd")];
    const at = (doc: LangiumDocument, before: string) => ({
      textDocument: { uri: doc.textDocument.uri },
      position: doc.textDocument.positionAt(
        doc.textDocument.getText().indexOf(before) + before.length,
      ),
    });
    const [link] = (await p.lsp.DefinitionProvider!.getDefinition(user, at(user, "Orders."))) ?? [];
    expect(sales.textDocument.getText(link!.targetSelectionRange)).toBe("Order");
    const uses = await p.lsp.ReferencesProvider!.findReferences(sales, {
      ...at(sales, "crud { k: int }\n    aggregate "),
      context: { includeDeclaration: false },
    });
    expect(uses.map((u) => u.uri)).toContain(user.textDocument.uri);
  });
});

it.each([
  ["a syntax error", withField("priority:")],
  ["a new field", withField("priority: int")],
])("a file that waits after %s keeps its errors and answers a code action", async (_, edited) => {
  const p = await open({ ...FILES, "main.ddd": `${MAIN}ui Other has nothing { }\n` }, editor());
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const before = p.errors("main.ddd");
  expect(before).not.toEqual([]);
  await p.edit({ "sales.ddd": edited });
  await p.DocumentBuilder.waitUntil(DocumentState.Validated, p.uri("main.ddd"));
  expect(p.built()).toEqual(["sales.ddd"]);
  expect(p.errors("main.ddd")).toEqual(before);
  // Once the edit is done, the file is checked again.
  await p.edit({ "sales.ddd": withField("qty2: int") });
  vi.advanceTimersByTime(TYPING_PAUSE_MS);
  await p.WorkspaceLock.read(() => {});
  expect(p.built()).toEqual(["main.ddd", "sales.ddd", "sales.ddd", "stock.ddd"]);
  expect(p.errors("main.ddd")).toEqual(before);
});

it("an edit leaves nothing of the former trees in memory", async () => {
  setFlagsFromString("--expose-gc");
  const gc = runInNewContext("gc") as () => void;
  const p = await open(FILES);
  const former: WeakRef<object>[] = [];
  for (const field of ["a1: int", "a2: int", "a3: int"]) {
    former.push(new WeakRef(p.ast("main.ddd")), new WeakRef(p.ast("sales.ddd")));
    await p.edit({ "sales.ddd": withField(field) });
  }
  // A `WeakRef` holds what it names until the current job ends.
  await new Promise((resolve) => setTimeout(resolve, 0));
  gc();
  expect(former.filter((root) => root.deref())).toHaveLength(0);
});

describe("a rule that reads the whole project", () => {
  const TEXTS = MAIN.replace(
    "StockApi]) {",
    "StockApi]) { component Say() { body: Text { label(Shelf.label) } }",
  );
  const TWICE = `import "./more.ddd"\n${STOCK}`;
  const MORE = `subdomain More { context Extra { aggregate Shelf { label: string } } }\n`;
  const NO_STOCK = MAIN.replace('import "./stock.ddd"\n', "").replace(", StockApi", "");

  // Each edit, and the files of the project after it.
  it.each<[string, Record<string, string>, Record<string, string>[]]>([
    ["an import is dropped", FILES, [{ "main.ddd": NO_STOCK }]],
    ["an import is added", { ...FILES, "main.ddd": NO_STOCK }, [{ "main.ddd": MAIN }]],
    [
      "an import is dropped and comes back",
      FILES,
      [{ "main.ddd": NO_STOCK }, { "main.ddd": MAIN }],
    ],
    ["the one system goes", FILES, [{ "main.ddd": MAIN.replace("system S { }\n", "") }]],
    [
      "a broken import is repaired",
      { "sales.ddd": SALES, "more.ddd": MORE, "stock.ddd": STOCK, "main.ddd": TEXTS },
      [{ "stock.ddd": TWICE.replace('"./more', "./more") }, { "stock.ddd": TWICE }],
    ],
    [
      "a file outside the project changes",
      { "sales.ddd": SALES, "more.ddd": MORE, "stock.ddd": STOCK, "main.ddd": TEXTS },
      [{ "more.ddd": MORE.replaceAll("Shelf", "Board") }],
    ],
  ])("reports what a first build does once %s", async (_, files, edits) => {
    const p = await open(files);
    let last = files;
    const seen = [Object.keys(files).map(p.errors)];
    for (const e of edits) {
      await p.edit(e);
      last = { ...last, ...e };
      seen.push(Object.keys(files).map(p.errors));
    }
    const first = await open(last);
    for (const rel of Object.keys(files)) expect(p.errors(rel), rel).toEqual(first.errors(rel));
    // NON-VACUITY: a file inside the project changed what it reports.
    if (!("more.ddd" in edits[0]!)) expect(seen[1]).not.toEqual(seen[0]);
  });
});

describe("a file that is repaired after another file was edited", () => {
  const files = {
    "base.ddd": "function twice(x: int): int = x + x\nuser { id: string }\n",
    "sales.ddd": SALES.replace("has crud {", "has crud {\n      by: string = currentUser.id"),
    "main.ddd": `import "./sales.ddd"\nimport "./base.ddd"\nsystem S { }\n`,
  };
  const breaks: [string, string][] = [
    ["an import", files["main.ddd"].replace('import "./base', 'importX "./base')],
    ["the system", files["main.ddd"].replace("system S", "systemX S")],
  ];

  it.each(breaks)("leaves no error that a first build does not report: %s", async (_, broken) => {
    const p = await open(files);
    await p.edit({ "main.ddd": broken });
    const edited = files["base.ddd"].replace("x + x", "x + 1");
    await p.edit({ "base.ddd": edited });
    await p.edit({ "main.ddd": files["main.ddd"] });
    const first = await open({ ...files, "base.ddd": edited });
    for (const rel of Object.keys(files)) expect(p.errors(rel), rel).toEqual(first.errors(rel));
  });

  it("checks the other files again only then", async () => {
    const p = await open(files);
    await p.edit({ "main.ddd": breaks[1]![1] });
    await p.edit({ "main.ddd": files["main.ddd"] });
    expect(p.built()).toEqual(["main.ddd", "main.ddd"]);
  });
});

describe("in an editor", () => {
  it("they wait until typing pauses", async () => {
    const p = await open(FILES, editor());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const field of ["p: int", "pr: int", "pri: int"]) {
      await p.edit({ "sales.ddd": withField(field) });
      vi.advanceTimersByTime(TYPING_PAUSE_MS - 1);
      expect(p.built()).toEqual(["sales.ddd"]);
      expect(p.errors("main.ddd")).toEqual([]);
    }
    vi.advanceTimersByTime(1);
    await p.WorkspaceLock.read(() => {});
    expect(p.built()).toEqual(["main.ddd", "sales.ddd", "stock.ddd"]);
    expect(p.reads("main.ddd")).toMatch(/\bpri\b/);
    expect(p.reads("main.ddd")).not.toMatch(/\bpr?\b/);
  });

  it("they do not run at all for an edit in a body", async () => {
    const p = await open(FILES, editor());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await p.edit({ "sales.ddd": SALES.replace("let extra = 1", "let extra = 2") });
    expect(vi.getTimerCount()).toBe(0);
    await p.edit({ "sales.ddd": withField("priority: int") });
    expect(vi.getTimerCount()).toBe(1);
  });

  it("an edit that interrupts them loses nothing", async () => {
    const p = await open(FILES, editor());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const phase of [
      DocumentState.Parsed,
      DocumentState.IndexedContent,
      DocumentState.Linked,
    ]) {
      const field = `f${phase}`;
      await p.edit({ "sales.ddd": withField(`${field}: int`) });
      // A write cancels the one in flight: what the next key does.
      let interrupted: unknown;
      const hook = p.DocumentBuilder.onBuildPhase(phase, () => {
        hook.dispose();
        interrupted = p.WorkspaceLock.write(() => {});
      });
      vi.advanceTimersByTime(TYPING_PAUSE_MS);
      await p.WorkspaceLock.read(() => {});
      expect(interrupted).toBeDefined();
      expect(p.doc("main.ddd").state).toBeLessThan(DocumentState.Validated);
      await p.edit({ "sales.ddd": HALF_TYPED });
      expect(p.errors("main.ddd")).toEqual([]);
      await p.edit({ "sales.ddd": withField(`${field}: int  last: int`) });
      vi.advanceTimersByTime(TYPING_PAUSE_MS);
      await p.WorkspaceLock.read(() => {});
      expect(p.reads("main.ddd")).toContain(field);
      expect(p.reads("main.ddd")).toContain("last");
      expect(p.doc("main.ddd").state).toBe(DocumentState.Validated);
      expect(p.errors("main.ddd")).toEqual([]);
    }
  });
});
