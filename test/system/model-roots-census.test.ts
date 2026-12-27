// A model inside a test states no language version: `test/_helpers/versioned.ts`
// writes the toolchain's own (`LANGUAGE_VERSION`), so the tests stay as they are
// when the major moves.  Two ways past the helper are caught here: a number in
// the model's text, and the product's own entry points, which take the text as
// it stands.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { onHelper } from "../../scripts/codemod-model-roots.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HELPER = "test/_helpers/versioned.ts";

/** Files that write the line or judge a text as it stands, and why. */
const DIRECT: Readonly<Record<string, string>> = {
  [HELPER]: "the helper itself",
  "test/language/validators/language-version.test.ts": "the line is its subject",
  "test/system/diagnostic-firing-census.test.ts":
    "holds the models of the `loom.version-*` codes, and takes the product by name for them",
  "test/system/sweep-version-line.test.ts": "the sweep moves lines it writes",
};

/** The entry points the helper wraps, per module. */
const WRAPPED: readonly { module: RegExp; names: ReadonlySet<string> }[] = [
  { module: /\/src\/api\/index\.js$/, names: new Set(["validate", "generate"]) },
  { module: /^langium\/test$/, names: new Set(["parseHelper", "validationHelper"]) },
];

const NUMBER = /(?:^|[`"'])version \d+(?=\s*(?:;|\\n|\n))/m;

/** The wrapped names `source` imports as values, a namespace import as `*`. */
function directImports(source: string): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/^import (?!type\b)([\s\S]*?) from "([^"]+)";/gm)) {
    const wrapped = WRAPPED.find((w) => w.module.test(m[2] ?? ""));
    if (!wrapped) continue;
    const clause = m[1] ?? "";
    if (clause.startsWith("*")) out.push("*");
    for (const part of clause.replace(/[{}]/g, "").split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0] ?? "";
      if (wrapped.names.has(name)) out.push(name);
    }
  }
  return out;
}

const tracked = (...globs: string[]): Map<string, string> =>
  new Map(
    execFileSync("git", ["ls-files", "-z", ...globs], { cwd: ROOT, encoding: "utf8" })
      .split("\0")
      .filter(
        (f) => f && !f.startsWith("test/language-corpus/") && fs.existsSync(path.join(ROOT, f)),
      )
      .map((f) => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]),
  );

describe("the models inside tests are roots through one helper", () => {
  const files = tracked("test/*.ts", "test/*.mjs", "test/*.txt");

  it("states no version number", () => {
    const numbered = [...files].filter(([f, text]) => !(f in DIRECT) && NUMBER.test(text));
    expect(
      numbered.map(([f]) => f),
      `run \`node scripts/codemod-model-roots.mjs\`: ${HELPER} writes the line`,
    ).toEqual([]);
  });

  it("takes `validate`, `generate`, `parseHelper` and `validationHelper` from the helper", () => {
    const direct = [...files].flatMap(([f, text]) =>
      f in DIRECT ? [] : directImports(text).map((name) => `${f}: ${name}`),
    );
    expect(
      direct,
      `run \`node scripts/codemod-model-roots.mjs\`, which imports them from ${HELPER}`,
    ).toEqual([]);
  });

  it("the codemod moves a file onto the helper, once", () => {
    const file = "test/ir/x.test.ts";
    const before = [
      'import { describe } from "vitest";',
      'import { applyPatches, validate } from "../../src/api/index.js";',
      "",
      "const source = `version 7",
      "system S { }`;",
      "",
    ].join("\n");
    const after = [
      'import { describe } from "vitest";',
      'import { applyPatches } from "../../src/api/index.js";',
      'import { validate } from "../_helpers/versioned.js";',
      "",
      "const source = `system S { }`;",
      "",
    ].join("\n");
    expect(onHelper(file, before)).toBe(after);
    expect(onHelper(file, after)).toBe(after);
  });

  it("names only files that need the product directly", () => {
    const stale = Object.keys(DIRECT).filter((f) => {
      const text = files.get(f);
      return text === undefined || (!NUMBER.test(text) && directImports(text).length === 0);
    });
    expect(stale, "delete the entry").toEqual([]);
  });
});
