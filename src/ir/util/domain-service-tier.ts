// Domain-service tier classifier (domain-services.md).
//
// A `domainService` operation falls into one of two tiers, DERIVED from its
// body — never stamped as a field on `DomainServiceOperationIR` (CLAUDE.md
// "derive, don't stamp"; the canonical analog is page *kind*, classified on
// demand by `classifyPage`):
//
//   - `pure`     — no infrastructure at all (the pure-calculator floor).
//   - `reading`  — runs read-only repository queries (`Accounts.byHolder(h)`,
//                  `Repo.find/findAll/run`), lowered to a `repo-read` Call.
//
// A service changes nothing: calling an aggregate's operation from its body is
// refused (`loom.domain-service-changes-aggregate`), as is every write.  The
// handler that loads the aggregates calls their operations itself.
//
// It reads only the lowered IR (a `repo-read` Call is the fully-resolved marker
// of a read), so it never re-recognises the AST.
import type { DomainServiceOperationIR, ExprIR, OperationIR, StmtIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "./walk.js";

export type DomainServiceTier = "pure" | "reading";

/** Resolve an aggregate operation by `(aggregateName, opName)`.  Built from the
 *  enclosing `BoundedContextIR` at the call site ({@link aggregateOpResolver}). */
export type AggregateOpResolver = (
  aggregateName: string,
  opName: string,
) => OperationIR | undefined;

/** Does a statement of this kind WRITE state directly?
 *
 *  An exhaustive table rather than an `||` chain of `kind ===` tests: a new
 *  `StmtIR` kind must be ruled on here (`tsc` refuses a missing key) instead of
 *  defaulting to "does not write". */
const WRITES_STATE = {
  assign: true,
  add: true,
  remove: true,
  append: true,
  call: false,
  emit: false,
  expression: false,
  "for-each": false,
  if: false,
  let: false,
  precondition: false,
  requires: false,
  return: false,
  "variant-match": false,
} as const satisfies Record<StmtIR["kind"], boolean>;

/** True when an aggregate `operation` writes its own (`this`-rooted) state — an
 *  `assign` / `add` / `remove` statement, or a call of an operation of one of its
 *  parts, anywhere in its body, nested branches included (`walkStmtsDeep`, not a
 *  top-level `.some`). */
export function isMutatingOperation(op: OperationIR): boolean {
  let writes = false;
  for (const top of op.statements) {
    walkStmtsDeep(top, (s) => {
      if (WRITES_STATE[s.kind]) writes = true;
    });
    walkStmtExprsDeep(top, (e) => {
      if (e.kind === "call" && e.callKind === "part-operation") writes = true;
    });
  }
  return writes;
}

/** Build an {@link AggregateOpResolver} over a context's aggregates.  A
 *  `param.op(...)` receiver carries `receiverType: { kind: "entity", name }`, so
 *  the resolver looks the aggregate up by that name and finds the operation —
 *  searching `operations` plus the lifecycle `creates` / `destroys` (a mutating
 *  `create`/`destroy` op called on a param still mutates). */
export function aggregateOpResolver(ctx: {
  aggregates: readonly {
    name: string;
    operations: OperationIR[];
    creates?: OperationIR[];
    destroys?: OperationIR[];
  }[];
}): AggregateOpResolver {
  return (aggregateName, opName) => {
    const agg = ctx.aggregates.find((a) => a.name === aggregateName);
    if (!agg) return undefined;
    return [...agg.operations, ...(agg.creates ?? []), ...(agg.destroys ?? [])].find(
      (o) => o.name === opName,
    );
  };
}

/** Derive the {@link DomainServiceTier} of a domain-service operation from its
 *  lowered body: a `repo-read` Call anywhere makes it `reading`. */
export function classifyDomainServiceTier(op: DomainServiceOperationIR): DomainServiceTier {
  let reads = false;
  for (const stmt of op.body) {
    walkStmtExprsDeep(stmt, (e: ExprIR) => {
      if (e.kind === "call" && e.callKind === "repo-read") reads = true;
    });
  }
  return reads ? "reading" : "pure";
}
