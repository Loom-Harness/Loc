// A hand-written `Table` over a read that answers one page, with no pager, is
// refused (`loom.table-paged-read`): the rows after the first page could not be
// reached.  The fix hint writes the paged form — the shape the scaffolded list
// writes — over the author's own source.
//
// What the paged form DOES (the pager reaches later rows, a header sorts on the
// server) is `test/behavioral/paged-ui.ddd`, driven in a browser.

import { describe, expect, it } from "vitest";
import type { JsonDiagnostic, ModelPatch } from "../../../src/diagnostics/contract.js";
import { applyPatches } from "../../../src/language/model-patch.js";
import { validate } from "../../_helpers/versioned.js";

const CODE = "loom.table-paged-read";

const sys = (
  ui: string,
  model = "aggregate Task has crud { title: string  rank: int }",
): string => `
system S {
  subdomain D { context C has handlers { ${model} } }
  api TasksApi has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web {
    ${ui}
  }
  deployable be { platform: node contexts: [C] resources: [st] serves: TasksApi port: 3000 }
  deployable web { platform: web design: shadcn targets: be ui: Web { TasksApi: be } port: 3001 }
}
language Domain { term Task { plural: Tasks } term Job { plural: Jobs } }
`;

const page = (body: string, state = ""): string =>
  `page TaskList { route: "/tasks" ${state && `${state} `}body: ${body} }`;

const TITLE = `Column { "Title", o => Text { o.title } }`;
const BARE = `QueryView { of: TasksApi.listTasks(), data: rows => Table { rows: rows, ${TITLE} } }`;

/** `BARE` over a paged handler: the rows of a criterion, or a hand-written read
 *  that takes a parameter of its own. */
const handlerPage = (read: string): string =>
  sys(
    page(BARE.replace("listTasks()", read)),
    `aggregate Task has crud { title: string  rank: int }
      criterion Top of Task = this.rank > 1
      criterion Above(least: int) of Task = this.rank > least`,
  )
    .replace("has handlers", "has handlers, pagedHandler(of: Top), pagedHandler(of: Above)")
    .replace("has routes(of: D)", "has routes(of: D), pagedRoute(of: Top), pagedRoute(of: Above)");

async function flagged(source: string): Promise<JsonDiagnostic[]> {
  return (await validate(source)).diagnostics.filter((d) => d.code === CODE);
}

/** Apply the fix until no table is flagged; the result has no error left. */
async function fixed(source: string): Promise<string> {
  let text = source;
  for (;;) {
    const [first] = await flagged(text);
    if (!first) break;
    const hint = first.fixHint;
    if (!hint || !("patch" in hint)) throw new Error(`no fix on: ${first.message}`);
    const applied = await applyPatches(text, [hint.patch as ModelPatch]);
    expect(applied.errors).toEqual([]);
    text = applied.text;
  }
  const errors = (await validate(text)).diagnostics.filter((d) => d.severity === "error");
  expect(errors.map((d) => d.message)).toEqual([]);
  return text;
}

describe("loom.table-paged-read", () => {
  it("refuses a pagerless table over an api's list operation", async () => {
    const [d, ...rest] = await flagged(sys(page(BARE)));
    expect(rest).toEqual([]);
    expect(d?.severity).toBe("error");
    expect(d?.message).toContain("`TasksApi.listTasks()`");
  });

  it("refuses it over an aggregate's `all`, which a frozen frontend still reads", async () => {
    expect(await flagged(sys(page(BARE.replace("listTasks()", "Task.all"))))).toHaveLength(1);
  });

  it.each([
    "TasksApi.listTasks()",
    "Task.all",
  ])("refuses a table that takes its rows straight from `%s`", async (read) => {
    const [d, ...rest] = await flagged(sys(page(`Table { rows: ${read}, ${TITLE} }`)));
    expect(rest).toEqual([]);
    expect(d?.message).toContain(`\`${read}\``);
    // No `data:` binding holds the page count, so there is nothing to patch in place.
    expect(d?.fixHint && "patch" in d.fixHint).toBeFalsy();
  });

  it("leaves a table alone that reads the page it asks for", async () => {
    const body = `Table { rows: TasksApi.listTasks(page: 2, pageSize: 5), ${TITLE} }`;
    expect(await flagged(sys(page(body)))).toEqual([]);
  });

  it("refuses it in a component", async () => {
    expect(await flagged(sys(`component Tasks(n: string) { body: ${BARE} }`))).toHaveLength(1);
  });

  it("refuses it over a shared-table subtype, whose list pages too", async () => {
    const model = `abstract aggregate Task { title: string }
      aggregate Job extends Task has crud { rank: int }`;
    const body = BARE.replace("listTasks()", "Job.all");
    expect(await flagged(sys(page(body), model))).toHaveLength(1);
  });

  it.each([
    [
      "declares `paged:`",
      BARE.replace("(),", "(), paged: true,").replace("rows: rows", "rows: rows.items"),
    ],
    ["passes the read its page", BARE.replace("listTasks()", "listTasks(page: 2, pageSize: 5)")],
    ["binds `page:`", BARE.replace("rows: rows,", "rows: rows, page: pageNum, pageSize: 5,")],
    [
      "has no table over the rows",
      "QueryView { of: TasksApi.listTasks(), data: rows => Text { rows.total } }",
    ],
    ["slices the rows itself", BARE.replace("rows: rows,", "rows: rows.take(5),")],
  ])("leaves a view alone that %s", async (_name, body) => {
    expect(await flagged(sys(page(body, "state { pageNum: int = 1 }")))).toEqual([]);
  });

  it("refuses it over a paged handler's read", async () => {
    expect(await flagged(handlerPage("listTaskByTop()"))).toHaveLength(1);
    expect(await flagged(handlerPage("listTaskByTop(pageSize: 50)"))).toEqual([]);
  });

  it("leaves a table alone over a list a frozen backend answers whole", async () => {
    const model = `event Added { task: Task id, title: string }
      aggregate Task persistedAs: eventLog {
        title: string
        create add(title: string) { emit Added { task: id, title: title } }
        apply(e: Added) { title := e.title }
      }`;
    const source = sys(page(BARE.replace("listTasks()", "Task.all")), model);
    expect(await flagged(source.replace("platform: node", "platform: python"))).toEqual([]);
  });
});

describe("loom.table-paged-read — the fix", () => {
  it("writes page state, the paged read and the table's pager", async () => {
    expect(await fixed(sys(page(BARE)))).toBe(
      sys(
        page(
          "QueryView { of: TasksApi.listTasks(page: pageNum, pageSize: 20, sortKey: sortKey, sortDir: sortDir), " +
            "paged: true, data: rows => Table { rows: rows.items, page: pageNum, sortKey: sortKey, sortDir: sortDir, " +
            "serverPaged: true, totalPages: rows.totalPages, " +
            'Column { "Title", o => Text { o.title }, sortable: true, field: "title" } } }',
          'state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc" }',
        ),
      ),
    );
  });

  it("points every other reader of the rows at `.items`, and none of the page's own numbers", async () => {
    const text = await fixed(
      sys(
        page(`QueryView { of: TasksApi.listTasks(), data: rows => Stack {
          Text { rows.total },
          Text { rows.count },
          For { each: rows, r => Text { r.title } },
          Table { rows: rows, ${TITLE} }
        } }`),
      ),
    );
    expect(text).toContain("Text { rows.total }");
    expect(text).toContain("Text { rows.items.count }");
    expect(text).toContain("For { each: rows.items, r =>");
  });

  it("sorts by the columns the server orders by, and no other", async () => {
    const text = await fixed(
      sys(
        page(`QueryView { of: TasksApi.listTasks(), data: rows => Table { rows: rows,
          Column { "Rank", o => o.rank },
          Column { "Note", o => Text { o.note } },
          Column { "Next", o => o.rank + 1 },
          Column { "Act", o => Action { o.activate } }
        } }`),
        "aggregate Task has crud { title: string  rank: int  note: string?  operation activate() { } }",
      ),
    );
    expect(text.match(/field: "\w+"/g)).toEqual(['field: "rank"']);
  });

  it("joins a `state` block, and gives a second table a page of its own", async () => {
    const text = await fixed(sys(page(`Stack { ${BARE}, ${BARE} }`, 'state { q: string = "" }')));
    expect(text).toContain('state { q: string = "" pageNum: int = 1');
    expect(text).toContain("taskPageNum: int = 1");
    expect(text).toContain("page: taskPageNum, sortKey: taskSortKey");
  });

  it("passes a paged handler its page beside the parameters it takes", async () => {
    expect(await fixed(handlerPage("listTaskByAbove(least: 3)"))).toContain(
      "state { pageNum: int = 1 } body: QueryView { " +
        "of: TasksApi.listTaskByAbove(least: 3, page: pageNum, pageSize: 20), paged: true, " +
        "data: rows => Table { rows: rows.items, page: pageNum, serverPaged: true, " +
        "totalPages: rows.totalPages, ",
    );
  });

  it("offers none for a table with `filter:`, which a paged table cannot have", async () => {
    const body = BARE.replace("rows: rows,", "rows: rows, filter: q,");
    const [d] = await flagged(sys(page(body, 'state { q: string = "" }')));
    expect(d?.message).toContain("`filter:`");
    expect(d?.fixHint).toBeUndefined();
  });
});
