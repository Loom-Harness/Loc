// Observers have ONE reader: `src/ir/plan/observers.ts` decides which
// `observe` members fire on a write join point and in what order
// (`observersAt`), and whether a save must load the stored row first
// (`observersReadPersisted`).  A generator, platform package or the system
// composer that read `AggregateIR.observers` itself would be choosing its own
// set — one target filtering by join point, another forgetting the context-level
// entries — and the targets would record different things for one write.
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
const FIELD = "observers";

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

describe("observer plan census", () => {
  it("no emitter reads AggregateIR.observers outside src/ir/plan/observers.ts", () => {
    const files = SCANNED.flatMap((d) => tsFiles(join(ROOT, d)));
    expectReach("emitter source files", files.length, 500);
    const offences = files.flatMap((p) => reads(relative(ROOT, p), readFileSync(p, "utf8")));
    expect(offences).toEqual([]);
  });

  it("bites on each read shape, and not on a comment or a string", () => {
    const seeded = [
      "const os = agg.observers;",
      'const os = agg["observers"];',
      "const { observers } = agg;",
      "const { observers: os } = agg;",
    ];
    for (const text of seeded) expect(reads("seed.ts", text), text).toHaveLength(1);
    expect(reads("seed.ts", '// agg.observers\nconst s = "observers";')).toEqual(
      [],
    );
  });
});
