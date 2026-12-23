// -------------------------------------------------------------------------
// Domain-service body checks — the no-infra contract, rev. 4 tiers.
// (domain-services.md).
//
// A `domainService` operation falls into a tier DERIVED from its body
// (`classifyDomainServiceTier` — never a stamped field):
//
//   - `pure`     — no infrastructure (the pure-calculator floor).
//   - `reading`  — runs READ-ONLY repository queries (`Accounts.byHolder(h)`,
//                  `Repo.find/findAll/run`), lowered to a `repo-read` Call.
//                  Reads are ALLOWED; writes / commits stay forbidden.
//   - `mutating` — mutates the aggregates the orchestrator PASSES IN, by
//                  calling a MUTATING operation on an aggregate PARAMETER
//                  (`src.withdraw(amount)`).  ALLOWED: a domain
//                  service has no `this`, so the param-op call — a `method-call`
//                  whose receiver is an aggregate param — is the legitimate
//                  mutating mechanism; it never reaches the `no-mutation` gate
//                  below (that fires only on a `this`-rooted assign/add/remove
//                  STATEMENT, which has no `this` to write).  The orchestrator
//                  (workflow) loads the params and owns the single commit.
//
// What this leaf enforces:
//
//   - `emit`                              → loom.domain-service-no-emit
//   - `assign` / `add` / `remove`         → loom.domain-service-no-mutation
//     (a domain service has no `this`; a `this`-rooted write is a hard error —
//      this is STILL rejected.  Mutating a passed-in aggregate via its OWN
//      operation, `param.op(...)`, is a `method-call`, not an assign/add/remove
//      STATEMENT, so it is NOT caught here — that's the allowed mutating tier.)
//   - a repository WRITE call (save/insert/update/delete/add/remove/commit)
//                                         → loom.domain-service-no-repo-write
//     (repository READS — find/findAll/run/named-find — are ALLOWED:
//      they lower to a `repo-read` Call and never reach this `method-call`
//      gate, the `reading` tier)
//   - a call whose receiver names a `workflow` in the context
//                                         → loom.domain-service-no-workflow-start
//   - a `reading`/`mutating` domain service called from an aggregate
//     operation/create/destroy
//                                         → loom.domain-service-infra-call-from-aggregate
//     (pure services are exempt — they carry no infrastructure)
//   - a body naming a repository that belongs to ANOTHER context
//                                         → loom.domain-service-cross-context-read
//     (see the CROSS-CONTEXT READS header note below)
//
// Plus the anemic-domain WARNING when every operation takes exactly one
// aggregate-typed parameter (loom.domain-service-single-aggregate).
//
// `extern`/`api`-call rejection rides a future target-resolution slice.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { isRepoWriteName } from "../../../util/repository-contract.js";
import type {
  BoundedContextIR,
  DomainServiceIR,
  DomainServiceOperationIR,
  ExprIR,
  ParamIR,
  StmtIR,
} from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { aggregateOpResolver, classifyDomainServiceTier } from "../../util/domain-service-tier.js";
import { operationGates } from "../../util/op-gates.js";
import { walkExprDeep, walkStmtExprsDeep, walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { foreignRepositoryOwners } from "./shared.js";

export function validateDomainServices(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  allCtxs: readonly BoundedContextIR[],
): void {
  const repoNames = new Set(ctx.repositories.map((r) => r.name));
  const workflowNames = new Set(ctx.workflows.map((w) => w.name));
  const foreignRepos = foreignRepositoryOwners(ctx, allCtxs);
  const bodies = new Map<DomainServiceOperationIR, readonly StmtIR[]>();
  eachContextBody(ctx, {}, (b) => {
    if (b.kind === "domain-service" && b.form === "stmts") bodies.set(b.decl, b.stmts);
  });
  for (const svc of ctx.domainServices) {
    for (const op of svc.operations) {
      const stmts = bodies.get(op) ?? [];
      checkOperationBody(ctx, svc, op, stmts, repoNames, workflowNames, diags);
      checkPrincipalFree(ctx, svc, op, stmts, diags);
      checkGatedOperationCalls(ctx, svc, op, stmts, diags);
      checkCrossContextRepoReads(ctx, svc, op, stmts, foreignRepos, diags);
    }
    checkAnemic(ctx, svc, diags);
  }
  // The infra-call gate is a cross-declaration check — it needs the set of
  // NON-pure services, then a scan of every aggregate body for a call
  // into one.  Run it once per context after the per-service checks.
  checkInfraCallsFromAggregates(ctx, diags);
}

function checkOperationBody(
  ctx: BoundedContextIR,
  svc: DomainServiceIR,
  op: DomainServiceOperationIR,
  body: readonly StmtIR[],
  repoNames: ReadonlySet<string>,
  workflowNames: ReadonlySet<string>,
  diags: LoomDiagnostic[],
): void {
  const source = `${ctx.name}/${svc.name}.${op.name}`;
  const where = `domainService '${svc.name}' operation '${op.name}'`;
  // Statement-level infra: emit + this-rooted writes.  DEEP, not one level —
  // a `function`-style pure service body may branch, and an `emit` or a
  // `this`-rooted write inside an `if` branch violates the rule exactly as much
  // as the same statement at the top of the body, yet the top-level-only scan
  // accepted it in silence.  (`walkStmtsDeep` is the census-sanctioned
  // traversal; the EXPRESSION scan below was already deep, so only the
  // statement channel was short — the same asymmetry
  // `loom.function-block-impure` fixed in `structural-checks.ts`.)
  const deepBody: StmtIR[] = [];
  for (const top of body) walkStmtsDeep(top, (n) => deepBody.push(n));
  for (const stmt of deepBody) {
    switch (stmt.kind) {
      case "emit":
        diags.push({
          severity: "error",
          code: "loom.domain-service-no-emit",
          message: diagMessage("loom.domain-service-no-emit", { where, eventName: stmt.eventName }),
          source,
        });
        break;
      case "assign":
      case "add":
      case "remove":
        diags.push({
          severity: "error",
          code: "loom.domain-service-no-mutation",
          message: diagMessage("loom.domain-service-no-mutation", {
            where,
            segments: stmt.target.segments.join("."),
            kind: assignVerb(stmt.kind),
          }),
          source,
        });
        break;
      // Legitimate in a pure/reading service body: guards, bindings, the
      // trailing expression, `return`, a self-call, and the two branch
      // statements whose bodies `walkStmtsDeep` already flattened into this
      // list.  Named rather than left to a fall-through so a new `StmtIR` kind
      // is a `tsc` error and someone rules on it.
      case "precondition":
      case "requires":
      case "let":
      case "expression":
      case "return":
      case "call":
      case "append":
      case "if":
      case "variant-match":
        break;
      default: {
        const _exhaustive: never = stmt;
        void _exhaustive;
      }
    }
  }
  for (const stmt of body) {
    // Expression-level infra:
    //   - a repository WRITE call (`Accounts.save(x)`) — a `method-call` whose
    //     receiver names a repository and whose member is a write verb.  READS
    //     are not seen here: a recognised repository read lowers to a `repo-read`
    //     Call, not a `method-call`, so it never reaches this gate (the
    //     `reading` tier).
    //   - a call whose receiver names a `workflow` (starting the application
    //     layer from the domain layer).
    forEachStmtExpr(stmt, (e) => {
      const recvName = callReceiverName(e);
      if (!recvName) return;
      if (repoNames.has(recvName)) {
        // Only a WRITE method is rejected — reads are allowed (and have already
        // been lowered to `repo-read` Calls, so a `method-call` on a repo here
        // is either a write verb or an unknown one; gate on the write verbs).
        if (e.kind === "method-call" && isRepoWriteName(e.member)) {
          diags.push({
            severity: "error",
            code: "loom.domain-service-no-repo-write",
            message: diagMessage("loom.domain-service-no-repo-write", {
              where,
              recvName,
              member: e.member,
            }),
            source,
          });
        } else if (e.kind === "method-call") {
          // A NON-write call on an own-context repository that is STILL a
          // `method-call` here did not lower to a `repo-read` — the detector
          // (`matchRepoRead`) requires the call to be the WHOLE chain
          // (`suffixes.length === 1`), so a read used as a MEMBER RECEIVER
          // (`Accounts.byHolder(h).balance.amount`) never matches.
          //
          // The consequences are the cross-context gate's three, verbatim:
          // `classifyDomainServiceTier` sees no `repo-read` and types the
          // service `pure`, no backend threads a read port in, and every
          // backend renders the bare source name — node `Accounts.byHolder(h)`
          // (TS2304), dotnet `Accounts.ByHolder(h)` (CS0103), java "cannot find
          // symbol", python F821 with no port param at all, and elixir
          // `accounts.by_holder(h).balance` which is not valid Elixir AND
          // splits ONE domainService across two modules (the `let`-bound
          // sibling lands in the reading-tier context module).  The
          // `let`-bound spelling two lines away is threaded correctly, which is
          // what makes this silent rather than obviously broken.
          diags.push({
            severity: "error",
            code: "loom.domain-service-read-unsupported",
            message: diagMessage("loom.domain-service-read-unsupported", {
              where,
              recvName,
              member: e.member,
            }),
            source,
          });
        }
      } else if (workflowNames.has(recvName)) {
        diags.push({
          severity: "error",
          code: "loom.domain-service-no-workflow-start",
          message: diagMessage("loom.domain-service-no-workflow-start", { where, recvName }),
          source,
        });
      }
    });
  }
}

// ---------------------------------------------------------------------------
// CROSS-CONTEXT READS — `loom.domain-service-cross-context-read`.
//
// The `reading` tier is scoped to the service's OWN context, and nothing said
// so.  `lowerDomainService` indexes `serviceRepos` from `env.ctx.members`
// alone, so a body naming a repository of ANOTHER context can never lower to a
// `repo-read` Call: it stays a `method-call` on a `ref` with
// `refKind: "unknown"`.  That has three consequences, all silent:
//
//   1. `classifyDomainServiceTier` sees no `repo-read` and calls the op `pure`,
//   2. `readReposForOperation` yields no port, so no backend threads a
//      repository handle in, and
//   3. every backend renders the unresolved receiver verbatim.
//
// Re-verified 2026-08-23 on a two-context system (`context A`'s
// `domainService Naming { operation isFree(r: string): bool { return
// Customers.byName(r) == null } }` reading `context B`'s `Customers`) —
// `ddd parse` reports ZERO diagnostics and all five backends emit a dangling
// identifier:
//
//   TS     — `domain/services.ts`: `return Customers.byName(r) === null;`
//            in a file importing nothing → TS2304.
//   .NET   — `Domain/Services/Naming.cs`: `Customers.ByName(r)` → CS0103.
//   Java   — `<context>/domain/Naming.java`: `Customers.byName(r)`
//            → "cannot find symbol".
//   Python — `app/<context>/domain.py`: `Customers.by_name(r)`
//            → NameError / F821.
//   Phoenix— `lib/<app>/domain/services/naming.ex`:
//            `is_nil(customers.by_name(r))` → "undefined variable customers"
//            (the ref is snake-cased into a local that was never bound).
//
// So this is one MODEL-level shape that no backend supports, not five
// per-backend gaps — the same call the repo's parity policy makes for
// `loom.resource-op-outside-workflow` (#2618): reject at the source rather
// than let five emitters fail five different silent ways.
//
// SCOPE.  The gate keys on a bare `ref` that (a) did not resolve
// (`refKind: "unknown"`, so a param/local shadowing the name is never flagged)
// and (b) names a repository declared in some OTHER context of the model —
// never one this context declares, so a same-name repository in the service's
// own context keeps resolving locally and is untouched.  Both read and write
// verbs are caught: the sibling `loom.domain-service-no-repo-write` gate is
// context-LOCAL (it keys on `ctx.repositories`), so a cross-context
// `Customers.save(x)` reaches only this one.
//
// NOT in scope: an unresolved receiver that names nothing at all
// (`Ghost.foo(r)`) is equally silent today, but it is a general
// unresolved-name hole across every body kind, not the domain-service context
// boundary this gate describes.
// ---------------------------------------------------------------------------

// `foreignRepositoryOwners` (repository name → the OTHER context that declares
// it) lives in `shared.ts`: the workflow-body twin of this gate,
// `loom.workflow-cross-context-repository`, keys on exactly the same map, and a
// second copy would drift.

/** `loom.domain-service-cross-context-read` — see the header note above. */
function checkCrossContextRepoReads(
  ctx: BoundedContextIR,
  svc: DomainServiceIR,
  op: DomainServiceOperationIR,
  body: readonly StmtIR[],
  foreignRepos: ReadonlyMap<string, string>,
  diags: LoomDiagnostic[],
): void {
  if (foreignRepos.size === 0) return;
  const where = `domainService '${svc.name}' operation '${op.name}'`;
  const source = `${ctx.name}/${svc.name}.${op.name}`;
  // One diagnostic per repository, not per mention — a body reading the same
  // foreign repository twice states the same boundary problem once.
  const flagged = new Set<string>();
  for (const stmt of body) {
    forEachStmtExpr(stmt, (e) => {
      if (e.kind !== "ref" || e.refKind !== "unknown") return;
      const otherContext = foreignRepos.get(e.name);
      if (!otherContext || flagged.has(e.name)) return;
      flagged.add(e.name);
      diags.push({
        severity: "error",
        code: "loom.domain-service-cross-context-read",
        message: diagMessage("loom.domain-service-cross-context-read", {
          where,
          recvName: e.name,
          ownContext: ctx.name,
          otherContext,
        }),
        source,
      });
    });
  }
}

/** `loom.domain-service-gated-operation` — a service calls an aggregate
 *  operation that carries a `requires` (its own, a `policy { write X }` rule or
 *  a mask's write gate).  An operation's gates run at the call site, not in the
 *  domain method (`callGates`), and a service is handed no principal to run
 *  them with, so the call would change the row for a caller the operation
 *  refuses. */
function checkGatedOperationCalls(
  ctx: BoundedContextIR,
  svc: DomainServiceIR,
  op: DomainServiceOperationIR,
  body: readonly StmtIR[],
  diags: LoomDiagnostic[],
): void {
  const resolveAggOp = aggregateOpResolver(ctx);
  const reported = new Set<string>();
  for (const stmt of body) {
    forEachStmtExpr(stmt, (e) => {
      if (e.kind !== "method-call" || e.receiverType.kind !== "entity") return;
      const aggName = e.receiverType.name;
      const target = resolveAggOp(aggName, e.member);
      if (!target) return;
      const gate = operationGates(target).find(
        (g) => !(g.expr.kind === "literal" && g.expr.value === "true"),
      );
      const call = `${aggName}.${e.member}`;
      if (!gate || reported.has(call)) return;
      reported.add(call);
      diags.push({
        severity: "error",
        code: "loom.domain-service-gated-operation",
        message: diagMessage("loom.domain-service-gated-operation", {
          where: `domainService '${svc.name}' operation '${op.name}'`,
          call,
          gate: gate.source,
        }),
        source: `${ctx.name}/${svc.name}.${op.name}`,
        origin: ctx.origin,
      });
    });
  }
}

/** `loom.domain-service-infra-call-from-aggregate` — a `reading` (or
 *  `mutating`) domain service runs infrastructure (a repository read / a write),
 *  so it must be orchestrated by the application layer (workflow / command
 *  handler), never called from inside an aggregate `operation`/`create`/`destroy`
 *  body.  PURE services are exempt (no infrastructure).  The
 *  closest analog is the UI mutating-command gate (`ui-checks.ts`
 *  `checkMissingEffectMarker`). */
function checkInfraCallsFromAggregates(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // The set of NON-pure (reading/mutating) services in this context — only a
  // call into one of these is gated.  Resolving the tier needs the aggregate-op
  // resolver so a `mutating` service (calls `param.op(...)` on a passed-in
  // aggregate) is recognised as non-pure — otherwise it would be misclassified
  // `pure` and wrongly admitted inside aggregate bodies.
  const resolveAggOp = aggregateOpResolver(ctx);
  const nonPure = new Set<string>();
  for (const svc of ctx.domainServices) {
    if (svc.operations.some((op) => classifyDomainServiceTier(op, resolveAggOp) !== "pure")) {
      nonPure.add(svc.name);
    }
  }
  if (nonPure.size === 0) return;

  const flag = (where: string, source: string, call: Extract<ExprIR, { kind: "call" }>): void => {
    const ref = call.callKind === "domain-service" ? call.serviceRef : undefined;
    if (!ref || !nonPure.has(ref.service)) return;
    diags.push({
      severity: "error",
      code: "loom.domain-service-infra-call-from-aggregate",
      message: diagMessage("loom.domain-service-infra-call-from-aggregate", {
        where,
        service: ref.service,
        op: ref.op,
      }),
      source,
    });
  };

  eachContextBody(
    ctx,
    { test: "a test calls the service from the test, not from the aggregate" },
    (b) => {
      const agg = b.aggregate;
      if (!agg) return;
      const exprs: ExprIR[] = [];
      if (b.form === "expr") walkExprDeep(b.expr, (e) => exprs.push(e));
      else if (b.form === "stmts")
        for (const s of b.stmts) forEachStmtExpr(s, (e) => exprs.push(e));
      const member = b.member;
      const entry = b.kind === "operation" || b.kind === "create" || b.kind === "destroy";
      const where = entry
        ? `aggregate '${agg.name}' operation '${member}'`
        : member
          ? `aggregate '${agg.name}' ${b.kind} '${member}'`
          : `aggregate '${agg.name}' ${b.kind}`;
      const source = entry ? `${ctx.name}/${agg.name}.${member}` : b.source;
      for (const e of exprs) if (e.kind === "call") flag(where, source, e);
    },
  );
}

/** `loom.domain-service.single-aggregate` — soft warning when every
 *  operation takes exactly one aggregate-typed parameter (the behaviour
 *  could be an `operation` on that aggregate instead). */
function checkAnemic(ctx: BoundedContextIR, svc: DomainServiceIR, diags: LoomDiagnostic[]): void {
  if (svc.operations.length === 0) return;
  const everyOpSingleAggregate = svc.operations.every(
    (op) => op.params.length === 1 && isAggregateParam(op.params[0]!),
  );
  if (!everyOpSingleAggregate) return;
  diags.push({
    severity: "warning",
    code: "loom.domain-service-single-aggregate",
    message: diagMessage("loom.domain-service-single-aggregate", { name: svc.name }),
    source: `${ctx.name}/${svc.name}`,
    origin: ctx.origin,
  });
}

function isAggregateParam(p: ParamIR): boolean {
  return p.type.kind === "entity";
}

function assignVerb(kind: "assign" | "add" | "remove"): string {
  return kind === "assign" ? ":= ..." : kind === "add" ? "+= ..." : "-= ...";
}

/** When `e` is a `method-call` whose receiver is a bare `ref`, return that
 *  receiver's name (so a use of a repository / workflow by name can be
 *  detected); otherwise undefined. */
function callReceiverName(e: ExprIR): string | undefined {
  if (e.kind === "method-call" && e.receiver.kind === "ref") return e.receiver.name;
  return undefined;
}

/** Visit every sub-expression reachable from a statement.
 *
 *  Rides `walkStmtExprsDeep` (M-T6.50 class, wave-2 packet 2.3): the switch
 *  this replaced had no `variant-match` arm, so a domain-service call nested
 *  in an arm/else body was invisible to every check that scans a body via
 *  this function. */
function forEachStmtExpr(stmt: StmtIR, visit: (e: ExprIR) => void): void {
  walkStmtExprsDeep(stmt, visit);
}

/** A domain service is stateless: it never sees the principal.  A read of
 *  `currentUser` / `organizationContext` (both lower to a `current-user` ref)
 *  would need a principal the service is never handed — every backend renders
 *  it unbound.  An authorization gate belongs to the calling operation or
 *  workflow; a principal attribute the calculation needs is a parameter. */
function checkPrincipalFree(
  ctx: BoundedContextIR,
  svc: DomainServiceIR,
  op: DomainServiceOperationIR,
  body: readonly StmtIR[],
  diags: LoomDiagnostic[],
): void {
  let principal = false;
  for (const stmt of body) {
    walkStmtExprsDeep(stmt, (e) => {
      if (e.kind === "ref" && e.refKind === "current-user") principal = true;
    });
  }
  if (!principal) return;
  diags.push({
    severity: "error",
    code: "loom.domain-service-no-principal",
    message: diagMessage("loom.domain-service-no-principal", {
      where: `domainService '${svc.name}' operation '${op.name}'`,
    }),
    source: `${ctx.name}/${svc.name}.${op.name}`,
  });
}
