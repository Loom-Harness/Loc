// M-T5.47 slice 4 — the ratchet against a second type-inference path.
//
// Every expression is typed ONCE, by the single typing pass in
// `src/language/typing/`.  The validators read its results (through `typeOf`
// / `suffixType` / `envForNode`, which delegate), and lowering COPIES them
// into `TypeIR` (through `passType`).  A second checker over the same AST
// disagrees with the first on a large share of the fleet's expressions; the
// census below keeps one from growing back, one helper at a time.
//
// THE RULE: outside `src/language/typing/`, no function may map an AST node
// to a type.  The scan finds every function in the language layer and in the
// IR lowerers whose parameters name an AST node type and whose result is a
// type (`TypeIR` / `Ty`).  The only ones allowed are the
// delegators listed in ALLOWED, each with what makes it a read rather than an
// inference.  A new one fails here; a listed one that disappears fails too
// (the list ratchets — delete the entry in the same change).
//
// THE SECOND RULE: there is one type vocabulary (`Ty`) and one set of type
// relations (`src/language/typing/relations.ts`).  A validator judging
// assignability on its own view of a type is how a union came to be checked
// as its first variant; the last block below keeps such a view from coming
// back.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = join(__dirname, "..", "..");
const SCANNED = ["src/language", "src/ir/lower"];
/** The pass itself, and the committed parser output. */
const EXEMPT_DIRS = ["src/language/typing", "src/language/generated"];

/** AST node types whose appearance in a parameter list makes a type-returning
 *  function an inference over the AST. */
const AST_PARAM =
  /\b(Expression|PostfixSuffix|MemberSuffix|CallSuffix|PostfixChain|AstNode|Lambda|BuilderCall|NameRef|LValue|MatchExpr|ListLit|BinaryChain|TernaryExpr)\b/;
const FN = /^(?:export )?function (\w+)\(([^)]*)\)\s*:\s*(?:TypeIR|Ty)(?:\[\])?\b/gm;

/** file:function → why it is a READ of the pass, not a second inference. */
const ALLOWED: Record<string, string> = {
  "src/language/type-system.ts:typeOf": "`typingFor(expr).synthAt(expr)`",
  "src/language/type-system.ts:suffixType": "`typingFor(suffix).synthAt(suffix)`",
  "src/language/lsp/member-refs.ts:receiverTypeForSuffix":
    "the head's `typeOf` or the previous suffix's `suffixType` — both the pass's",
  "src/ir/lower/lower-expr.ts:tenantType":
    "the type of `currentTenant`: the id of the registry the node's tenancy names",
  "src/language/literal-slot.ts:literalSlot":
    "the declared type of the slot a literal stands in; a `match` around it reads `typingFor(whole).typeAt(whole)`",
  "src/language/literal-slot.ts:builtinArgumentType":
    "what a built-in function's argument is compared with: the receiver's `typeOf`",
  "src/language/callee-params.ts:typeBefore":
    "the `typeOf` or `suffixType` of what stands before a call",
  "src/language/literal-slot.ts:keyType": "the declared type of the field a `getBy(…)` names",
  "src/language/validators/statements.ts:lvalueType":
    "`typingFor(lv).lvalueStepsAt(lv)`; reports the unresolved segment the pass left `unknown`",
  "src/language/validators/value-sites.ts:resourceHandle":
    "the pass's own `resourcesFor` index, for the head of a call statement (an `LValue`, not an expression)",
  "src/ir/lower/lower-expr.ts:passSynth":
    "`typingFor(node).synthAt(node)` — or `synthAtFor(node, host)` in a context-level filter / stamp",
  "src/ir/lower/lower-expr.ts:passTargetSteps":
    "`typingFor(lv).lvalueStepsAt(lv)` through `irType`",
  "src/ir/lower/lower-expr.ts:passTypeUnrecorded":
    "`passType` with the unresolved-read recorder detached, for an observer",
  "src/ir/lower/lower-expr.ts:recordUnresolved":
    "records a node the pass left unknown; answers the fixed placeholder, infers nothing",
  "src/ir/lower/lower-expr.ts:passType":
    "`passSynth` through `irType`, plus the two §D7 REPRESENTATION rules for a ui element",
  "src/ir/lower/lower-expr.ts:resolvedPassType":
    "`passSynth` through `irType`, or nothing when the pass left it unknown — never the placeholder",
  "src/ir/lower/lower-expr.ts:unwrapGuardedIntrinsicReceiver":
    "reads only the suffix's call SHAPE to pick the receiver's representation; infers nothing",
};

/** The delegators must actually reach the pass — a census that only checked
 *  names would pass a delegator rewritten into a checker of its own. */
const MUST_READ_THE_PASS = [
  "src/language/type-system.ts:typeOf",
  "src/language/type-system.ts:suffixType",
  "src/language/validators/statements.ts:lvalueType",
  "src/ir/lower/lower-expr.ts:passSynth",
  "src/ir/lower/lower-expr.ts:passType",
  "src/ir/lower/lower-expr.ts:passTargetSteps",
];

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const rel = relative(ROOT, p);
    if (EXEMPT_DIRS.some((d) => rel === d || rel.startsWith(`${d}/`))) continue;
    if (statSync(p).isDirectory()) out.push(...tsFiles(p));
    else if (name.endsWith(".ts")) out.push(p);
  }
  return out;
}

function scan(): Map<string, string> {
  const found = new Map<string, string>();
  for (const d of SCANNED) {
    for (const f of tsFiles(join(ROOT, d))) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(FN)) {
        if (AST_PARAM.test(m[2] ?? "")) found.set(`${relative(ROOT, f)}:${m[1]}`, src);
      }
    }
  }
  return found;
}

/** A function's BODY — after its signature, so the function's own name in
 *  its declaration cannot satisfy a "calls X" check. */
function bodyOf(src: string, name: string): string {
  const start = src.search(new RegExp(`^(?:export )?function ${name}\\(`, "m"));
  const open = src.indexOf("{\n", start);
  const end = src.indexOf("\n}\n", start);
  return src.slice(open, end);
}

describe("M-T5.47 — one typing pass: no second type-inference path", () => {
  const found = scan();

  it("the scan reaches the real code", () => {
    // Vacuum guard: a scan that matched nothing would pass everything below.
    expectReach("typing delegators found", found.size, 5);
    expect([...found.keys()]).toContain("src/ir/lower/lower-expr.ts:passType");
  });

  it("no function outside the pass maps an AST node to a type, except the listed delegators", () => {
    const extra = [...found.keys()].filter((k) => !(k in ALLOWED)).sort();
    expect(
      extra,
      "A function that types an AST node outside src/language/typing/ is a second inference " +
        "path — the shape M-T5.47 removed.  Put the rule in the typing pass (elaborate.ts) and " +
        "read it with typingFor(node), or, if it is a pure read, add it to ALLOWED with why.",
    ).toEqual([]);
  });

  it("every allowlisted delegator still exists (the list only shrinks)", () => {
    const stale = Object.keys(ALLOWED).filter((k) => !found.has(k));
    expect(stale, "Delete these ALLOWED entries in the change that removed them").toEqual([]);
  });

  it("each delegator reads the pass", () => {
    for (const key of MUST_READ_THE_PASS) {
      const [, name] = key.split(":") as [string, string];
      const src = found.get(key);
      expect(src, `${key} is gone`).toBeDefined();
      expect(bodyOf(src!, name), `${key} must read the pass (typingFor / passSynth)`).toMatch(
        /typingFor\(|passSynth\(/,
      );
    }
  });
});

/** The relations the validators judge with — defined in `typing/relations.ts`
 *  and nowhere else. */
const RELATIONS = ["typesEqual", "isAssignable", "comparable", "ternaryJoin", "typeToString"];

describe("one type vocabulary, one set of type relations", () => {
  const files = SCANNED.flatMap((d) => tsFiles(join(ROOT, d)));
  const relationsFile = join(ROOT, "src/language/typing/relations.ts");

  it("the scan reaches the real code", () => {
    expectReach("scanned files", files.length, 106);
    const rel = readFileSync(relationsFile, "utf8");
    for (const r of RELATIONS) expect(rel).toMatch(new RegExp(`^export function ${r}\\(`, "m"));
  });

  it("no second type vocabulary is declared outside the pass", () => {
    // A union of `{ kind: "primitive"; … }` arms is a type vocabulary; the
    // IR's `TypeIR` (in src/ir/types, not scanned) is the only other one.
    const decl = /^export type \w+ =\s*\n?\s*\|?\s*\{\s*kind: "primitive"/m;
    const hits = files
      .filter((f) => decl.test(readFileSync(f, "utf8")))
      .map((f) => relative(ROOT, f));
    expect(hits, "Type values are the pass's `Ty` (src/language/typing/ty.ts)").toEqual([]);
  });

  it("no relation is re-implemented outside typing/relations.ts", () => {
    const hits: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const r of RELATIONS) {
        if (new RegExp(`^(?:export )?function ${r}\\(`, "m").test(src)) {
          hits.push(`${relative(ROOT, f)}:${r}`);
        }
      }
    }
    expect(hits, "Import the relation from src/language/typing/relations.ts").toEqual([]);
  });
});
