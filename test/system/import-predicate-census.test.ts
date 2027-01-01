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
// THE RULE.  Node and React have none: an import that depends on the model is written through
// `ref(sym)` at its use, and a constant one stands in the module's header.  What is left in the
// folders React shares with the frozen frontends is listed with its reason.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The roots of each emitted surface. */
const SURFACES = {
  node: { roots: ["src/generator/typescript", "src/platform/hono"] },
  react: { roots: ["src/generator/react", "src/generator/_frontend", "src/generator/_walker"] },
} as const;

/** The predicated imports left under React's roots: how many a file holds, and why. */
const PREDICATED: Record<string, readonly [count: number, why: string]> = {
  "src/generator/_frontend/api-module.ts": [
    1,
    "a frozen frontend imports all three query hooks, called or not",
  ],
  "src/generator/_frontend/auth-ui.ts": [2, "the guards of Vue and Angular, both frozen"],
  "src/generator/_frontend/error-codes.ts": [
    1,
    "the error runtimes of Vue, Svelte and Angular, all frozen",
  ],
  "src/generator/_frontend/form-text-runtime.ts": [1, "Angular's form types; Angular is frozen"],
  "src/generator/_frontend/projections-module.ts": [
    1,
    "a frozen frontend of a money model imports `moneySchema` unused",
  ],
  "src/generator/_frontend/routes-module.ts": [
    1,
    "the zod emitters every target shares spell `z` as plain text, and this reads the finished module",
  ],
  "src/generator/react/enums-module.ts": [
    1,
    "a schema file takes a long value list from the enum module once both are finished",
  ],
};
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

/** The calls that register a name beside the text that writes it: how many a file
 *  holds, and why.  On the live built-in pack the registration only places the line,
 *  and the import follows from the reference. */
const PLACED: Record<string, readonly [count: number, why: string]> = {
  "src/generator/_walker/name-from.ts": [
    2,
    "`nameFrom` and `typeFrom` themselves: they return the reference the caller writes",
  ],
  "src/generator/_walker/render-primitive.ts": [
    3,
    "`addImport` itself, and the names `pack.json` declares, which a frozen or user's pack spells as text",
  ],
  "src/generator/_walker/primitives/chart.ts": [
    1,
    "the declared names of one chart kind, which a frozen or user's pack spells as text",
  ],
  "src/generator/_walker/primitives/forms.ts": [
    10,
    "names the packs' form templates write: the live one gets references, a frozen or user's one text",
  ],
  "src/generator/react/walker/data-grid-child.ts": [
    1,
    "a frozen or user's grid template writes `flexRender` without declaring it",
  ],
  "src/generator/react/walker/tsx-target.ts": [
    1,
    "a user's number-field template writes `MoneyDraft` without declaring it",
  ],
};
const PLAIN_NAME = /(?<!function )\b(?:addImportToMap|addImport)\(/g;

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

const perFile = (files: readonly string[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const f of files) out[f] = (out[f] ?? 0) + 1;
  return out;
};

const counts = (list: Record<string, readonly [number, string]>): Record<string, number> =>
  Object.fromEntries(Object.entries(list).map(([file, [n]]) => [file, n]));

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

  it("react: the predicated imports are the listed ones", () => {
    expect(
      perFile(predicatedImportSites(SURFACES.react.roots).map((x) => x.file)),
      "Write the usage through ref(sym), so the import is derived from it; an entry of PREDICATED with no site left goes.",
    ).toEqual(counts(PREDICATED));
  });

  it("react: the names registered beside their text are the listed ones", () => {
    expect(
      perFile(plainNameSites()),
      "Write the usage through nameFrom or ref(sym); an entry of PLACED with no site left goes.",
    ).toEqual(counts(PLACED));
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
