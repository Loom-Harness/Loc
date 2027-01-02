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

describe("rename of what a macro names a declaration after", () => {
  /** The names `has handlers` and its kin build, each where the source spells it. */
  const model = (n: { agg?: string; op?: string; by?: string; small?: string; flow?: string }) => {
    const { agg = "Task", op = "ship", by = "Titled", small = "Small", flow = "Track" } = n;
    const plain = (name: string): string => name.replace("§", "");
    const cap = (name: string): string => plain(name).replace(/^./, (c) => c.toUpperCase());
    const ship = /[A-Z]/.test(plain(op)) ? cap(op) : `${cap(op)}${plain(agg)}`;
    return `system S {
  subdomain D { context O has handlers, pagedHandler(of: ${plain(by)}) {
    aggregate ${agg} has crud { title: string  operation ${op}(carrier: string) { title := carrier } }
    criterion ${by}(called: string) of ${plain(agg)} = title == called
    projection ${small}(max: int) { from ${plain(agg)} where title.length < max }
    workflow ${flow} { create(note: string) { let m = 1 } }
    command Look { id: ${plain(agg)} id }
    commandHandler Look(q: Look): ${plain(agg)}Response { return ${plain(agg)}.get(q.id) }
    workflow W { create(x: ${plain(agg)} id) {
      send ${ship} { id: x, carrier: "a" }
      send Create${plain(agg)} { title: "b" }
      send Start${plain(flow)} { note: "c" }
    } }
  } }
  api A has routes(of: D) {
    httpStatus Create${plain(agg)} -> 201
    route POST "/mk/{id}" send O.${ship}
    route GET "/titled/{called}" send O.List${plain(agg)}By${plain(by)}
    route GET "/small/{max}" send O.List${plain(small)}
  }
}`;
  };

  it.each([
    ["an operation", { op: "§ship" }, "dispatch", { op: "dispatch" }],
    ["an operation, to a name that stands alone", { op: "§ship" }, "shipIt", { op: "shipIt" }],
    ["an operation, from a name that stands alone", { op: "§shipIt" }, "ship", { op: "ship" }],
    ["an aggregate", { agg: "§Task" }, "Job", { agg: "Job" }],
    ["a criterion", { by: "§Titled" }, "Named", { by: "Named" }],
    ["a projection", { small: "§Small" }, "Short", { small: "Short" }],
    ["a workflow", { flow: "§Track" }, "Follow", { flow: "Follow" }],
  ])("rewrites the uses of the names of %s", async (_, from, to, want) => {
    expect(await rename(model(from), to)).toBe(model(want));
  });

  it("rewrites the name another declaration gives up for the new one", async () => {
    // `addLine` of one aggregate alone is `AddLine`; of two it is `AddLineOrder`.
    const two = (op: string, sent: string): string => `system S {
  subdomain D { context O has handlers {
    aggregate Order has crud { note: string  operation addLine(l: string) { note := l } }
    aggregate Quote has crud { note: string  operation ${op}(l: string) { note := l } }
    workflow W { create(x: Order id) { send ${sent} { id: x, l: "a" } } }
  } }
  api A has routes(of: D)
}`;
    expect(await rename(two("§jot", "AddLine"), "addLine")).toBe(two("addLine", "AddLineOrder"));
  });

  it("leaves a record of the same name in another context", async () => {
    const both = (op: string, sent: string): string => `system S {
  subdomain D {
    context O has handlers {
      aggregate Task has crud { title: string  operation ${op}(c: string) { title := c } }
    }
    context P { command ShipTask { c: string }  commandHandler Ship(q: ShipTask): string { return q.c } }
  }
  api A has routes(of: D) {
    route POST "/a/{id}" send O.${sent}
    route POST "/b/{c}" send P.ShipTask
  }
}`;
    expect(await rename(both("§ship", "ShipTask"), "dispatch")).toBe(
      both("dispatch", "DispatchTask"),
    );
  });
});

describe("rename of a field and the parameter that fills it", () => {
  const model = (field: string, param: string, body = ""): string => `system S {
  subdomain D { context O has handlers {
    aggregate Task { ${field}: string  size: int  create(${param}: string, size: int) { ${body} } }
    workflow W { create(y: string) { send CreateTask { ${param.replace("§", "")}: y, size: 1 } } }
  } }
  api A has routes(of: D) { route POST "/mk/{${param.replace("§", "")}}" send O.CreateTask }
}`;

  it.each([
    ["the parameter", model("title", "§title")],
    ["the field", model("§title", "title")],
  ])("takes both, from %s", async (_, source) => {
    expect(await rename(source, "heading")).toBe(model("heading", "heading"));
  });

  it("takes the one where the body assigns the field", async () => {
    expect(await rename(model("title", "§title", "title := title"), "heading")).toBe(
      model("title", "heading", "title := heading"),
    );
  });

  it("takes the create of a subtype", async () => {
    const sub = (
      name: string,
      at = "",
    ): string => `system S { subdomain D { context O has handlers {
  abstract aggregate Base { ${at}${name}: string }
  aggregate Leaf extends Base { size: int  create(${name}: string, size: int) { } }
} } }`;
    expect(await rename(sub("title", "§"), "heading")).toBe(sub("heading"));
  });

  it("takes the id of a workflow and the parameter that gives it", async () => {
    const flow = (
      name: string,
      at = "",
    ): string => `system S { subdomain D { context O has handlers {
  aggregate Task has crud { title: string }
  workflow W { ${at}${name}: Task id  create(${name}: Task id) { let m = 1 } }
} } }`;
    expect(await rename(flow("task", "§"), "job")).toBe(flow("job"));
  });
});

describe("rename of an argument in a `test e2e`", () => {
  const model = (create: string, param: string, field = "title", body = ""): string => `system S {
  subdomain D { context O has handlers {
    aggregate Task has crud(updateOnly: true) { ${field}: string  create(${create}: string) { ${body} }
      operation addNote(${param}: string) { ${field.replace("§", "")} := ${param.replace("§", "")} } }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: O, kind: state, use: pg }
  deployable d { platform: node contexts: [O] resources: [st] serves: A port: 4000 }
  test e2e "t" against d {
    let p = A.createTask(${create.replace("§", "")}: "a")
    A.addNote(id: p.id, ${param.replace("§", "")}: "b")
    A.updateTask(id: p.id, ${field.replace("§", "")}: "c")
  }
}`;

  it("follows the parameter of an operation", async () => {
    expect(await rename(model("title", "§a"), "b")).toBe(model("title", "b"));
  });

  it("follows the parameter of a create, and not the field it is assigned to", async () => {
    const assigned = (create: string, field: string): string => {
      const [c, f] = [create, field].map((n) => n.replace("§", ""));
      return model(create, "a", field, `${f} := ${c}`);
    };
    expect(await rename(assigned("§title", "title"), "called")).toBe(assigned("called", "title"));
    expect(await rename(assigned("title", "§title"), "called")).toBe(assigned("title", "called"));
  });
});

describe("rename of what a `seed` row names", () => {
  const model = (n: { field?: string; amount?: string; mood?: string }): string => {
    const { field = "title", amount = "amount", mood = "calm" } = n;
    const [f, a, m] = [field, amount, mood].map((x) => x.replace("§", ""));
    return `system S { subdomain D { context O has handlers {
  enum Mood { ${mood}, loud }
  valueObject Price { ${amount}: int }
  aggregate Task has crud { ${field}: string  price: Price  mood: Mood }
  seed raw { Task { id: "11111111-1111-1111-1111-111111111111", ${f}: "x", price: { ${a}: 1 }, mood: ${m} } }
  seed more { Task { ${f}: "y", price: { ${a}: 2 }, mood: ${m} } }
} } }`;
  };

  it.each([
    ["a field", { field: "§title" }, "heading", { field: "heading" }],
    ["a field of a value object", { amount: "§amount" }, "cents", { amount: "cents" }],
    ["an enum value", { mood: "§calm" }, "quiet", { mood: "quiet" }],
  ])("rewrites %s", async (_, from, to, want) => {
    expect(await rename(model(from), to)).toBe(model(want));
  });
});

describe("rename of an error an api maps to a status", () => {
  it("rewrites the `httpStatus`", async () => {
    const model = (
      name: string,
      at = "",
    ): string => `system S { subdomain D { context O has handlers {
  error ${at}${name} { why: string }
  aggregate Task has crud { title: string  operation close(): string or ${name} { fail ${name} { why: title } } }
} } api A has routes(of: D) { httpStatus ${name} -> 409 } }`;
    expect(await rename(model("Refused", "§"), "Denied")).toBe(model("Denied"));
  });
});

describe("rename of a parameter read off the command a workflow starts on", () => {
  it("rewrites the read", async () => {
    const model = (
      by: string,
      at = "",
    ): string => `system S { subdomain D { context O has handlers {
  aggregate Task has crud { title: string  operation ship(${at}${by}: string) { title := ${by} } }
  workflow W { create(c: CreateTask, x: string) { let m = c.title } create go(c: ShipTask, n: int) { let m = c.${by} } }
} } }`;
    expect(await rename(model("carrier", "§"), "via")).toBe(model("via"));
  });
});

describe("rename of what a resource says of its tables", () => {
  const model = (n: { agg?: string; field?: string; part?: string; base?: string }): string => {
    const { agg = "Task", field = "title", part = "Line", base = "code" } = n;
    const [a, f, p, b] = [agg, field, part, base].map((x) => x.replace("§", ""));
    return `system S {
  subdomain D {
    context O has handlers {
      abstract aggregate Base { ${base}: string }
      aggregate ${agg} extends Base has crud { ${field}: string  contains ls: ${p}[]  entity ${part} { ${f}: string } }
    }
    context P has handlers { aggregate Task has crud { title: string } }
  }
  storage p { type: postgres }
  resource o { for: O, kind: state, use: p, shape: { ${a}: relational }, inheritanceUsing: { ${a}: ownTable }, index: [${a}.${f}, ${a}.(${f}, ${b}), ${p}.title] }
  resource q { for: P, kind: state, use: p, shape: { Task: relational }, index: [Task.title] }
}`;
  };

  it.each([
    ["an aggregate", { agg: "§Task" }, "Job", { agg: "Job" }],
    ["an entity part", { part: "§Line" }, "Row", { part: "Row" }],
    ["an inherited field", { base: "§code" }, "label", { base: "label" }],
  ])("rewrites %s, and leaves the namesake of another context", async (_, from, to, want) => {
    expect(await rename(model(from), to)).toBe(model(want));
  });

  it("rewrites a field, and not the field of that name of a part", async () => {
    const out = await rename(model({ field: "§title" }), "label");
    expect(out).toContain("index: [Task.label, Task.(label, code), Line.title]");
    expect(out).toContain("index: [Task.title] }");
  });
});

describe("rename of a field an operation patches", () => {
  const model = (field: string, param: string, body: string): string => `system S {
  subdomain D { context O has handlers {
    aggregate Task has crud { ${field}: string  operation update(${param}: string) { ${body} } }
    workflow W { create(x: Task id, y: string) { send UpdateTask { id: x, ${param.replace("§", "")}: y } } }
  } }
}`;

  it.each([
    ["the field", model("§title", "title", "patch(title)")],
    ["the parameter", model("title", "§title", "patch(title)")],
  ])("takes both, from %s", async (_, source) => {
    expect(await rename(source, "label")).toBe(model("label", "label", "patch(label)"));
  });

  it("takes the one where the body assigns the field", async () => {
    expect(await rename(model("title", "§title", "title := title"), "label")).toBe(
      model("title", "label", "title := label"),
    );
  });
});
