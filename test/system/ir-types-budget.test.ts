import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { irTypeModules } from "../_helpers/ir-types-source.js";

// ---------------------------------------------------------------------------
// Line budget for the IR vocabulary under `src/ir/types/`.
//
// The IR is one module per declaration area, re-exported by `loom-ir.ts`, so
// parallel changes to different areas touch different files.  A module over
// the budget is the single-file shape coming back: split it along a
// declaration boundary and re-export the new module from the barrel.  The
// barrel itself declares nothing, so every declaration lives in a module this
// budget covers.
//
// Every optional member is listed by name, and the list only shrinks.  An
// optional field cannot tell "not applicable to this node" from "this
// construction site forgot to set it"; each one removed is a field made
// required, folded into a discriminated union, or derived on demand.  A new
// optional fails here until review admits its line, which ends in the reason
// the field is genuinely absent on some nodes:
//
//   ir-types-optional/<module>/<Type>.txt    member — reason
//
// One file per type and no total, so branches that add members do not
// conflict.  `<module>/_reasons.txt` holds reasons shared by several lines.
// `LOOM_IR_OPTIONAL_UPDATE=1` rewrites the lists and keeps the reasons; a line
// it adds has none until you write it.
// ---------------------------------------------------------------------------

const BUDGET = 800;

const LISTS = path.join(import.meta.dirname, "ir-types-optional");
const UPDATE = process.env.LOOM_IR_OPTIONAL_UPDATE === "1";

/** The `kind: "x"` that names one arm of a discriminated union. */
function armOf(node: ts.TypeLiteralNode): string | undefined {
  for (const m of node.members) {
    if (!ts.isPropertySignature(m) || m.name.getText() !== "kind" || !m.type) continue;
    if (ts.isLiteralTypeNode(m.type) && ts.isStringLiteral(m.type.literal)) {
      return m.type.literal.text;
    }
  }
  return undefined;
}

/** `name?:` property signatures anywhere in one module's text, per declared
 *  type: `Agg` → `["origin", "body.guard", "[call].store"]`. */
function optionalMembers(fileName: string, text: string): Map<string, string[]> {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const out = new Map<string, string[]>();
  const visit = (node: ts.Node, type: string, at: string): void => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      type = node.name.text;
      at = "";
    }
    const arm = ts.isTypeLiteralNode(node) ? armOf(node) : undefined;
    if (arm !== undefined) at = `${at}[${arm}]`;
    if (ts.isPropertySignature(node)) {
      at = at === "" ? node.name.getText() : `${at}.${node.name.getText()}`;
      if (node.questionToken) out.set(type, [...(out.get(type) ?? []), at].sort());
    }
    ts.forEachChild(node, (c) => visit(c, type, at));
  };
  visit(sf, "", "");
  return out;
}

/** `<module>/<Type>` → its admitted lines. */
function admittedLines(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const mod of fs.readdirSync(LISTS)) {
    for (const f of fs.readdirSync(path.join(LISTS, mod))) {
      if (f === "_reasons.txt") continue;
      const lines = fs.readFileSync(path.join(LISTS, mod, f), "utf8").split("\n");
      out.set(
        `${mod}/${path.basename(f, ".txt")}`,
        lines.filter((l) => l.trim() !== ""),
      );
    }
  }
  return out;
}

const memberOf = (line: string): string => line.split(" — ")[0]!.trim();

function rewriteLists(live: ReadonlyMap<string, readonly string[]>): void {
  const before = admittedLines();
  for (const key of before.keys()) {
    if (!live.has(key)) fs.rmSync(path.join(LISTS, `${key}.txt`));
  }
  for (const [key, members] of live) {
    const kept = new Map((before.get(key) ?? []).map((l) => [memberOf(l), l]));
    const file = path.join(LISTS, `${key}.txt`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${members.map((m) => kept.get(m) ?? m).join("\n")}\n`);
  }
}

const typesDir = path.resolve(import.meta.dirname, "..", "..", "src", "ir", "types");

describe("IR types — per-module line budget", () => {
  const files = fs.readdirSync(typesDir).filter((f) => f.endsWith(".ts"));

  it("every module under src/ir/types/ stays within the budget", () => {
    expect(files.length).toBeGreaterThan(10);
    const over = files
      .map((f) => [f, fs.readFileSync(path.join(typesDir, f), "utf8").split("\n").length] as const)
      .filter(([, n]) => n > BUDGET);
    expect(over, `modules over ${BUDGET} lines`).toEqual([]);
  });

  it("loom-ir.ts only re-exports — it declares nothing of its own", () => {
    const code = fs
      .readFileSync(path.join(typesDir, "loom-ir.ts"), "utf8")
      .split("\n")
      .filter((l) => l.trim() !== "" && !l.startsWith("//"));
    expect(code.every((l) => /^export \* from "\.\/[\w-]+\.js";$/.test(l))).toBe(true);
    // Every module the barrel names, and `lowered.ts`, which it must not.
    expect(irTypeModules().length).toBe(code.length + 1);
  });

  it("the scanner counts optional members, not optional parameters", () => {
    const nested = "interface A { x?: number; y: string; z?: { w?: 1 } }";
    expect([...optionalMembers("a.ts", nested)]).toEqual([["A", ["x", "z", "z.w"]]]);
    const union = 'type U = { kind: "p"; o?: 1 } | { kind: "q"; o?: 1 };';
    expect([...optionalMembers("a.ts", union)]).toEqual([["U", ["[p].o", "[q].o"]]]);
    expect([...optionalMembers("a.ts", "function f(x?: number) {}")]).toEqual([]);
  });

  it("every optional member is listed, and every listed member exists", () => {
    const live = new Map(
      irTypeModules().flatMap((f) =>
        [...optionalMembers(f, fs.readFileSync(f, "utf8"))].map(
          ([type, members]) => [`${path.basename(f, ".ts")}/${type}`, members] as const,
        ),
      ),
    );
    expect(live.size).toBeGreaterThan(50);
    if (UPDATE) rewriteLists(live);
    const listed = [...admittedLines()].map(([key, lines]) => [key, lines.map(memberOf).sort()]);
    expect(
      Object.fromEntries(listed),
      "An optional member was added or removed: delete the line of a removed one; add a line " +
        "only with the reason the field is genuinely absent on some nodes.",
    ).toEqual(Object.fromEntries(live));
  });
});
