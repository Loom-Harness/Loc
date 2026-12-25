// Whether a rendered body reads one of its own parameters decides the
// parameter's spelling (`db` or `_db`) and whether a dispatch takes the caller.
import { describe, expect, it } from "vitest";
import { readsLocalName, ref } from "../../src/generator/_imports/symbol.js";
import { refType, tsNamed } from "../../src/generator/_imports/ts.js";

describe("readsLocalName", () => {
  it("sees a read, in a template literal too", () => {
    expect(readsLocalName("await db.select();", "db")).toBe(true);
    expect(readsLocalName("const s = `${currentUser.id}`;", "currentUser")).toBe(true);
  });

  it("takes neither a member nor a longer word for one", () => {
    expect(readsLocalName("row.db; x?.db; db$x; mydb;", "db")).toBe(false);
  });

  it("does not take a reference to a module of that name for one", () => {
    const text = `${ref(tsNamed("~@events", "deferred"))}(); let e: ${refType(tsNamed("~@events", "events"))};`;
    expect(readsLocalName(text, "events")).toBe(false);
    expect(readsLocalName(`${text} events.dispatch(e);`, "events")).toBe(true);
  });
});
