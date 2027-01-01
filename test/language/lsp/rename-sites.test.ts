// Uses a rename has to follow, or to refuse over, that are in no reference: the
// placeholder of a route, state written beside a parameter of its name, and text a syntax
// error hides.

import { EmptyFileSystem, type LangiumDocument, URI } from "langium";
import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { createDddServices } from "../../../src/language/ddd-module.js";

/** The files after renaming the name at `§` in one of them; throws the refusal. */
async function renamed(
  files: Record<string, string>,
  newName: string,
): Promise<Record<string, string>> {
  const { shared, Ddd } = createDddServices(EmptyFileSystem);
  let at: { doc: LangiumDocument; offset: number } | undefined;
  const docs = Object.entries(files).map(([name, marked]) => {
    const doc = shared.workspace.LangiumDocumentFactory.fromString(
      marked.replace("§", ""),
      URI.parse(`memory:///p/${name}`),
    );
    shared.workspace.LangiumDocuments.addDocument(doc);
    if (marked.includes("§")) at = { doc, offset: marked.indexOf("§") };
    return doc;
  });
  await shared.workspace.DocumentBuilder.build(docs, { validation: true });
  const { doc, offset } = at!;
  const edit = await Ddd.lsp.RenameProvider!.rename(doc, {
    textDocument: { uri: doc.textDocument.uri },
    position: doc.textDocument.positionAt(offset),
    newName,
  });
  return Object.fromEntries(
    docs.map((d, i) => [
      Object.keys(files)[i]!,
      TextDocument.applyEdits(d.textDocument, edit?.changes?.[d.textDocument.uri] ?? []),
    ]),
  );
}

/** `source`, of which `§` marks the name to rename. */
const rename = async (source: string, newName: string): Promise<string> =>
  (await renamed({ "main.ddd": source }, newName))["main.ddd"]!;

describe("rename of a field a route's path fills", () => {
  const model = (field: string, path: string, binds = ""): string => `system S {
  subdomain D { context O has handlers {
    aggregate Task has crud { title: string }
    query Peek { ${field}: Task id  by: string }
    queryHandler Peek(q: Peek): string { let t = Task.get(q.${field.replace("§", "")}) return t.title }
  } }
  api A has routes(of: D) { route GET "${path}" send O.Peek${binds} }
}`;

  it("rewrites the placeholder", async () => {
    expect(await rename(model("§task", "/peek/{task}/{by}"), "job")).toBe(
      model("job", "/peek/{job}/{by}"),
    );
  });

  it("leaves a placeholder that a binding fills from another field", async () => {
    const bound = (field: string): string =>
      model(field, "/peek/{t}", ` { ${field.replace("§", "")}: path "t" }`);
    expect(await rename(bound("§task"), "job")).toBe(bound("job"));
  });
});

describe("rename of a field to a placeholder another field fills", () => {
  const model = (path: string, binds: string): string => `system S {
  subdomain D { context O has handlers {
    query Q { §name: string  other: string }
    queryHandler Q(c: Q): string { return c.name + c.other }
  } }
  api A has routes(of: D) { route GET "${path}" send O.Q { ${binds} } }
}`;

  it.each([
    ["beside its own placeholder", "/q/{name}/{label}", 'other: path "label"'],
    ["from the query string", "/q/{label}", 'other: path "label"'],
  ])("is refused, %s", async (_, path, binds) => {
    await expect(rename(model(path, binds), "label")).rejects.toThrow(
      /main\.ddd:6: the path of this route has a '\{label\}' that another field fills/,
    );
  });

  it("goes ahead where the placeholder is its own", async () => {
    expect(await rename(model("/q/{label}", 'name: path "label"'), "label")).toContain(
      'label: path "label"',
    );
  });
});

describe("rename of what a generated command takes its field from", () => {
  const model = (field: string, param: string): string => `system S {
  subdomain D { context O has handlers {
    aggregate Task has crud {
      ${field}: string
      operation ship(${param}: string) { ${field.replace("§", "")} := ${param.replace("§", "")} }
    }
    criterion Titled(${param.replace("§", "")}x: string) of Task = ${field.replace("§", "")} == ${param.replace("§", "")}x
    workflow W { create(x: Task id, y: string) {
      send ShipTask { id: x, ${param.replace("§", "")}: y }
      send CreateTask { ${field.replace("§", "")}: y }
      send UpdateTask { id: x, ${field.replace("§", "")}: y }
    } }
  } }
  api A has routes(of: D) {
    route POST "/t/{id}/ship/{${param.replace("§", "")}}" send O.ShipTask
    route POST "/mk/{${field.replace("§", "")}}" send O.CreateTask
  }
}`;

  it("rewrites the uses of an operation's parameter", async () => {
    expect(await rename(model("title", "§carrier"), "via")).toBe(
      model("title", "via").replaceAll("viax", "carrierx"),
    );
  });

  it("rewrites the uses of a field `has crud` takes", async () => {
    expect(await rename(model("§title", "carrier"), "heading")).toBe(model("heading", "carrier"));
  });

  describe("where the aggregate writes its own create", () => {
    const own = (field: string, param: string): string => {
      const [f, p] = [field, param].map((n) => n.replace("§", ""));
      return `system S {
  subdomain D { context O has handlers {
    aggregate Entry { ${field}: string  create(${param}: string) { ${f} := ${p} } }
    workflow W { create(x: string) { send CreateEntry { ${p}: x } } }
  } }
  api A has routes(of: D) { route POST "/mk/{${p}}" send O.CreateEntry }
}`;
    };

    it("leaves the command when the field is renamed: it carries the parameter", async () => {
      expect(await rename(own("§who", "who"), "label")).toBe(own("label", "who"));
    });

    it("rewrites the uses of the create's parameter", async () => {
      expect(await rename(own("who", "§who"), "label")).toBe(own("who", "label"));
    });
  });

  it("rewrites the placeholder of a parameter a criterion's or a projection's read takes", async () => {
    const reads = (param: string, max: string): string => `system S {
  subdomain D { context O has handlers, pagedHandler(of: Titled) {
    aggregate Task has crud { title: string  size: int }
    criterion Titled(${param}: string) of Task = title == ${param.replace("§", "")}
    projection Small(${max}: int) { from Task where size < ${max.replace("§", "")} }
  } }
  api A has routes(of: D) {
    route GET "/titled/{${param.replace("§", "")}}" send O.ListTaskByTitled
    route GET "/small/{${max.replace("§", "")}}" send O.ListSmall
  }
}`;
    expect(await rename(reads("§called", "max"), "named")).toBe(reads("named", "max"));
    expect(await rename(reads("called", "§max"), "limit")).toBe(reads("called", "limit"));
  });
});

describe("rename of a parameter to a placeholder another field of its command fills", () => {
  it("is refused", async () => {
    const source = `system S {
  subdomain D { context O has handlers {
    aggregate Task has crud { title: string  operation ship(§carrier: string, note: string) { title := carrier + note } }
  } }
  api A has routes(of: D) {
    route POST "/t/{id}/{key}/{carrier}" send O.ShipTask { note: path "key" }
  }
}`;
    await expect(rename(source, "key")).rejects.toThrow(
      /main\.ddd:6: the path of this route has a '\{key\}' that another field fills/,
    );
  });
});

describe("rename beside a parameter with the name of the state it is assigned to", () => {
  const hosts: Record<string, (state: string, param: string, body: string) => string> = {
    component: (s, p, b) =>
      `system S { ui W { component Bar(x: string) { state { ${s}: string = "" } action jot(${p}: string) { ${b} } body: Button { "a", onClick: jot(x) } } } }`,
    page: (s, p, b) =>
      `system S { ui W { page Home { route: "/" state { ${s}: string = "" } action jot(${p}: string) { ${b} } body: Button { "a", onClick: jot("x") } } } }`,
    store: (s, p, b) =>
      `system S { ui W { store Basket { state { ${s}: string = "" } action jot(${p}: string) { ${b} } } } }`,
    workflow: (s, p, b) =>
      `system S { subdomain D { context O { aggregate Task { title: string } workflow Track { task: Task id  ${s}: string  create(task: Task id, ${p}: string) { ${b} } } } } }`,
  };

  it.each(Object.keys(hosts))("renames the one it is asked for, in a %s", async (host) => {
    const at = hosts[host]!;
    expect(await rename(at("note", "§note", "note := note"), "memo")).toBe(
      at("note", "memo", "note := memo"),
    );
    expect(await rename(at("§note", "note", "note := note"), "memo")).toBe(
      at("memo", "note", "memo := note"),
    );
  });
});

describe("rename while a file of the project has a syntax error", () => {
  const TASK = `subdomain D { context O has handlers { aggregate Task has crud { §title: string  done: bool } } }
api A has routes(of: D)
`;
  const main = (paged: string, label = "title"): string => `import "./a.ddd"
system S { ui W { page P { route: "/p" body: QueryView { of: A.listTasks(), paged: ${paged}, data: rows => Table { columns(of: Task, except: [${label}]), rows: rows.items } } } } }
language E { term Task { plural: Tasks } }
`;

  it("is refused where the skipped text holds the name, and says where", async () => {
    await expect(renamed({ "a.ddd": TASK, "main.ddd": main(": true") }, "heading")).rejects.toThrow(
      /main\.ddd:2: 'title' stands in text that a syntax error hides/,
    );
  });

  it("goes ahead where it does not", async () => {
    const out = await renamed({ "a.ddd": TASK, "main.ddd": main(": true", "done") }, "heading");
    expect(out["a.ddd"]).toContain("heading: string");
  });

  it.each([
    ["title", `title: "Hello" body: Text { "x" }`],
    ["label", `body: Stat { label: "Hello", value: "1" }`],
    ["state", `state { n: int = 1 } body: Text { "x" }`],
    ["data", `body: QueryView { of: A.listTasks(), paged: true, data: rows => Text { "x" } }`],
  ])("goes ahead beside a word of the language that reads `%s`", async (name, page) => {
    const main = `import "./a.ddd"
system S { ui W {
  page P { route: "/p" ${page} }
  page Bad { route: "/b" body: Text { "x" : } }
} }`;
    const out = await renamed(
      { "a.ddd": TASK.replace("title", name), "main.ddd": main },
      "heading",
    );
    expect(out["a.ddd"]).toContain("heading: string");
    expect(out["main.ddd"]).toBe(main);
  });

  it("rewrites the same text once the error is gone", async () => {
    const out = await renamed({ "a.ddd": TASK, "main.ddd": main("true") }, "heading");
    expect(out["main.ddd"]).toBe(main("true", "heading"));
  });
});
