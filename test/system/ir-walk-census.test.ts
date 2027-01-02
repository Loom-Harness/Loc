import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { LIVE_FENCES } from "../_helpers/live-fences.js";

// ---------------------------------------------------------------------------
// "No hand-rolled IR walks" (Wave 2 packet 2.3 of
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/improvement-waves-2026-09.md).
//
// The defect class this closes (#2720, #2705, M-T6.50): a collector or
// emitter hand-rolls a `switch (e.kind)` / `switch (s.kind)` over
// `ExprIR`/`StmtIR`/`WorkflowStmtIR` (or the equivalent `if (x.kind ===
// "a") … else if (x.kind === "b") …` chain), the union grows a new member,
// and the switch silently falls through its `default` — a `currentUser`
// hidden in a `match` arm never threads the auth param, a `repo-read` nested
// in a for-each body never derives a read-repo, an emitter drops a whole
// construct with no compiler signal.  `src/ir/util/walk.ts` is the shared,
// `never`-checked shallow walker every TRAVERSAL should ride instead of
// re-deriving its own child enumeration; but a KIND-SPECIFIC DISPATCH (an
// emitter choosing what to render per kind) is not itself wrong — it only
// needs to prove, at compile time, that it does not silently drop a kind it
// doesn't recognise.
//
// THE DETECTOR (documented, per the packet brief, since this is a judgment
// call). Two shapes, both over a receiver whose static type is exactly
// (or includes) `ExprIR` / `StmtIR` / `WorkflowStmtIR`, or `TypeIR` in a live
// emitter — verified with the real TypeScript checker, not a variable-name
// guess, so a switch over an unrelated `.kind` field (`AuthzFilterKind`,
// `LoadPlanIR`, …) reusing a common receiver name (`e`, `s`, `node`, …) is never counted:
//
//   1. `switch (<recv>.kind) { … }`
//   2. an `if (<recv>.kind === "a") { … } else if (<recv>.kind === "b") …`
//      chain (constant-string comparisons, `||`-joined conditions included)
//      that names >= 3 DISTINCT kind literals on the same receiver — three
//      is the line because two arms reads as an ordinary two-way branch, not
//      a hand-rolled dispatch that will silently miss a fourth kind.
//
// EXHAUSTIVE means the site provably cannot compile once a new union member
// appears without either handling it or being touched: a `default` clause
// (switch) or terminal, condition-less `else` (if-chain) that assigns the
// receiver to a `: never`-typed binding, or calls a function whose name
// contains "assertNever" or "unreachable" — the exact idiom `walk.ts`
// already uses (`const _exhaustive: never = e; void _exhaustive;`), or the
// literal `satisfies Record<Kind, …>` table shape (a switch REPLACED by a
// table dispatch is, by construction, no longer a switch this census can
// even see — so a migration to that shape drops out of the census on its
// own; nothing further to check here).
//
// A site that is not exhaustive is either FIXED (migrated onto
// `walk.ts`'s `walk*Deep` helpers when its intent is "visit every reachable
// sub-node", or given a `never`-checked default when its intent is a closed,
// kind-specific dispatch) or WAIVED below with a specific, honest reason.
// Waivers RATCHET (CLAUDE.md Conventions), on THREE axes: a waiver whose site
// no longer exists, whose site has since become exhaustive, or whose REASON has
// expired fails one of the tests below — so neither a stale entry nor a
// permanent "we'll get to it" can silently outlive the code it excuses.  The
// third axis is wave CR1 packet CR1-d's; see the note above `MAX_DEFERRAL_DAYS`.
// ---------------------------------------------------------------------------

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const TARGET_UNIONS = ["ExprIR", "StmtIR", "WorkflowStmtIR", "TypeIR"] as const;
type TargetUnion = (typeof TARGET_UNIONS)[number];

/** The four sanctioned dispatchers (own the ONE 17/11/10-arm switch each, by
 *  design) plus the lowerers (`src/ir/lower/**`, which build IR — not walk
 *  it — and are exempted by the packet brief). */
const SANCTIONED_FILES = new Set<string>([
  "src/ir/util/walk.ts",
  "src/generator/_expr/target.ts",
  "src/generator/_stmt/target.ts",
  "src/generator/_workflow/stmt-target.ts",
]);

function isSanctioned(rel: string): boolean {
  if (SANCTIONED_FILES.has(rel)) return true;
  if (rel.startsWith("src/ir/lower/")) return true;
  return false;
}

/** `TypeIR` is counted where a type is turned into text for a live target: a
 *  position there takes its renderer from a table over every type and wrapper
 *  (`src/generator/_type/position.ts`), never from a chain of its own. */
const TYPE_POSITION_DIRS = [
  "src/generator/typescript/",
  "src/generator/react/",
  "src/generator/_frontend/",
  "src/generator/_walker/",
  "src/platform/hono/",
];

const inScope = (union: TargetUnion, rel: string): boolean =>
  union !== "TypeIR" || TYPE_POSITION_DIRS.some((d) => rel.startsWith(d));

interface Site {
  /** Stable-ish key: `<relFile>#<enclosingName>[$N]` — survives line churn
   *  elsewhere in the file, unlike a `file:line` waiver key. */
  id: string;
  file: string;
  line: number;
  union: TargetUnion;
  form: "switch" | "if-chain" | "if-run";
  exhaustive: boolean;
}

/** For each target union, the set of its member types (`RefExpr`, `MemberExpr`,
 *  …) as the checker resolves them. A receiver narrowed before the dispatch
 *  prints as a union of members (`RefExpr | MemberExpr`) with no mention of the
 *  alias, so the name test alone cannot see it. */
type UnionMembers = ReadonlyMap<TargetUnion, ReadonlySet<ts.Type>>;

function collectUnionMembers(program: ts.Program, checker: ts.TypeChecker): UnionMembers {
  const out = new Map<TargetUnion, Set<ts.Type>>();
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    for (const stmt of sf.statements) {
      if (!ts.isTypeAliasDeclaration(stmt)) continue;
      const name = stmt.name.text as TargetUnion;
      if (!TARGET_UNIONS.includes(name) || out.has(name)) continue;
      const t = checker.getTypeAtLocation(stmt.name);
      if (t.isUnion()) out.set(name, new Set(t.types));
    }
  }
  return out;
}

function typeNameMatches(
  checker: ts.TypeChecker,
  t: ts.Type,
  members?: UnionMembers,
): TargetUnion | null {
  const str = checker.typeToString(t, undefined, ts.TypeFormatFlags.None);
  for (const name of TARGET_UNIONS) {
    if (new RegExp(`\\b${name}\\b`).test(str)) return name;
  }
  // A narrowed receiver: every constituent is a member of one target union.
  if (members && t.isUnion()) {
    for (const [name, set] of members) {
      if (t.types.every((c) => set.has(c))) return name;
    }
  }
  return null;
}

/** Nearest enclosing named function-ish construct, walking up the parent
 *  chain — used only to build a readable, edit-stable waiver key. */
function enclosingName(node: ts.Node): string {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isFunctionDeclaration(cur) && cur.name) return cur.name.text;
    if (ts.isMethodDeclaration(cur) && ts.isIdentifier(cur.name)) return cur.name.text;
    if (
      ts.isVariableDeclaration(cur) &&
      ts.isIdentifier(cur.name) &&
      cur.initializer &&
      (ts.isArrowFunction(cur.initializer) || ts.isFunctionExpression(cur.initializer))
    ) {
      return cur.name.text;
    }
    cur = cur.parent;
  }
  return "<module>";
}

/** Does `stmts` (recursively) contain a `never`-typed exhaustiveness check —
 *  either `const _x: never = <recv>;` or a call to `assertNever(...)` /
 *  `unreachable(...)`? Also true for a call to one of the sanctioned shallow
 *  visitors (`walkExprChildren` / `walkStmtChildren` /
 *  `walkWorkflowStmtChildren`) in the `default:` arm — delegating an
 *  unhandled kind to that walker is exactly as safe as a literal
 *  `never`-check: a future kind fails to compile THERE instead of silently
 *  falling through here (e.g. `_stmt/leaves.ts`'s `collectLeaves`, which
 *  special-cases a few kinds and lets the sanctioned walker exhaustively
 *  cover the rest). */
function hasNeverCheck(node: ts.Node): boolean {
  let found = false;
  function visit(n: ts.Node) {
    if (found) return;
    if (
      ts.isVariableDeclaration(n) &&
      n.type &&
      ((ts.isTypeReferenceNode(n.type) && n.type.typeName.getText() === "never") ||
        n.type.kind === ts.SyntaxKind.NeverKeyword)
    ) {
      found = true;
      return;
    }
    if (
      ts.isCallExpression(n) &&
      /assertNever|unreachable|walkExprChildren|walkStmtChildren|walkWorkflowStmtChildren/.test(
        n.expression.getText(),
      )
    ) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  }
  visit(node);
  return found;
}

/** Minimum distinct kinds a run of independent `if`s must test before it is a
 *  dispatch rather than a guard.  Matches Form 2's chain threshold. */
const IF_RUN_MIN_KINDS = 3;

/** Every `<recv>.kind === "<lit>"` test in a condition, through `||` and `&&`. */
function kindTests(expr: ts.Expression): { recv: string; lit: string; recvNode: ts.Node }[] {
  const out: { recv: string; lit: string; recvNode: ts.Node }[] = [];
  const visit = (e: ts.Expression): void => {
    if (ts.isParenthesizedExpression(e)) {
      visit(e.expression);
      return;
    }
    if (!ts.isBinaryExpression(e)) return;
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
      visit(e.left);
      visit(e.right);
      return;
    }
    if (
      (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) &&
      ts.isPropertyAccessExpression(e.left) &&
      e.left.name.text === "kind" &&
      ts.isStringLiteralLike(e.right)
    ) {
      out.push({
        recv: e.left.expression.getText(),
        lit: e.right.text,
        recvNode: e.left.expression,
      });
    }
  };
  visit(expr);
  return out;
}

/** Is `fn` a callback handed to a deep walker — a `walk*Deep` / `forEach*Expr`
 *  helper from `src/ir/util/`, or a local wrapper whose body calls one?  Its
 *  kind tests then only pick which visited node to act on; the walker already
 *  reaches every node, so they are not a hand-rolled traversal. */
function isDeepWalkerCallback(fn: ts.Node, checker: ts.TypeChecker): boolean {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return false;
  const call = fn.parent;
  if (!ts.isCallExpression(call) || !call.arguments.includes(fn as ts.Expression)) return false;
  let sym = checker.getSymbolAtLocation(call.expression);
  if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
  const decl = sym?.declarations?.[0];
  if (!decl) return false;
  const file = decl.getSourceFile().fileName.replaceAll(path.sep, "/");
  if (/\/src\/ir\/util\/(walk|model-exprs)\.ts$/.test(file)) return true;
  return /\bwalk\w*Deep\(/.test(decl.getText());
}

/** Nearest enclosing function-like node, or the source file. */
function enclosingFunction(node: ts.Node): ts.Node {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (ts.isFunctionLike(cur)) return cur;
    if (ts.isSourceFile(cur)) return cur;
    cur = cur.parent;
  }
  return node.getSourceFile();
}

/** Form 4: a run of INDEPENDENT kind tests on one receiver —
 *  `if (e.kind === "a") …; if (e.kind === "b") …; if (e.kind === "c") …`.
 *  It is the same per-kind dispatch as an if-chain written as separate
 *  statements, so Form 2 (which follows one else-if chain) never sees it.
 *  Every kind-literal test in an `if` condition is grouped by (enclosing
 *  function, receiver text); a receiver tested in two or more separate chains,
 *  on IF_RUN_MIN_KINDS or more distinct kinds in all, is a site.  Chains Form 2
 *  already reported (`reportedChainLines`) are left out, so a site counts once. */
function ifRunSites(
  sf: ts.SourceFile,
  checker: ts.TypeChecker,
  members: UnionMembers,
  reportedChainLines: ReadonlySet<number>,
): { name: string; line: number; union: TargetUnion; exhaustive: boolean }[] {
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
  type Run = {
    fn: ts.Node;
    recvNode: ts.Node;
    heads: Set<ts.Node>;
    lits: Set<string>;
    line: number;
  };
  const runs = new Map<string, Run>();
  const collect = (node: ts.Node): void => {
    if (ts.isIfStatement(node)) {
      let head: ts.IfStatement = node;
      while (ts.isIfStatement(head.parent) && head.parent.elseStatement === head)
        head = head.parent;
      if (!reportedChainLines.has(lineOf(head))) {
        const fn = enclosingFunction(node);
        for (const h of kindTests(node.expression)) {
          const key = `${fn.pos}:${h.recv}`;
          let run = runs.get(key);
          if (!run) {
            run = {
              fn,
              recvNode: h.recvNode,
              heads: new Set(),
              lits: new Set(),
              line: lineOf(node),
            };
            runs.set(key, run);
          }
          run.heads.add(head);
          run.lits.add(h.lit);
        }
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const out: { name: string; line: number; union: TargetUnion; exhaustive: boolean }[] = [];
  for (const run of runs.values()) {
    if (run.heads.size < 2 || run.lits.size < IF_RUN_MIN_KINDS) continue;
    if (isDeepWalkerCallback(run.fn, checker)) continue;
    const union = typeNameMatches(checker, checker.getTypeAtLocation(run.recvNode), members);
    if (!union) continue;
    out.push({
      name: ts.isSourceFile(run.fn) ? "<module>" : enclosingName(run.fn.getChildAt(0)),
      line: run.line,
      union,
      exhaustive: hasNeverCheck(run.fn),
    });
  }
  return out;
}

let cachedSites: Site[] | null = null;
/** `Object.values(<IR node>)` call sites — a reflective child enumeration that
 *  also descends into `receiverType`/`memberType` (`TypeIR`s with their own
 *  `kind: "id"`), so it is never a safe substitute for `walkExprDeep`. */
const reflectiveSites: string[] = [];

/** Scan `src/**\/*.ts` with the real TypeScript checker (so a `.kind` switch
 *  on an unrelated discriminated union never counts) and return every
 *  offending switch / if-chain site outside the sanctioned homes. Computed
 *  once — a full-program typecheck of `src/` — and cached for the whole
 *  test file. */
function computeSites(): Site[] {
  if (cachedSites) return cachedSites;

  const configPath = path.join(repoRoot, "tsconfig.json");
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, repoRoot);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
  const checker = program.getTypeChecker();
  const members = collectUnionMembers(program, checker);

  const sites: Site[] = [];
  const idCounts = new Map<string, number>();
  function add(site: Omit<Site, "id">, base: string): void {
    if (inScope(site.union, site.file)) sites.push({ id: nextId(base), ...site });
  }
  function nextId(base: string): string {
    const n = (idCounts.get(base) ?? 0) + 1;
    idCounts.set(base, n);
    return n === 1 ? base : `${base}$${n}`;
  }

  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    const rel = path.relative(repoRoot, sf.fileName).replaceAll(path.sep, "/");
    if (!rel.startsWith("src/")) continue;
    if (isSanctioned(rel)) continue;

    function lineOf(node: ts.Node): number {
      return sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    }

    function visit(node: ts.Node) {
      // --- Form 3: Object.values(<ExprIR|StmtIR|WorkflowStmtIR>) ---
      if (
        ts.isCallExpression(node) &&
        node.expression.getText() === "Object.values" &&
        node.arguments.length === 1 &&
        typeNameMatches(checker, checker.getTypeAtLocation(node.arguments[0]), members)
      ) {
        reflectiveSites.push(`${rel}#${enclosingName(node)}:${lineOf(node)}`);
      }

      // --- Form 1: switch (<recv>.kind) { … } ---
      if (ts.isSwitchStatement(node)) {
        const expr = node.expression;
        if (ts.isPropertyAccessExpression(expr) && expr.name.text === "kind") {
          const union = typeNameMatches(
            checker,
            checker.getTypeAtLocation(expr.expression),
            members,
          );
          if (union) {
            const defaultClause = node.caseBlock.clauses.find((c) => ts.isDefaultClause(c));
            const exhaustive = !!defaultClause && defaultClause.statements.some(hasNeverCheck);
            const base = `${rel}#${enclosingName(node)}`;
            add(
              {
                file: rel,
                line: lineOf(node),
                union,
                form: "switch",
                exhaustive,
              },
              base,
            );
          }
        }
      }

      // --- Form 2: if (<recv>.kind === "a") … else if (<recv>.kind === "b") … ---
      // Only inspect chain HEADS (not an else-if link already covered by its
      // parent's walk) so a 4-armed chain reports once, not four times.
      if (ts.isIfStatement(node)) {
        const isElseIfContinuation =
          !!node.parent && ts.isIfStatement(node.parent) && node.parent.elseStatement === node;
        if (!isElseIfContinuation) {
          type Hit = { recv: string; lit: string; recvNode: ts.Node };
          function condHits(expr: ts.Expression, out: Hit[]) {
            if (ts.isBinaryExpression(expr)) {
              if (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
                condHits(expr.left, out);
                condHits(expr.right, out);
                return;
              }
              if (
                (expr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
                  expr.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken) &&
                ts.isPropertyAccessExpression(expr.left) &&
                expr.left.name.text === "kind" &&
                ts.isStringLiteralLike(expr.right)
              ) {
                out.push({
                  recv: expr.left.expression.getText(),
                  lit: expr.right.text,
                  recvNode: expr.left.expression,
                });
              }
            }
          }

          // Walk the if/else-if chain, collecting every kind-literal
          // comparison and, separately, whether the chain ends in a bare
          // `else { … }` (no further condition) that carries a never-check.
          let cursor: ts.IfStatement = node;
          const hits: Hit[] = [];
          let terminalElseExhaustive = false;
          let sawTerminalElse = false;
          for (;;) {
            condHits(cursor.expression, hits);
            const nxt = cursor.elseStatement;
            if (!nxt) break;
            if (ts.isIfStatement(nxt)) {
              cursor = nxt;
              continue;
            }
            sawTerminalElse = true;
            terminalElseExhaustive = hasNeverCheck(nxt);
            break;
          }

          const byRecv = new Map<string, { lits: Set<string>; recvNode: ts.Node }>();
          for (const h of hits) {
            if (!byRecv.has(h.recv)) byRecv.set(h.recv, { lits: new Set(), recvNode: h.recvNode });
            byRecv.get(h.recv)?.lits.add(h.lit);
          }
          for (const [, info] of byRecv) {
            if (info.lits.size < 3) continue;
            const union = typeNameMatches(
              checker,
              checker.getTypeAtLocation(info.recvNode),
              members,
            );
            if (!union) continue;
            const base = `${rel}#${enclosingName(node)}`;
            add(
              {
                file: rel,
                line: lineOf(node),
                union,
                form: "if-chain",
                exhaustive: sawTerminalElse && terminalElseExhaustive,
              },
              base,
            );
          }
        }
      }

      ts.forEachChild(node, visit);
    }
    visit(sf);

    const reportedChains = new Set(
      sites.filter((x) => x.file === rel && x.form === "if-chain").map((x) => x.line),
    );
    for (const { name, line, union, exhaustive } of ifRunSites(
      sf,
      checker,
      members,
      reportedChains,
    )) {
      add({ file: rel, line, union, form: "if-run", exhaustive }, `${rel}#${name}`);
    }
  }

  cachedSites = sites;
  return sites;
}

/** A waiver's claim about the site it excuses.
 *
 *  `standing`  — a rationale with no shelf life.
 *  `deferred`  — parked work: an IOU, and therefore dated.  `blockedBy` names a
 *                row in {@link LIVE_FENCES} when the parking is somebody else's
 *                tree claim rather than time pressure.
 *
 *  See the long note below for why both the date and the fence are evaluated
 *  from this file alone. */
type Waiver = { standing: string } | { deferred: string; reviewUntil: string; blockedBy?: string };

// ---------------------------------------------------------------------------
// THE WAIVER SHAPE — and why a waiver can now EXPIRE.
//
// Wave CR1 packet CR1-d (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/code-review-2026-09-13.md row P0-1).  The
// register below carried 23 entries whose stated reason was a PROCESS FENCE
// that had already lifted: twelve said "in-flight fence — PR #2736/#2729/#2742
// owns this file this wave", and eleven deferred to "the 2.6 hotspot-split".
// All four had merged.  The ratchet could not see it: its two assertions are
// that a waived site still EXISTS and is still NON-EXHAUSTIVE, and both stayed
// true — so a deferral whose reason had a shelf life became permanent, silently.
//
// The fix is to give the ratchet the input it lacked.  A waiver is no longer a
// bare string; it declares WHICH KIND of claim it is making:
//
//   { standing: "<reason>" }
//       A rationale that does not expire — the site is correct as it stands and
//       no scheduled event is expected to change that.  A throwing dispatcher,
//       a coded give-up, a narrow guard already riding a sanctioned walker.
//
//   { deferred: "<reason>", reviewUntil: "YYYY-MM-DD", blockedBy?: "#NNNN" }
//       PARKED WORK.  The site is a known migration candidate that this or an
//       earlier packet did not reach.  It must name the date by which someone
//       re-reads it, and may name the fence it is waiting on.
//
// Three expiry rules, all evaluated OFFLINE and DETERMINISTICALLY from this
// file plus the clock — no network, no `git log`, no doc parsing:
//
//   E1  `reviewUntil` in the past          → FAIL.  The deferral outlived its
//                                            own stated horizon.
//   E2  `reviewUntil` more than MAX_DEFERRAL_DAYS out → FAIL, immediately and
//                                            forever.  This closes the obvious
//                                            escape ("reviewUntil: 2099-01-01"):
//                                            a date that far out never becomes
//                                            valid, so it cannot be used to
//                                            silence the rule.
//   E3  `blockedBy: "#NNNN"` not listed in LIVE_FENCES → FAIL.  Lifting a fence
//                                            is a ONE-LINE deletion from that
//                                            map, and every waiver leaning on it
//                                            then fails at once.
//
// Why not resolve `blockedBy` against the real merge state of the PR?  Because
// a test cannot call GitHub, and it cannot read git history either: CI checks
// out at `actions/checkout`'s default `fetch-depth: 1`, so `git log --grep
// "Merge pull request #2736"` finds nothing on a runner even when the PR merged
// months ago.  That mechanism would fail OPEN in exactly the place it has to
// hold — which is the failure mode this whole entry exists to remove.  A fence
// register the test OWNS is the offline, deterministic substitute: it is data,
// not history, it is identical on a runner and on a laptop, and it makes
// lifting the fence a deliberate act with an automatic cascade.
//
// E1 is the backstop for the fence nobody remembers to lift.
// ---------------------------------------------------------------------------

/** A deferral may not be parked further out than this.  Six months: long
 *  enough that a wave's follow-up drain is not artificially rushed, short
 *  enough that "we'll get to it" cannot quietly mean "never". */
const MAX_DEFERRAL_DAYS = 180;

// The fences a `blockedBy` waiver may name live in the shared register
// (test/_helpers/live-fences.ts), read by every census that defers on an issue
// or PR.

// ---------------------------------------------------------------------------
// Shared reasons.  A `standing` reason is a rationale; a `deferred` one is an
// IOU, and carries a date.
// ---------------------------------------------------------------------------

/** ===========================================================================
 *  CR1-f (wave CR1, audit row P0-2b) — the `THROWING_DISPATCHER` bucket, drained.
 *
 *  The bucket carried 32 entries behind one blanket `standing` reason: "closed
 *  emission dispatcher whose default arm THROWS for an unhandled kind (loud
 *  failure, not the silent-drop class this census targets)".  The audit's
 *  objection, acted on here: for a GENERATOR, "loud" means `ddd generate
 *  system` dies on a valid `.ddd` — this repo's own definition of a SILENT
 *  gap, as opposed to an HONEST gap (a `loom.*` diagnostic that refuses it at
 *  parse time with an explanation).  So each of the 32 was re-read against the
 *  CURRENT kind list from `walk.ts` (scripted, not eyeballed) and, where the
 *  vocabulary was short, probed with a real `.ddd` through the CLI.
 *
 *  What the drain found, and why the blanket reason had to go:
 *
 *    * 12 of the 32 DO NOT THROW AT ALL.  Five were total by case count with
 *      no `default` (now `never`-checked, waivers deleted); seven have a
 *      SILENT default — `return null` / `return e` / `return "nil"` /
 *      `return { value: "state" }` / `break` — i.e. they are the very
 *      silent-drop class the bucket claimed to exclude.  One was PROVEN so:
 *      `workflow-eventsourced-emit.ts#renderEsWorkflowHandler` drops a
 *      `repo-let` out of an event-sourced workflow's `on(...)` handler
 *      ENTIRELY (node emits `const o = await orders.getById(pr.order)`;
 *      elixir emits nothing, `0 error(s), 0 warning(s)`).
 *    * 2 were reachable crashes that are now HONEST REFUSALS, landed in this
 *      packet: the page `requires` gate (`loom.ui-gate-expr-unsupported`) and
 *      three leaves the queryable oracle admitted that no query renderer
 *      emits (`this` / `id` / a bare `duration`, now refused by
 *      `loom.find-where-not-queryable`).
 *    * 2 are real PARITY DEBT, handed to `parity-auditor` rather than built
 *      here — each measured against a backend that DOES emit the shape.
 *    * the rest are genuine assertions, and each now names the `loom.*` code
 *      that keeps a valid `.ddd` off its path, because "a validator probably
 *      catches it" is exactly the unverified reasoning this wave corrects.
 *
 *  A CITED GATE IS NOT A PROOF UNTIL ITS DEPTH IS CHECKED.  The first pass of
 *  this drain cited `loom.applier-emits` and friends for
 *  `fold-stmt-emit.ts#renderFoldStatement` and moved on.  Re-reading the gate
 *  (the shape CR1-e found five times in the sibling bucket) showed it iterated
 *  `ap.statements` TOP-LEVEL, so a nested `emit` sailed through — and that the
 *  Elixir `if` gate did not list applier bodies AT ALL, which made this arm's
 *  throw reachable from `apply(e) { if c { … } }` on a model `ddd parse` called
 *  clean.  Both are fixed in this packet, with top-level controls, because a
 *  waiver whose cited gate does not reach the dispatcher is not a waiver.  When
 *  resolving one of the remaining `deferred` rows: check that the gate you cite
 *  visits the same nesting the emitter does, not merely that it exists.
 *
 *  The per-site entries below replace the blanket constant, which is GONE: no
 *  waiver in this register uses `THROWING_DISPATCHER` any more.  Note which
 *  ones are `standing` and which are `deferred`: a site is only `standing`
 *  when a named `loom.*` gate makes it unreachable, per CR1-d's rule.
 *  ======================================================================== */

/** The `toast(<expr>)` message subset.  `checkToastMessages`
 *  (`ui-action-body-checks.ts`) mirrors these four `switch`es ARM FOR ARM —
 *  literal / the event binding / a member chain off it / paren / binary — and
 *  refuses everything else at phase ⑦ before any renderer runs.
 *
 *  STANDING: the gate and the switches are the same vocabulary by
 *  construction, and the gate's own comment says so; there is no scheduled
 *  event that makes this stop holding. */
/** The client-evaluable GATE SUBSET (`src/ir/util/ui-gate.ts`, audit D2) — landed
 *  on `main` while this wave was open, in the register's older bare-string shape.
 *  Both sites are closed CLASSIFIERS whose `default` arm is the CONSERVATIVE
 *  answer, not a fall-through: `firstNonUiGateNode` REJECTS an unrecognised kind
 *  (not client-evaluable until all six frontend gate renderers can render it, so
 *  rejecting is the safe default and a `never`-check would force every future
 *  kind to edit this file just to say "no"), and `printGateExpr` degrades to
 *  `<kind>` inside a diagnostic string. Neither traverses for emission, so the
 *  failure mode this census targets is structurally absent.
 *
 *  STANDING, and genuinely so — "reject an unknown kind" is not waiting on
 *  anything. */
const UI_GATE_CLOSED_SUBSET = {
  standing:
    "closed client-evaluable-gate classifier whose default arm is the conservative answer (reject / degrade-to-<kind>), not a silent fall-through; a new ExprIR kind is correctly refused until every frontend gate renderer can render it",
} as const;

const STANDING_TOAST_SUBSET = {
  standing:
    "unreachable — `loom.toast-message-unsupported` (src/ir/validate/checks/ui-action-body-checks.ts#toastMessageProblem) bounds the `toast(…)` message to exactly this switch's vocabulary, arm for arm, at phase ⑦",
} as const;

/** The page `requires` gate subset.  Minted in THIS packet after the crash was
 *  measured: `page Welcome { requires string(currentUser.role) == "admin" }`
 *  on an `auth: ui` svelte deployable printed `0 error(s), 0 warning(s)` and
 *  then died with `Error: UI gate: expression kind 'convert' is not supported
 *  in a UI gate`.
 *
 *  STANDING: the gate mirrors the three renderers arm for arm and is pinned by
 *  `test/ir/ui-page-gate-expr.test.ts`, whose controls also assert the
 *  in-subset shapes stay accepted on all six frontends. */
const STANDING_UI_GATE_SUBSET = {
  standing:
    "unreachable — `loom.ui-gate-expr-unsupported` (src/ir/validate/checks/ui-framework-checks.ts#pageGateProblem, CR1-f) bounds a page `requires` gate to exactly this switch's vocabulary at phase ⑦; before it, this arm was a measured codegen crash (test/ir/ui-page-gate-expr.test.ts)",
} as const;

/** The queryable sublanguage.  `firstNonQueryableNode`
 *  (`ir/validate/checks/shared.ts`) is exhaustive + `never`-checked and admits
 *  only: literal, ref (6 refKinds), paren, unary `!`, comparison/boolean
 *  binary (+ the `datetime ± duration` temporal form), `this.<col>` /
 *  `currentUser.<claim>` member, `contains` / queryable-intrinsic method-call,
 *  and `authz-filter`.  CR1-f closed the three leaves it used to admit that no
 *  query renderer emits — bare `this`, bare `id` and a standalone `duration`
 *  — each measured as a `QueryEmissionRefusal` crash on a `0 error(s)` model
 *  (test/ir/queryable-non-column-leaves.test.ts).
 *
 *  STANDING: the oracle is itself `never`-checked, so a new `ExprIR` kind
 *  cannot silently join the admitted set — it fails to compile there first. */
const STANDING_QUERYABLE_SUBSET = {
  standing:
    "unreachable — every predicate reaching here passes `firstNonQueryableNode` (src/ir/validate/checks/shared.ts), whose admitted set is exactly this switch's vocabulary; the three leaves it used to over-admit (`this`, `id`, a standalone `duration`) are refused by `loom.find-where-not-queryable` as of CR1-f, and the residue routes through `loom.query-emission-invalid` rather than a bare Error",
} as const;

/** A ui `action` / MVU-update body.  Three phase-⑦ gates between them refuse
 *  every statement kind these switches omit.
 *
 *  STANDING: each gate names its frameworks as a membership set, so a new
 *  frontend joins the list rather than slipping past. */
const STANDING_UI_BODY_VOCAB = {
  standing:
    "unreachable — `loom.ui-body-statement-kind` (return/precondition/requires on every non-LiveView frontend), `loom.if-stmt-page-body-unsupported` (`if` anywhere in a ui body, every frontend) and phase-③ scope resolution (`emit` has no aggregate to emit from in ui scope) refuse every kind this switch omits",
} as const;

// ---------------------------------------------------------------------------
// Waivers — every entry names the exact site (file + enclosing function) and a
// reason.  Ratcheted by the tests below: a waiver whose site is gone, whose
// site has since become exhaustive, or whose DEFERRAL HAS EXPIRED fails, and
// must be drained or honestly re-dated.
// ---------------------------------------------------------------------------

/** An if-run that matches a fixed set of shapes — peeling parens or one
 *  receiver spine — and returns a defined default for every other kind.  It
 *  visits no children, so a new kind is correctly "not a match". */
const SHAPE_PREDICATE = {
  standing:
    "a shape matcher / spine peeler: it tests a fixed set of kinds and returns a defined default (null / false / a placeholder label) for every other kind; it is not a traversal, so a new kind is correctly not a match",
} as const;

/** An if-run that special-cases a few kinds and sends every other kind to the
 *  full expression emitter, a refusal, or a throw. */
const SOUND_FALLBACK_DISPATCH = {
  standing:
    "a per-kind dispatch whose unlisted kinds fall through to the full expression renderer or to a refusal / throw, so a new kind is rendered or refused, never dropped",
} as const;

/** An if-run that only SELECTS among nodes something else already enumerated
 *  in full — a callback handed to a deep walker by name, or a filter over a
 *  list already flattened by `walk*Deep` / deliberately top-level. */
const SELECTS_FROM_COMPLETE_SET = {
  standing:
    "the kind tests only pick which already-enumerated node to act on; the enumeration is a deep walk (walk*Deep / forEachModelExpr) or a deliberately top-level statement list, so no child is skipped here",
} as const;

/** A function of a live emitter that picks text by type with a chain of its
 *  own.  Each one moves onto a position table and leaves this list; #7931 is
 *  done when none is left. */
const TYPE_POSITION = {
  deferred: "a type position that is not on a table yet (#7931)",
  reviewUntil: "2027-03-31",
} as const;

/** Collects the names a file has to import or declare. */
const TYPE_IMPORT_COLLECTOR = {
  deferred: "goes away when a file declares what its text uses (#7873)",
  reviewUntil: "2027-03-31",
} as const;

/** Asks one question about a type (does it hold money, is it the same type). */
const TYPE_PREDICATE = {
  standing:
    "answers a question about a type and renders nothing: a kind it does not name holds none of what it looks for",
} as const;

const WAIVERS: Record<string, Waiver> = {
  "src/ir/util/as-variant.ts#asVariant": {
    standing:
      "Tags a record built in place where a union is taken, through the wrappers a value may stand in " +
      "(parentheses, a ternary, a list): every other kind is a value typed already, kept as written.",
  },
  "src/ir/util/system-principal.ts#gateForPerson": {
    standing:
      "A fold of the boolean connectives of a gate over a known `isSystem`, not a traversal: " +
      "every other kind is an opaque operand, kept as written.",
  },
  "src/ir/util/reached-exprs.ts#look": {
    standing:
      "names the declarations an expression uses (a function, a derived field, a service's operation); " +
      "a kind left out names none, and every child is reached through walk.ts's walkExprDeep",
  },
  "src/ir/validate/checks/e2e-call-checks.ts#checkValue": {
    standing:
      "walks an argument by its declared TYPE, down a list literal and a value object's literal; a value of another shape is not known at compile time and is not judged",
  },
  "src/generator/_walker/shared/store-reads.ts#expr": {
    standing:
      "a visitor `walkExprDeep` calls on every node: it reads the names four kinds bind or use and descends into nothing itself",
  },
  "src/ir/plan/part-places.ts#pathKey": {
    standing:
      "spells the path one read follows; a kind that is no path is keyed whole (`exprKey`), so two that differ never share a key",
  },
  "src/ir/plan/part-places.ts#sourceOf": {
    standing:
      "follows one read back to the containment it names; a kind it does not name answers undefined, which means a copy is taken, the safe answer",
  },
  "src/ir/plan/part-copies.ts#typeOf": {
    standing:
      "reads the type a node carries; a kind that carries none can hold no stored part, and nothing is traversed",
  },
  "src/ir/plan/part-copies.ts#isBuilt": {
    standing:
      "answers whether a value was built here; a kind it does not name answers false, which means a copy is taken, the safe answer",
  },
  "src/ir/plan/part-copies.ts#owned": {
    standing:
      "follows only the positions a value is stored from (branches, `??`, a list's items, a built part's fields); every other kind IS the stored value, judged by its type",
  },
  "src/ir/plan/walked-lists.ts#inBody": {
    standing:
      "threads each block's own `let`s to the loops in it, which `walk.ts` does not hand out; a kind it does not name holds no block, and one that does leaves a loop's list unresolved (`operation-for.test.ts`)",
  },
  "src/ir/plan/walked-lists.ts#heldLists": {
    standing:
      "follows only the positions a list value comes from (branches, `??`, a `let`); every other kind makes a new list, which no write to the aggregate's own reaches",
  },
  "src/ir/plan/long-widening.ts#toSlot": {
    standing:
      "places one conversion: the kinds listed pass their slot on to their branches, and any other kind is converted whole, which is right for a new one too",
  },
  "src/ir/plan/structural-crossings.ts#answers": {
    standing:
      "follows only the value positions of an answer (`paren`, the ternary branches, the value `match` arms); every other kind IS the answer, so nothing is traversed",
  },
  "src/platform/hono/shared/adapters/api-client.ts#visit": TYPE_IMPORT_COLLECTOR,
  "src/generator/_frontend/aggregate-model.ts#reachesMoney": TYPE_PREDICATE,
  "src/generator/_frontend/api-module.ts#unionMemberSchema": TYPE_POSITION,
  "src/generator/_frontend/api-module.ts#recordRefsToEntities": TYPE_PREDICATE,
  "src/generator/_frontend/api-module.ts#formStateDiffers": TYPE_PREDICATE,
  "src/generator/_frontend/form-helpers.ts#initialValueTs": TYPE_POSITION,
  "src/generator/_frontend/form-helpers.ts#probe": TYPE_PREDICATE,
  "src/generator/_frontend/form-spec.ts#formFieldKindOf": TYPE_POSITION,
  "src/generator/_frontend/form-spec.ts#formFieldKindOf$2": TYPE_POSITION,
  "src/generator/_frontend/page-objects-builder.ts#fillBlock": TYPE_POSITION,
  "src/generator/_frontend/value-equals.ts#typeContainsValueObject": TYPE_PREDICATE,
  "src/generator/_frontend/workflows-module.ts#ensure": TYPE_IMPORT_COLLECTOR,
  "src/generator/_frontend/workflows-module.ts#zodForRequest": TYPE_POSITION,
  "src/generator/_walker/js-target-helpers.ts#defaultInitForJs": TYPE_POSITION,
  "src/generator/_walker/model-text-sites.ts#fieldEntries": TYPE_PREDICATE,
  "src/generator/react/store-builder.ts#decodeFieldFromParam": TYPE_POSITION,
  "src/generator/typescript/emit/mikroorm-entities.ts#mikroColumn": TYPE_POSITION,
  "src/generator/typescript/emit/value-objects.ts#fieldEquals": TYPE_POSITION,
  "src/generator/typescript/render-expr.ts#renderUnionVariantTs": TYPE_POSITION,
  "src/generator/typescript/repository-document-builder.ts#deserializeField": TYPE_POSITION,
  "src/generator/typescript/repository-document-builder.ts#serializeField": TYPE_POSITION,
  "src/generator/typescript/repository-save-builder.ts#projectValueEntries": TYPE_POSITION,
  "src/generator/typescript/filter-operand.ts#mayBeNull": SHAPE_PREDICATE,
  "src/generator/typescript/instance-wire.ts#storedValue": TYPE_POSITION,
  "src/generator/typescript/record-wire.ts#wireType": TYPE_POSITION,
  "src/platform/hono/shared/adapters/api-client.ts#tsParamType": TYPE_POSITION,
  "src/platform/hono/shared/auth-emit.ts#systemValueFor": SOUND_FALLBACK_DISPATCH,
  "src/platform/hono/shared/explicit-handlers/request.ts#paramParse": TYPE_POSITION,
  "src/platform/hono/shared/projection-query-routes-builder.ts#zodForRow": TYPE_POSITION,
  "src/platform/hono/shared/skeleton-shell/index.ts#claimType": TYPE_POSITION,
  "src/ir/plan/stored-events.ts#isConstantDefault": {
    standing:
      "classifies one default node; every kind it does not name is not a constant, so a new kind is refused (the default arm), and nothing is traversed",
  },
  "src/ir/plan/stored-events.ts#defaultText": {
    standing:
      "spells a default isConstantDefault admitted, so only those kinds reach it; no traversal",
  },
  "src/ir/enrich/called-gates.ts#renameBound": {
    standing:
      "renames the three kinds that hold a bound name and rebuilds every kind through `mapExprChildren` first, so no child is skipped",
  },
  "src/ir/enrich/exists-reads.ts#go": {
    standing:
      "a rewrite that replaces `this`, bare fields, the key and the deny sentinel and recurses into every other kind through `mapExprChildren`, which is exhaustive and never-checked — no child is skipped",
  },
  "src/ir/plan/gate-ladder.ts#bind": {
    standing:
      "a rewrite that binds a route gate to an operation call — `this`, the id, a field and a parameter — and recurses into every other kind through `mapExprChildren`, which is exhaustive and never-checked — no child is skipped",
  },
  "src/ir/util/join-read.ts#rowsIn": {
    standing:
      "names the forms whose value is one of the gathered rows (this, an alias, parens, ternary, ??, match); `rowReads` walks every other kind with walkExprChildren, where a row it meets counts as read whole, so an unknown kind reads more, never less",
  },
  "src/ir/util/param-term.ts#hasParamTerm": {
    standing:
      "walks predicate positions only (`&&`, `||`, `!`, parens, an `exists` body): an operand of a comparison must not be visited, since the `d` of `this.open == d` is not a condition of its own; any other kind is a leaf `isParamTerm` already answered",
  },
  "src/ir/util/rebind-this.ts#rebindThis": {
    standing:
      "rewrites the leaves that name the row and hands every other kind to `mapExprChildren`, so no child is skipped",
  },
  "src/ir/validate/checks/exists-checks.ts#negatedExists": {
    standing:
      "closed polarity walk over the boolean skeleton of a gate (paren / ! / && / ||); under any other kind an `exists` has no fixed sign, and the only cost of not descending is an advisory warning that stays unsaid",
  },
  "src/ir/util/row-scope.ts#negate": {
    standing:
      "closed rewrite of a policy `when` (principal terms under && / || / !), the shape `loom.policy-when-not-caller-only` admits; any other kind keeps a plain `!` around it, which is still the right meaning — not a traversal",
  },
  "src/ir/util/row-scope.ts#truth": {
    standing:
      "closed three-valued rewrite over the boolean skeleton (paren / ! / && / ||); every other kind is an atom whose claim reads are found by walkExprDeep, so no child is skipped",
  },
  "src/ir/util/row-scope.ts#known": {
    standing:
      "closed three-valued rewrite over the forms a condition is put together with (paren / ! / && / || / ternary / match / exists); every other kind is an atom whose claim reads are found by walkExprDeep and guarded, so an unknown kind fails closed",
  },
  "src/ir/util/row-scope.ts#substituteSystem": {
    standing:
      "closed substitution over the boolean skeleton of an `authzTruth` result (paren / ! / && / || and the `isSystem` / presence atoms it builds); any other kind is an atom left as written, which keeps the fold undecided — fail closed",
  },
  "src/ir/util/row-scope.ts#serviceReading": {
    standing:
      "closed substitution over the boolean skeleton of a gate (paren / ! / && / ||) and the tests of the principal a model decides; any other kind is an atom left as written, which keeps the fold undecided, so the gate is not refused at compile time and still runs",
  },
  "src/ir/util/row-scope.ts#foldConst": {
    standing:
      "constant fold of the boolean skeleton; any other kind answers undefined (undecided), which `systemAdmits` reads as not admitted — fail closed",
  },
  "src/ir/validate/checks/policy-scope-checks.ts#notCallerOnly": {
    standing:
      "closed classifier of the caller-only `when` subset; its default answer REJECTS an unrecognised kind (a `loom.policy-when-not-caller-only` error), so a new ExprIR kind is refused until a renderer can decide it per request",
  },
  "src/ir/util/ui-gate.ts#firstNonUiGateNode": UI_GATE_CLOSED_SUBSET,
  "src/ir/util/ui-gate.ts#printGateExpr": UI_GATE_CLOSED_SUBSET,
  "src/conformance/eval.ts#evalExpr": {
    standing:
      "closed evaluator for the conformance probe generator: its default arm throws `Undecidable`, and the generator reports that rule as not probed with the reason — an unknown kind is never guessed at, so a new ExprIR kind is correctly refused until the evaluator learns it",
  },

  // -- receiver-chain peelers (reachable only through a narrowed receiver) ----
  // These follow ONE spine (`member` / `method-call` / `paren` / `i18nFormat`
  // / `convert` → their single child) and stop at the first kind that is not
  // on it. An unlisted kind ends the walk with a defined result, so a new
  // union member cannot be silently mis-handled: it is simply not a link.
  "src/ir/validate/checks/ui-action-body-checks.ts#rootRef": {
    standing:
      "a single-spine receiver peel (member / method-call / paren) that returns `undefined` at the first non-link kind — a new ExprIR kind is correctly 'not a receiver chain', not a dropped child",
  },
  "src/ir/util/icu-message.ts#peelHole": {
    standing:
      "a single-spine peel of a hole expression (i18nFormat / string convert / `.display` / paren) that stops at the first non-wrapper kind; the kind-specific naming after the loop reads only member / ref / method-call and leaves every other kind nameless by design",
  },
  // NOTE — the two BULK deferral buckets that stood here are GONE.
  //
  //   * `CLOSED_PREDICATE` (42 entries) — sites waived because the SHAPE of
  //     their `default:` arm looked safe, with their own reason text admitting
  //     they were "classified by default-arm shape, NOT re-verified per kind".
  //   * `HOTSPOT_SPLIT_RESIDUE` (10 entries) — the `src/ir/validate/checks/**`
  //     sites CR1-d could not reach behind #2933's fence.
  //
  // Wave CR1 packet CR1-e (audit row P0-2a) diffed all 52 case sets against
  // `walk.ts`'s own kind enumeration and drained every one: 11 migrated onto
  // `walk.ts`, 40 given an explicit `never`-check, 1 re-waived below as
  // `standing`.  Seven were carrying a real hole — six VALIDATOR gates blind to
  // statements inside an `if` branch (event-sourcing discipline, domain-service
  // no-emit/no-mutation, the elixir op-call position gate, the vanilla-document
  // function gate, the page-body action gates) and one EMITTER
  // (`workflow-eventsourced-emit.ts#bodyUsesState`) whose false negative bound
  // the fold snapshot as `_state` while the rendered body still named `state`.
  //
  // The twelve `in-flight fence` waivers that stood here before them (#2736 on
  // `zod-refine.ts`, #2729 on the two walker cores, #2742 on the three hono
  // v4 builders) went in CR1-d, together with `mikroorm-filter.ts#filterValue`'s
  // hotspot-split entry.  All four fences had lifted; CR1-d drained the
  // thirteen sites they covered — four migrated onto `walk.ts`, nine given an
  // explicit `never`-check.  One of them (`workflow-builder.ts#exprChildren`
  // feeding `serviceReadRepos`) was carrying a live defect: a `reading`-tier
  // domain-service call inside a `match` arm derived no read port, and the
  // emitted Hono workflow handler named an undeclared repository binding.
  //
  // Switch and if-chain traversals ride `walk.ts` (`walkExprDeep`,
  // `walkWorkflowStmtExprsDeep`, `walkExprChildren`, and `mapExprChildren` for
  // an IR→IR rewrite).  Their `deferred` rows are emitters that silently drop
  // or abort on a statement kind another backend renders — rendering work, not
  // a walk migration.

  // --- already delegates to a sanctioned walker for recursion --------------

  // --- CR1-f: the former `THROWING_DISPATCHER` bucket, per-site ------------
  // 32 in, 27 out (+1 new, for this packet's own gate).  FIVE waivers DELETED, not rewritten — `mermaid.ts`'s two,
  // `domain-service-emit.ts#renderStatement`,
  // `operation-returns-emit.ts#renderReturningStmt` and
  // `workflow-execution-emit.ts#lowerStatement` were already total by case
  // count with no `default`, so they got the explicit `never`-check (the
  // emission is byte-identical) and the ratchet took their entries.

  // -- unreachable: `loom.toast-message-unsupported` bounds the message ------
  "src/generator/_frontend/realtime.ts#renderMessageExpr": STANDING_TOAST_SUBSET,
  "src/generator/elixir/realtime-liveview.ts#go": STANDING_TOAST_SUBSET,
  "src/generator/feliz/realtime.ts#renderFsToastMessage": STANDING_TOAST_SUBSET,
  "src/generator/flutter/realtime.ts#renderDartToastMessage": STANDING_TOAST_SUBSET,

  // -- unreachable: `loom.ui-gate-expr-unsupported` bounds the page gate -----
  // All three renderers are arm-for-arm identical (including the two INNER
  // throws — a non-currentUser/enum ref, and any method but `contains`), which
  // is why one target-agnostic phase-⑦ rule covers six frontends.
  "src/generator/_frontend/gate-expr.ts#renderGateExpr": STANDING_UI_GATE_SUBSET,
  "src/generator/feliz/auth-gate.ts#renderFelizGate": STANDING_UI_GATE_SUBSET,
  "src/generator/flutter/auth-gate.ts#renderFlutterGate": STANDING_UI_GATE_SUBSET,

  // -- unreachable: the queryable sublanguage (`firstNonQueryableNode`) ------
  "src/generator/dotnet/emit/dapper.ts#whereToSql": STANDING_QUERYABLE_SUBSET,
  "src/generator/java/render-jpql.ts#render": STANDING_QUERYABLE_SUBSET,
  // The Criteria renderer's caller (`java/emit/criteria.ts:37`) ALSO runs the
  // oracle itself and returns `null` rather than rendering, so this arm sits
  // behind the gate twice.
  "src/generator/java/render-criteria.ts#bool": STANDING_QUERYABLE_SUBSET,
  // A capability/context FILTER predicate — the same oracle plus
  // `loom.context-filter-no-principal`, which refuses the one shape the
  // `authz-filter` arm cannot render statically (a principal-referencing
  // `scope` filter).
  "src/generator/java/render-sql-restriction.ts#renderSql": STANDING_QUERYABLE_SUBSET,
  // Migration backfill expressions, not find predicates: bounded by
  // `loom.migration-expr-invalid` (migration-checks.ts) BEFORE phase ⑨
  // renders them, and the residue routes through `refuseOutOfVocabulary`, so
  // the throw carries `loom.query-emission-invalid` rather than a bare Error.
  "src/generator/sql-pg-expr.ts#renderSqlScalarExpr": {
    standing:
      "unreachable — `loom.migration-expr-invalid` (src/ir/validate/checks/migration-checks.ts) bounds a backfill expression to the SQL-renderable subset at phase ⑦, and the default arm routes through `refuseOutOfVocabulary` so even a validator bypass surfaces `loom.query-emission-invalid`, not a bare Error",
  },

  // -- unreachable: the ui action / MVU-update statement vocabulary ----------
  "src/generator/feliz/update-emit.ts#renderUpdateStmt": STANDING_UI_BODY_VOCAB,
  // This site's own comment already cites the four gates per kind and was
  // re-checked against them; kept verbatim as the reason.
  "src/generator/flutter/riverpod-emit.ts#renderNotifierStmt": STANDING_UI_BODY_VOCAB,

  // The throw is CAUGHT: `renderTest` rescues `UnsupportedTestShapeError` and
  // degrades the case to `@tag :skip`, so this is not a codegen abort at all.
  // (That the skip is invisible in a green `mix test` run is a real
  // verification gap — recorded in the hand-off, owned by CR1-h, not here.)
  "src/generator/elixir/vanilla/tests-emit.ts#vtExpr": {
    standing:
      "not a codegen abort at all — the typed `UnsupportedTestShapeError` this arm raises is CAUGHT by `renderTest` (same file, ~line 219) and degrades the case to `@tag :skip`; only a NON-`UnsupportedTestShapeError` propagates, which is the deliberate emitter-bug signal",
  },

  // -- MISFILED: the default arm does not throw ----------------------------
  // Best-effort by design and documented as such (`renderDefaultSeed` returns
  // null so the caller keeps its type-zero seed) — the ONE member of this
  // group whose silent default is correct.  It is still misfiled.
  "src/generator/_frontend/default-seed.ts#renderDefaultSeed": {
    standing:
      "MISFILED by the old bucket, but correct as it stands: `default: return null` is a documented BEST-EFFORT fallback (the caller keeps its type-zero seed), never a throw. Wrong bucket, right behaviour — shape-wise it is a CLOSED_PREDICATE (packet CR1-e's class)",
  },
  // -- the CR1-f gate itself ------------------------------------------------
  // Deliberately NOT `never`-checked, and the reason is the point of the gate:
  // its `default` REFUSES.  A new `ExprIR` kind therefore fails CLOSED here (a
  // refusal the author can read) rather than falling through into the three
  // renderers' `throw`, which is the failure mode this whole packet exists to
  // remove.  An exhaustive arm would have to spell the identical refusal 21
  // times and would still be the same behaviour.  Same shape, same reason, as
  // its twin `ui-action-body-checks.ts#toastMessageProblem`.
  "src/ir/validate/checks/ui-framework-checks.ts#pageGateProblem": {
    standing:
      "a REFUSING default — a new ExprIR kind fails closed into `loom.ui-gate-expr-unsupported` (a readable refusal) instead of the gate renderers' bare `throw`, which is the direction this check exists to enforce; an exhaustive arm would repeat the same refusal 21 times",
  },
  // -- independent-if runs (Form 4) -----------------------------------------
  "src/generator/_stmt/leaves.ts#leafPath": SHAPE_PREDICATE,
  "src/generator/_walker/api-hook-detector.ts#tryDetectApiHook": SHAPE_PREDICATE,
  "src/generator/_walker/walker-core.ts#renderTextContent": SOUND_FALLBACK_DISPATCH,
  "src/generator/dotnet/render-expr.ts#isIdTyped": SHAPE_PREDICATE,
  "src/generator/dotnet/render-expr.ts#operandType": SHAPE_PREDICATE,
  "src/generator/elixir/heex-query.ts#resolveQueryAggregate": SHAPE_PREDICATE,
  "src/generator/elixir/heex-walker-core.ts#renderChild": SOUND_FALLBACK_DISPATCH,
  "src/generator/elixir/heex-walker-core.ts#renderInTemplate": SOUND_FALLBACK_DISPATCH,
  "src/generator/elixir/render-expr.ts#ectoNilTest": SHAPE_PREDICATE,
  "src/generator/elixir/render-expr.ts#isStringType": SHAPE_PREDICATE,
  "src/generator/elixir/vanilla/changeset-invariant-emit.ts#look": SELECTS_FROM_COMPLETE_SET,
  "src/generator/elixir/vanilla/context-emit.ts#leafParts": SELECTS_FROM_COMPLETE_SET,
  "src/generator/elixir/vanilla/operation-returns-emit.ts#leafParts": SELECTS_FROM_COMPLETE_SET,
  "src/generator/feliz/update-emit.ts#fsYieldsOption": SHAPE_PREDICATE,
  "src/generator/java/render-criteria.ts#criteriaPathExpr": SHAPE_PREDICATE,
  "src/generator/java/render-criteria.ts#pathSegments": SHAPE_PREDICATE,
  "src/generator/java/render-expr.ts#isJavaIdTyped": SHAPE_PREDICATE,
  "src/generator/java/render-jpql.ts#nullValueTest": SHAPE_PREDICATE,
  "src/generator/typescript/emit/mikroorm-filter.ts#predicateEntry": SOUND_FALLBACK_DISPATCH,
  "src/generator/_persistence/save-precondition-sql.ts#read": SOUND_FALLBACK_DISPATCH,
  "src/generator/typescript/repository-find-predicate.ts#booleanColumnRef": SHAPE_PREDICATE,
  "src/generator/typescript/repository-find-predicate.ts#isNullableValue": SHAPE_PREDICATE,
  "src/generator/typescript/repository-find-predicate.ts#renderColumnRef": SHAPE_PREDICATE,
  "src/generator/typescript/repository-find-predicate.ts#renderColumnRef$2": SHAPE_PREDICATE,
  "src/generator/typescript/repository-find-predicate.ts#renderValue": SOUND_FALLBACK_DISPATCH,
  "src/ir/util/null-safe-filter.ts#isNullableValue": SHAPE_PREDICATE,
  "src/ir/util/null-safe-filter.ts#isOptionalColumn": SHAPE_PREDICATE,
  "src/ir/util/null-safe-filter.ts#negate": {
    standing:
      "a boolean-structure rewrite: it recurses through `!` / `&&` / `||` / parens and the `==` / `!=` atoms it guards, and leaves every other kind as an atom (negated, with its optional columns guarded) — a new kind is correctly an atom",
  },
  "src/ir/util/null-safe-filter.ts#rewrite": {
    standing:
      "a boolean-structure rewrite: it rebuilds `&&` / `||` / `!` / parens and guards `!=`, and returns every other kind unchanged — a positive comparison of any kind already answers what memory answers inside a WHERE",
  },
  "src/ir/util/null-safe-filter.ts#rootedInRow": SHAPE_PREDICATE,
  "src/ir/util/principal-term.ts#operand": SHAPE_PREDICATE,
  "src/ir/util/ref-collection.ts#refCollectionFieldName": SHAPE_PREDICATE,
  "src/ir/validate/checks/elixir-match-stmt-checks.ts#returnsAreTailOnly": SOUND_FALLBACK_DISPATCH,
  "src/ir/validate/checks/shared.ts#describeColumnRef": SHAPE_PREDICATE,
  "src/ir/validate/checks/shared.ts#describePredicateLeaf": SHAPE_PREDICATE,
  "src/ir/validate/checks/shared.ts#firstNonQueryablePredicate": SOUND_FALLBACK_DISPATCH,
  "src/ir/validate/checks/shared.ts#isColumnRef": SHAPE_PREDICATE,
  "src/ir/validate/checks/shared.ts#isColumnRootedBool": SHAPE_PREDICATE,
  "src/ir/validate/checks/structural-checks.ts#instanceDependence": SELECTS_FROM_COMPLETE_SET,
  "src/ir/validate/checks/structural-checks.ts#visitor": SELECTS_FROM_COMPLETE_SET,
  "src/ir/validate/checks/test-checks.ts#exprLabel": SHAPE_PREDICATE,
  "src/ir/validate/checks/ui-action-body-checks.ts#describeReceiver": SHAPE_PREDICATE,
  "src/ir/validate/checks/ui-page-structure-checks.ts#ofSpelling": SHAPE_PREDICATE,
  "src/ir/validate/checks/ui-page-structure-checks.ts#rootRefOf": SHAPE_PREDICATE,
  "src/ir/validate/checks/shared.ts#firstColumnVsColumn": {
    standing:
      "runs only on a predicate `firstNonQueryablePredicate` already admitted, so it walks just the boolean spine (binary / paren / unary); every compound kind that could hide a comparison has been refused by the exhaustive `firstNonQueryableNode` first",
  },
};

describe("IR walk census — no hand-rolled switch/if-chain over an IR union", () => {
  const sites = computeSites();

  it("finds a substantial surface, not an empty one", () => {
    // The blind-analysis guard every census in this repo carries (see
    // `expr-site-census.test.ts`): a broken detector reports zero sites,
    // which reads as "every switch is exhaustive" to anyone who checks this
    // test's colour instead of its count.
    expectReach("IR dispatch sites", sites.length, 103);
    expectReach("switch sites", sites.filter((s) => s.form === "switch").length, 99);
  });

  it("no reflective Object.values() walk over an IR node", () => {
    expect(
      reflectiveSites,
      `use walkExprDeep / walk*Deep instead:\n${reflectiveSites.join("\n")}`,
    ).toEqual([]);
  });

  it("every offending site is exhaustive or waived", () => {
    const failures: string[] = [];
    for (const s of sites) {
      if (s.exhaustive) continue;
      if (Object.hasOwn(WAIVERS, s.id)) continue;
      failures.push(
        `${s.id} (${s.file}:${s.line}) — hand-rolled ${s.form} over ${s.union}.kind with no ` +
          `default:never / assertNever arm and no waiver. Either migrate onto ` +
          `src/ir/util/walk.ts's walk*Deep helpers (if the intent is "visit every ` +
          `reachable node") or add a never-checked default/else arm (if it is a ` +
          `closed, kind-specific dispatch), or waive it here with a reason. A TypeIR chain ` +
          `that renders text takes a position table (src/generator/_type/position.ts).`,
      );
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("waivers ratchet — every entry still names a real, still-non-exhaustive site", () => {
    const byId = new Map(sites.map((s) => [s.id, s]));
    const stale: string[] = [];
    for (const id of Object.keys(WAIVERS)) {
      const s = byId.get(id);
      if (!s) {
        stale.push(`${id} — no such site found any more (delete the waiver)`);
        continue;
      }
      if (s.exhaustive) {
        stale.push(`${id} — site is now exhaustive (delete the waiver)`);
      }
    }
    expect(stale, stale.join("\n")).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // The THIRD failure mode (wave CR1 packet CR1-d).  The two assertions above
  // ratchet the SITE — gone, or fixed.  Neither can see a waiver whose REASON
  // has expired, which is how 23 entries fenced on four already-merged PRs sat
  // here untouched.  These two close that.
  // -------------------------------------------------------------------------

  it("deferred waivers expire — a parked drain cannot outlive its own review date", () => {
    const now = Date.now();
    const expired: string[] = [];
    for (const [id, w] of Object.entries(WAIVERS)) {
      if (!("deferred" in w)) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(w.reviewUntil)) {
        expired.push(`${id} — reviewUntil "${w.reviewUntil}" is not a YYYY-MM-DD date`);
        continue;
      }
      const due = Date.parse(`${w.reviewUntil}T23:59:59Z`);
      if (Number.isNaN(due)) {
        expired.push(`${id} — reviewUntil "${w.reviewUntil}" is not a real date`);
        continue;
      }
      const daysOut = (due - now) / 86_400_000;
      if (daysOut < 0) {
        expired.push(
          `${id} — DEFERRAL EXPIRED on ${w.reviewUntil}. Its reason was an IOU, not a ` +
            `rationale: "${w.deferred}". Drain the site now (migrate it onto ` +
            `src/ir/util/walk.ts, or give it a never-checked default), or — if the ` +
            `deferral is still genuinely the right call — re-date it with a reason that ` +
            `says why it is still parked. Do not simply push the date.`,
        );
        continue;
      }
      if (daysOut > MAX_DEFERRAL_DAYS) {
        expired.push(
          `${id} — reviewUntil ${w.reviewUntil} is ${Math.round(daysOut)} days out, past the ` +
            `${MAX_DEFERRAL_DAYS}-day cap. A date this far ahead never becomes valid, so it ` +
            `cannot be used to silence the expiry rule. Pick a horizon someone will honour.`,
        );
      }
    }
    expect(expired, expired.join("\n\n")).toEqual([]);
  });

  it("a `blockedBy` waiver dies with its fence", () => {
    const orphaned: string[] = [];
    for (const [id, w] of Object.entries(WAIVERS)) {
      if (!("deferred" in w) || !w.blockedBy) continue;
      if (!Object.hasOwn(LIVE_FENCES, w.blockedBy)) {
        orphaned.push(
          `${id} — waived as blocked by ${w.blockedBy}, which is not in LIVE_FENCES. ` +
            `Either the fence lifted (then this waiver's reason is spent: drain the site) ` +
            `or the fence was never registered (then add it to LIVE_FENCES with what it owns).`,
        );
      }
    }
    expect(orphaned, orphaned.join("\n")).toEqual([]);
  });

  it("never counts a switch on an unrelated `.kind` field sharing a receiver name", () => {
    // `AuthzFilterKind`, `FrameIR`, `LoadPlanIR.kind`
    // and friends all reuse the same common receiver names (`e`, `s`, `node`,
    // `t`) the naive `grep -E "switch \\((e|s|node)\\.kind\\)"` baseline this
    // packet started from cannot distinguish. The type-checked detector must
    // not attribute e.g. `switch (e.filter.kind)` (an `AuthzFilterKind`
    // discriminant nested inside an `authz-filter` ExprIR) to `ExprIR` itself.
    const falsePositive = sites.find(
      (s) => s.file === "src/generator/_expr/authz-filter-inapp.ts" && s.line === 1,
    );
    expect(falsePositive).toBeUndefined();
  });

  it("attributes a switch by its receiver's real type, not its variable name", () => {
    // `isDecimalOperand` switches on a param named `operand` — outside the
    // naive baseline's `(e|expr|s|stmt|node|st|ex)` name list, but a real
    // `ExprIR.kind` dispatch the census must still catch.
    const found = sites.find(
      (s) => s.file === "src/generator/elixir/render-expr.ts" && s.union === "ExprIR",
    );
    expect(found).toBeDefined();
  });
});

describe("IR walk census — receiver classification", () => {
  const FIXTURE = [
    "interface RefExpr { kind: 'ref'; name: string }",
    "interface MemberExpr { kind: 'member'; member: string }",
    "interface LitExpr { kind: 'lit' }",
    "type ExprIR = RefExpr | MemberExpr | LitExpr;",
    "interface Other { kind: 'x' }",
    "interface Other2 { kind: 'y' }",
    "declare const u: Other | Other2;",
    "export function f(e: ExprIR) {",
    "  if (e.kind === 'lit') return;",
    "  switch (e.kind) { case 'ref': return 1; case 'member': return 2; }",
    "  switch (u.kind) { case 'x': return 3; case 'y': return 4; }",
    "}",
  ].join("\n");

  function fixtureProgram(source: string) {
    const file = "/fixture-census.ts";
    const options: ts.CompilerOptions = {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
    };
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (name, lang, ...rest) =>
      name === file
        ? ts.createSourceFile(name, source, lang, true)
        : getSourceFile(name, lang, ...rest);
    const program = ts.createProgram({ rootNames: [file], options, host });
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(file);
    if (!sf) throw new Error("fixture did not load");
    return { sf, checker, members: collectUnionMembers(program, checker) };
  }

  it("finds a run of independent ifs over three kinds, and not a two-kind guard", () => {
    const { sf, checker, members } = fixtureProgram(
      [
        "interface RefExpr { kind: 'ref'; name: string }",
        "interface MemberExpr { kind: 'member'; receiver: ExprIR }",
        "interface LitExpr { kind: 'lit' }",
        "type ExprIR = RefExpr | MemberExpr | LitExpr;",
        "export function run(e: ExprIR): number {",
        "  if (e.kind === 'ref') return 1;",
        "  if (e.kind === 'member') return run(e.receiver);",
        "  if (e.kind === 'lit') return 3;",
        "  return 0;",
        "}",
        "export function guard(e: ExprIR): number {",
        "  if (e.kind === 'ref') return 1;",
        "  if (e.kind === 'lit') return 3;",
        "  return 0;",
        "}",
        "export function closed(e: ExprIR): number {",
        "  if (e.kind === 'ref') return 1;",
        "  if (e.kind === 'member') return 2;",
        "  if (e.kind === 'lit') return 3;",
        "  const _never: never = e;",
        "  return _never;",
        "}",
      ].join("\n"),
    );
    expect(ifRunSites(sf, checker, members, new Set())).toEqual([
      { name: "run", line: 6, union: "ExprIR", exhaustive: false },
      { name: "closed", line: 17, union: "ExprIR", exhaustive: true },
    ]);
  });

  function classifyFixtureSwitches(): (TargetUnion | null)[] {
    const { sf, checker, members } = fixtureProgram(FIXTURE);
    const out: (TargetUnion | null)[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isSwitchStatement(n) && ts.isPropertyAccessExpression(n.expression)) {
        const recv = n.expression.expression;
        out.push(typeNameMatches(checker, checker.getTypeAtLocation(recv), members));
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  }

  it("classifies a switch whose receiver was narrowed to a union of members", () => {
    // Narrowed `e` prints as `RefExpr | MemberExpr` — no `ExprIR` in the text.
    // `u` is a union of unrelated types and must stay unclassified.
    expect(classifyFixtureSwitches()).toEqual(["ExprIR", null]);
  });
});
