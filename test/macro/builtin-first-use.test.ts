// Which built-in libraries a context uses is remembered from the first lookup
// (`src/language/builtin-libraries.ts`), and the linker's lookups start while
// macros still write into the context.  A macro's own first use of a built-in
// counts all the same, whichever of the expander's two passes wrote it.

import { AstUtils } from "langium";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contextMembers } from "../../src/language/builtin-libraries.js";
import { type BoundedContext, isBoundedContext } from "../../src/language/generated/ast.js";
import type { MacroDefinition } from "../../src/macros/api/define.js";
import {
  intLit,
  letStmt,
  memberAccess,
  namedType,
  nameRef,
  param,
  primType,
  query,
  queryHandler,
  returnStmt,
} from "../../src/macros/api/index.js";
import { _unregisterMacroForTests, registerMacro } from "../../src/macros/registry.js";
import { loadStdlibMacros } from "../../src/macros/stdlib/index.js";
import { parseString } from "../_helpers/parse.js";

loadStdlibMacros();

/** A context macro that writes `handler` and the record it takes, after a lookup that settles which
 *  built-ins the context uses. */
const writes = (name: string, late: boolean, handler: () => { name: string }): MacroDefinition =>
  ({
    name,
    target: "context",
    apiVersion: 1,
    late,
    expand: ({ target }: { target: BoundedContext }) => {
      contextMembers(target);
      const h = handler();
      return [query(h.name, []), h];
    },
  }) as unknown as MacroDefinition;

const takes = (record: string) => [param("q", namedType(record))];

const read = (receiver: string, verb: string) =>
  letStmt("s", memberAccess(nameRef(receiver), verb, { call: true, args: [] }));

const LATE_STATS = writes("loomTestLateStats", true, () =>
  queryHandler("Backlog", takes("Backlog"), namedType("QueueStats"), [
    read("jobs", "stats"),
    returnStmt(nameRef("s")),
  ]),
);
const FIRST_AUDIT = writes("loomTestFirstAudit", false, () =>
  queryHandler("Trail", takes("Trail"), primType("int"), [
    read("AuditEntries", "all"),
    returnStmt(intLit(1)),
  ]),
);
const MACROS = [LATE_STATS, FIRST_AUDIT];

beforeAll(() => {
  for (const m of MACROS) registerMacro(m);
});
afterAll(() => {
  for (const m of MACROS) _unregisterMacroForTests(m.name);
});

async function seen(
  header: string,
  aggregate: string,
): Promise<{ names: string[]; errors: string[] }> {
  const { model, errors } = await parseString(`
    system S {
      subdomain D { context C ${header} { ${aggregate} } }
      storage mq { type: rabbitmq }
      resource jobs { for: C, kind: queue, use: mq }
    }`);
  const ctx = AstUtils.streamAllContents(model).find(isBoundedContext)!;
  return {
    names: contextMembers(ctx).map((m) => (m as { name?: string }).name ?? ""),
    errors,
  };
}

describe("a built-in first used by a macro", () => {
  it("is seen when the late pass writes a permission query", async () => {
    const { names, errors } = await seen(
      "has handlers",
      `aggregate Order has crud { open: bool = true  operation close() when open { open := false } }`,
    );
    expect(errors).toEqual([]);
    expect(names).toContain("canCloseOrder");
    expect(names).toContain("CanResult");
  });

  it("is seen when the late pass writes a queue's `stats()`", async () => {
    const { names, errors } = await seen(`has ${LATE_STATS.name}`, "aggregate Order { n: int }");
    expect(errors).toEqual([]);
    expect(names).toContain("Backlog");
    expect(names).toContain("QueueStats");
  });

  it("is seen by the late pass when the first pass wrote it", async () => {
    const { names, errors } = await seen(
      `has ${FIRST_AUDIT.name}, handlers`,
      "aggregate Order has crud { n: int }",
    );
    expect(errors).toEqual([]);
    expect(names).toContain("ListCAuditEntries");
  });
});
