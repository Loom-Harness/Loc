// `columns`, `fields` and `cards` in a page body: an unfolded page keeps showing
// what the model declares.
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

  it("hides a field that becomes `secret` or `internal` later, one named in `except:` too", async () => {
    for (const word of ["secret", "internal"]) {
      const hide = (source: string) => source.replace("notes: string?", `${word} notes: string?`);
      const unfolded = await unfold(system(), "pages", "Web");
      const left = unfolded.replace("except: [title]", "except: [title, notes]");
      expect(left).not.toBe(unfolded);
      const kept = await web(hide(system()));
      expect(await web(hide(unfolded)), word).toEqual(kept);
      expect(await web(hide(left)), word).toEqual(kept);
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
