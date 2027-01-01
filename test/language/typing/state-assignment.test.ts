// A bare assignment writes the state around it, whatever parameter or `let` has its name,
// and is typed as that state.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/index.js";

/** A host with a state field and a local, both named `note`, and `note := <value>`. */
const HOSTS: Record<string, (state: string, local: string, value: string) => string> = {
  component: (s, l, v) =>
    `system S { ui W { component Bar(x: ${l}) { state { note: ${s} = ${s === "int" ? "0" : '""'} } action jot(note: ${l}) { note := ${v} } body: Button { "a", onClick: jot(x) } } } }`,
  page: (s, l, v) =>
    `system S { ui W { page Home(x: ${l}) { route: "/:x" state { note: ${s} = ${s === "int" ? "0" : '""'} } action jot(note: ${l}) { note := ${v} } body: Button { "a", onClick: jot(x) } } } }`,
  store: (s, l, v) =>
    `system S { ui W { store Basket { state { note: ${s} = ${s === "int" ? "0" : '""'} } action jot(note: ${l}) { note := ${v} } } } }`,
  workflow: (s, l, v) =>
    `system S { subdomain D { context O { aggregate Task { title: string } workflow Track { task: Task id  note: ${s}  create(task: Task id, note: ${l}) { note := ${v} } } } } }`,
  projection: (s, l, v) =>
    `system S { subdomain D { context O { aggregate Task { title: string } event Done { task: Task id, note: ${l} } projection Log key: task { task: Task id  note: ${s}  on(d: Done) by d.task { let note = d.note  note := ${v} } } } } }`,
};

const assigned = async (source: string): Promise<string[]> =>
  (await parseString(source, { validate: true })).errors.filter((e) => e.includes("Cannot assign"));

describe("an assignment to a state field beside a local of its name", () => {
  for (const [host, at] of Object.entries(HOSTS)) {
    it(`takes a value of the state's type, in a ${host}`, async () => {
      expect(await assigned(at("string", "int", '"a"'))).toEqual([]);
    });

    it(`refuses a value of the local's type only, in a ${host}`, async () => {
      expect(await assigned(at("string", "int", "1"))).toEqual([
        expect.stringContaining("Cannot assign 'int' to 'string'"),
      ]);
      expect(await assigned(at("string", "int", "note"))).toEqual([
        expect.stringContaining("Cannot assign 'int' to 'string'"),
      ]);
    });
  }

  it("takes a value read off an event parameter of its name", async () => {
    const source = `context O { aggregate Task { title: string } workflow Track { task: Task id  memo: string  create(memo: Went) by memo.task { memo := memo.memo } } event Went { task: Task id, memo: string } }`;
    expect(await assigned(source)).toEqual([]);
  });
});
