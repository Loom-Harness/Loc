// Observers have ONE reader: `src/ir/plan/observers.ts` decides which
// `observe` members fire on a write join point and in what order
// (`observersAt`), and whether a save must load the stored row first
// (`observersReadPersisted`).  A generator, platform package or the system
// composer that read `AggregateIR.observers` itself would be choosing its own
// set — one target filtering by join point, another forgetting the context-level
// entries — and the targets would record different things for one write.
//
// The rows an observer appends (the `append` statement) have one reader too,
// `observerAppends` / `observerAppendTargets`: a target that found them by
// walking an observer body itself, or by testing a statement's kind, could
// write a different set than the one the checks admitted.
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
/** A save's observers, and a response's (`src/ir/plan/read-observers.ts`). */
const FIELDS = new Set(["observers", "readObservers"]);

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Every read of one of `FIELDS` in `text`: a property access, a
 *  string-keyed element access, or a destructuring binding. */
function reads(path: string, text: string): string[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const at = (n: ts.Node, field: string) =>
    `${path}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} reads .${field}`;
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && FIELDS.has(n.name.text)) out.push(at(n, n.name.text));
    else if (
      ts.isElementAccessExpression(n) &&
      ts.isStringLiteralLike(n.argumentExpression) &&
      FIELDS.has(n.argumentExpression.text)
    )
      out.push(at(n, n.argumentExpression.text));
    else if (ts.isBindingElement(n)) {
      const key = n.propertyName ?? n.name;
      if (ts.isIdentifier(key) && FIELDS.has(key.text)) out.push(at(n, key.text));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** The statement walkers a file could find an observer's appends with. */
const STMT_WALKERS = new Set(["walkStmtsDeep", "walkStmtChildren", "walkStmtExprsDeep"]);
/** The plan readers that hand a file an observer body. */
const BODY_READERS = new Set(["observersAt", "observersOf"]);

/** Every place `text` finds an `append` statement on its own: a `.kind`
 *  compared with `"append"`, or a statement walker imported beside a plan
 *  reader that hands it observer bodies. */
function appendReads(path: string, text: string): string[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const out: string[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const imported = new Set<string>();
  const isKind = (n: ts.Expression) => ts.isPropertyAccessExpression(n) && n.name.text === "kind";
  const isAppend = (n: ts.Expression) => ts.isStringLiteralLike(n) && n.text === "append";
  const visit = (n: ts.Node): void => {
    if (ts.isImportSpecifier(n)) imported.add((n.propertyName ?? n.name).text);
    if (
      ts.isBinaryExpression(n) &&
      [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(
        n.operatorToken.kind,
      ) &&
      ((isKind(n.left) && isAppend(n.right)) || (isAppend(n.left) && isKind(n.right)))
    )
      out.push(`${path}:${line(n)} tests a kind against "append"`);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const walkers = [...imported].filter((n) => STMT_WALKERS.has(n));
  if (walkers.length > 0 && [...imported].some((n) => BODY_READERS.has(n)))
    out.push(`${path} walks observer bodies itself (${walkers.join(", ")})`);
  return out;
}

describe("observer plan census", () => {
  it("no emitter reads the observers of a model outside the plan", () => {
    const files = SCANNED.flatMap((d) => tsFiles(join(ROOT, d)));
    expectReach("emitter source files", files.length, 500);
    const offences = files.flatMap((p) => reads(relative(ROOT, p), readFileSync(p, "utf8")));
    expect(offences).toEqual([]);
  });

  it("no emitter finds an observer's appended rows outside observerAppends", () => {
    const files = SCANNED.flatMap((d) => tsFiles(join(ROOT, d)));
    const offences = files.flatMap((p) => appendReads(relative(ROOT, p), readFileSync(p, "utf8")));
    expect(offences).toEqual([]);
  });

  it("bites on each append-finding shape, and not on a case label or a comment", () => {
    expect(appendReads("seed.ts", 'if (s.kind === "append") n++;')).toHaveLength(1);
    expect(appendReads("seed.ts", 'const a = "append" !== s.kind;')).toHaveLength(1);
    expect(
      appendReads(
        "seed.ts",
        'import { observersAt } from "p";\nimport { walkStmtsDeep } from "w";',
      ),
    ).toHaveLength(1);
    expect(
      appendReads("seed.ts", 'switch (s.kind) { case "append": break; }\n// s.kind === "append"'),
    ).toEqual([]);
    expect(appendReads("seed.ts", 'import { walkStmtsDeep } from "w";')).toEqual([]);
  });

  it("bites on each read shape, and not on a comment or a string", () => {
    const seeded = [
      "const os = agg.observers;",
      "const os = ctx.readObservers;",
      'const os = agg["observers"];',
      "const { observers } = agg;",
      "const { observers: os } = agg;",
    ];
    for (const text of seeded) expect(reads("seed.ts", text), text).toHaveLength(1);
    expect(reads("seed.ts", '// agg.observers\nconst s = "observers";')).toEqual([]);
  });
});
