// Which members of its own aggregate does an expression read, itself or through
// a `derived` value or a `function` of the aggregate?

import type { AggregateIR, CallKind, ExprIR, RefKind } from "../types/loom-ir.js";
import { walkExprDeep, walkStmtExprsDeep } from "./walk.js";

/** Refs and calls that name a member of the aggregate.  A parameter, a `let` or a
 *  lambda's name is not the member of that name. */
const MEMBER_REFS: ReadonlySet<RefKind> = new Set<RefKind>([
  "this-prop",
  "this-vo-prop",
  "this-derived",
  "helper-fn",
]);
const MEMBER_CALLS: ReadonlySet<CallKind> = new Set<CallKind>(["function", "private-operation"]);

/** The names of `agg`'s members that `roots` read, with those the derived values
 *  and functions they reach read. */
export function membersRead(
  agg: Pick<AggregateIR, "derived" | "functions">,
  roots: readonly (ExprIR | undefined)[],
): Set<string> {
  return readFrom(agg, (visit) => {
    for (const r of roots) visit(r);
  });
}

/** The member `name` of `agg`, with those a derived value or a function of that name reads. */
export const membersReached = (
  agg: Pick<AggregateIR, "derived" | "functions">,
  name: string,
): Set<string> => readFrom(agg, (_visit, follow) => follow(name));

function readFrom(
  agg: Pick<AggregateIR, "derived" | "functions">,
  start: (visit: (e: ExprIR | undefined) => void, follow: (name: string) => void) => void,
): Set<string> {
  const read = new Set<string>();
  const follow = (name: string): void => {
    if (read.has(name)) return;
    read.add(name);
    const derived = agg.derived.find((d) => d.name === name);
    if (derived) visit(derived.expr);
    const fn = agg.functions.find((f) => f.name === name);
    if (!fn) return;
    if ("expr" in fn.body) visit(fn.body.expr);
    else for (const s of fn.body.stmts) walkStmtExprsDeep(s, enter);
  };
  const enter = (e: ExprIR): void => {
    if (e.kind === "ref" && MEMBER_REFS.has(e.refKind)) follow(e.name);
    else if (e.kind === "call" && MEMBER_CALLS.has(e.callKind)) follow(e.name);
    else if (e.kind === "member" && e.receiver.kind === "this") follow(e.member);
    else if (e.kind === "method-call" && e.receiver.kind === "this") follow(e.member);
  };
  const visit = (e: ExprIR | undefined): void => walkExprDeep(e, enter);
  start(visit, follow);
  return read;
}
