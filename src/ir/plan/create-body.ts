// What a state-based canonical `create` body sets, and in what order.
//
// A required field the parameter list leaves out has no value until the body
// assigns it: the factory builds the row with a placeholder there.  So every
// path through the body must assign it, and nothing may read it first.

import type { ExprIR, StmtIR } from "../types/loom-ir.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { type CreateBodyHost, createBodyStatements } from "../util/op-gates.js";
import { walkExprDeep, walkStmtChildren, walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";

export interface UnsetFields {
  /** Fields some path through the body leaves unassigned. */
  unassigned: Set<string>;
  /** Fields the body may read before it assigns them. */
  readEarly: Set<string>;
}

/** Judges `unset`, the fields nothing but the body gives a value. */
export function createBodySets(agg: CreateBodyHost, unset: Iterable<string>): UnsetFields {
  const readEarly = new Set<string>();

  /** What `e` reads of the row, before the fields in `open` are set.  The whole
   *  row, a derived value and a member of the aggregate may read any of them. */
  const read = (e: ExprIR, open: ReadonlySet<string>): void =>
    walkExprDeep(e, (n) => {
      if (n.kind === "ref" && n.refKind === "this-prop") {
        if (open.has(n.name)) readEarly.add(n.name);
      } else if (
        n.kind === "this" ||
        (n.kind === "ref" && (n.refKind === "this-derived" || n.refKind === "helper-fn")) ||
        (n.kind === "call" && (n.callKind === "function" || n.callKind === "private-operation"))
      ) {
        for (const f of open) readEarly.add(f);
      }
    });

  /** Runs `body` with `before` still unset; answers what is unset after it. */
  const run = (body: readonly StmtIR[], before: ReadonlySet<string>): Set<string> => {
    let open = new Set(before);
    for (const s of body) {
      walkStmtChildren(s, (e) => read(e, open));
      if (s.kind === "call") for (const f of open) readEarly.add(f);
      if (s.kind === "assign") {
        const [field, ...inner] = s.target.segments;
        if (inner.length === 0) open.delete(field!);
        else if (open.has(field!)) readEarly.add(field!);
      }
      if (s.kind === "if" || s.kind === "variant-match") {
        const arms = s.kind === "if" ? [s.thenBody] : s.arms.map((a) => a.body);
        // With no `else`, the statement may do nothing.
        open = new Set([...arms, s.elseBody ?? []].flatMap((b) => [...run(b, open)]));
      }
    }
    return open;
  };

  return { unassigned: run(createBodyStatements(agg), new Set(unset)), readEarly };
}

/** The fields the body stores into, on any path. */
export function createBodyTargets(agg: CreateBodyHost): Set<string> {
  const out = new Set<string>();
  for (const top of createBodyStatements(agg)) {
    walkStmtsDeep(top, (s) => {
      if (s.kind === "assign" || s.kind === "add" || s.kind === "remove") {
        out.add(s.target.segments[0]!);
      }
    });
  }
  return out;
}

/** The params the create reads, in its gates or its body, a restatement
 *  (`name := name`) included. */
export function createReadParams(agg: CreateBodyHost): Set<string> {
  const out = new Set<string>();
  for (const s of canonicalCreate(agg)?.statements ?? []) {
    walkStmtExprsDeep(s, (e) => {
      if (e.kind === "ref" && e.refKind === "param") out.add(e.name);
    });
  }
  return out;
}

/** The fields of `inputs` whose request value the body throws away: it assigns
 *  them on every path, and neither it nor a gate reads what the caller sent. */
export function overwrittenInputs(agg: CreateBodyHost, inputs: readonly string[]): string[] {
  const { unassigned, readEarly } = createBodySets(agg, inputs);
  const read = createReadParams(agg);
  return inputs.filter((f) => !unassigned.has(f) && !readEarly.has(f) && !read.has(f));
}
