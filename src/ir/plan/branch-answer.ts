// What the answer of a body that returns from its branches reads out of them.
//
// A handler or workflow `create` may end in an `if let … else` or a `match`
// whose branches each `return`:
//
//   if let old = Order.findBy(key: key) { return old.id }
//   else { let made = Order.create(key: key)  return made.id }
//
// The body answers once, after the statement: the answer is a value `match`
// over the same subject, so it is computed when every save has run and the
// transaction can still roll back.  `made` is declared inside its branch, so a
// block-scoped target has to carry it out.  These are the names to carry.

import type { ExprIR, TypeIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";
import { namesBound } from "./workflow-names.js";

/** A branch-local the answer reads. */
export interface CarriedLet {
  readonly name: string;
  readonly type: TypeIR | undefined;
}

export interface BranchAnswer {
  /** Per branch of the body's last statement — keyed by the branch's own
   *  statement list — the locals the answer reads from it. */
  readonly byBranch: ReadonlyMap<readonly WorkflowStmtIR[], readonly CarriedLet[]>;
  /** Every carried name once.  `type` is undefined when two branches give one
   *  name different types. */
  readonly carried: readonly CarriedLet[];
}

const NONE: BranchAnswer = { byBranch: new Map(), carried: [] };

/** The branch-locals `answer` reads out of the last statement of
 *  `statements`. */
export function branchAnswer(
  statements: readonly WorkflowStmtIR[],
  answer: ExprIR | undefined,
): BranchAnswer {
  const last = statements.at(-1);
  if (!answer || !last) return NONE;
  const tests = last.kind === "if" ? ifChain(last) : [];
  const branches =
    last.kind === "if-let"
      ? [last.thenBody, last.elseBody ?? []]
      : last.kind === "variant-match"
        ? [...last.arms.map((a) => a.body), last.elseBody ?? []]
        : last.kind === "if"
          ? tests.map((t) => t.body)
          : [];
  const outer = new Set(namesBound([statements.slice(0, -1)]));
  if (last.kind === "if-let") outer.add(last.var);
  // The part of the answer a branch gives is the value arm at its position.
  const parts: readonly (ExprIR | undefined)[] =
    answer.kind === "match" && answer.subject
      ? last.kind === "variant-match"
        ? [
            ...last.arms.map(
              (a) => answer.variantArms.find((v) => sameType(v.varType, a.varType))?.value,
            ),
            answer.otherwise,
          ]
        : [answer.variantArms[0]?.value, answer.otherwise]
      : answer.kind === "match" && answer.overEnum
        ? tests.map(
            (t) =>
              answer.arms.find((a) => t.cond && sameNode(a.cond, t.cond))?.value ??
              answer.otherwise,
          )
        : branches.map(() => answer);
  const byBranch = new Map<readonly WorkflowStmtIR[], CarriedLet[]>();
  const carried = new Map<string, CarriedLet>();
  branches.forEach((body, i) => {
    const local = new Set(namesBound([body]).filter((n) => !outer.has(n)));
    const reads = new Map<string, CarriedLet>();
    walkExprDeep(parts[i], (e) => {
      if (e.kind === "ref" && e.refKind === "let" && local.has(e.name))
        reads.set(e.name, { name: e.name, type: e.type });
    });
    if (reads.size === 0) return;
    byBranch.set(body, [...reads.values()]);
    for (const r of reads.values()) {
      const seen = carried.get(r.name);
      const same = !seen || (seen.type && r.type && sameType(seen.type, r.type));
      carried.set(r.name, same ? r : { name: r.name, type: undefined });
    }
  });
  return { byBranch, carried: [...carried.values()] };
}

/** The branches of an `if` / `else if` chain with the test of each. */
function ifChain(
  s: Extract<WorkflowStmtIR, { kind: "if" }>,
): { cond?: ExprIR; body: readonly WorkflowStmtIR[] }[] {
  const rest = s.elseBody ?? [];
  const next = rest.length === 1 ? rest[0] : undefined;
  return [
    { cond: s.cond, body: s.thenBody },
    ...(next?.kind === "if" && next.overEnum ? ifChain(next) : [{ body: rest }]),
  ];
}

/** Both sides come from one lowering, so equal nodes are equal data. */
const sameNode = (a: ExprIR, b: ExprIR): boolean => JSON.stringify(a) === JSON.stringify(b);
const sameType = (a: TypeIR, b: TypeIR): boolean => JSON.stringify(a) === JSON.stringify(b);
