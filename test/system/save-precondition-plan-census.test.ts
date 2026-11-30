// Save-time preconditions have ONE reader: `src/ir/plan/save-preconditions.ts`
// decides which preconditions guard an aggregate's UPDATE / DELETE and which
// `token` field a write compares (`savePreconditionsOf`,
// `savePreconditionTokenField`).  A generator, platform package or the system
// composer that read `AggregateIR.savePreconditions` itself would be choosing
// its own guard set — one backend filtering by event, another forgetting the
// inherited entries — and the five guarded writes would drift apart.
//
// String census over emitter SOURCE (TypeScript AST, so comments and strings
// never count): what it guards is an import discipline, which no booted tier
// can observe.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = join(__dirname, "..", "..");
const SCANNED = ["src/generator", "src/platform", "src/system"];
const FIELD = "savePreconditions";

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Every read of `.savePreconditions` in `text`: a property access, a
 *  string-keyed element access, or a destructuring binding. */
function reads(path: string, text: string): string[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const at = (n: ts.Node) =>
    `${path}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} reads .${FIELD}`;
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && n.name.text === FIELD) out.push(at(n));
    else if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteralLike(n.argumentExpression) &&
      n.argumentExpression.text === FIELD
    )
      out.push(at(n));
    else if (ts.isBindingElement(n)) {
      const key = n.propertyName ?? n.name;
      if (ts.isIdentifier(key) && key.text === FIELD) out.push(at(n));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("save-precondition plan census", () => {
  it("no emitter reads AggregateIR.savePreconditions outside src/ir/plan/save-preconditions.ts", () => {
    const files = SCANNED.flatMap((d) => tsFiles(join(ROOT, d)));
    expectReach("emitter source files", files.length, 500);
    const offences = files.flatMap((p) => reads(relative(ROOT, p), readFileSync(p, "utf8")));
    expect(offences).toEqual([]);
  });

  it("bites on each read shape, and not on a comment or a string", () => {
    const seeded = [
      "const ps = agg.savePreconditions;",
      'const ps = agg["savePreconditions"];',
      "const { savePreconditions } = agg;",
      "const { savePreconditions: ps } = agg;",
    ];
    for (const text of seeded) expect(reads("seed.ts", text), text).toHaveLength(1);
    expect(reads("seed.ts", '// agg.savePreconditions\nconst s = "savePreconditions";')).toEqual(
      [],
    );
  });
});
