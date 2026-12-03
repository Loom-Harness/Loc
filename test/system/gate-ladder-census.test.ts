// Gate for D-GATE-LADDER (docs/decisions).
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

// ---------------------------------------------------------------------------
// Gate-ladder census: the order in which a route refuses — which `requires`
// gates run before the row load, which after it, which a `can_<op>` probe
// cannot decide — is decided once.  The classifiers and the rung split
// (`gateReadsRow`, `gateReadsParam`, `gateRungs`) are defined in
// `src/ir/util/op-gates.ts` and read by exactly two places: the plan's
// ladders in `src/ir/plan/` (`operationLadder` / `canOpLadder` /
// `destroyLadder` / `mergePatchUpdateLadder` / `readLadder`), which every
// backend renders through (`ladderGates`, `probeUndecided`, `readLadderGates`),
// and the lowering of a permission query `can o.op(args)`
// (`src/ir/lower/lower-expr.ts`), which runs an operation's gates in the same
// order its route does.
//
// A backend that classifies a gate itself is a sixth copy of the decision: a
// classifier fix in the plan does not reach it, and its routes refuse in a
// different order from every other backend's.
//
// THE DETECTORS (TypeScript AST, so comments and strings never count):
//
//   classifier      any reference to `gateReadsRow` / `gateReadsParam` /
//                   `polymorphicReadGates` — an import, a call, or a callback
//                   (`.filter(gateReadsRow)`).
//                   → take the rung's gates from the ladder (`ladderGates`,
//                     `readLadderGates`).
//   hand-partition  a `.filter(…)` on the gate list itself: on a call to
//                   `operationGates(…)` / `lifecycleGates(…)`, or on a local
//                   bound to one in the same file.
//                   → take the rung's gates from the ladder (`ladderGates`).
//   call-gate       a body statement target — a file that renders the
//                   `op-call` / `factory-let` / `repo-delete` leaves
//                   (`opCall` / `factoryLet` / `repoDelete`) — that reads
//                   `operationGates` / `lifecycleGates` itself.  Which gates a
//                   call owes depends on its door: a handler is the request
//                   door and owes a create's or destroy's lifecycle gates, a
//                   workflow or reactor body does not.  A target that picks
//                   the gate list itself decides the door again, and drops a
//                   lifecycle gate a handler owes.
//                   → take the call's gates from `callGates(stmt, ctx, door)`.
//   call-hoist      a body statement target that reads `callGates` itself.  At
//                   the request door a call's row-independent gates run before
//                   the by-id load of its row and its row-reading gates right
//                   after it, ahead of the `If-Match` check — the derived
//                   route's ladder.  A target that renders `callGates` at the
//                   call runs every gate after the load and the version check,
//                   so a refused caller learns the row is missing or stale.
//                   → render the body's call gates from `bodyGatePlan`
//                     (`beforeLoad` / `afterLoad` / `atCall`).
//   read-gate       a body statement target — a file that renders the by-id
//                   read leaves (`repoLet` / `ifLet`) — that reads the deny
//                   stance (`byIdRouteFind` / `readsDefaultDenied`) or
//                   `byIdReadGates` itself.  Whether a by-id read refuses
//                   depends on its body: a query handler's read is the
//                   derived `GET /<aggs>/{id}` and fails closed under
//                   `denyByDefault`, a command handler's load and a workflow's
//                   read do not.  A target that decides it again drops the
//                   deny or refuses a write route's load.
//                   → render a by-id read's gates from `bodyGatePlan`
//                     (`beforeRead`).
//
// SCOPE.  Every `.ts` under `src/` except the plan (`src/ir/plan/`), the
// definition site (`src/ir/util/op-gates.ts`) and the permission-query
// lowering (`src/ir/lower/lower-expr.ts`, which reads `gateRungs` only).
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLAN_DIR = path.join(repoRoot, "src", "ir", "plan");
/** The definition site and the one reader outside the plan. */
const SANCTIONED = new Set([
  path.join(repoRoot, "src", "ir", "util", "op-gates.ts"),
  path.join(repoRoot, "src", "ir", "lower", "lower-expr.ts"),
]);
const CLASSIFIERS = new Set([
  "gateReadsRow",
  "gateReadsParam",
  "gateRungs",
  "polymorphicReadGates",
]);
const GATE_LISTS = new Set(["operationGates", "lifecycleGates"]);
/** The call-gate decision taken around the body gate plan. */
const CALL_GATE_DECISIONS = new Set(["callGates"]);
/** The workflow statement-target leaves that render an aggregate-changing call. */
const CALL_LEAVES = new Set(["opCall", "factoryLet", "repoDelete"]);
/** The by-id read's deny stance, and the read-gate decision taken around the
 *  body gate plan. */
const READ_GATE_DECISIONS = new Set(["byIdRouteFind", "readsDefaultDenied", "byIdReadGates"]);
/** The workflow statement-target leaves that render a by-id read. */
const READ_LEAVES = new Set(["repoLet", "ifLet"]);

/** The frozen statement targets that still read an operation's gates at a
 *  call site: frozen targets take no new rendering, so each keeps rendering
 *  an op-call's gates and leaves a handler's lifecycle gates unrendered until
 *  it is unfrozen. */
const FROZEN_CALL_GATE =
  "frozen target: renders an op-call's `operationGates` at the call site; a handler's " +
  "`create` / `destroy` lifecycle gates (`callGates` at the request door) are rendered on " +
  "the reference pair only";

/** Sites that are not a ladder decision, each with the reason it stays. */
const WAIVERS: Readonly<Record<string, { standing: string }>> = {
  "src/generator/elixir/vanilla/gate.ts::hand-partition": {
    standing:
      "`updateSeamGates` selects WHICH gates the merge-patch seam renders (it drops the " +
      "always-true `requires true`, which Elixir's compiler rejects as a dead branch, and keeps " +
      "the mask write gates); their order comes from `mergePatchUpdateLadder`",
  },
  "src/generator/dotnet/workflow-emit.ts::call-gate": { standing: FROZEN_CALL_GATE },
  "src/generator/java/emit/workflow.ts::call-gate": { standing: FROZEN_CALL_GATE },
  "src/generator/python/workflows-builder.ts::call-gate": { standing: FROZEN_CALL_GATE },
};
/** The waiver count may only fall. */
const WAIVER_CEILING = 4;

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (full !== PLAN_DIR && ent.name !== "generated") out.push(...tsFiles(full));
    } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".d.ts") && !SANCTIONED.has(full))
      out.push(full);
  }
  return out;
}

interface Violation {
  rule: "classifier" | "hand-partition" | "call-gate" | "call-hoist" | "read-gate";
  file: string;
  where: string;
  text: string;
}

function isGateListCall(n: ts.Node): boolean {
  return (
    ts.isCallExpression(n) && ts.isIdentifier(n.expression) && GATE_LISTS.has(n.expression.text)
  );
}

function scanSource(file: string, text: string): Violation[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const rel = path.relative(repoRoot, file);
  const at = (n: ts.Node): string =>
    `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  // Locals bound to a gate list: `const gates = operationGates(op)`.
  const gateLocals = new Set<string>();
  const collect = (n: ts.Node): void => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      isGateListCall(n.initializer)
    ) {
      gateLocals.add(n.name.text);
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  // A body statement target: it renders one of the call (or read) leaves.
  let callTarget = false;
  let readTarget = false;
  const findLeaves = (n: ts.Node): void => {
    if (
      (ts.isPropertyAssignment(n) || ts.isMethodDeclaration(n) || ts.isPropertySignature(n)) &&
      ts.isIdentifier(n.name)
    ) {
      if (CALL_LEAVES.has(n.name.text)) callTarget = true;
      if (READ_LEAVES.has(n.name.text)) readTarget = true;
    }
    ts.forEachChild(n, findLeaves);
  };
  findLeaves(sf);
  const out: Violation[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && CLASSIFIERS.has(n.text)) {
      out.push({ rule: "classifier", file: rel, where: at(n), text: n.text });
    }
    if (callTarget && ts.isIdentifier(n) && GATE_LISTS.has(n.text)) {
      out.push({ rule: "call-gate", file: rel, where: at(n), text: n.text });
    }
    if (callTarget && ts.isIdentifier(n) && CALL_GATE_DECISIONS.has(n.text)) {
      out.push({ rule: "call-hoist", file: rel, where: at(n), text: n.text });
    }
    if (readTarget && ts.isIdentifier(n) && READ_GATE_DECISIONS.has(n.text)) {
      out.push({ rule: "read-gate", file: rel, where: at(n), text: n.text });
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === "filter"
    ) {
      const recv = n.expression.expression;
      if (isGateListCall(recv) || (ts.isIdentifier(recv) && gateLocals.has(recv.text))) {
        out.push({ rule: "hand-partition", file: rel, where: at(n), text: recv.getText(sf) });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const files = tsFiles(path.join(repoRoot, "src"));
const violations = files.flatMap((f) => scanSource(f, fs.readFileSync(f, "utf8")));
const keyOf = (v: Violation): string => `${v.file}::${v.rule}`;

describe("gate-ladder census: no backend decides a gate's rung itself", () => {
  it("reaches the scanned tree", () => {
    expectReach("source files", files.length, 1300);
  });

  it("the classifier detector fires on a hand-classified gate", () => {
    const hits = scanSource(
      "src/generator/x/seeded.ts",
      "const pre = operationGates(op).map((g) => g).filter((g) => !gateReadsRow(g));",
    );
    expect(hits.map((h) => h.rule)).toEqual(["classifier"]);
  });

  it("the classifier detector fires on a polymorphic base read's gates taken around the ladder", () => {
    const hits = scanSource(
      "src/generator/x/seeded.ts",
      "const gated = polymorphicReadGates(base, ctx).length > 0;",
    );
    expect(hits.map((h) => h.rule)).toEqual(["classifier"]);
  });

  it("the classifier detector fires on a classifier passed as a callback", () => {
    const hits = scanSource("src/generator/x/seeded.ts", "const odd = gates.some(gateReadsParam);");
    expect(hits.map((h) => h.rule)).toEqual(["classifier"]);
  });

  it("the hand-partition detector fires on a filtered gate list, direct or through a local", () => {
    const direct = scanSource(
      "src/generator/x/seeded.ts",
      "const pre = operationGates(op).filter((g) => isPre(g));",
    );
    expect(direct.map((h) => h.rule)).toEqual(["hand-partition"]);
    const viaLocal = scanSource(
      "src/generator/x/seeded.ts",
      "const gates = lifecycleGates(d);\nconst pre = gates.filter((g) => isPre(g));",
    );
    expect(viaLocal.map((h) => h.rule)).toEqual(["hand-partition"]);
  });

  it("the call-gate detector fires on a statement target that reads an operation's gates itself", () => {
    const hits = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { opCall: (st) => operationGates(lookup(st)).map(render) };",
    );
    expect(hits.map((h) => h.rule)).toEqual(["call-gate"]);
    const lifecycle = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { factoryLet: (st) => lifecycleGates(canonicalCreate(agg(st))).map(render) };",
    );
    expect(lifecycle.map((h) => h.rule)).toEqual(["call-gate"]);
  });

  it("the call-hoist detector fires on a statement target that renders callGates at the call", () => {
    const hits = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { repoDelete: (st) => callGates(st, ctx, door).map(render) };",
    );
    expect(hits.map((h) => h.rule)).toEqual(["call-hoist"]);
    const viaPlan = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { repoDelete: (st) => plan.atCall(st).map(render) };",
    );
    expect(viaPlan).toEqual([]);
  });

  it("the read-gate detector fires on a statement target that decides a by-id read's deny itself", () => {
    const stance = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { repoLet: (st) => (byIdRouteFind(repo(st))?.defaultDenied ? deny : []) };",
    );
    expect(stance.map((h) => h.rule)).toEqual(["read-gate"]);
    const flag = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { ifLet: (st) => (repo(st).readsDefaultDenied ? deny : []) };",
    );
    expect(flag.map((h) => h.rule)).toEqual(["read-gate"]);
    const decision = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { repoLet: (st) => byIdReadGates(st, ctx, door, entry).map(render) };",
    );
    expect(decision.map((h) => h.rule)).toEqual(["read-gate"]);
    const viaPlan = scanSource(
      "src/generator/x/seeded.ts",
      "const t = { repoLet: (st) => plan.beforeRead(st).map(render) };",
    );
    expect(viaPlan).toEqual([]);
  });

  it("the call-gate detector is silent on a file that renders no call leaf", () => {
    const hits = scanSource(
      "src/generator/x/seeded.ts",
      "const lines = operationGates(op).map(render);",
    );
    expect(hits).toEqual([]);
  });

  it("no source outside src/ir/plan/ classifies or partitions a gate list (use the ladders + ladderGates)", () => {
    const unwaived = violations.filter((v) => !(keyOf(v) in WAIVERS));
    expect(unwaived.map((v) => `${v.rule}  ${v.where}  ${v.text}`)).toEqual([]);
  });

  it("every waiver still names a live site, and the waiver count only falls", () => {
    const live = new Set(violations.map(keyOf));
    expect(Object.keys(WAIVERS).filter((k) => !live.has(k))).toEqual([]);
    expect(Object.keys(WAIVERS).length).toBeLessThanOrEqual(WAIVER_CEILING);
  });
});
