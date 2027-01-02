// ---------------------------------------------------------------------------
// The column-names census: a field's SQL column is spelled in one place,
// `src/ir/util/column-name.ts`.
//
// The migration chain creates a column, and the ORM schemas, the raw SQL of the
// stores, projections and jobs, the index checks and the leak sweep name it
// again.  A place that spells it with `snake(field.name)` keeps working until
// the rule in the shared function changes, and then reads a column that does
// not exist.  So in the layers that name columns, `snake` may only be applied
// to what is NOT a column, and each such use is listed here with what it names.
//
// The frozen emitters are left out (`liveSourceFiles`): their output is locked,
// and they spell their own.  That the names AGREE on every model is the boot
// legs' business; this census keeps a new reader from spelling one.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { REPO_ROOT } from "../_helpers/ddd-corpus.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

/** The layers that create or name a column. */
const ROOTS = [
  "src/ir",
  "src/system",
  "src/conformance",
  "src/generator/typescript",
  "src/generator/_persistence",
  "src/platform/hono",
];
const FILES = ["src/generator/sql-pg.ts", "src/generator/sql-pg-expr.ts"];
const HOME = "src/ir/util/column-name.ts";

/** What each remaining use of `snake` names: file → argument → what it is.
 *  A use passed on as a function is written as `snake` itself. */
const NOT_A_COLUMN: Record<string, Record<string, string>> = {
  "src/conformance/sweep-facts.ts": {
    "a.name": "a declaration's name, compared with a field's",
    "f.name": "a field's name, compared with a declaration's",
    "wf.name": "route segment",
    "p.name": "route segment",
  },
  "src/conformance/sweep-http.ts": {
    wf: "route segment",
    projection: "route segment",
  },
  "src/conformance/sweep.ts": {
    n: "a request parameter, compared with a column",
    field: "the tenant claim, on a row that is no database row",
    hint: "a request parameter",
    "t.segment": "a route segment, compared with a request parameter",
    'hint.replace(/_?id$/i, "")': "a request parameter",
    "t.owner.slice(t.owner.search(/[^. ]+$/))": "a declaration, compared with a request parameter",
  },
  "src/generator/sql-pg.ts": {
    snake: "a frozen backend's seed column (its tables keep the name)",
  },
  "src/generator/typescript/emit/migrations.ts": {
    module: "migration file",
    name: "migration file",
  },
  "src/generator/typescript/emit/mikroorm-filter.ts": {
    "e.binding": "SQL alias of a subquery",
  },
  "src/generator/typescript/emit/schema.ts": {
    ownerName: "key of an index in the schema module",
    "o.references": "key of an index in the schema module",
  },
  "src/generator/typescript/layout.ts": {
    name: "file name",
    w: "file name",
  },
  "src/ir/contract/frontend-contract.ts": {
    "wf.name": "route segment",
  },
  "src/ir/lower/lower-ui.ts": {
    "area.name": "page path",
    "p.name": "page path",
  },
  "src/ir/plan/builtin-routes.ts": {
    "context.name": "route segment",
    "action.operation.name": "route segment",
  },
  "src/ir/plan/cache.ts": {
    "sys.name": "cache key",
    "ds.contextName": "cache key",
    "agg.name": "cache key",
  },
  "src/ir/plan/command-bus.ts": {
    workflow: "route segment",
    createName: "route segment",
  },
  "src/ir/plan/entry-surface.ts": {
    "wf.name": "route segment",
    "p.name": "route segment",
  },
  "src/ir/plan/event-log.ts": {
    ctxName: "table",
  },
  "src/ir/plan/migration-chains.ts": {
    "m.module": "schema",
  },
  "src/ir/plan/system-tables.ts": {
    "deployable.name": "table prefix",
  },
  "src/ir/util/changeset-invariant-carrier.ts": {
    "f.name": "Ecto changeset key",
    "c.field": "Ecto changeset key",
  },
  "src/ir/util/databases.ts": {
    "db.storage": "environment variable",
  },
  "src/ir/util/liveview-hoisting.ts": {
    "action.name": "LiveView event",
  },
  "src/ir/util/operation-shape.ts": {
    "op.name": "route segment",
  },
  "src/ir/util/page-kind.ts": {
    "kind.workflowName": "route segment",
  },
  "src/ir/util/projection-column.ts": {
    short: "diagnostic text",
    l: "diagnostic text",
  },
  "src/ir/util/resolve-resource.ts": {
    "ctx.name": "schema",
  },
  "src/ir/util/wire-policy.ts": {
    "c.name": "route segment",
  },
  "src/ir/util/workflow-command-route.ts": {
    "c.name": "route segment",
    "wf.name": "route segment",
  },
  "src/ir/validate/checks/resource-coverage-checks.ts": {
    's.target.segments[0] ?? ""': "compares two member names",
    "c.name": "compares two member names",
  },
  "src/ir/validate/checks/design-pack-checks.ts": {
    name: "template name",
  },
  "src/ir/validate/checks/e2e-call-checks.ts": {
    name: "route segment",
  },
  "src/ir/validate/checks/e2e-ui-call-checks.ts": {
    "w.name": "page-object method",
  },
  "src/ir/validate/checks/paged-param-checks.ts": {
    k: "query parameter",
    param: "query parameter",
  },
  "src/ir/validate/checks/structural-checks.ts": {
    "c.name": "module folder",
  },
  "src/ir/validate/checks/ui-unresolved-ref-checks.ts": {
    "target.name": "page path",
  },
  "src/platform/hono/shared/adapters/ports-runtime.ts": {
    adapter: "file name",
  },
  "src/platform/hono/shared/explicit-handlers/shared.ts": {
    stem: "file name",
  },
  "src/platform/hono/shared/instance-answer.ts": {
    "wf.name": "route segment",
  },
  "src/platform/hono/shared/projection-builder.ts": {
    "p.name": "route segment",
  },
  "src/platform/hono/shared/projection-query-routes-builder.ts": {
    "p.name": "route segment",
    "k.field": "result alias of a select",
    "sel.field": "result alias of a select",
    snake: "result aliases of a select",
  },
  "src/platform/hono/shared/workflow/instances.ts": {
    "wf.name": "route segment",
  },
  "src/system/declared-renames.ts": {
    owner: "table of a list",
    name: "table of a list",
  },
  "src/system/resources.ts": {
    "ds.contextName": "schema",
  },
  "src/system/migration-chain.ts": {
    "e.name": "migration file",
    pascal: "migration file",
  },
  "src/system/migrations-builder.ts": {
    "ctx.name": "schema",
    "t.declaration": "table",
    'field.split(".").at(-1)!': "migration block name in a suggestion",
    "ri.to": "table",
    "ri.from": "table",
    name: "table",
    "ri.fromContext!": "schema",
  },
  "src/system/openapi.ts": {
    "wf.name": "route segment",
    "p.name": "route segment",
  },
  "src/system/ui-e2e-render.ts": {
    "wf.name": "page-object method",
    "w.name": "page-object method",
  },
};

/** Who says how a table's owner names its columns: each path on which a schema is
 *  derived or a project emitted, once.  A helper both kinds of backend call never
 *  opens a scope: it would decide the owner for its caller. */
const OPENS_A_SCOPE: Record<string, string> = {
  "src/system/migrations-builder.ts": "a migration chain, as the deployable that runs it",
  "src/system/index.ts": "the emission of a deployable",
  "src/system/skeleton.ts": "the policies of a deployable, for a server in another stack",
  "src/system/tables.ts": "the list of a deployable's tables",
  "src/conformance/sweep-facts.ts": "the tables of the deployable the leak sweep reads",
  "src/ir/validate/checks/column-name-checks.ts": "a context's columns, as its host names them",
  "src/ir/validate/checks/migration-checks.ts":
    "the parts of a backfilled field, whose names it drops",
};

/** The code of `file`, without its comments and import lines. */
function codeOf(file: string): string {
  return readFileSync(join(REPO_ROOT, file), "utf8")
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\/?\*)/.test(l))
    .map((l) => l.replace(/\s\/\/ .*$/, ""))
    .join("\n")
    .replace(/^import [\s\S]*?;$/gm, "");
}

/** The arguments `code` applies `snake` to; `snake` for a bare reference. */
function snakeUses(code: string): string[] {
  return [...code.matchAll(/(?<![\w.$"])snake\b(?!")/g)].map((m) => {
    const open = m.index + "snake".length;
    if (code[open] !== "(") return "snake";
    let depth = 0;
    let end = open;
    do {
      if (code[end] === "(") depth++;
      if (code[end] === ")") depth--;
      end++;
    } while (depth > 0 && end < code.length);
    return code
      .slice(open + 1, end - 1)
      .replace(/\s+/g, " ")
      .trim();
  });
}

const scanned = [...ROOTS.flatMap((r) => liveSourceFiles(r)), ...FILES]
  .map((f) => f.replaceAll("\\", "/"))
  .filter((f) => f !== HOME);
const uses = scanned.map((file) => ({ file, args: snakeUses(codeOf(file)) }));

describe("column-names census", () => {
  it("reaches the layers that name columns", () => {
    expectReach("source files", scanned.length, 750);
    expectReach("uses of snake", uses.flatMap((u) => u.args).length, 90);
  });

  it("reads the argument of a use, and a use passed on", () => {
    expect(
      snakeUses("a(`${snake(f.name)}_id`); xs.map(snake); snake(at(x, 1)); t.snake(y)"),
    ).toEqual(["f.name", "snake", "at(x, 1)"]);
  });

  it("no column is spelled outside column-name.ts", () => {
    const found = uses.flatMap(({ file, args }) =>
      [...new Set(args)]
        .filter((a) => NOT_A_COLUMN[file]?.[a] === undefined)
        .map((a) => `${file}: snake(${a})`),
    );
    expect(
      found,
      "a column's name comes from columnOf / columnNamed / valueColumn / ownerKeyColumn " +
        "(src/ir/util/column-name.ts); a use that names no column is listed in NOT_A_COLUMN with what it names",
    ).toEqual([]);
  });

  it("every listed use still exists", () => {
    const stale = Object.entries(NOT_A_COLUMN).flatMap(([file, args]) =>
      Object.keys(args)
        .filter((a) => !uses.some((u) => u.file === file && u.args.includes(a)))
        .map((a) => `${file}: snake(${a})`),
    );
    expect(stale).toEqual([]);
  });

  it("a naming scope is opened once per path, from the owner's own facts", () => {
    const opened = liveSourceFiles("src")
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f !== HOME)
      .map((file) => ({ file, code: codeOf(file) }))
      .filter(({ code }) => /\bwithColumnNaming\(/.test(code));
    expect(opened.map((o) => o.file).sort()).toEqual(Object.keys(OPENS_A_SCOPE).sort());
    for (const { file, code } of opened) {
      const calls = [...code.matchAll(/\bwithColumnNaming\(\s*(\w+)\(/g)].map((m) => m[1]);
      expect(calls, `${file} opens it once, through columnNamingOf`).toEqual(["columnNamingOf"]);
    }
  });
});
