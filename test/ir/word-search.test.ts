// `matches(q, title, note)` (`src/util/word-search.ts`): where it stands, what it
// takes, the index that serves it, and its refusal on a frozen target.  What it
// answers is the corpus fixture `word-search`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel, generateSystemFiles } from "../_helpers/index.js";
import { parseString } from "../_helpers/parse.js";

interface Parts {
  platform?: string;
  condition?: string;
  extra?: string;
  index?: string;
}

const model = ({
  platform = "node",
  condition = "matches(q, title, note)",
  extra = "",
  index = "",
}: Parts): string => `
system S {
  user { id: string  vip: bool }
  auth { provider: keycloak  enforcement: opt }
  subdomain D { context C has handlers {
    aggregate Task has crud {
      title: string
      note: string?
      rank: int
      pay: string mask unless currentUser.vip
    }
    criterion Found(q: string?) of Task = ${condition}
    query Search { q: string? }
    queryHandler Search(s: Search): Task paged { let r = Task.all(Found(s.q))  return r }
    ${extra}
  } }
  api A has routes(of: D) { route GET "/search" send C.Search }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg${index && `, index: [${index}]`} }
  deployable d { platform: ${platform}, contexts: [C], resources: [st], serves: A, port: 4000, auth: required }
}
language D { term Task { plural: Tasks } }`;

const phase4 = async (parts: Parts) =>
  (await parseString(model(parts), { validate: true })).errors.filter((e) => e.includes("matches"));
const phase7 = async (parts: Parts) => validateLoomModel(await buildLoomModel(model(parts)));
const codes = async (parts: Parts) =>
  (await phase7(parts)).filter((d) => d.severity === "error").map((d) => d.code);

describe("matches: where it stands and what it takes", () => {
  it.each([
    "matches(q, title)",
    "q == null or (matches(q, this.title, note) and rank > 1)",
    'not matches("door", title)',
  ])("admits `%s`", async (condition) => {
    expect(await phase4({ condition })).toEqual([]);
    expect(await codes({ condition })).toEqual([]);
  });

  it.each([
    ["matches(q)", "takes the text to look for"],
    ["matches()", "takes the text to look for"],
    ["matches(q: q, title)", "takes the text to look for"],
    ["matches(q, rank)", "got 'int'"],
    ["matches(rank, title)", "got 'int'"],
  ])("refuses `%s`", async (condition, message) => {
    expect(await phase4({ condition })).toEqual([expect.stringContaining(message)]);
  });

  it.each([
    ["matches(q, title.toLower())", "something other than a field"],
    ['matches(q, "title")', "something other than a field"],
    ["matches(title, note)", "asks for a field of the row"],
  ])("refuses `%s`: the database could not decide it", async (condition, message) => {
    const found = (await phase7({ condition })).filter((d) => d.severity === "error");
    expect(found.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
  });

  it("is refused outside a query condition", async () => {
    const extra = `
      operation rename(t: string) { precondition matches(t, title)  title := t }`;
    const source = model({}).replace("rank: int", `rank: int ${extra}`);
    const { errors } = await parseString(source, { validate: true });
    expect(errors).toEqual([expect.stringContaining("`matches(q, …)` is a query condition")]);
  });

  it("is refused over a masked field, once", async () => {
    const found = (await phase7({ condition: "matches(q, title, pay)" })).filter(
      (d) => d.code === "loom.word-search-masked",
    );
    expect(found.map((d) => d.message)).toEqual([expect.stringContaining("'Task.pay'")]);
  });

  it("is refused over the rows of a base of which a subtype masks the field", async () => {
    const extra = `
    abstract aggregate Base { title: string  rank: int }
    aggregate Open extends Base has crud { size: int }
    aggregate Shut extends Base has crud { title: string mask unless currentUser.vip }
    projection Hit(q: string) { from Base as b where matches(q, b.title) select rank = b.rank }`;
    const found = (await phase7({ extra })).filter((d) => d.code === "loom.word-search-masked");
    expect(found.map((d) => d.message)).toEqual([expect.stringContaining("'Shut.title'")]);
  });

  it("leaves the name to a function of the model", async () => {
    const source = `function matches(a: string, b: string): bool = a == b\n${model({ condition: 'matches(title, "x")' })}`;
    const loom = await buildLoomModel(source);
    expect(JSON.stringify(loom)).not.toContain("stdlibMatches");
  });
});

describe("the index of a word search", () => {
  const suggestions = async (parts: Parts) =>
    (await phase7(parts))
      .filter((d) => d.code === "loom.index-suggestion" && d.message.includes("search"))
      .map((d) => d.message);

  it("is suggested over the fields searched, in their order", async () => {
    expect(await suggestions({})).toEqual([
      expect.stringContaining("`index: [Task.search(title, note)]` on resource 'st'"),
    ]);
    expect(await suggestions({ index: "Task.search(title, note)" })).toEqual([]);
    expect(await suggestions({ index: "Task.search(note, title)" })).toHaveLength(1);
    expect(await suggestions({ index: "Task.(title, note)" })).toHaveLength(1);
  });

  it("does not stand in for an index on the column", async () => {
    const plain = async (index: string) =>
      (await phase7({ condition: "title == q", index })).filter((d) =>
        d.message.includes("[Task.title]"),
      );
    expect(await plain("Task.search(title)")).toHaveLength(1);
    expect(await plain("Task.title")).toHaveLength(0);
  });

  it("takes string fields and no other method", async () => {
    expect(await codes({ index: "Task.search(rank)" })).toEqual(["loom.resource-index-not-text"]);
    const { errors } = await parseString(model({ index: "Task.serch(title)" }), { validate: true });
    expect(errors).toEqual([expect.stringContaining("search")]);
  });

  // DDL no booted leg observes: a missing index changes no answer.
  it("is a gin index over the words, beside one on the same column", async () => {
    const files = await generateSystemFiles(model({ index: "Task.search(title), Task.title" }));
    const sql = [...files]
      .filter(([p]) => p.endsWith(".sql"))
      .map(([, text]) => text)
      .join("\n");
    expect(sql).toMatch(
      /CREATE INDEX "tasks_title_search_idx" ON \S+ USING gin \(array_to_tsvector\(/,
    );
    expect(sql).toMatch(/CREATE INDEX "tasks_title_idx" ON \S+ \("title"\)/);
  });
});

describe("matches on a frozen target", () => {
  it("is refused, and so is its index", async () => {
    const found = (await phase7({ platform: "python", index: "Task.search(title, note)" })).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(found.map((d) => d.message)).toContainEqual(expect.stringContaining("a word search"));
    expect(found.map((d) => d.message)).toContainEqual(expect.stringContaining("a word index"));
  });
});
