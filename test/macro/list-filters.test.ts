// `has handlers(of: Task, search: […], filters: […])`: which fields each takes, what
// the macros stand for, and the source `unfold` writes.  What the list answers is the corpus
// fixture `list-filters`.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { rename, unfoldMacro } from "../../src/api/refactor.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { projectContexts } from "../../src/language/composed-roots.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { isPayloadDecl } from "../../src/language/generated/ast.js";
import { loadProject } from "../../src/language/project-loader.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";
import { inAnyOrder } from "../_helpers/written-handlers.js";

const shop = (header: string, platform = "node"): string => `
system Shop {
  user { id: string  vip: bool }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    context Ordering has ${header} {
      enum Status { Open, Done }
      valueObject Size { w: int  h: int }
      abstract aggregate Item { label: string  rank: int }
      aggregate Person has crud { name: string }
      aggregate Task extends Item has crud {
        title: string
        status: Status
        done: bool
        due: datetime?
        day: date?
        cost: money
        share: decimal(5, 2)?
        big: long
        assignee: Person id?
        pay: int mask unless currentUser.vip
        phone: string sensitive(pii) mask unless currentUser.vip
        internal score: int = 0
        secret pin: string
        size: Size
        tags: string[]
        photo: File?
        dir: bool
        token stamp: int = 0
        derived loud: string = title.toUpper()
      }
      aggregate Gone is softDeletable, has crud { title: string }
      workflow Ship { task: Task id  create(t: Task id) { task := t } }
    }
    sensitivity { pii }
  }
  api CoreApi has routes(of: Core)
  storage primary { type: postgres }
  storage disk { type: localDisk }
  resource files { for: Ordering, kind: objectStore, use: disk }
  resource workState { for: Ordering, kind: state, use: primary }
  deployable api { platform: ${platform}, contexts: [Ordering], resources: [workState, files], serves: CoreApi, port: 3000, auth: required }
}
language Domain { term Task { plural: Tasks }  term Person { plural: People }  term Gone { plural: Gones }  term Item { plural: Items } }
`;

const REST = "handlers(of: Item), handlers(of: Person), handlers(of: Gone), handlers(of: Ship)";

async function unfold(source: string, macro: string): Promise<string> {
  const r = await unfoldMacro(source, macro, "Ordering");
  if (!("edits" in r)) throw new Error(JSON.stringify(r));
  return TextDocument.applyEdits(TextDocument.create("m.ddd", "ddd", 0, source), [...r.edits]);
}

const errorsOf = async (header: string): Promise<string[]> =>
  (await parseString(shop(header))).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${(d.data as { code?: string } | undefined)?.code ?? d.code}: ${d.message}`);

const QUALIFY =
  "handlers(of: Task, search: [label, title], " +
  "filters: [rank, status, done, due, day, cost, share, big, assignee])";

const BOTH = "search: searchFields(of: Task), filters: filterFields(of: Task)";

describe("`searchFields()` and `filterFields()`", () => {
  it("unfold in four steps, and each is the same app", async () => {
    const app = async (source: string) => inAnyOrder(await generateSystemFiles(source));
    const whole = shop("handlers(search: searchFields(), filters: filterFields())");
    const same = await app(whole);

    // One call per declaration; the lists still follow the model.
    const each = await unfold(whole, "handlers");
    expect(each).toContain(`handlers(of: Task, ${BOTH})`);
    expect(each).toContain("handlers(of: Item), ");
    expect(each).toContain("handlers(of: Ship)");
    expect(await app(each)).toEqual(same);

    // One list, then the other.
    const searched = await unfold(each, "searchFields(of: Task)");
    expect(searched).toContain(
      "handlers(of: Task, search: [label, title], filters: filterFields(of: Task))",
    );
    expect(await app(searched)).toEqual(same);
    const listed = await unfold(searched, "filterFields(of: Task)");
    expect(listed).toContain(QUALIFY);
    expect(await app(listed)).toEqual(same);
    // The time of a deletion is empty in every row shown.  A list of no fields is not written.
    const gone = await unfold(each, "filterFields(of: Gone)");
    expect(gone).toContain("handlers(of: Gone, search: searchFields(of: Gone))");
    expect(await app(gone)).toEqual(same);

    // The record, the criterion and the handler.
    const written = await unfold(listed, QUALIFY);
    expect(written).toContain("criterion ListTasksFilter(q: string?, rankFrom: int?, rankTo: int?");
    for (const condition of [
      "matches(q, this.label, this.title)",
      "(status == null or status.contains(this.status))",
      "(done == null or this.done == done)",
      "(dueFrom == null or this.due >= dueFrom) and (dueBefore == null or this.due < dueBefore)",
      "(dayFrom == null or this.day >= dayFrom) and (dayTo == null or this.day <= dayTo)",
      "(assignee == null or this.assignee == assignee)",
    ])
      expect(written).toContain(condition);
    expect(written).toMatch(/shareFrom: decimal\(5, 2\)\?/);
    expect(await app(written)).toEqual(same);
  }, 180_000);

  it("leave out what `except:` names, for the aggregates that have it", async () => {
    const source = shop("handlers(search: searchFields(except: [label, name]))");
    expect(await errorsOf("handlers(search: searchFields(except: [label, name]))")).toEqual([]);
    const each = await unfold(source, "handlers");
    expect(each).toContain("handlers(of: Task, search: searchFields(of: Task, except: [label]))");
    expect(each).toContain("handlers(of: Gone, search: searchFields(of: Gone))");
    expect(await unfold(each, "searchFields(of: Task, except: [label])")).toContain(
      "handlers(of: Task, search: [title])",
    );
  });

  it("write no filter whose parameter the search takes", async () => {
    const source = shop(
      `handlers(of: Task, search: searchFields(of: Task), filters: filterFields(of: Task)), ${REST}`,
    ).replace("done: bool", "q: bool");
    const listed = await unfold(source, "filterFields(of: Task)");
    expect(listed).toContain("filters: [rank, status, due,");
    expect((await parseString(listed)).errors).toEqual([]);
  });

  it("write no argument for a list without fields, wherever it stands", async () => {
    const source = shop(
      `handlers(filters: filterFields(of: Person), of: Person), ${REST.replace("handlers(of: Person), ", "")}, handlers(of: Task)`,
    );
    const listed = await unfold(source, "filterFields(of: Person)");
    expect(listed).toContain("has handlers(of: Person), ");
    expect((await parseString(listed)).errors).toEqual([]);
  });

  it("have no list to write before `handlers` names one aggregate", async () => {
    const source = shop("handlers(search: searchFields())");
    expect(await unfoldMacro(source, "searchFields", "Ordering")).toMatchObject({
      error: "cannot-unfold",
      message: expect.stringContaining("Unfold 'handlers' first"),
    });
  });

  it.each([
    ["handlers(search: searchFields(except: [nope]))", "leaves out 'nope'"],
    [
      `handlers(of: Task, search: searchFields(of: Task, except: [pay])), ${REST}`,
      "leaves out 'pay'",
    ],
    ["handlers(search: searchFields(of: Task))", "stands in a `handlers` for every aggregate"],
    [`handlers(of: Task, search: searchFields()), ${REST}`, "write `searchFields(of: Task)`"],
    [`handlers(of: Task, search: searchFields(of: Gone)), ${REST}`, "not of 'Gone'"],
    ["handlers(search: filterFields())", "or `searchFields()`"],
    ["handlers(search: all)", "or `searchFields()`"],
    ["handlers(search: searchFields(only: [title]))", "or `searchFields()`"],
    ["handlers(of: searchFields())", "takes no macro"],
  ])("%s", async (header, message) => {
    const errors = (await errorsOf(header)).filter((e) => /scaffold-list|kind-mismatch/.test(e));
    expect(errors).toEqual([expect.stringContaining(message)]);
  });

  it("a renamed field is renamed in the lists", async () => {
    const source = shop(
      `handlers(of: Task, search: searchFields(of: Task, except: [title]), filters: [done]), ${REST}`,
    );
    const r = await rename(source, "Ordering.Task.title", "headline");
    if (!("edits" in r)) throw new Error(JSON.stringify(r));
    const out = TextDocument.applyEdits(TextDocument.create("m.ddd", "ddd", 0, source), [
      ...r.edits,
    ]);
    expect(out).toContain("except: [headline]");
  });
});

describe("without either argument", () => {
  it("a list has no search and no filter", async () => {
    const opened = await unfold(shop("handlers"), "handlers");
    expect(await unfold(opened, "handlers(of: Task)")).not.toContain("ListTasksFilter");
  });
});

describe("a written list refuses, field by field", () => {
  it.each([
    ["search: [nope]", "is not a field of 'Task'"],
    ["search: [title, title]", "names 'title' twice"],
    ["search: [rank]", "takes string fields"],
    ["search: [loud]", "is not a field of 'Task'"],
    ["search: [phone]", "has a `mask unless`"],
    ["search: [pin]", "is not served"],
    ["filters: [title]", "A string field goes in `search:`"],
    ["filters: [tags]", "takes enum, bool"],
    ["filters: [size]", "takes enum, bool"],
    ["filters: [photo]", "takes enum, bool"],
    ["filters: [pay]", "has a `mask unless`"],
    ["filters: [score]", "is not served"],
    ["filters: [stamp]", "is a `token`"],
    ["filters: [dir]", "the request parameter 'dir'"],
  ])("%s", async (args, message) => {
    const errors = (await errorsOf(`handlers(of: Task, ${args}), ${REST}`)).filter((e) =>
      e.startsWith("loom.scaffold-list-field"),
    );
    expect(errors).toEqual([expect.stringContaining(message)]);
  });

  it("a `sensitive` field", async () => {
    const source = shop(`handlers(of: Task, search: [email]), ${REST}`).replace(
      "tags: string[]",
      "email: string sensitive(pii)",
    );
    const { errors } = await parseString(source);
    expect(errors).toContainEqual(expect.stringContaining("'Task.email' is `sensitive`"));
  });

  it.each([
    ["handlers(search: [title])", "names fields of one aggregate"],
    [
      `handlers(of: Item), handlers(of: Task), handlers(of: Person), handlers(of: Gone), handlers(of: Ship, filters: filterFields(of: Ship))`,
      "'Ship' is none",
    ],
    [
      "handlers(of: Item, search: searchFields(of: Item)), handlers(of: Task)",
      "'Item' is abstract",
    ],
  ])("%s", async (header, message) => {
    const errors = (await errorsOf(header)).filter((e) => e.startsWith("loom.scaffold-list-of"));
    expect(errors).toEqual([expect.stringContaining(message)]);
  });
});

describe("the type of a field", () => {
  const DESK = `
      valueObject Size { w: int }
      aggregate Task has crud { title: string  level: Level  prio: Other.Prio  size: Size  kind: Kind }
      enum Kind { A, B }`;
  /** A project of three files: root-level declarations, another context, and the system. */
  const project = (desk: string, shared = "enum Level { Low, High }") => ({
    "shared.ddd": shared,
    "other.ddd": `context Other has handlers {
  published enum Prio { Now, Later }
  enum Size { S, L }
  aggregate Thing has crud { size: Size  prio: Prio }
}`,
    "main.ddd": `import "./shared.ddd"
import "./other.ddd"
system Shop {
  subdomain Core { context Desk has handlers(filters: filterFields()) {${desk}
  } }
  subdomain More { context Rest has handlers { aggregate Left has crud { at: int } } }
  api A has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: node, contexts: [Desk], resources: [st], serves: A, port: 4000 }
}
language Domain { term Task { plural: Tasks }  term Left { plural: Lefts }  term Thing { plural: Things } }`,
  });
  /** The project of `files`, loaded from disk as the CLI loads it. */
  const projectOf = async (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-list-filters-"));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const { shared } = createDddServices(NodeFileSystem);
    const { entry, all } = await loadProject(URI.file(path.join(dir, "main.ddd")), shared);
    await shared.workspace.DocumentBuilder.build(all, { validation: true });
    const errors = all.flatMap((d) =>
      (d.diagnostics ?? []).filter((x) => x.severity === 1).map((x) => x.message),
    );
    fs.rmSync(dir, { recursive: true });
    return { model: entry.parseResult.value, errors };
  };
  const listRecord = async (files: Record<string, string>) => {
    const { model, errors } = await projectOf(files);
    const desk = projectContexts(model).find((c) => c.name === "Desk")!;
    const record = desk.members.filter(isPayloadDecl).find((p) => p.name === "ListTasks")!;
    return { fields: record.fields.map((f) => f.name), errors };
  };

  it("is found in another file, by its context, and its own context's first", async () => {
    const { fields, errors } = await listRecord(project(DESK));
    // `Size` is a value object here, though another context has an enum of that name.
    expect(fields).toEqual(["level", "prio", "kind"]);
    expect(errors).toEqual([]);
  });

  it("is found once its file is opened, after the one with the macro", async () => {
    const files = project(DESK);
    const { shared } = createDddServices(NodeFileSystem);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-list-filters-"));
    const uri = (name: string) => URI.file(path.join(dir, name));
    for (const name of ["main.ddd", "other.ddd", "shared.ddd"] as const) {
      fs.writeFileSync(path.join(dir, name), files[name]);
      shared.workspace.LangiumDocuments.addDocument(
        shared.workspace.LangiumDocumentFactory.fromString(files[name], uri(name)),
      );
      await shared.workspace.DocumentBuilder.update([uri(name)], []);
    }
    fs.rmSync(dir, { recursive: true });
    const main = shared.workspace.LangiumDocuments.getDocument(uri("main.ddd"))!;
    const desk = projectContexts(main.parseResult.value).find((c) => c.name === "Desk")!;
    const record = desk.members.filter(isPayloadDecl).find((p) => p.name === "ListTasks")!;
    expect(record.fields.map((f) => f.name)).toEqual(["level", "prio", "kind"]);
    expect((main.diagnostics ?? []).filter((d) => d.severity === 1).map((d) => d.message)).toEqual(
      [],
    );
  });

  it("is never passed over where it cannot be told", async () => {
    const both = "enum Level { Low, High }\nvalueObject Level { n: int }";
    const { fields, errors } = await listRecord(project(DESK, both));
    expect(fields).toEqual(["prio", "kind"]);
    expect(errors).toContainEqual(expect.stringContaining("type of 'Task.level' cannot be told"));
  });
});

describe("on a frozen backend", () => {
  it("is refused", async () => {
    const source = shop("handlers(search: searchFields(), filters: filterFields())", "dotnet");
    const found = validateLoomModel(await buildLoomModel(source)).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(found.map((d) => d.message)).toContainEqual(expect.stringContaining("a word search"));
  });
});
