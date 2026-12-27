// `Table { key: r => r.code }` names what tells one row from another.  The
// `keyExpr:` string it replaces held target code, and is refused with the
// lambda to write.

import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

const errors = async (key: string) =>
  (
    await validate(`
system S {
  subdomain D { context C has handlers {
    enum Kind { Small, Big }
    aggregate Task has crud { title: string  rank: int  price: money  kind: Kind  note: string? }
  } }
  api TasksApi has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui Web {
    page TaskList { route: "/tasks" body: QueryView {
      of: TasksApi.listTasks(page: 1, pageSize: 5),
      data: rows => Table { rows: rows, ${key}, Column { "Title", o => o.title } } } }
  }
  deployable be { platform: node contexts: [C] dataSources: [st] serves: TasksApi port: 3000 }
  deployable web { platform: web design: shadcn targets: be ui: Web { TasksApi: be } port: 3001 }
}
language Domain { term Task { plural: Tasks } }
`)
  ).diagnostics.filter((d) => d.severity === "error");

describe("Table key", () => {
  it.each([
    "r => r.title",
    "r => r.rank",
    "r => r.kind",
    "r => r.id",
  ])("takes `key: %s`", async (key) => {
    expect(await errors(`key: ${key}`)).toEqual([]);
  });

  it.each([
    ["a money value", "r => r.price", "money"],
    ["a value that may be absent", "r => r.note", "string?"],
    ["a string", `"title"`, "no lambda"],
  ])("refuses %s", async (_name, key, got) => {
    const [d, ...rest] = await errors(`key: ${key}`);
    expect(rest).toEqual([]);
    expect(d?.code).toBe("loom.table-key-invalid");
    expect(d?.message).toContain(got);
  });

  // The key's type check stands down on a body that did not type, so the
  // mistake has to be reported where it is written: once by the checker.  The
  // IR's `loom.member-unresolved` repeats any misspelled member of a page.
  it("reports a field the row does not have once, by its name", async () => {
    const found = (await errors("key: r => r.titel")).filter(
      (d) => d.code !== "loom.member-unresolved",
    );
    expect(found.map((d) => d.code)).toEqual(["loom.unknown-member"]);
    expect(found[0]?.message).toContain("titel");
  });

  it.each([
    "r => titel",
    "r => titel + 1",
  ])("reports a name that is nowhere in scope once (`key: %s`)", async (key) => {
    const found = await errors(`key: ${key}`);
    expect(found.map((d) => d.code)).toEqual(["loom.unresolved-page-ref"]);
    expect(found[0]?.message).toContain("titel");
  });

  it("refuses `keyExpr:` and shows the lambda it is now", async () => {
    const [d, ...rest] = await errors(`keyExpr: "row.title"`);
    expect(rest).toEqual([]);
    expect(d?.code).toBe("loom.removed-table-key-expr");
    expect(d?.message).toContain("`key: r => r.title`");
  });

  it("says a key may be left out where `keyExpr:` held an index", async () => {
    const [d] = await errors(`keyExpr: "idx"`);
    expect(d?.message).toContain("leave it out");
  });
});
