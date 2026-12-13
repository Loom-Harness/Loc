// Domain-service tier classifier (domain-services.md rev. 4).
//
// A `domainService` operation falls into one of three tiers, DERIVED from its
// body — never stamped as a field on `DomainServiceOperationIR` (CLAUDE.md
// "derive, don't stamp"; the canonical analog is page *kind*, classified on
// demand by `classifyPage`):
//
//   - `pure`     — no infrastructure at all (the pure-calculator floor).
//   - `reading`  — runs read-only repository queries (`Accounts.byHolder(h)`,
//                  `Repo.find/findAll/run`), lowered to a `repo-read` Call.
//                  Writes / commits stay forbidden; loading the *target*
//                  aggregates + the commit stay in the workflow orchestrator.
//   - `mutating` — mutates the aggregates the orchestrator PASSES IN, by
//                  calling a MUTATING operation on an aggregate PARAMETER
//                  (`src.withdraw(amount)`).  A domain service has no `this`, so
//                  the param-op call is the real mutating mechanism (rev. 4
//                  §"What the IR needs to carry": "calls a mutating op on an
//                  aggregate param ⇒ `mutating`").  The orchestrator (workflow)
//                  loads the params and owns the single commit; the service
//                  never writes to a repository.
//
// One shared classifier, consumed by the validator now and the per-backend
// emitters later.  It reads only the lowered IR (a `repo-read` Call is the
// fully-resolved marker of a read; a `method-call` on a param ref of entity
// type, resolved to a mutating aggregate operation, is the mutation marker), so
// it never re-recognises the AST.
import type { DomainServiceOperationIR, ExprIR, OperationIR, StmtIR } from "../types/loom-ir.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "./walk.js";

export type DomainServiceTier = "pure" | "reading" | "mutating";

/** The resolvers `computeSaves` needs to derive the aggregate ARGS a called
 *  `mutating` domain service writes (domain-services.md rev. 4): one to
 *  find a service operation by `(service, op)`, one to decide whether an
 *  aggregate op mutates its receiver ({@link aggregateOpResolver}).  Built once
 *  per workflow from the context's lowered aggregates + domain services. */
export interface SaveResolver {
  resolveServiceOp: (service: string, op: string) => DomainServiceOperationIR | undefined;
  resolveAggOp: AggregateOpResolver;
}

/** Resolve an aggregate operation by `(aggregateName, opName)` so the classifier
 *  can decide whether a `param.op(...)` call mutates its receiver.  Built from
 *  the enclosing `BoundedContextIR` at the call site
 *  ({@link aggregateOpResolver}); `undefined` ⇒ the classifier can't see the
 *  aggregate operations and falls back to read/pure (the param-op-mutation tier
 *  is then simply not detected — never a false `mutating`). */
export type AggregateOpResolver = (
  aggregateName: string,
  opName: string,
) => OperationIR | undefined;

/** Does a statement of this kind WRITE state directly?
 *
 *  An exhaustive table rather than an `||` chain of `kind ===` tests: a new
 *  `StmtIR` kind must be ruled on here (`tsc` refuses a missing key) instead of
 *  defaulting to "does not write", which is the answer that silently demotes a
 *  `mutating` service to `pure` — and a `pure` service gets no read port and no
 *  transaction from any backend. */
const WRITES_STATE = {
  assign: true,
  add: true,
  remove: true,
  append: true,
  call: false,
  emit: false,
  expression: false,
  if: false,
  let: false,
  precondition: false,
  requires: false,
  return: false,
  "variant-match": false,
} as const satisfies Record<StmtIR["kind"], boolean>;

/** True when an aggregate `operation` writes its own (`this`-rooted) state — an
 *  `assign` / `add` / `remove` statement anywhere in its body.  This is the same
 *  this-write shape the domain-service body checks key on; a `domainService` op
 *  that CALLS such an operation on an aggregate parameter is `mutating`.
 *
 *  ANYWHERE means anywhere: `walkStmtsDeep`, not a top-level `.some`.  An
 *  operation whose only write sits in an `if` branch mutates exactly as much as
 *  one that writes at the top of its body, and reading it as non-mutating
 *  demotes every domain service that calls it to a tier with no save and no
 *  transaction. */
export function isMutatingOperation(op: OperationIR): boolean {
  let writes = false;
  for (const top of op.statements) {
    walkStmtsDeep(top, (s) => {
      if (WRITES_STATE[s.kind]) writes = true;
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

/** A {@link SaveResolver} over a context's lowered aggregates and domain
 *  services. */
export function contextSaveResolver(ctx: {
  aggregates: Parameters<typeof aggregateOpResolver>[0]["aggregates"];
  domainServices: readonly { name: string; operations: DomainServiceOperationIR[] }[];
}): SaveResolver {
  const byName = new Map(ctx.domainServices.map((s) => [s.name, s]));
  return {
    resolveAggOp: aggregateOpResolver(ctx),
    resolveServiceOp: (service, op) => byName.get(service)?.operations.find((o) => o.name === op),
  };
}

/** Derive the {@link DomainServiceTier} of a domain-service operation from its
 *  lowered body.  Mutation outranks reading outranks pure (a body that both
 *  reads and mutates is `mutating`).
 *
 *  `resolveAggOp` (optional) lets the classifier see aggregate operations so it
 *  can detect param-op mutation (`src.withdraw(amount)` — a call to a mutating
 *  op on an aggregate parameter).  Without it the classifier sees only
 *  reads/pure; passing one ({@link aggregateOpResolver} over the enclosing
 *  context) unlocks the `mutating` tier. */
export function classifyDomainServiceTier(
  op: DomainServiceOperationIR,
  resolveAggOp?: AggregateOpResolver,
): DomainServiceTier {
  // The aggregate-typed parameters of this op — a `mutating` param-op call must
  // target one of these (mutation is on the PASSED-IN aggregates).
  const aggregateParams = new Map<string, string>(); // paramName -> aggregateName
  for (const p of op.params) {
    if (p.type.kind === "entity" && p.type.declKind === "aggregate")
      aggregateParams.set(p.name, p.type.name);
  }

  let reads = false;
  // Statement-level mutation is checked over the DEEP statement list: a service
  // body may branch, and an `assign` inside an `if` is the same write as one at
  // the top.  (`walkStmtsDeep` is the census-sanctioned traversal; the
  // EXPRESSION sweep below was already deep.)  The expression sweep stays over
  // the TOP-LEVEL statements — `walkStmtExprsDeep` already descends into nested
  // bodies, so running it per flattened entry would visit an `if`-nested
  // expression once per enclosing level.
  const deepBody: StmtIR[] = [];
  for (const top of op.body) walkStmtsDeep(top, (n) => deepBody.push(n));
  // A `this`-rooted write has no `this` on a service (the validator rejects it
  // via `loom.domain-service-no-mutation`), but the IR shape (assign/add/remove)
  // is still an unambiguous `mutating` signal — kept so the tier the
  // validator/emitters switch on agrees with the gate.
  if (deepBody.some((s) => WRITES_STATE[s.kind])) return "mutating";
  for (const stmt of op.body) {
    let mutates = false;
    walkStmtExprsDeep(stmt, (e: ExprIR) => {
      // A `repo-read` Call anywhere in the body marks the operation `reading`.
      // (A repository WRITE has no dedicated callKind — it is left
      // unresolved at lowering and caught by the validator's repo-write gate
      // off the AST shape.)
      if (e.kind === "call" && e.callKind === "repo-read") reads = true;
      // A `param.op(args)` call where `param` is an aggregate parameter and the
      // resolved aggregate operation mutates its own state ⇒ this service
      // mutates the passed-in aggregate (rev. 4 mutating tier).
      if (resolveAggOp && isParamOpMutation(e, aggregateParams, resolveAggOp)) {
        mutates = true;
      }
    });
    if (mutates) return "mutating";
  }
  return reads ? "reading" : "pure";
}

/** The aggregate PARAMETERS a `mutating` domain-service operation writes — the
 *  names of the entity params on which the body calls a mutating aggregate
 *  operation (`source.withdraw(amount)` ⇒ `{ "source" }`).  This is the precise
 *  mutation set the orchestrator must persist: a workflow that passes its loaded
 *  `s`/`d` aggregates into `Transfer.run(s, d, amount)` saves exactly the args
 *  bound to these params (domain-services.md rev. 4, the `mutating` tier; the
 *  orchestrator-owned commit).  Without a resolver the set is empty (the
 *  classifier can't see aggregate ops — never a false positive).  Same param-op
 *  recognition as {@link classifyDomainServiceTier}; a read-only arg is never
 *  included. */
export function mutatedParamNames(
  op: DomainServiceOperationIR,
  resolveAggOp: AggregateOpResolver,
): Set<string> {
  const aggregateParams = new Map<string, string>(); // paramName -> aggregateName
  for (const p of op.params) {
    if (p.type.kind === "entity" && p.type.declKind === "aggregate")
      aggregateParams.set(p.name, p.type.name);
  }
  const mutated = new Set<string>();
  for (const stmt of op.body) {
    walkStmtExprsDeep(stmt, (e: ExprIR) => {
      if (
        e.kind === "method-call" &&
        e.receiver.kind === "ref" &&
        e.receiver.refKind === "param" &&
        isParamOpMutation(e, aggregateParams, resolveAggOp)
      ) {
        mutated.add(e.receiver.name);
      }
    });
  }
  return mutated;
}

/** Is `e` a `param.op(args)` call that mutates a passed-in aggregate?  `param`
 *  must be a bare `ref` to an aggregate-typed parameter of this operation, and
 *  the resolved aggregate operation must write its own state
 *  ({@link isMutatingOperation}). */
function isParamOpMutation(
  e: ExprIR,
  aggregateParams: ReadonlyMap<string, string>,
  resolveAggOp: AggregateOpResolver,
): boolean {
  if (e.kind !== "method-call") return false;
  if (e.receiver.kind !== "ref" || e.receiver.refKind !== "param") return false;
  const aggName = aggregateParams.get(e.receiver.name);
  if (!aggName) return false;
  const target = resolveAggOp(aggName, e.member);
  return target !== undefined && isMutatingOperation(target);
}
