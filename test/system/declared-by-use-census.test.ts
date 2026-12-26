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
// `tsc` keeps the names inside an expression or a type: the renderers write each as a
// reference, and none writes it bare.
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
