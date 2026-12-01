// The target-neutral decisions behind a save-time precondition's guarded write
// are made once, in `src/generator/_persistence/save-precondition-sql.ts`: which
// of the aggregate's preconditions guard a write, how `persisted.<field>`
// becomes a column and a bare field a bound writer value (and in what order),
// the error a write answers by default, and how several distinct errors are told
// apart after a zero-row write.  A target spells only its leaf syntax.
//
// A target that re-derived any of them would drift from the others without a
// compile or boot tier noticing (one disagreeing about which error wins is
// observable only on a model with two distinct errors).  String census over
// emitter SOURCE (TypeScript AST, so comments never count): it guards an import
// discipline no booted tier can observe.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../../_helpers/census-reach.js";

const ROOT = join(__dirname, "..", "..", "..");
const SHARED = "src/generator/_persistence/save-precondition-sql.ts";

/** The targets rendering a guarded write: each must ride the shared module. */
const TARGETS = [
  "src/generator/typescript/save-precondition-sql.ts",
  "src/generator/dotnet/save-precondition-sql.ts",
  "src/generator/java/emit/jpa-save-precondition.ts",
  "src/generator/python/save-precondition.ts",
  "src/generator/elixir/vanilla/save-precondition-ex.ts",
] as const;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** What re-derives a shared decision, found in `text`: a read of the plan's
 *  per-event filter (the guard set and the failure ordering), the default error
 *  name, or the `persisted` receiver (the stored-column read). */
function rederivations(path: string, text: string): string[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const at = (n: ts.Node, what: string) =>
    `${path}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${what}`;
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === "savePreconditionsOf") {
      out.push(at(n, "uses savePreconditionsOf"));
    } else if (ts.isIdentifier(n) && n.text === "SAVE_PRECONDITION_DEFAULT_ERROR") {
      out.push(at(n, "uses SAVE_PRECONDITION_DEFAULT_ERROR"));
    } else if (ts.isStringLiteralLike(n) && n.text === "persisted") {
      out.push(at(n, 'spells the "persisted" receiver'));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("save-precondition SQL seam census", () => {
  it("no generator re-derives a decision the shared module owns", () => {
    const files = tsFiles(join(ROOT, "src/generator")).filter((p) => relative(ROOT, p) !== SHARED);
    expectReach("generator source files", files.length, 500);
    const offences = files.flatMap((p) =>
      rederivations(relative(ROOT, p), readFileSync(p, "utf8")),
    );
    expect(offences).toEqual([]);
  });

  it("every target renders its guard through the shared module", () => {
    for (const target of TARGETS) {
      const text = readFileSync(join(ROOT, target), "utf8");
      expect(text, target).toMatch(/from\s+"(\.\.\/)+_persistence\/save-precondition-sql\.js"/);
      expect(text, target).toMatch(/\bsavePreconditionSql\b/);
    }
  });

  it("bites on each re-derivation, and not on a comment", () => {
    const seeded = [
      'import { savePreconditionsOf } from "../../ir/plan/index.js";',
      'const e = x.error ?? "ConcurrencyConflict"; const d = SAVE_PRECONDITION_DEFAULT_ERROR;',
      'if (e.receiver.refKind === "persisted") {}',
    ];
    for (const text of seeded) expect(rederivations("seed.ts", text), text).toHaveLength(1);
    expect(rederivations("seed.ts", "// savePreconditionsOf, persisted")).toEqual([]);
  });
});
