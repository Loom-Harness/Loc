// Rename rewrites every site that names a declaration, or refuses and names the
// ones it cannot: it never answers with a model that stopped validating.

import { type AstNode, AstUtils, EmptyFileSystem, URI } from "langium";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { applyPatches } from "../../../src/api/index.js";
import { rename } from "../../../src/api/refactor.js";
import { createDddServices } from "../../../src/language/ddd-module.js";
import type { Model } from "../../../src/language/generated/ast.js";
import { USE_SITE_TYPES } from "../../../src/language/lsp/name-refs.js";
import { setDeclaredPlurals } from "../../../src/util/naming.js";
import { asRoot, validate } from "../../_helpers/versioned.js";

// Each rename builds the whole project twice, to compare its errors.
vi.setConfig({ testTimeout: 120_000 });

const MODEL = `system Shop {
  roles { admin grants [manage] }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  api SalesApi has routes(of: Core) {
    route POST "/receipts/issue" send Sales.IssueReceipt { note: header "X-Note" }
  }
  ui WebApp has pages(of: [SalesApi]), home {
    on Sales.ReceiptIssued(e) { }
    component Glance(shown: Item) {
      body: Stack { actions(of: Item, via: [SalesApi], id: shown.id, from: shown, except: [waive]) }
    }
    page About {
      route: "/about"
      action leave() { navigate(About) }
      action open() { navigate(Help.Faq()) }
      body: Stack { Button { "Leave", onClick: leave }, Button { "Open", onClick: open } }
    }
    area Help {
      page Faq { route: "/faq" body: Anchor { "About", to: About() } }
      page Terms { route: "/terms" body: Anchor { "Questions", to: Help.Faq() } }
    }
    frame: Frame { nav: Nav { NavLink { About(), label: "About" }, menu(except: [About, Help.Faq]) } }
  }
  subdomain Core {
    permissions { manage }
    context Sales has handlers {
      enum Status { Draft, Open }
      valueObject Price { amount: int  currency: string
        invariant amount >= 0
        derived label: string = currency
        function doubled(): int = amount * 2 }
      published event ReceiptIssued { receipt: Receipt id, total: int }
      error Refused { reason: string }
      channel Lifecycle { carries: ReceiptIssued  delivery: broadcast  retention: ephemeral }
      aggregate Item has crud {
        title: string
        state: Status
        price: Price
        contains lines: Line[]
        entity Line { qty: int }
        invariant title.length > 0
        derived display: string = title
        function ready(): bool = state == Open
        operation touch() requires currentUser.role == admin { title := title }
        operation open() { precondition not ready()  state := Status.Open  touch() }
        operation waive() { price := price with { amount: 0 } }
        operation add(qty: int) { lines += Line { qty: qty } }
      }
      aggregate Receipt has crud { note: string  item: Item id?  total: int }
      criterion Titled of Item = title != ""
      retrieval ItemsByTitle of Item { where Titled  sort: [title asc, price.amount desc] }
      domainService Pricing { operation quote(base: int): int { return base * 2 } }
      command IssueReceipt { note: string }
      commandHandler Issuing(cmd: IssueReceipt): Receipt id {
        let r = Receipt.create(note: cmd.note, total: Pricing.quote(1))
        return r.id
      }
      command TouchAll { by: string }
      commandHandler Touching(cmd: TouchAll): int {
        let items = Item.all(ItemsByTitle)
        for it in items { it.touch() }
        return 1
      }
      workflow Issue {
        receipt: Receipt id
        last: int = 0
        create(n: string) {
          let made: Receipt id = send IssueReceipt { note: n }
          send TouchAll { by: n }
          let again = Receipt.get(made)
          emit ReceiptIssued { receipt: made, total: again.total }
        }
        on(e: ReceiptIssued) by e.receipt { let z = Receipt.get(e.receipt)  last := e.total }
      }
      projection Totals {
        total: int
        note: string
        from Receipt as r
        where r.total > 0
        join Item as i on r.item
        select total = r.total, note = i.title
      }
      projection Issued key: receipt {
        receipt: Receipt id
        sum: int
        on(e: ReceiptIssued) by e.receipt { sum := sum + e.total }
      }
      policy { write Item requires currentUser.permissions.contains(manage) }
    }
  }
  storage primary { type: postgres }
  storage bus { type: redis }
  resource st { for: Sales, kind: state, use: primary }
  channelSource cs { for: Lifecycle, use: bus }
  deployable backend { platform: node, contexts: [Sales], resources: [st], channels: [cs], serves: SalesApi, port: 3000, auth: required }
  deployable web { platform: web, design: shadcn, targets: backend, ui: WebApp { SalesApi: backend }, port: 3001 }
  test e2e "item round-trips" against backend verifies TC_1 {
    let i = SalesApi.createItem(title: "a", state: Draft, price: { amount: 1, currency: "EUR" })
    SalesApi.touchItem(id: i.id)
    expect(SalesApi.getItemById(id: i.id).title).toBe("a")
  }
}
requirement R_1 { type: UserStory  title: "items" }
solution S_1 for R_1 { title: "s"  entitles: [ Core.Sales.Item, SalesApi ] }
language Shop { term Item { plural: Items } term Receipt { plural: Receipts } term Glossary { plural: Glossaries } }
testCase TC_1 verifies R_1 { title: "t"  covers: [ Core.Sales.Item.touch, Core.Sales.Price.amount, Core.Sales.Status.Open, Core.Sales.Pricing.quote ] }
`;

const services = createDddServices(EmptyFileSystem);
const doc = services.shared.workspace.LangiumDocumentFactory.fromString<Model>(
  MODEL,
  URI.parse("memory:///rename.ddd"),
);

const errorsOf = async (source: string): Promise<string[]> =>
  (await validate(source)).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);

/** The source after renaming whatever stands at `offset`; throws the refusal. */
async function renameAt(offset: number, newName: string): Promise<string> {
  const edit = await services.Ddd.lsp.RenameProvider!.rename(doc, {
    textDocument: { uri: doc.textDocument.uri },
    position: doc.textDocument.positionAt(offset),
    newName,
  });
  const text = TextDocument.create(doc.textDocument.uri, "ddd", 0, MODEL);
  return TextDocument.applyEdits(text, edit?.changes?.[doc.textDocument.uri] ?? []);
}

/** The offset of the name token `name` inside the first line holding `line`. */
function tokenIn(line: string, name: string, after = ""): number {
  const at = MODEL.indexOf(line);
  expect(at, line).toBeGreaterThanOrEqual(0);
  const from = at + (after ? line.indexOf(after) : 0);
  return from + MODEL.slice(from).search(new RegExp(`\\b${name}\\b`));
}

beforeAll(async () => {
  services.shared.workspace.LangiumDocuments.addDocument(doc);
  await services.shared.workspace.DocumentBuilder.build([doc], { validation: true });
  expect(await errorsOf(MODEL)).toEqual([]);
});

describe("rename — every declaration", () => {
  // `display` is a reserved member name: the pickers read it by that name.
  const refused = new Set(["DerivedProp display"]);

  it("leaves the model validating, or is refused", async () => {
    const declarations: { label: string; offset: number; newName: string }[] = [];
    for (const node of AstUtils.streamAllContents(doc.parseResult.value) as Iterable<AstNode>) {
      const token = services.Ddd.references.NameProvider.getNameNode(node);
      if (!token || !node.$cstNode || node.$cstNode.offset > token.offset) continue;
      // keywords-as-names and uses of a declaration are not declarations
      if (USE_SITE_TYPES.has(node.$type) || token.text.startsWith('"')) continue;
      if (["PrimitiveType", "MacroCall", "MacroArg", "RequirementProp"].includes(node.$type))
        continue;
      declarations.push({
        label: `${node.$type} ${token.text}`,
        offset: token.offset,
        newName: `${token.text}Zq`,
      });
    }
    expect(declarations.length).toBeGreaterThan(60);

    const broken: string[] = [];
    for (const d of declarations) {
      try {
        const errors = await errorsOf(await renameAt(d.offset, d.newName));
        if (errors.length > 0 && !refused.has(d.label)) broken.push(`${d.label}: ${errors[0]}`);
        if (errors.length === 0 && refused.has(d.label)) broken.push(`${d.label}: stale entry`);
      } catch (err) {
        if (!refused.has(d.label)) broken.push(`${d.label}: ${(err as Error).message}`);
      }
    }
    expect(broken).toEqual([]);
  }, 1_200_000);
});

describe("rename — from a use site", () => {
  const cases: [string, string, string, string, string?][] = [
    ["a static receiver", "let r = Receipt.create(", "Receipt", "Voucher"],
    ["a repository read", "Item.all(ItemsByTitle)", "Item", "Product"],
    ["a domain service", "Pricing.quote(1)", "Pricing", "Tariff"],
    ["a domain service operation", "Pricing.quote(1)", "quote", "price"],
    ["a sort path", "sort: [title asc", "title", "name", "sort:"],
    ["an argument of a create", "SalesApi.createItem(title:", "title", "name", "(title"],
    ["a create call argument", "Receipt.create(note: cmd", "note", "memo", "(note"],
    ["a construction key", "Line { qty: qty }", "qty", "count", "{ qty"],
    ["a macro argument", "routes(of: Core)", "Core", "Kernel"],
    ["a macro argument naming an api", "pages(of: [SalesApi])", "SalesApi", "ShopApi", "["],
    ["the api of a page macro", "via: [SalesApi]", "SalesApi", "ShopApi", "["],
    ["an operation a page macro leaves out", "except: [waive]", "waive", "forgo", "["],
    ["the page of a link", "to: Help.Faq()", "Faq", "Questions", "."],
    ["the area of a link", "to: Help.Faq()", "Help", "Aid"],
    ["the page of a bare `navigate`", "navigate(About)", "About", "Us"],
    ["a page the menu leaves out", "menu(except: [About", "About", "Us", "["],
    ["a state field a workflow assigns", "last := e.total", "last", "latest"],
    ["a field a fold assigns", "sum := sum", "sum", "amount"],
    ["the key of a projection", "key: receipt", "receipt", "slip"],
    ["a traceability ref", "Core.Sales.Item.touch,", "Item", "Product"],
    ["a record a route sends", "send Sales.IssueReceipt {", "IssueReceipt", "BookReceipt"],
    ["a field a route binds", '{ note: header "X-Note" }', "note", "memo"],
    ["a retrieval", "Item.all(ItemsByTitle)", "ItemsByTitle", "ByTitle"],
  ];
  it.each(cases)("%s", async (_label, line, name, newName, after) => {
    const out = await renameAt(tokenIn(line, name, after ?? ""), newName);
    expect(await errorsOf(out)).toEqual([]);
    expect(out).toMatch(new RegExp(`\\b${newName}\\b`));
  });

  it("refuses a new name that is taken", async () => {
    await expect(renameAt(tokenIn("aggregate Receipt has", "Receipt"), "Item")).rejects.toThrow(
      /would leave the model invalid/,
    );
  });

  it.each([
    ["a page a bare `navigate` would confuse with another", "navigate(About)", "About", "Faq"],
    ["a page of an area that takes the name `navigate` reads", "page Terms {", "Terms", "About"],
    [
      "a state field that hides an outer name",
      "receipt: Receipt id\n        last",
      "receipt",
      "Receipt",
    ],
  ])("refuses %s", async (_, line, name, newName) => {
    await expect(renameAt(tokenIn(line, name), newName)).rejects.toThrow(/would name another/);
  });

  // The assignment writes the state, whatever local has its name.
  it.each([
    ["a state field to a local of another type", "last := e.total", "last", "z", "let z =", "z :="],
    ["a local to a state field of another type", "let z =", "z", "last", "let last =", "last :="],
  ])("renames %s", async (_, line, name, newName, local, assigned) => {
    const out = await renameAt(tokenIn(line, name), newName);
    expect(out).toContain(`{ ${local} Receipt.get(e.receipt)  ${assigned} e.total }`);
  });

  it("refuses a name whose declaration it cannot find, naming the site", async () => {
    // a `from … as r` alias is bound by the query, not declared
    await expect(renameAt(tokenIn("join Item as i on r.item", "r", "on "), "row")).rejects.toThrow(
      /cannot be rewritten/,
    );
  });
});

describe("rename — a name that is read where another declaration has it", () => {
  const model = (members: string, beside = ""): string => `system S { subdomain D { context O {
    enum Mood { calm, loud }
    aggregate Task has crud { title: string  count: int  ${members} }
    ${beside}
  } } }`;

  it.each([
    [
      "a field to a `let`",
      model("operation finish() { let extra = 1  count := count + extra }"),
      "O.Task.count",
      "extra",
    ],
    [
      "a field to a parameter",
      model("operation finish(n: string) { title := title + n }"),
      "O.Task.title",
      "n",
    ],
    [
      "a field to a loop variable",
      model(
        "contains stages: Stage[]  entity Stage { size: int }  operation finish() { for s in stages { count := count + s.size } }",
      ),
      "O.Task.count",
      "s",
    ],
    [
      "a field to a lambda's parameter",
      model(
        "contains stages: Stage[]  entity Stage { size: int }  derived big: bool = stages.any(s => s.size > count)",
      ),
      "O.Task.count",
      "s",
    ],
    [
      "a field of an entity part to a parameter",
      model(
        "contains stages: Stage[]  entity Stage { size: int  operation grow(by: int) { size := size + by } }",
      ),
      "O.Task.Stage.size",
      "by",
    ],
    [
      "a field to an enum value",
      model("mood: Mood  operation hush() { mood := calm }"),
      "O.Task.title",
      "calm",
    ],
    [
      "a function to a criterion its gate would then read",
      model(
        "function f(): bool = count > 1  operation open() when f() { title := title }",
        "criterion G of Task = count > 2",
      ),
      "O.Task.f",
      "G",
    ],
    [
      "a function to a policy a derived field would then read",
      model(
        "function f(n: int): bool = count > n  derived big: bool = f(3)",
        "policy P(n: int): bool = n > 2",
      ),
      "O.Task.f",
      "P",
    ],
  ])("refuses %s", async (_, source, symbol, newName) => {
    expect((await validate(source)).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const out = await rename(asRoot(source), symbol, newName);
    expect(out).toMatchObject({
      error: "refused",
      message: expect.stringContaining(`would name another '${newName}'`),
    });
  });

  it("renames where every use still names the field", async () => {
    const source = model(
      "operation finish() { let extra = 1  this.count := this.count + extra }  operation open(n: int) { this.count := n }",
    );
    for (const name of ["extra", "n"])
      expect(await rename(asRoot(source), "O.Task.count", name)).toHaveProperty("edits");
  });
});

describe("rename — what the rename provider answers alone", () => {
  let models = 0;
  /** `source` after renaming the name `‸` stands before; throws the refusal. */
  async function renamed(marked: string, newName: string): Promise<string> {
    const text = asRoot(marked);
    const offset = text.indexOf("‸");
    const own = createDddServices(EmptyFileSystem);
    const d = own.shared.workspace.LangiumDocumentFactory.fromString<Model>(
      text.replace("‸", ""),
      URI.parse(`memory:///alone${models++}.ddd`),
    );
    own.shared.workspace.LangiumDocuments.addDocument(d);
    await own.shared.workspace.DocumentBuilder.build([d], { validation: true });
    const uri = d.textDocument.uri;
    const edit = await own.Ddd.lsp.RenameProvider!.rename(d, {
      textDocument: { uri },
      position: d.textDocument.positionAt(offset),
      newName,
    });
    const out = TextDocument.applyEdits(d.textDocument, edit!.changes![uri]!);
    expect(await errorsOf(out)).toEqual([]);
    return out;
  }

  const task = (members: string, beside = ""): string => `system S { subdomain D { context O {
    ${beside} aggregate Task has crud(updateOnly: true) { title: string  ${members} } } } }`;

  it.each([
    [
      "the parameter of a create",
      task("note: string?  create(title: string, ‸note: string?) { note := note }"),
      "create(title: string, memo: string?) { note := memo }",
    ],
    [
      "the field a create writes",
      task("‸note: string?  create(title: string, note: string?) { note := note }"),
      "memo: string?  create(title: string, note: string?) { memo := note }",
    ],
    [
      "that field, from the assignment",
      task("note: string?  create(title: string, note: string?) { ‸note := note }"),
      "memo: string?  create(title: string, note: string?) { memo := note }",
    ],
    [
      "that parameter, from its use",
      task("note: string?  create(title: string, note: string?) { note := ‸note }"),
      "create(title: string, memo: string?) { note := memo }",
    ],
    [
      "the parameter of an operation",
      task("note: string?  operation jot(‸note: string) { note := note }"),
      "operation jot(memo: string) { note := memo }",
    ],
    [
      "a `let` beside the field it is written to",
      task('note: string?  operation jot() { let ‸note = "x"  note := note }'),
      'let memo = "x"  note := memo',
    ],
    [
      "the parameter of an operation of a part",
      task(
        "contains ls: L[]  entity L { note: string  operation jot(‸note: string) { note := note } }",
      ),
      "operation jot(memo: string) { note := memo }",
    ],
    [
      "a field renamed to the parameter it is assigned",
      task("‸note: string?  operation jot(memo: string) { note := memo }"),
      "memo: string?  operation jot(memo: string) { memo := memo }",
    ],
  ])("%s keeps its namesake", async (_, source, want) => {
    expect(await renamed(source, "memo")).toContain(want);
  });

  const e2e = (fields: string, body: string, member = ""): string => `system S {
    subdomain D { context O has handlers {
      error Refused { why: string }
      valueObject Size { ${member || "w: int"} }
      aggregate Task has crud { ${fields}  size: Size  contains lines: Line[]  entity Line { qty: int }
        derived loud: string = title
        operation close(): Task or Refused { return this } }
    } }
    api A has routes(of: D) { httpStatus Refused -> 409 }
    storage pg { type: postgres }
    resource st { for: O, kind: state, use: pg }
    deployable d { platform: node contexts: [O] resources: [st] serves: A port: 4000 }
    test e2e "t" against d {
      let p = A.createTask(title: "a", size: { w: 1 })
      let read = A.getTaskById(id: p.id)
      ${body}
    }
  }
  language L { term Task { plural: Tasks } }`;

  it.each([
    ["a field", e2e("‸title: string", 'expect(read.title).toBe("a")'), "expect(read.memo)"],
    [
      "a field, from the read",
      e2e("title: string", 'expect(read.‸title).toBe("a")'),
      "expect(read.memo)",
    ],
    [
      "a field of a row of a page",
      e2e("‸title: string", 'let all = A.listTasks()  expect(all.items.first.title).toBe("a")'),
      "expect(all.items.first.memo)",
    ],
    [
      "a field one variant of an answer has",
      e2e("‸title: string", 'let c = A.closeTask(id: p.id)  expect(c.title).toBe("a")'),
      "expect(c.memo)",
    ],
  ])("%s follows its read in a `test e2e`", async (_, source, want) => {
    const out = await renamed(source, "memo");
    expect(out).toContain(want);
    expect(out).not.toMatch(/\.title\b/);
  });
});

describe("rename — a `language` term", () => {
  const TERM = "term Item { plural: Items }";

  it.each([
    ["the declaration", "aggregate Item has", "Item"],
    ["the term", TERM, "Item"],
  ])("follows its aggregate, from %s", async (_, line, name) => {
    const out = await renameAt(tokenIn(line, name), "Product");
    expect(await errorsOf(out)).toEqual([]);
    expect(out).toContain("aggregate Product has crud");
    // the declared plural is kept, so the routes do not move
    expect(out).toContain("term Product { plural: Items }");
    expect(out).toContain("SalesApi.createProduct(");
    expect(out).toContain("SalesApi.touchProduct(");
    expect(out).toContain("SalesApi.getProductById(");
  });

  it("reads the project's own terms, whichever model was built last", async () => {
    setDeclaredPlurals(new Map());
    const at = tokenIn("SalesApi.createItem(title:", "title", "(title");
    const out = await renameAt(at, "caption");
    expect(out).toContain('SalesApi.createItem(caption: "a"');
    expect(out).toContain("caption: string");
  });

  it("renames a term no declaration carries on its own", async () => {
    const out = await renameAt(tokenIn("term Glossary", "Glossary"), "Lexicon");
    expect(out).toBe(MODEL.replace("term Glossary", "term Lexicon"));
  });

  it("is copied when another declaration keeps the name", async () => {
    const shared = `language L { term Note { plural: Notes } }
system S { subdomain D {
  context A { aggregate Note { n: int } }
  context B { aggregate Note { n: int } }
} }`;
    const patched = await applyPatches(shared, [
      { op: "rename", target: "aggregate A.Note", source: "Memo" },
    ]);
    expect(patched.errors).toEqual([]);
    expect(patched.text).toContain("term Note { plural: Notes } term Memo { plural: Notes }");
    expect(patched.text).toContain("context B { aggregate Note {");
  });
});

describe("rename — the toolkit", () => {
  it.each([
    ["Sales.Item", "Product"],
    ["Sales.Item.title", "name"],
    ["Sales.Receipt", "Voucher"],
    ["Core", "Kernel"],
    ["Sales", "Selling"],
  ])("`rename` %s validates", async (symbol, newName) => {
    const result = await rename(MODEL, symbol, newName);
    expect("edits" in result ? "" : result.message).toBe("");
  });

  it("`rename` and `applyPatches` refuse, and name the site", async () => {
    const renamed = await rename(MODEL, "Sales.Item.display", "shown");
    expect("error" in renamed && renamed.error).toBe("refused");
    expect("message" in renamed && renamed.message).toContain("derived display");
    const patched = await applyPatches(MODEL, [
      { op: "rename", target: "aggregate Sales.Item.display", source: "shown" },
    ]);
    expect(patched.ok).toBe(false);
    expect(patched.text).toBe(MODEL);
    expect(patched.errors[0]!.message).toContain("derived display");
  });

  it("answers a refusal of the editor's rename, and does not throw it", async () => {
    const renamed = await rename(MODEL, "Sales.Receipt", "Item");
    expect("error" in renamed && renamed.error).toBe("refused");
  });

  it("`applyPatches` rewrites a dotted traceability ref", async () => {
    const patched = await applyPatches(MODEL, [
      { op: "rename", target: "aggregate Sales.Item", source: "Product" },
    ]);
    expect(patched.errors).toEqual([]);
    expect(patched.text).toContain("Core.Sales.Product.touch");
  });
});
