// `columns`, `fields`, `cards`, `actions` and `stats` in a page body, and `menu` in a frame:
// an unfolded page keeps showing what the model declares and offering what the api routes,
// and an unfolded frame keeps linking every page.
//
// The proof compares generated web projects.  A model whose `has pages(…)` was
// unfolded and which then gained a field generates the same app as the model that
// kept the macro and gained it: byte for byte, so nothing here reads page text to
// say what a page shows.

import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { rename, unfoldMacro } from "../../src/api/refactor.js";
import type { NavTextEdit } from "../../src/diagnostics/contract.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const BASE = `title: string
        notes: string?
        done: bool
        secret pin: string
        internal hint: string = "x"
        salary: int mask unless currentUser.desk == "north"
        derived display: string = title`;

interface Shape {
  readonly members?: string;
  readonly ui?: string;
  readonly more?: string;
}

const system = ({ members = BASE, ui = "", more = "" }: Shape = {}): string => `
system Shop {
  user { id: string  desk: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    context Ordering has handlers {
      aggregate Task has crud {
        ${members}
      }
    }
    ${more}
  }
  api CoreApi has routes(of: Core)
  ui Web has pages(of: [CoreApi]), home { ${ui} }
  storage primary { type: postgres }
  resource workState { for: Ordering, kind: state, use: primary }
  ${more ? "resource notesState { for: Notes, kind: state, use: primary }  resource moneyState { for: Money, kind: state, use: primary }" : ""}
  deployable api { platform: node, contexts: [Ordering${more ? ", Notes, Money" : ""}], resources: [workState${more ? ", notesState, moneyState" : ""}], serves: CoreApi, port: 3000, auth: required }
  deployable web { platform: web, targets: api, ui: Web { CoreApi: api }, port: 3001, design: shadcn, auth: ui }
}
language Domain { term Task { plural: Tasks }  term Memo { plural: Memos } }
`;

const apply = (source: string, edits: readonly NavTextEdit[]): string =>
  TextDocument.applyEdits(TextDocument.create("m.ddd", "ddd", 0, source), [...edits]);

async function unfold(source: string, macro: string, on: string): Promise<string> {
  const r = await unfoldMacro(source, macro, on);
  if (!("edits" in r)) throw new Error(JSON.stringify(r));
  return apply(source, r.edits);
}

async function web(source: string): Promise<Record<string, string>> {
  const files = await generateSystemFiles(source);
  return Object.fromEntries([...files].filter(([path]) => path.startsWith("web/")));
}

const errorsOf = async (source: string): Promise<string[]> =>
  (await parseString(source)).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${(d.data as { code?: string } | undefined)?.code ?? d.code}: ${d.message}`);

/** A page of its own in the ui, holding `body` over a list and a record. */
const page = (body: string): string => `
    page Board(id: Task id) {
      route: "/board/:id"
      state { sortKey: string = "", sortDir: string = "", pageNum: int = 1 }
      body: Stack { ${body} }
    }`;
const table = (columns: string): string =>
  page(`QueryView { of: CoreApi.listTasks(page: pageNum, pageSize: 10, sortKey: sortKey, sortDir: sortDir), paged: true,
        data: rows => Table { ${columns}, rows: rows.items } }`);
const record = (entries: string): string =>
  page(
    `QueryView { of: CoreApi.getTaskById(id: id), single: true, data: data => Stack { ${entries} } }`,
  );

describe("an unfolded page follows the model", () => {
  const LATER = `priority: int
        marks: int[]
        contains steps: Phase[]
        contains lead: Phase?
        entity Phase { name: string  due: datetime? }
        derived display`;

  it("shows a field, a list and parts added after the unfold", async () => {
    const add = (source: string) => source.replace("derived display", LATER);
    const unfolded = add(await unfold(system(), "pages", "Web"));
    expect(unfolded).toContain("columns(of: Task, except: [title])");
    const app = await web(unfolded);
    expect(app).toEqual(await web(add(system())));
    expect(app["web/src/pages/tasks/list.tsx"]).toContain("priority");
  }, 60_000);

  it("hides a field that becomes `secret` or `internal` later, and refuses it in `except:`", async () => {
    for (const word of ["secret", "internal"]) {
      const hide = (source: string) => source.replace("notes: string?", `${word} notes: string?`);
      const unfolded = await unfold(system(), "pages", "Web");
      const left = unfolded.replace("except: [title]", "except: [title, notes]");
      expect(left).not.toBe(unfolded);
      const kept = await web(hide(system()));
      expect(await web(hide(unfolded)), word).toEqual(kept);
      expect(await errorsOf(hide(left)), word).toEqual([
        expect.stringContaining(
          "loom.page-macro-except: `columns(of: Task)` never shows 'notes': the api does not send it",
        ),
      ]);
    }
  }, 120_000);

  // One test per kind of field that not everybody reads or sends.
  it.each([
    "secret",
    "internal",
    "protected",
    "immutable",
    "stamped",
    "mask",
  ])("treats a `%s` field as the scaffolded page does", async (word) => {
    const field =
      word === "mask"
        ? 'extra: string mask unless currentUser.desk == "north"'
        : `${word} extra: string${word === "protected" || word === "internal" ? ' = "a"' : ""}`;
    const stamp = word === "stamped" ? '\n        stamp onCreate { extra := "b" }' : "";
    const source = system({ members: `${field}${stamp}\n        ${BASE}` });
    let written = await unfold(source, "pages", "Web");
    for (const macro of ["columns", "cards", "fields"])
      written = await unfold(written, macro, "Web");
    expect(written).not.toMatch(/\b(columns|fields|cards)\(/);
    const shown = !["secret", "internal"].includes(word);
    expect(written.includes("row.extra"), "a column").toBe(shown);
    expect(written.includes("data.extra"), "a line").toBe(shown);
    expect(await web(written)).toEqual(await web(source));
  }, 60_000);
});

describe("`except:`", () => {
  it("leaves the field out and keeps the rest", async () => {
    const written = await unfold(
      system({ ui: table("columns(of: Task, except: [done])") }),
      "columns",
      "Board",
    );
    expect(written).toContain("label(Task.notes)");
    expect(written).not.toContain("label(Task.done)");
  });

  it("names what a wide list leaves out, so nothing past the sixth column vanishes unsaid", async () => {
    const wide = Array.from({ length: 8 }, (_, i) => `f${i}: string`).join("\n        ");
    const written = await unfold(system({ members: `${wide}\n        ${BASE}` }), "pages", "Web");
    expect(written).toContain("columns(of: Task, except: [f6, f7, title, notes, done, salary])");
  });
});

describe("a page macro written by hand", () => {
  it("writes one level: `cards` leaves `columns` and `fields`", async () => {
    const members = `contains steps: Phase[]
        contains lead: Phase?
        entity Phase { name: string }
        ${BASE}`;
    const source = system({ members, ui: record("cards(of: Task, from: data)") });
    expect(await errorsOf(source)).toEqual([]);
    const written = await unfold(source, "cards", "Board");
    expect(written).toContain("Table { columns(of: Phase), rows: data.steps");
    expect(written).toContain("Stack { fields(of: Phase, from: data.lead) }");
    expect(await web(written)).toEqual(await web(source));
  }, 60_000);

  it("unfolds to nothing where there is nothing to show", async () => {
    const source = system({ ui: record('Text { "a" }, cards(of: Task, from: data)') });
    const written = await unfold(source, "cards", "Board");
    expect(written).toContain('Stack { Text { "a" } }');
    expect(await errorsOf(written)).toEqual([]);
  });

  it("sorts only a table that holds a sort", async () => {
    const plain = await unfold(system({ ui: table("columns(of: Task)") }), "columns", "Board");
    expect(plain).not.toContain("sortable: true");
    const sorted = system({ ui: table("columns(of: Task), sortKey: sortKey, sortDir: sortDir") });
    expect(await unfold(sorted, "columns", "Board")).toContain("sortable: true");
  });

  it("says that an optional record is not there, unless the page has asked", async () => {
    const members = `contains lead: Phase?
        entity Phase { name: string  done: bool  tags: string[] }
        ${BASE}`;
    const lines = async (entries: string) =>
      unfold(system({ members, ui: record(entries) }), "fields", "Board");
    const bare = await lines("fields(of: Phase, from: data.lead)");
    expect(bare.match(/data\.lead != null \?/g)).toHaveLength(3);
    const asked = await lines(
      'data.lead != null ? Stack { fields(of: Phase, from: data.lead) } : Text { "none" }',
    );
    expect(asked.match(/data\.lead != null \?/g)).toHaveLength(1);
    // A part of an absent part is absent, and so is an unset page state.
    const inner = system({
      members: members.replace(
        "tags: string[] }",
        "tags: string[]  contains site: Site }\n        entity Site { town: string }",
      ),
      ui: record("fields(of: Site, from: data.lead.site)"),
    });
    expect(await unfold(inner, "fields", "Board")).toContain("data.lead.site != null ?");
    const state = system({
      ui: record("fields(of: Task, from: picked)").replace(
        "pageNum: int = 1",
        "pageNum: int = 1, picked: Task?",
      ),
    });
    expect(await unfold(state, "fields", "Board")).toContain("picked != null ?");
  });

  it("keeps the comments beside and inside a call that writes nothing", async () => {
    const written = async (entries: string) => {
      const out = await unfold(system({ ui: record(entries) }), "cards", "Board");
      expect(await errorsOf(out), entries).toEqual([]);
      return out;
    };
    const cards = "cards(of: Task, from: data)";
    expect(await written(`${cards} /* a */, Text { "x" }`)).toContain("/* a */");
    expect(await written(`cards(of: Task, /* b */ from: data), Text { "x" }`)).toContain("/* b */");
    await written(`Text { "x" }, ${cards}, ${cards}`);
    await written(`${cards}, ${cards}, Text { "x" }`);
    await written(`Text { "x" }, ${cards} /* c */, ${cards}`);
    await written('Text { "x" }, cards(of: Task, // why\n from: data)');
  });

  it("follows a rename of the aggregate, of a field and of what `from:` reads", async () => {
    const source = system({
      ui: `${table("columns(of: Task, except: [notes])")}
    page Card2(id: Task id) {
      route: "/card/:id"
      use task = CoreApi.getTaskById(id: id)
      body: Stack { fields(of: Ordering.Task, from: task.data, except: [notes]) }
    }`,
    });
    const renamed = async (symbol: string, to: string) => {
      const r = await rename(source, symbol, to);
      if (!("edits" in r)) throw new Error(JSON.stringify(r));
      return apply(source, r.edits);
    };
    const aggregate = await renamed("Task", "Chore");
    expect(aggregate).toContain("columns(of: Chore, except: [notes])");
    expect(aggregate).toContain("fields(of: Ordering.Chore, from: task.data, except: [notes])");
    expect(await renamed("Ordering", "Planning")).toContain("fields(of: Planning.Task, from:");
    const field = await renamed("Task.notes", "remarks");
    expect(field).toContain("columns(of: Task, except: [remarks])");
    expect(field).toContain("fields(of: Ordering.Task, from: task.data, except: [remarks])");
  });
});

describe("`actions`", () => {
  /** Two operations, a gate, two the api never serves, and a command of the author's. */
  const MEMBERS = `${BASE}
        operation finish(note: string) { done := true }
        operation close() when not done { done := true }
        internal operation sweep() { done := true }
        private operation tidy() { done := true }`;
  const COMMAND = `command Rename { id: Task id, title: string }
      commandHandler Rename(cmd: Rename) { let t = Tasks.get(cmd.id)  t.finish("x") }`;
  const model = (shape: Shape & { command?: boolean } = {}): string => {
    const source = system({ members: MEMBERS, ...shape });
    return shape.command
      ? source
          .replace("aggregate Task has crud {", `${COMMAND}\n      aggregate Task has crud {`)
          .replace(
            "api CoreApi has routes(of: Core)",
            'api CoreApi has routes(of: Core) { route POST "/tasks/{id}/rename" send Ordering.Rename }',
          )
      : source;
  };
  const ALL = "actions(of: Task, via: [CoreApi], id: id, from: data)";
  const board = (args = ""): string => record(ALL.replace(")", `${args})`));

  it("offers an operation, a command and a delete that came after the unfold", async () => {
    const before = system().replace("has crud {", "has crud(updateOnly: true) {");
    expect(before).not.toBe(system());
    const add = (source: string) =>
      source
        .replace("has crud(updateOnly: true) {", "has crud {")
        .replace(
          "derived display",
          "operation finish(note: string) { done := true }\n derived display",
        )
        .replace("aggregate Task", `${COMMAND}\n aggregate Task`)
        .replace(
          "routes(of: Core)",
          'routes(of: Core) { route POST "/tasks/{id}/rename" send Ordering.Rename }',
        );
    const unfolded = await unfold(before, "pages", "Web");
    expect(unfolded).toContain(ALL);
    const app = await web(add(unfolded));
    expect(app).toEqual(await web(add(before)));
    for (const shown of ["tasks-op-finish", "tasks-op-rename", "tasks-destroy"])
      expect(app["web/src/pages/tasks/detail.tsx"], shown).toContain(shown);
  }, 60_000);

  it("drops the button of an operation that becomes `internal` or `private`", async () => {
    for (const word of ["internal", "private"]) {
      const hide = (source: string) =>
        source.replace("operation finish", `${word} operation finish`);
      const app = await web(hide(await unfold(model(), "pages", "Web")));
      expect(app, word).toEqual(await web(hide(model())));
      expect(app["web/src/pages/tasks/detail.tsx"]).not.toContain("tasks-op-finish");
    }
  }, 120_000);

  it("unfolds to the buttons and forms, and generates the same app", async () => {
    const source = model({ ui: board(), command: true });
    expect(await errorsOf(source)).toEqual([]);
    const written = await unfold(source, "actions", "Board");
    for (const part of [
      "OperationForm { CoreApi.finishTask(id: id)",
      "not can CoreApi.closeTask(id: id)",
      "OperationForm { CoreApi.rename(id: id)",
      'DestroyForm { CoreApi.destroyTask(id: id), testid: "tasks-destroy" }',
    ])
      expect(written.replace(/\s+/g, " ")).toContain(part);
    expect(written).not.toMatch(/sweep(Task)?\(id|tidy(Task)?\(id/);
    expect(await web(written)).toEqual(await web(source));
  }, 60_000);

  it("offers what the named apis route, each through the first that does", async () => {
    const two = (via: string) =>
      model({ ui: board(", except: [destroy]").replace("via: [CoreApi]", `via: [${via}]`) })
        .replace(
          "ui Web has",
          `api Desk {
    route GET "/desk/{id}" send Ordering.GetTaskById
    route POST "/desk/{id}/finish" send Ordering.FinishTask
    route POST "/desk/{id}/sweep" send Ordering.SweepTask
  }
  ui Web has`,
        )
        .replace("serves: CoreApi", "serves: [CoreApi, Desk]")
        .replace("{ CoreApi: api }", "{ CoreApi: api, Desk: api }");
    const written = async (via: string): Promise<string[]> =>
      (await unfold(two(via), "actions", "Board")).match(/OperationForm \{ \w+\.\w+/g) ?? [];
    expect(await written("Desk, CoreApi")).toEqual([
      "OperationForm { Desk.finishTask",
      "OperationForm { CoreApi.closeTask",
      "OperationForm { CoreApi.updateTask",
    ]);
    const desk = two("Desk").replace(", except: [destroy]", "");
    expect(
      (await unfold(desk, "actions", "Board")).match(/(Operation|Destroy)Form \{ .*/g),
    ).toEqual([expect.stringContaining("OperationForm { Desk.finishTask(id: id)")]);
  });

  it("asks no probe and writes no delete that an api with written routes does not serve", async () => {
    const written = (routes: string) =>
      model({ ui: board() })
        .replace(
          "api CoreApi has routes(of: Core)",
          `api CoreApi {
    route GET "/tasks/{id}" send Ordering.GetTaskById
    route POST "/tasks/{id}/close" send Ordering.CloseTask
    ${routes}
  }`,
        )
        .replace("has pages(of: [CoreApi]), home", "")
        .replace("page Board", 'page All { route: "/tasks"  body: Text { "all" } }\n page Board');
    const elsewhere = written('route DELETE "/old/{id}" send Ordering.DestroyTask');
    expect(await errorsOf(elsewhere)).toEqual([]);
    const bare = await unfold(elsewhere, "actions", "Board");
    expect(bare).toContain("CoreApi.closeTask(id: id)");
    expect(bare).not.toMatch(/disabled:|DestroyForm/);
    const served = written(`route DELETE "/tasks/{id}" send Ordering.DestroyTask
    route GET "/tasks/{id}/can_close" send Ordering.CanCloseTask`);
    expect(await errorsOf(served)).toEqual([]);
    const full = await unfold(served, "actions", "Board");
    expect(full).toContain("disabled: not can CoreApi.closeTask(id: id)");
    expect(full).toContain("DestroyForm { CoreApi.destroyTask(id: id)");
  });

  it("reads the record and the id under the names the page gives them", async () => {
    const ui = board()
      .replaceAll("id: id", "id: key")
      .replace("Board(id:", "Board(key:")
      .replace("/:id", "/:key")
      .replaceAll("data", "one")
      .replace("one: one =>", "data: one =>");
    const source = model({ ui }).replace("has crud {", "has crud(updateOnly: true), softDelete {");
    expect(await errorsOf(source)).toEqual([]);
    const written = await unfold(source, "actions", "Board");
    expect(written).toContain("CoreApi.finishTask(id: key)");
    expect(written).toContain("Action { one.softDelete");
  });

  it("`except:` leaves out an operation, a command and the delete", async () => {
    const ui = board(", except: [finish, Rename, destroy]");
    const written = await unfold(model({ ui, command: true }), "actions", "Board");
    expect(written).toContain("CoreApi.closeTask(id: id)");
    expect(written).toMatch(/emphasis: "primary",\s+testid: "tasks-op-close"/);
    expect(written).not.toMatch(/CoreApi\.(finishTask|rename|destroyTask)/);
  });

  it("follows a rename of the aggregate and of an operation", async () => {
    const source = model({ ui: board(", except: [finish, Rename]"), command: true });
    const renamed = async (symbol: string, to: string) => {
      const r = await rename(source, symbol, to);
      if (!("edits" in r)) throw new Error(`${symbol}: ${JSON.stringify(r)}`);
      return apply(source, r.edits);
    };
    expect(await renamed("Task", "Chore")).toContain("actions(of: Chore, via: [CoreApi]");
    expect(await renamed("Task.finish", "complete")).toContain("except: [complete, Rename]");
  });

  it("asks for a list page only when it offers a delete", async () => {
    const bare = (args: string) =>
      model({ ui: board(args) }).replace("has pages(of: [CoreApi]), home", "");
    expect(await errorsOf(bare(""))).toEqual([
      expect.stringContaining("loom.page-macro-no-list: `actions(of: Task)` leaves for the list"),
    ]);
    expect(await errorsOf(bare(", except: [destroy]"))).toEqual([]);
    const listed = bare("").replace(
      "page Board",
      'page All { route: "/tasks"  body: Text { "all" } }\n page Board',
    );
    expect(await errorsOf(listed)).toEqual([]);
  });

  it.each<[string, string, string]>([
    [
      "an internal operation in `except:`",
      board(", except: [sweep]"),
      "loom.page-macro-except: `actions(of: Task)` never offers 'sweep', which is internal",
    ],
    [
      "a private operation in `except:`",
      board(", except: [tidy]"),
      "loom.page-macro-except: `actions(of: Task)` never offers 'tidy', which is private",
    ],
    [
      "an unknown name in `except:`",
      board(", except: [finnish]"),
      "loom.page-macro-except: `actions(of: Task)`: 'Task' has no operation, command or delete 'finnish'",
    ],
    [
      "an `except:` that is no list",
      board(", except: finish"),
      "loom.page-macro-argument: `except:` of `actions(…)`",
    ],
    [
      "no `via:`",
      record("actions(of: Task, id: id, from: data)"),
      "loom.page-macro-argument: `actions(…)` needs `via:`",
    ],
    [
      "no `id:`",
      record("actions(of: Task, via: [CoreApi], from: data)"),
      "loom.page-macro-argument: `actions(…)` needs `id:`",
    ],
    [
      "a `via:` that is no list",
      record("actions(of: Task, via: CoreApi, id: id, from: data)"),
      "loom.page-macro-argument: `via:` of",
    ],
    [
      "an empty `via:`",
      record("actions(of: Task, via: [], id: id, from: data)"),
      "loom.page-macro-argument: `via:` of",
    ],
    [
      "an unknown api",
      record("actions(of: Task, via: [CoreApy], id: id, from: data)"),
      "loom.page-macro-argument: `actions(via: [CoreApy])`",
    ],
    [
      "an unknown `id:`",
      record("actions(of: Task, via: [CoreApi], id: key, from: data)"),
      "loom.page-macro-argument: `actions(id: key)`",
    ],
    [
      "an unknown `from:`",
      record("actions(of: Task, via: [CoreApi], id: id, from: dat)"),
      "loom.page-macro-argument: `actions(from: dat)`",
    ],
    [
      "a `from:` that is a field of the record",
      record("actions(of: Task, via: [CoreApi], id: id, from: data.title)"),
      "loom.page-macro-argument: `actions(from: data.title)`: 'data.title' is of type 'string'",
    ],
    [
      "a `from:` that is an id",
      record("actions(of: Task, via: [CoreApi], id: id, from: id)"),
      "loom.page-macro-argument: `actions(from: id)`: 'id' is of type 'Task id'",
    ],
    [
      "a `from:` that is null",
      record("actions(of: Task, via: [CoreApi], id: id, from: null)"),
      "loom.page-macro-argument: `actions(from: null)`: 'null' is of type 'null'",
    ],
    [
      "a `from:` that is a lambda",
      record("actions(of: Task, via: [CoreApi], id: id, from: x => x)"),
      "loom.page-macro-argument: `actions(from: x => x)`: 'x => x' is of type 'lambda'",
    ],
    [
      "a `from:` that is no field of the record",
      record("actions(of: Task, via: [CoreApi], id: id, from: data.nope)"),
      "loom.page-macro-argument: `actions(from: data.nope)`: 'data.nope' names nothing here",
    ],
    ["a `Group` around it", record(`Group { ${ALL} }`), "loom.page-macro-place: "],
    [
      "a component with its name",
      'component actions() { body: Text { "a" } }',
      "loom.page-macro-name-taken: ",
    ],
  ])("refuses %s, once", async (_what, ui, message) => {
    expect(await errorsOf(model({ ui }))).toEqual([expect.stringContaining(message)]);
  });

  it("opens its forms on the record a component is given, and refuses another id there", async () => {
    const bar = (id: string) =>
      model({
        ui: `component Bar(t: Task, k: Task id) { body: Stack { actions(of: Task, via: [CoreApi], id: ${id}, from: t) } }
    page Glance(id: Task id) {
      route: "/glance/:id"
      body: QueryView { of: CoreApi.getTaskById(id: id), single: true, data: d => Bar { t: d, k: d.id } }
    }`,
      });
    expect(await errorsOf(bar("k"))).toEqual([
      expect.stringContaining("loom.page-macro-argument: `actions(id: k, from: t)`: 't' is given"),
    ]);
    expect(await errorsOf(bar("t.id"))).toEqual([]);
    const app = await web(bar("t.id"));
    const component = Object.entries(app).find(([path]) => path.endsWith("components/Bar.tsx"));
    // Wiring no booted fixture reaches: the prop is what fills the form.
    expect(component?.[1]).toMatch(/<UpdateTaskDialog [^>]*record=\{/);
  }, 60_000);

  it("refuses a component that is in no ui, once", async () => {
    const source = `${model()}
component Bar(t: Task, k: Task id) { body: Stack { actions(of: Task, via: [CoreApi], id: t.id, from: t) } }`;
    expect(await errorsOf(source)).toEqual([
      expect.stringContaining("loom.page-macro-place: `actions(…)` calls the apis of a ui"),
    ]);
  });

  it("refuses an entity part, and a delete the page does not offer", async () => {
    const members = `contains steps: Phase[]\n entity Phase { name: string }\n ${MEMBERS}`;
    const part = record("actions(of: Phase, via: [CoreApi], id: id, from: data)");
    expect(await errorsOf(model({ members, ui: part }))).toEqual([
      expect.stringContaining("loom.page-macro-of-unknown: `actions` offers what an api does"),
    ]);
    const kept = model({ ui: board(", except: [destroy]") }).replace(
      "has crud {",
      "has crud(updateOnly: true) {",
    );
    expect(await errorsOf(kept)).toEqual([
      expect.stringContaining(
        "loom.page-macro-except: `actions(of: Task)` does not offer 'destroy'",
      ),
    ]);
  });
});

describe("`menu`", () => {
  const ABOUT = `page About { route: "/about" title: "About us" body: Text { "a" } }`;
  const MORE = `
    area Reports { page Weekly { route: "/reports/weekly" body: Text { "w" } } }
    page Lookup(id: Task id) { route: "/lookup/:id" body: Text { "l" } }`;
  const framed = (menu: string, ui = ABOUT + MORE): string =>
    system({ ui: `${ui} frame: Frame { nav: Nav { ${menu} } }` });
  /** What the first `menu(…)` of the ui unfolds to, on one line. */
  const written = async (source: string): Promise<string> =>
    (await unfold(source, "menu", "Web")).split("nav: Nav {")[1]!.replace(/\s+/g, " ");

  it("links a page that came after the unfold, hand-written or of a new aggregate", async () => {
    const add = (source: string) =>
      source
        .replace(ABOUT, ABOUT + MORE)
        .replace(
          "aggregate Task",
          "aggregate Memo has crud { text: string }\n      aggregate Task",
        );
    const unfolded = await unfold(system({ ui: ABOUT }), "pages", "Web");
    expect(unfolded).toContain('nav: Nav { menu(), testid: "nav-sidebar" }');
    const kept = await web(add(system({ ui: ABOUT })));
    expect(kept["web/src/App.tsx"]).toContain('to="/reports/weekly"');
    // The new aggregate has no page in the unfolded ui, so only the pages are compared there.
    const pagesOnly = (source: string) => source.replace(ABOUT, ABOUT + MORE);
    expect(await web(pagesOnly(unfolded))).toEqual(await web(pagesOnly(system({ ui: ABOUT }))));
    expect(kept["web/src/App.tsx"]).toContain('data-testid="nav-memos"');
  }, 60_000);

  it("unfolds to a section per context and one for the other pages, and to the same app", async () => {
    const source = framed("menu()");
    const text = await unfold(source, "menu", "Web");
    expect(text.split("nav: Nav {")[1]!.replace(/\s+/g, " ")).toContain(
      'NavSection { "Ordering", NavLink { Tasks.List(), label: plural(Task), testid: "nav-tasks" } }, ' +
        'NavSection { "Pages", NavLink { About(), testid: "nav-about" }, ' +
        'NavLink { Reports.Weekly(), label: "Weekly", testid: "nav-reports_weekly" } }',
    );
    expect(await web(text)).toEqual(await web(source));
  }, 60_000);

  it("`except:` takes the dotted name of a page, and an empty section goes", async () => {
    const text = await written(framed("menu(except: [Tasks.List, Reports.Weekly])"));
    expect(text).toMatch(
      /^ NavSection \{ "Pages", NavLink \{ About\(\), testid: "nav-about" \} \} \}/,
    );
  });

  it("stands beside links written by hand", async () => {
    const source = framed('NavLink { About(), label: "First" }, menu(except: [About])');
    const app = (await web(source))["web/src/App.tsx"]!;
    expect(app.split('to="/about"')).toHaveLength(2);
  }, 60_000);

  it("heads an aggregate by the context its list reads, where two contexts have the name", async () => {
    const more = `context Notes has handlers { aggregate Memo has crud { text: string } }
    context Money has handlers { aggregate Bill has crud { sum: int } }`;
    const source = system({ more, ui: "frame: Frame { nav: Nav { menu() } }" })
      .replace(
        "subdomain Core {",
        "subdomain Side { context Archive has handlers { aggregate Task has crud { old: string } } }\n  subdomain Core {",
      )
      .replace("api CoreApi", "api SideApi has routes(of: Side)\n  api CoreApi")
      .replace("term Memo", "term Bill { plural: Bills }  term Memo");
    const menu = await written(source);
    expect(menu).toContain('NavSection { "Ordering", NavLink { Tasks.List()');
    expect(menu).not.toContain("Archive");
  });

  it.each<[string, string, string]>([
    [
      "an unknown page",
      "menu(except: [Tasks.Lst])",
      "loom.page-macro-except: `menu(except: [Tasks.Lst])`: this ui has no page 'Tasks.Lst'. Did you mean 'Tasks.List'?",
    ],
    ["a page it never links", "menu(except: [Lookup])", "loom.page-macro-except: "],
    ["the New page of an aggregate", "menu(except: [Tasks.New])", "loom.page-macro-except: "],
    ["the landing page", "menu(except: [Home])", "loom.page-macro-except: "],
    ["an `except:` that is no list", "menu(except: About)", "loom.page-macro-argument: "],
    ["an `of:`", "menu(of: Task)", "loom.page-macro-argument: "],
    ["a place in a `NavSection`", 'NavSection { "All", menu() }', "loom.page-macro-place: "],
  ])("refuses %s, once", async (_what, menu, error) => {
    expect(await errorsOf(framed(menu))).toEqual([expect.stringContaining(error)]);
  });

  it("refuses a component that is in no ui, once", async () => {
    const source = `${system()}\ncomponent Side() { body: Nav { menu() } }`;
    expect(await errorsOf(source)).toEqual([
      expect.stringContaining("loom.page-macro-place: `menu()`"),
    ]);
  });
});

describe("`columns` over a workflow", () => {
  const FLOW = `context Shipping has handlers {
      aggregate Parcel has crud { code: string }
      workflow Delivery {
        parcel: Parcel id
        state: string
        secret pin: string?
        since: datetime?
        create(parcel: Parcel id) by parcel { state := "new" }
      }
    }`;
  const flow = (ui = "", body = FLOW): string =>
    system({ ui })
      .replace("contexts: [Ordering]", "contexts: [Ordering, Shipping]")
      .replace("resources: [workState]", "resources: [workState, shipState]")
      .replace(
        "storage primary { type: postgres }",
        "storage primary { type: postgres }\n  resource shipState { for: Shipping, kind: state, use: primary }",
      )
      .replace("  }\n  api CoreApi", `    ${body}\n  }\n  api CoreApi`)
      .replace("term Memo", "term Parcel { plural: Parcels }  term Memo");
  const LIST = "web/src/pages/workflows/delivery/instances.tsx";
  const board = (columns: string): string =>
    `page Board { route: "/board" body: QueryView { of: CoreApi.listDeliveryInstances(page: 1, pageSize: 10), paged: true,
        data: rows => Table { ${columns}, rows: rows.items } } }`;

  it("shows a state field added after the unfold", async () => {
    const add = (source: string) =>
      source.replace("since: datetime?", "since: datetime?  tries: int = 0");
    const unfolded = await unfold(flow(), "pages", "Web");
    expect(unfolded).toContain("columns(of: Delivery, except: [parcel])");
    const app = await web(add(unfolded));
    expect(app).toEqual(await web(add(flow())));
    expect(app[LIST]).toContain("tries");
  }, 60_000);

  it("unfolds to the columns of the state fields an instance answers", async () => {
    const text = (await unfold(flow(board("columns(of: Delivery)")), "columns", "Board")).replace(
      /\s+/g,
      " ",
    );
    expect(text).toContain(
      "Column { label(Delivery.parcel), i => IdLink { i.parcel, of: Parcel } }, " +
        "Column { label(Delivery.state), i => Text { i.state } }, " +
        "Column { label(Delivery.since), i => DateDisplay { i.since } }, rows: rows.items",
    );
  });

  it("follows a rename of the workflow and of a state field", async () => {
    const source = flow(board("columns(of: Delivery, except: [since])"));
    const to = async (on: string, name: string) => {
      const r = await rename(source, on, name);
      if (!("edits" in r)) throw new Error(JSON.stringify(r));
      return apply(source, r.edits);
    };
    expect(await to("Delivery.since", "began")).toContain("except: [began]");
    expect(await to("Delivery", "Transit")).toContain("columns(of: Transit,");
  });

  it.each<[string, string, string]>([
    [
      "a secret field in `except:`",
      "columns(of: Delivery, except: [pin])",
      "loom.page-macro-except",
    ],
    [
      "an unknown field in `except:`",
      "columns(of: Delivery, except: [stat])",
      "loom.page-macro-except",
    ],
    ["an unknown name", "columns(of: Delivry)", "loom.page-macro-of-unknown"],
  ])("refuses %s, once", async (_what, columns, code) => {
    expect(await errorsOf(flow(board(columns)))).toEqual([expect.stringContaining(`${code}: `)]);
  });

  it("refuses a workflow that keeps no instances, and `fields` of any", async () => {
    const plain = FLOW.replace(
      "workflow Delivery",
      "workflow Sweep { create() { } }\n      workflow Delivery",
    );
    expect(await errorsOf(flow(board("columns(of: Sweep)"), plain))).toEqual([
      expect.stringContaining("'Sweep' keeps none"),
    ]);
    const fields = board('Column { "a", i => Stack { fields(of: Delivery, from: i) } }');
    expect(await errorsOf(flow(fields))).toEqual([
      expect.stringContaining("loom.page-macro-of-unknown: "),
    ]);
  });

  it("asks for the context where an aggregate elsewhere has the workflow's name", async () => {
    const clash = (columns: string) =>
      flow(board(columns)).replace(
        "context Shipping",
        "context Post { aggregate Delivery { note: string } }\n    context Shipping",
      );
    const ambiguous = (await errorsOf(clash("columns(of: Delivery)"))).filter((e) =>
      e.includes("Post.Delivery"),
    );
    expect(ambiguous).toEqual([
      expect.stringMatching(/^loom.ambiguous-name: .*`Post.Delivery` or `Shipping.Delivery`/),
    ]);
    expect(await unfold(clash("columns(of: Shipping.Delivery)"), "columns", "Board")).toContain(
      "i.since",
    );
  });
});

describe("`stats`", () => {
  const totals = (ui = "", members = `cost: money\n        ${BASE}`): string =>
    system({ members, ui }).replace("has handlers {", "has handlers, dashboard {");
  /** A page with `entries` in the `Group` over the totals of `Task`. */
  const board = (entries: string): string =>
    `page Figures { route: "/figures" body: QueryView { of: CoreApi.getTaskTotals(), data: sums => Group { ${entries} } } }`;
  const HOME = "web/src/pages/home.tsx";

  it("shows a figure the projection gained after the unfold", async () => {
    const add = (source: string) => source.replace("cost: money", "cost: money  hours: int");
    const unfolded = await unfold(totals(), "home", "Web");
    expect(unfolded).toContain('Group { stats(of: TaskTotals, from: t), testid: "task-totals" }');
    // The placeholder of the row is the page's own text: it keeps its count.
    const pages = async (source: string) => {
      const app = await web(source);
      return { ...app, [HOME]: app[HOME]!.replace(/skeleton-\d+|length: \d+/g, "n") };
    };
    const app = await pages(add(unfolded));
    expect(app[HOME]).toContain("hoursSum");
    const kept = await pages(add(totals()));
    expect(app[HOME]!.match(/hoursSum|costSum|rowCount/g)).toEqual(
      kept[HOME]!.match(/hoursSum|costSum|rowCount/g),
    );
  }, 60_000);

  it("unfolds to a `Stat` per figure, and to the same app", async () => {
    const source = totals(board("stats(of: TaskTotals, from: sums)"));
    const text = await unfold(source, "stats", "Figures");
    expect(text.replace(/\s+/g, " ")).toContain(
      'Group { Stat { plural(Task), sums.rowCount }, Stat { "Total cost", Money { sums.costSum } } }',
    );
    expect(await web(text)).toEqual(await web(source));
  }, 60_000);

  it("`except:` leaves a figure out", async () => {
    const source = totals(board("stats(of: TaskTotals, from: sums, except: [rowCount])"));
    expect(await unfold(source, "stats", "Figures")).toContain(
      'Group { Stat { "Total cost", Money { sums.costSum } } }',
    );
  });

  it("shows each figure as `columns` does, and a dash for an absent or masked one", async () => {
    const source = totals(board("stats(of: Spent, from: sums)"))
      .replace(
        "aggregate Task",
        `enum Stage { Early, Late }
      event Moved { task: Task id, hours: int, open: bool, at: datetime, stage: Stage }
      projection Spent key: task {
        task: Task id
        hoursSum: int
        mean: decimal?
        pay: int mask unless currentUser.desk == "north"
        open: bool
        shut: bool?
        at: datetime = now()
        stage: Stage?
        paid: money?
        on(e: Moved) { hoursSum := hoursSum + e.hours  open := e.open  at := e.at  stage := e.stage }
      }
      aggregate Task`,
      )
      .replace("page Figures {", "page Figures(id: Task id) {")
      .replace('route: "/figures"', 'route: "/figures/:id"')
      .replace(
        "CoreApi.getTaskTotals(), data: sums",
        "CoreApi.getSpent(key: id), single: true, data: sums",
      );
    expect(await errorsOf(source)).toEqual([]);
    const text = (await unfold(source, "stats", "Figures")).replace(/\s+/g, " ");
    for (const stat of [
      'Stat { "Task", IdLink { sums.task, of: Task } }',
      'Stat { "Total hours", sums.hoursSum }',
      'Stat { "Mean", sums.mean != null ? string(sums.mean) : "—" }',
      'Stat { "Pay", sums.pay != null ? string(sums.pay) : "—" }',
      'Stat { "Open", sums.open ? "Yes" : "No" }',
      'Stat { "Shut", sums.shut != null ? sums.shut ? "Yes" : "No" : "—" }',
      'Stat { "At", DateDisplay { sums.at } }',
      'Stat { "Stage", sums.stage != null ? EnumBadge { sums.stage } : Text { "—" } }',
      'Stat { "Paid", Money { sums.paid } }',
    ])
      expect(text).toContain(stat);
    expect(await web(text)).toEqual(await web(source));
  }, 60_000);

  it.each<[string, string, string]>([
    ["an unknown projection", "stats(of: TaskSums, from: sums)", "loom.page-macro-of-unknown"],
    ["an aggregate", "stats(of: Task, from: sums)", "loom.page-macro-of-unknown"],
    ["a missing `of:`", "stats(from: sums)", "loom.page-macro-argument"],
    ["a missing `from:`", "stats(of: TaskTotals)", "loom.page-macro-argument"],
    [
      "an unknown figure",
      "stats(of: TaskTotals, from: sums, except: [costs])",
      "loom.page-macro-except",
    ],
    [
      "a place in a `Stack`",
      "Stack { stats(of: TaskTotals, from: sums) }",
      "loom.page-macro-place",
    ],
  ])("refuses %s, once", async (_what, entries, code) => {
    expect(await errorsOf(totals(board(entries)))).toEqual([expect.stringContaining(`${code}: `)]);
  });
});

describe("a page macro that cannot stand is refused, once", () => {
  const OTHER = `context Notes has handlers { aggregate Memo has crud {
        text: string
        contains lines: Line[]
        entity Line { text: string }
      }
      }
    context Money has handlers { aggregate Bill has crud {
        text: string
        contains lines: Line[]
        entity Line { sum: int }
      } }`;
  it.each<[string, string, string]>([
    ["an unknown aggregate", table("columns(of: Tusk)"), "loom.page-macro-of-unknown"],
    ["a part two aggregates have", table("columns(of: Line)"), "loom.ambiguous-name"],
    [
      "the cards of a part",
      record("cards(of: Memo.Line, from: data)"),
      "loom.page-macro-of-unknown",
    ],
    ["an unknown field", table("columns(of: Task, except: [dune])"), "loom.page-macro-except"],
    [
      "a field that is not shown",
      table("columns(of: Task, except: [display])"),
      "loom.page-macro-except",
    ],
    [
      "a secret field in the `except:` of `fields`",
      record("fields(of: Task, from: data, except: [pin])"),
      "loom.page-macro-except",
    ],
    [
      "an internal field in the `except:` of `cards`",
      record("cards(of: Task, from: data, except: [hint])"),
      "loom.page-macro-except",
    ],
    [
      "`fields` in a conditional",
      record('data.done ? fields(of: Task, from: data) : Text { "a" }'),
      "loom.page-macro-place",
    ],
    ["an unknown `from:`", record("cards(of: Task, from: dat)"), "loom.page-macro-argument"],
    ["`columns` in a `Stack`", record("columns(of: Task)"), "loom.page-macro-place"],
    [
      "`fields` in a `Card`",
      record("Card { fields(of: Task, from: data) }"),
      "loom.page-macro-place",
    ],
    ["a missing `from:`", record("fields(of: Task)"), "loom.page-macro-argument"],
    ["an unknown argument", table("columns(of: Task, only: [done])"), "loom.page-macro-argument"],
    ["an argument without its name", table("columns(Task)"), "loom.page-macro-argument"],
    [
      "an `except:` that is no list",
      table("columns(of: Task, except: done)"),
      "loom.page-macro-argument",
    ],
    [
      "a function of the ui with its name",
      'function cards(a: int): string extern from "./cards"',
      "loom.page-macro-name-taken",
    ],
  ])("%s", async (_what, ui, code) => {
    const errors = await errorsOf(
      system({ ui, more: OTHER }).replace("term Memo", "term Bill { plural: Bills }  term Memo"),
    );
    expect(errors).toEqual([expect.stringContaining(`${code}: `)]);
  });

  it("writes the part of its own aggregate, not an aggregate of that name elsewhere", async () => {
    const members = `contains steps: Phase[]
        entity Phase { name: string  due: string? }
        ${BASE}`;
    const more = `context Notes has handlers { aggregate Phase has crud { name: string  weight: int } }
    context Money has handlers { aggregate Bill has crud { sum: int } }`;
    const source = system({ members, more }).replace(
      "term Memo { plural: Memos }",
      "term Phase { plural: Phases }  term Bill { plural: Bills }",
    );
    const cards = await unfold(await unfold(source, "pages", "Web"), "cards", "Tasks.Detail");
    expect(cards).toContain("columns(of: Task.Phase)");
    const written = await unfold(cards, "columns", "Tasks.Detail");
    expect(written).toContain("row.due");
    expect(written).not.toContain("row.weight");
  });

  it("takes a part by its aggregate's name", async () => {
    const ui = page(
      "QueryView { of: CoreApi.getMemoById(id: id), single: true, data: m => Table { columns(of: Memo.Line), rows: m.lines } }",
    ).replace("id: Task id", "id: Memo id");
    const source = system({ ui, more: OTHER }).replace(
      "term Memo",
      "term Bill { plural: Bills }  term Memo",
    );
    expect(await errorsOf(source)).toEqual([]);
    expect(await unfold(source, "columns", "Board")).toContain("row.text");
  });
});
