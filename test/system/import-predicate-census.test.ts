import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

// ---------------------------------------------------------------------------
// M-T9.84 — the hand-predicated import census
// (https://github.com/Loom-Harness/Loc/blob/35354de7c61ecac7622d9dbdac9f326bcf7023fd/docs/new-plan/missions/M-T9.84-derived-imports.md §7).
//
// The defect class: an emitter decides a module's import block with a
// hand-written predicate (`needsX ? "from x import X" : null`) computed
// SEPARATELY from the code that writes the usage, and the two drift — an
// unimported symbol (F821 / TS2304 / CS0246) or an unused import (F401).
// The fix is structural: write the usage through `ref(sym)` so the import
// block is derived from the emitted text.  This census counts the predicate
// sites that remain, per backend, and only lets the count go DOWN.
//
// THE DETECTOR.  A "predicated import site" is a source line under the
// backend's emitter roots carrying an import-statement string literal (per
// language, `IMPORT_LITERAL` below) that sits in a conditional or collecting
// position: directly after `?`, `:`, `&&`, `||`, `=>`, `.push(`, `.add(` or
// `.unshift(` on the same line, with or without the `[` of a spread arm
// (`...(x ? [`import …`] : [])`), alone on a line whose predecessor ends in
// `?`, `&&`, `||` or `=>`, a `[` after them included (the wrapped ternary arm),
// or naming a collected list (`import { ${names.join(", ")} }`).  An import literal that is
// a bare element of an unconditional `lines(...)` list is NOT counted — both
// halves of such a header are constant, so they cannot drift.  Nor is a
// comment line (`//`, `/*`, ` *`): prose quoting an import after a `:` is not
// an emitter deciding one.
//
// It is a consistent progress measure, not a proof of absence: a predicate
// held in a variable is counted where the literal sits.  Proof of absence is
// each backend's compile/lint leg (ruff F401/F821, the TS binder gate in
// emitted-symbol-binding.test.ts, `dotnet build`, `javac`).
//
// THE RULE.  Node has none, and React's count only falls: an import that depends on the model is written
// through `ref(sym)` at its use, and a constant one stands in the module's header.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The roots of each emitted surface.  React still has some: its live count, which
 *  the PR that removes sites lowers. */
const SURFACES = {
  node: { roots: ["src/generator/typescript", "src/platform/hono"] },
  react: {
    roots: ["src/generator/react", "src/generator/_frontend", "src/generator/_walker"],
    ceiling: 55,
  },
} as const;
const ROOTS = Object.values(SURFACES).flatMap((s): readonly string[] => s.roots);

const IMPORT_LITERAL = /["'`]import (type )?[{*\w]/;

const SAME_LINE = /(\?|:|&&|\|\||=>|\bpush\(|\badd\(|\bunshift\()\s*\[?\s*$/;
const PREV_LINE = /(\?|&&|\|\||=>)\s*\[?\s*$/;
/** An import whose names are a list the emitter collected. */
const COLLECTED = /["'`]import (type )?[^"'`]*\$\{[^"'`]*\.(join|map|filter)\(/;
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;

function predicatedImportSites(
  roots: readonly string[],
): { file: string; line: number; text: string }[] {
  const sites: { file: string; line: number; text: string }[] = [];
  for (const root of roots) {
    for (const file of liveSourceFiles(path.join(repoRoot, root))) {
      const src = fs.readFileSync(file, "utf8").split("\n");
      src.forEach((text, i) => {
        if (COMMENT_LINE.test(text)) return;
        const m = IMPORT_LITERAL.exec(text);
        if (!m) return;
        const before = text.slice(0, m.index);
        const wrappedArm = /^\s*$/.test(before) && i > 0 && PREV_LINE.test(src[i - 1]!);
        if (SAME_LINE.test(before) || wrappedArm || COLLECTED.test(text)) {
          sites.push({ file: path.relative(repoRoot, file), line: i + 1, text: text.trim() });
        }
      });
    }
  }
  return sites;
}

/** The calls that hand a React file the names its templates and walker
 *  primitives spell as plain text, which its import slots carry as `plain`.
 *  The last one to go takes the slot option with it. */
const PLAIN_CEILING = 58;
const PLAIN_NAME =
  /(?<!function )\b(?:addImportToMap|addPageImport|addImport|addTypeImport|addMantineImport)\(/g;

function plainNameSites(): string[] {
  return SURFACES.react.roots.flatMap((root) =>
    liveSourceFiles(path.join(repoRoot, root)).flatMap((file) =>
      fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !COMMENT_LINE.test(line))
        .flatMap((line) => [...line.matchAll(PLAIN_NAME)].map(() => path.relative(repoRoot, file))),
    ),
  );
}

/** Per-root file floors.  A root missing here fails (floor = Infinity).  A root that moved or emptied would scan
 *  nothing. */
const ROOT_FLOOR: Record<string, number> = {
  "src/generator/typescript": 50,
  "src/platform/hono": 18,
  "src/generator/react": 20,
  "src/generator/_frontend": 40,
  "src/generator/_walker": 20,
};

describe("hand-predicated import census (M-T9.84)", () => {
  it("reaches every root", () => {
    for (const root of ROOTS) {
      expectReach(
        `${root} .ts files`,
        liveSourceFiles(path.join(repoRoot, root)).length,
        ROOT_FLOOR[root] ?? Number.POSITIVE_INFINITY,
      );
    }
  });

  it("node: no import is decided beside the text that uses it", () => {
    expect(
      predicatedImportSites(SURFACES.node.roots).map((x) => `${x.file}:${x.line} ${x.text}`),
      "Write the usage through ref(sym), so the import is derived from it; a constant import stands in the module's header.",
    ).toEqual([]);
  });

  it("react: predicated import sites equal the ratcheted ceiling", () => {
    const { roots, ceiling } = SURFACES.react;
    const n = predicatedImportSites(roots).length;
    expect(
      n,
      n > ceiling
        ? `react grew a hand-predicated import (${n} > ${ceiling}). Write the usage through ref(sym) so the import is derived instead of adding a predicate.`
        : `react dropped to ${n} predicated import sites — lower its ceiling to ${n} in this PR.`,
    ).toBe(ceiling);
  });

  it("react: the names a template spells as plain text equal the ratcheted ceiling", () => {
    const n = plainNameSites().length;
    expect(
      n,
      n > PLAIN_CEILING
        ? `react registers another plain name (${n} > ${PLAIN_CEILING}). Write the usage through ref(sym) instead.`
        : `react dropped to ${n} plain-name sites — lower PLAIN_CEILING to ${n} in this PR.`,
    ).toBe(PLAIN_CEILING);
  });

  it("the detector reaches its target shapes (vacuity guard)", () => {
    // Every shape the detector claims to count, on a synthetic line set —
    // so a regex edit that silently stops matching fails here, not by
    // quietly reading zero on a backend.
    const probe = (line: string, prev = ""): boolean => {
      if (COMMENT_LINE.test(line)) return false;
      const m = IMPORT_LITERAL.exec(line);
      if (!m) return false;
      const before = line.slice(0, m.index);
      return (
        SAME_LINE.test(before) ||
        COLLECTED.test(line) ||
        (/^\s*$/.test(before) && PREV_LINE.test(prev))
      );
    };
    expect(probe(`  usesMoney ? 'import Decimal from "decimal.js";' : null,`)).toBe(true);
    expect(probe(`      ? 'import { X } from "x";'`, "    hasRabbit")).toBe(true);
    expect(probe(`      'import { X } from "x";',`, "    hasRabbit &&")).toBe(true);
    expect(probe(`    imports.push('import { X } from "x";');`)).toBe(true);
    expect(probe(`    ...(mikro ? [] : ['import { sql } from "drizzle-orm";']),`)).toBe(true);
    expect(probe(`          'import { X } from "x";',`, "      ? [")).toBe(true);
    expect(probe("    `import { ${names.join(', ')} } from \"x\";`,")).toBe(true);
    expect(probe(`    'import { X } from "x";',`)).toBe(false);
    // Comment prose quoting an import after a `:` is not a site.
    expect(probe(`  // (default-import: \`import Decimal from "decimal.js"\`).`)).toBe(false);
  });
});
