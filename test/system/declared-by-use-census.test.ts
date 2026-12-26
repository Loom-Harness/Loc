import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// Census: an emitter that declares and imports by use keeps no second list of
// the names its text needs.
//
// Such an emitter writes every importable name through `ref(…)`, every schema
// through `zodFor`, and places `tsImportSlot` / `tsDeclSlot` lines; the
// finalizer (`src/generator/_imports/ts.ts`) works out the rest from the text.
// Each shape below is a way back to deciding it beside the text, where the two
// can disagree.  A constant import line is fine: it decides nothing.
//
// The list only grows.  When it holds every node emitter the shared collectors
// have no caller left, and this file goes with them.

const ROOT = path.resolve(__dirname, "../..");

const DECLARED_BY_USE = [
  "src/generator/typescript/emit/aggregate.ts",
  "src/generator/typescript/emit/channels.ts",
  "src/generator/typescript/emit/domain-service.ts",
  "src/generator/typescript/emit/events.ts",
  "src/generator/typescript/emit/schema.ts",
  "src/generator/typescript/emit/value-objects.ts",
  "src/generator/typescript/extern-builder.ts",
  "src/generator/typescript/gates-builder.ts",
  "src/platform/hono/shared/explicit-handlers-builder.ts",
  "src/platform/hono/shared/explicit-handlers/dispatch-files.ts",
  "src/platform/hono/shared/explicit-handlers/extern-files.ts",
  "src/platform/hono/shared/projection-builder.ts",
  "src/platform/hono/shared/projection-query-routes-builder.ts",
  "src/platform/hono/shared/routes-builder.ts",
  "src/platform/hono/shared/workflow-builder.ts",
  "src/platform/hono/shared/workflow-store-builder.ts",
  "src/platform/mock/aggregate-routes.ts",
];

/** Directories and files that write parts of those modules: text an emitter above
 *  places, so a name they spell bare has no import. */
const PARTS = [
  "src/generator/typescript/base-reader-builder.ts",
  "src/generator/typescript/emit/audit-stamp.ts",
  "src/generator/typescript/emit/mikroorm-document.ts",
  "src/generator/typescript/emit/mikroorm-embedded.ts",
  "src/generator/typescript/emit/mikroorm-entities.ts",
  "src/generator/typescript/emit/mikroorm-event-sourced.ts",
  "src/generator/typescript/emit/mikroorm-filter.ts",
  "src/generator/typescript/emit/mikroorm-relational.ts",
  "src/generator/typescript/event-stream-read.ts",
  "src/generator/typescript/in-memory-run.ts",
  "src/generator/typescript/marked-rows.ts",
  "src/generator/typescript/read-scopes-builder.ts",
  "src/generator/typescript/ref-admission.ts",
  "src/generator/typescript/render-stmt.ts",
  "src/generator/typescript/repository-builder.ts",
  "src/generator/typescript/repository-document-builder.ts",
  "src/generator/typescript/repository-embedded-builder.ts",
  "src/generator/typescript/repository-eventsourced-builder.ts",
  "src/generator/typescript/repository-find-builder.ts",
  "src/generator/typescript/repository-find-hydrate.ts",
  "src/generator/typescript/repository-find-predicate.ts",
  "src/generator/typescript/repository-guarded-write.ts",
  "src/generator/typescript/repository-port-builder.ts",
  "src/generator/typescript/repository-save-builder.ts",
  "src/generator/typescript/repository-wire-builder.ts",
  "src/generator/typescript/wire-policy-ts.ts",
  "src/platform/hono/shared/auth-emit.ts",
  "src/platform/hono/shared/body-acts.ts",
  "src/platform/hono/shared/emit.ts",
  "src/platform/hono/shared/explicit-handlers",
  "src/platform/hono/shared/files-store-builder.ts",
  "src/platform/hono/shared/hatch-result.ts",
  "src/platform/hono/shared/hatch-wrapper.ts",
  "src/platform/hono/shared/projection-builder.ts",
  "src/platform/hono/shared/projection-query-routes-builder.ts",
  "src/platform/hono/shared/projection-store-builder.ts",
  "src/platform/hono/shared/realtime-builder.ts",
  "src/platform/hono/shared/workflow",
  "src/platform/hono/shared/workflow-eventsourced-builder.ts",
  "src/platform/hono/shared/workflow-send-builder.ts",
  "src/platform/hono/shared/workflow-store-builder.ts",
];

/** The renderers that spell a domain type, a service or a resource client as text;
 *  `render-module-expr.ts` holds the ones that write references. */
const PLAIN_RENDERER = /\brenderTs(Expr|Type)\(/;

const REFUSED: Readonly<Record<string, RegExp>> = {
  "an import line under a condition or from a list":
    /(\?|:|&&|\|\||=>|\bpush\()\s*\[?\s*["'`]import (type )?[{*\w]|["'`]import (type )?[^"'`]*\$\{[^"'`]*\.(join|map|filter)\(/,
  "a schema name spelled as text": /\$\{[^}]*\}Schema\b|(?<!\bT\.)\bmoneySchema\b/,
  "a collected list of the types the text names": /\bcollect(Used|Reachable)\w+/,
  "a search of the emitted text": /\bnew RegExp\(|\/\\b\w+(\\b|\\\()\/\w*\.test\(/,
};

const codeLines = (src: string): string[] =>
  src.split("\n").filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l));

const refusals = (src: string): string[] =>
  codeLines(src).flatMap((l) =>
    Object.entries(REFUSED)
      .filter(([, re]) => re.test(l))
      .map(([why]) => `${why}: ${l.trim()}`),
  );

describe("emitters that declare and import by use", () => {
  it("keep no list of the names their text needs", () => {
    expectReach("migrated emitters", DECLARED_BY_USE.length, 1);
    for (const file of DECLARED_BY_USE) {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      expect(src, `${file} places no slot`).toMatch(/\bts(Decl|Import)Slot\(/);
      expect(refusals(src), file).toEqual([]);
    }
  });

  it("the files that write their parts render expressions and types as references", () => {
    const files = PARTS.flatMap((p) => {
      const abs = path.join(ROOT, p);
      return p.endsWith(".ts")
        ? [abs]
        : fs
            .readdirSync(abs)
            .filter((f) => f.endsWith(".ts"))
            .map((f) => path.join(abs, f));
    });
    expectReach("part files", files.length, 15);
    const hits = files.flatMap((f) =>
      codeLines(fs.readFileSync(f, "utf8"))
        .filter((l) => PLAIN_RENDERER.test(l))
        .map((l) => `${path.relative(ROOT, f)}: ${l.trim()}`),
    );
    expect(hits, "use renderModuleExpr / renderModuleType").toEqual([]);
  });

  it("the detector fires on each shape it refuses", () => {
    for (const line of [
      `    ...(money ? ['import { moneySchema } from "../lib/schemas";'] : []),`,
      '    `import { ${names.join(", ")} } from "./problem-details";`,',
      "      `const ${vo.name}Schema`,",
      "  for (const e of collectUsedEnums(agg, repo, ctx)) {",
      "  const { enums } = collectReachableTypes(seeds, pool);",
      "  const used = names.filter((n) => new RegExp(`\\\\b${n}\\\\b`).test(body));",
      "  const decimal = /\\bDecimal\\b/.test(body);",
    ]) {
      expect(refusals(line), line).not.toEqual([]);
    }
    expect(refusals(`    'import { OpenAPIHono } from "@hono/zod-openapi";',`)).toEqual([]);
    expect(refusals("  money: T.moneySchema,")).toEqual([]);
  });
});
