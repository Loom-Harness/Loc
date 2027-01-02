// What `has pages` writes over a list: a control per field of its `query` record, whoever
// wrote the record, and the states its address holds.  What they do is the browser case
// `generated-lists-ui`.

import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { unfoldMacro } from "../../src/api/refactor.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";

const shop = (header: string, own = ""): string => `
system Shop {
  user { id: string  vip: bool }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    context Ordering${header} {
      enum Status { Open, Done }
      aggregate Person has crud { name: string  derived display: string = name }
      aggregate Task has crud {
        title: string
        status: Status
        done: bool
        due: datetime?
        day: date?
        cost: money
        assignee: Person id?
        lang: Status
        pay: int mask unless currentUser.vip
      }
      ${own}
    }
  }
  api CoreApi has routes(of: Core)
  ui Web has pages(of: [CoreApi]), home { }
  storage primary { type: postgres }
  resource workState { for: Ordering, kind: state, use: primary }
  deployable api { platform: node, contexts: [Ordering], resources: [workState], serves: CoreApi, port: 3000, auth: required }
  deployable web { platform: web, targets: api, ui: Web { CoreApi: api }, port: 3001, design: shadcn, auth: ui }
}
language Domain { term Task { plural: Tasks }  term Person { plural: People } }
`;

const ALL = " has handlers(search: searchFields(), filters: filterFields())";

async function unfold(source: string, macro: string, on: string): Promise<string> {
  const r = await unfoldMacro(source, macro, on);
  if (!("edits" in r)) throw new Error(JSON.stringify(r));
  return TextDocument.applyEdits(TextDocument.create("m.ddd", "ddd", 0, source), [...r.edits]);
}

/** The List page of `Tasks`, as `unfold` writes it, each run of blanks one. */
async function listPage(source: string): Promise<string> {
  const text = (await unfold(source, "pages", "Web")).replace(/\s+/g, " ");
  const area = text.slice(text.indexOf("area Tasks"));
  return area.slice(0, area.indexOf("page New"));
}

/** The controls of a page, without their testids. */
const controlsOf = (page: string): string[] =>
  [...page.matchAll(/(?:Field|SelectField|NumberField|DateField|DateRangeField) \{ [^}]* \}/g)].map(
    ([c]) => c.replace(/, testid: "[^"]*"/, "").replace(/,(?= \})/, ""),
  );

describe("the controls of a generated list", () => {
  it("has one per field the list is asked with, in the order of the record", async () => {
    const page = await listPage(shop(ALL));
    expect(controlsOf(page)).toEqual([
      'Field { "Search", bind: q }',
      "SelectField { label(Task.status), bind: status, multiple: true }",
      "SelectField { label(Task.done), bind: done }",
      "DateRangeField { label(Task.due), from: dueFrom, before: dueBefore }",
      "DateRangeField { label(Task.day), from: dayFrom, to: dayTo }",
      'NumberField { "Cost from", bind: costFrom }',
      'NumberField { "Cost to", bind: costTo }',
      "SelectField { label(Task.assignee), bind: assignee }",
      "SelectField { label(Task.lang), bind: lang, multiple: true }",
    ]);
    expect(page).toContain("q: q, status: status, done: done, dueFrom: dueFrom");
  });

  it("keeps them in the address, but for one the app reads there itself", async () => {
    const page = await listPage(shop(ALL));
    const held = page.slice(page.indexOf("state persist: url {"));
    expect(held).toMatch(/^state persist: url \{ q: string\? status: Ordering\.Status\[\]\?/);
    expect(held).toContain('sortKey: string = "" sortDir: string = "" pageNum: int = 1 }');
    expect(page).toContain("state { lang: Ordering.Status[]? }");
  });

  it("finds an enum that stands outside the context", async () => {
    const source = shop(ALL)
      .replace("lang: Status", "level: Level")
      .replace("\nsystem Shop", "\nenum Level { Low, High }\nsystem Shop");
    expect(controlsOf(await listPage(source))).toContain(
      "SelectField { label(Task.level), bind: level, multiple: true }",
    );
    const files = await generateSystemFiles(source);
    expect(files.get("web/src/pages/tasks/list.tsx")).toContain('["Low","High"].map(');
  });

  it("keeps the page and the order of a list without filters there too", async () => {
    const page = await listPage(shop(" has handlers"));
    expect(page).not.toContain("FilterBar");
    expect(page).toContain(
      'state persist: url { sortKey: string = "" sortDir: string = "" pageNum: int = 1 }',
    );
    expect(page).toContain("No tasks yet.");
  });

  it("means the same once `pages` is unfolded, and once `handlers` is", async () => {
    const source = shop(ALL);
    const files = await generateSystemFiles(source);
    for (const [macro, on] of [
      ["pages", "Web"],
      ["handlers", "context Ordering"],
    ] as const) {
      const unfolded = await unfold(source, macro, on);
      const { errors } = await parseString(unfolded, { validate: true });
      expect(errors, macro).toEqual([]);
      const again = await generateSystemFiles(unfolded);
      const list = "web/src/pages/tasks/list.tsx";
      expect(again.get(list), macro).toBe(files.get(list));
    }
  });

  it("reads a record of the author's own, and offers nothing over a masked field", async () => {
    // `handlers` opened, and the record of its list written anew.
    let source = shop(" has handlers");
    for (let n = 0; source.includes("has handlers"); n++) {
      if (n > 3) throw new Error("handlers does not unfold");
      source = await unfold(source, "handlers", "context Ordering");
    }
    const own = source.replace(
      "query ListTasks {}",
      `query ListTasks {
        title: string?  status: Status?  day: date?  least: int?  payFrom: int?
        dueTo: datetime?  words: string[]?  must: int  page: int
      }`,
    );
    expect(own).not.toBe(source);
    const page = await listPage(own);
    expect(controlsOf(page)).toEqual([
      "Field { label(Task.title), bind: title }",
      "SelectField { label(Task.status), bind: status }",
      "DateField { label(Task.day), bind: day }",
      'NumberField { "Least", bind: least }',
    ]);
    expect(page).toContain("title: title, status: status, day: day, least: least, page: pageNum");
  });
});
