// Whether everything a handler calls and reads is protected on its own.
//
// Under `enforcement: denyByDefault` a routed handler says who may call it, or does
// nothing that is not guarded where it is declared: each operation, create, destroy and
// handler it calls carries a `requires`, and each read stands behind its read gate
// (docs/auth.md → "A handler without its own `requires`").
//
// The answer is the first thing that is NOT protected, and the rule is closed: a
// statement or call this module does not know to be guarded is unprotected.  A read
// counts only when its gate is among the `requires` that open the enriched body, so a
// reader enrichment gates nowhere (a workflow's instances in a command handler, an
// `exists`) is unprotected whatever its declaration says.
//
// The gate of a called thing counts only where it asks who is calling, and not through an
// input the handler fills in (`gate-inputs.ts`).
//
// `requires true` is a gate: the author's explicit word that the thing is open.

import { AUDIT_ENTRY_AGGREGATE } from "../../util/builtin-type-names.js";
import { findVerb } from "../../util/resource-verbs.js";
import { auditTrailGate, sameExpr } from "../enrich/policy-read-gates.js";
import type {
  BoundedContextIR,
  Bypassing,
  CommandHandlerIR,
  ExprIR,
  QueryHandlerIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { loweredFind, loweredProjectionQuery, loweredWorkflow } from "../types/lowered.js";
import { type Body, eachContextBody } from "../util/bodies.js";
import { canonicalDestroy, factoryCreate } from "../util/canonical-lifecycle.js";
import { handlerAction } from "../util/handler-action.js";
import { concretesBelow } from "../util/inheritance.js";
import { walkReachedExprs } from "../util/reached-exprs.js";
import { listReadFind } from "../util/read-gates.js";
import { walkExprDeep, walkStmtsDeep, walkWorkflowStmtChildren } from "../util/walk.js";
import { handlerFor, sentRecord } from "./command-bus.js";
import { type CallInputs, type GateFacts, gatesDecide, hasOwnGate } from "./gate-inputs.js";
import { lookupOp } from "./operation-lookup.js";
import { declaredHandler } from "./route-handler.js";

/** What leaves a handler unprotected.  `name` is the thing as the source spells it. */
export interface Unprotected {
  readonly kind: /** Called, and declares no `requires`. */
    | "operation"
    | "create"
    | "destroy"
    | "handler"
    | "workflow-start"
    /** Called inside an expression, where no gate of it runs. */
    | "operation-in-expression"
    /** Read, and no read gate of it runs ahead of the body. */
    | "read"
    | "projection"
    | "instances"
    | "resource"
    /** What no gate can stand before. */
    | "widened"
    | "emit"
    | "outside-call"
    | "other-principal"
    | "other-tenant"
    | "every-tenant"
    | "extern"
    /** It calls and reads nothing that is protected. */
    | "nothing"
    | "other";
  readonly name: string;
  /** It has a `requires`, which does not decide about the caller: none asks who is
   *  calling (`true`), or the one that asks reads this input, which the handler fills in. */
  readonly undecided?: true | string;
}

type Handler = CommandHandlerIR | QueryHandlerIR;
type Context = BoundedContextIR;

/** Where a handler's sends are followed. */
export interface ProtectionScope {
  readonly contexts: readonly Context[];
  /** The contexts an `auth: required` backend hosts under `denyByDefault`. */
  readonly guarded: ReadonlySet<string>;
  /** The handlers an api routes. */
  readonly routed: ReadonlySet<Handler>;
}

const isPublic = (op: { visibility: string } | null | undefined): boolean =>
  op?.visibility === "public";

const widens = (b: Bypassing | undefined): boolean =>
  b !== undefined && (b.bypassAll === true || (b.bypassCaps?.length ?? 0) > 0);

const pastSoftDeleteAlone = (b: Bypassing | undefined): boolean =>
  b?.bypassAll !== true && b?.bypassCaps?.length === 1 && b.bypassCaps[0] === "softDeletable";

/** How a handler is reached by a `send`; a routed one is reached by the caller. */
interface Sent {
  readonly from: readonly Handler[];
  /** The fields of its record that hold what the caller sent. */
  readonly fromCaller?: ReadonlySet<string>;
}

/** The first thing `handler` of `ctx` calls or reads that is not protected, or undefined
 *  when all of it is. */
export function firstUnprotected(
  handler: Handler,
  ctx: Context,
  scope: ProtectionScope,
  sent: Sent = { from: [] },
): Unprotected | undefined {
  if (handler.extern) return { kind: "extern", name: handler.name };
  const path = [...sent.from, handler];
  return new HandlerWalk(handler, ctx, scope, path, sent.fromCaller).first();
}

class HandlerWalk {
  private found: Unprotected | undefined;
  /** The body does something a gate stands before. */
  private guarded = false;
  private leading: readonly ExprIR[] = [];
  private readonly followed = new Set<unknown>();

  constructor(
    private readonly handler: Handler,
    private readonly ctx: Context,
    private readonly scope: ProtectionScope,
    private readonly path: readonly Handler[],
    private readonly fromCaller: ReadonlySet<string> | undefined,
  ) {}

  first(): Unprotected | undefined {
    const bodies: Body[] = [];
    eachContextBody(this.ctx, {}, (b) => {
      if (b.decl === this.handler) bodies.push(b);
    });
    for (const b of bodies) {
      if (b.form !== "workflow") continue;
      const end = b.stmts.findIndex((s) => s.kind !== "requires");
      this.leading = (end < 0 ? b.stmts : b.stmts.slice(0, end)).flatMap((s) =>
        s.kind === "requires" ? [s.expr] : [],
      );
    }
    for (const b of bodies) {
      if (b.form === "workflow") for (const s of b.stmts) this.statement(s);
      else if (b.form === "expr") this.expression(b.expr);
      else this.miss("other", this.handler.name);
    }
    if (this.found) return this.found;
    return this.guarded ? undefined : { kind: "nothing", name: this.handler.name };
  }

  private miss(kind: Unprotected["kind"], name: string): void {
    this.found ??= { kind, name };
  }

  private need(holds: boolean, kind: Unprotected["kind"], name: string): void {
    if (holds) this.guarded = true;
    else this.miss(kind, name);
  }

  /** The gates of a called `body` decide about the caller. */
  private gated(
    body: readonly GateFacts[] | undefined,
    inputs: CallInputs,
    kind: Unprotected["kind"],
    name: string,
  ): void {
    const answer = body ? gatesDecide(body, inputs) : undefined;
    if (answer?.kind === "filled") this.found ??= { kind, name, undecided: answer.input };
    else if (answer?.kind === "blind") this.found ??= { kind, name, undecided: true };
    else this.need(answer?.kind === "holds", kind, name);
  }

  /** `value` is a field of the handler's record as the caller sent it. */
  private handsOn(value: ExprIR | undefined): boolean {
    if (value?.kind !== "member" || value.receiver.kind !== "ref") return false;
    const on = value.receiver;
    return (
      on.refKind === "param" &&
      this.handler.params.some((p) => p.name === on.name) &&
      (this.fromCaller === undefined || this.fromCaller.has(value.member))
    );
  }

  private handedOn(
    fields: readonly { name: string; value: ExprIR | undefined }[],
  ): ReadonlySet<string> {
    return new Set(fields.filter((f) => this.handsOn(f.value)).map((f) => f.name));
  }

  /** `gate` runs before anything else the body does. */
  private leads(gate: ExprIR | undefined): boolean {
    return gate !== undefined && this.leading.some((e) => sameExpr(e, gate));
  }

  /** A read of `name`'s rows.  An abstract base answers every subtype's. */
  private read(name: string): void {
    const agg = this.ctx.aggregates.find((a) => a.name === name);
    const rows = agg?.isAbstract ? concretesBelow(name, this.ctx.aggregates) : agg ? [agg] : [];
    const gated = rows.every((a) => {
      const all = listReadFind(this.ctx.repositories.find((r) => r.aggregateName === a.name));
      // A built-in's deny gate is its posture; another aggregate's stands for the
      // `policy` line its author has not written.
      if (!all || (all.defaultDenied && !a.builtin)) return false;
      return this.leads(loweredFind(all).requires);
    });
    this.need(rows.length > 0 && gated, "read", name);
  }

  /** A widened read or create of `name` passes its capability filters by. */
  private narrow(name: string, ...stances: (Bypassing | undefined)[]): void {
    if (stances.some(widens)) this.miss("widened", name);
  }

  /** What the criterion or retrieval a read of `name` runs looks at beside it. */
  private query(name: string, ref: { retrievalName?: string; synthCriterion?: { name: string } }) {
    const criterion = this.ctx.criteria.find((c) => c.name === ref.synthCriterion?.name);
    const retrieval = this.ctx.retrievals.find((r) => r.name === ref.retrievalName);
    eachContextBody(this.ctx, {}, (b) => {
      if (b.form === "expr" && (b.decl === criterion || b.decl === retrieval))
        this.expression(b.expr);
    });
    this.narrow(name, retrieval);
  }

  private statement(s: WorkflowStmtIR): void {
    if (this.found) return;
    switch (s.kind) {
      // A gate enrichment put here (the handler has none of its own).
      case "requires":
        return;
      case "precondition":
      case "expr-let":
      case "if":
      case "variant-match":
      case "not-found":
      case "fail":
      // The call itself is an expression of the statement.
      case "resource-call":
      case "domain-service-call":
        break;
      case "emit":
        this.miss("emit", s.eventName);
        break;
      case "factory-let": {
        this.narrow(s.aggName, s);
        const create = factoryCreate(this.ctx.aggregates.find((a) => a.name === s.aggName));
        const takes = create?.params.map((p) => p.name) ?? [];
        const fromCaller = this.handedOn(s.fields);
        const inputs: CallInputs = { takes, fromCaller, routed: isPublic(create) };
        this.gated(create?.statements, inputs, "create", s.aggName);
        break;
      }
      case "op-call": {
        const op = lookupOp(this.ctx, s.aggName, s.op);
        const takes = op?.params.map((p) => p.name) ?? [];
        const fromCaller = this.handedOn(takes.map((name, i) => ({ name, value: s.args[i] })));
        this.gated(
          op?.statements,
          { takes, fromCaller, routed: isPublic(op) },
          "operation",
          `${s.aggName}.${s.op}`,
        );
        break;
      }
      case "repo-delete": {
        const destroy = canonicalDestroy(this.ctx.aggregates.find((a) => a.name === s.aggName));
        const takes = destroy?.params.map((p) => p.name) ?? [];
        const inputs: CallInputs = { takes, fromCaller: new Set(), routed: isPublic(destroy) };
        this.gated(destroy?.statements, inputs, "destroy", s.aggName);
        break;
      }
      case "repo-let":
        // The load of a handler that is one write is that write's, whose gates decide it
        // as they decide the aggregate's own route; it may reach a soft-deleted row
        // (`restore`), and passes no other filter by.
        if (this.isOneWrite() && pastSoftDeleteAlone(s.bypassRead)) break;
        this.narrow(s.aggName, s.key, s.bypassRead);
        if (!this.isOneWrite()) this.read(s.aggName);
        this.query(s.aggName, s);
        break;
      case "repo-run":
        this.narrow(s.aggName, s);
        this.read(s.aggName);
        this.query(s.aggName, s);
        break;
      case "if-let":
        if (s.op !== "bound") {
          this.narrow(s.aggName, s.key, s.bypassRead);
          this.read(s.aggName);
          this.query(s.aggName, s);
        }
        break;
      case "event-stream-let":
        this.read(s.aggName);
        break;
      case "history-let": {
        // A row's trail is a read of the row and of the audit store.
        this.read(s.aggName);
        const trail = auditTrailGate(this.ctx.aggregates, this.ctx.policyReadGates);
        if (trail) this.need(this.leads(trail), "read", AUDIT_ENTRY_AGGREGATE);
        break;
      }
      case "projection-let": {
        const query = this.ctx.projections.find((p) => p.name === s.projectionName)?.query;
        const gate = query && loweredProjectionQuery(query).requires;
        this.need(this.leads(gate), "projection", s.projectionName);
        break;
      }
      case "instance-let": {
        const wf = this.ctx.workflows.find((w) => w.name === s.workflowName);
        const gate = wf && loweredWorkflow(wf).instanceReadGate;
        this.need(this.leads(gate), "instances", s.workflowName);
        break;
      }
      case "for-each":
        if (s.over === "tenants") this.miss("every-tenant", s.varAggName);
        break;
      case "send":
        this.send(s);
        break;
      // The gates in the block are judged for another principal, or in another tenant
      // than the one the caller was admitted in.
      case "with-user":
        if (s.principal.kind === "service") this.miss("other-principal", s.principal.name);
        break;
      case "with-tenant":
        this.miss("other-tenant", "currentTenant");
        break;
      case "assign":
        this.miss("other", s.target.segments.join("."));
        break;
      default: {
        const _exhaustive: never = s;
        void _exhaustive;
        this.miss("other", this.handler.name);
      }
    }
    walkWorkflowStmtChildren(s, {
      expr: (e) => this.expression(e),
      workflowStmt: (c) => this.statement(c),
    });
  }

  private isOneWrite(): boolean {
    const action = handlerAction(this.handler, this.ctx);
    return action?.kind === "operation" || action?.kind === "destroy";
  }

  /** A sent record runs its handler for the same caller. */
  private send({ context, record, fields }: Extract<WorkflowStmtIR, { kind: "send" }>): void {
    const home = this.scope.contexts.find((c) => c.name === context);
    const caught = home && handlerFor(home, record)?.handler;
    if (!home || !caught || !this.scope.guarded.has(context)) {
      this.miss("handler", `${context}.${record}`);
      return;
    }
    if (caught.form === "workflow-create") {
      const create = home.workflows
        .find((w) => w.name === caught.workflow)
        ?.creates.find((c) => c.triggerKind === "command" && (c.name ?? "create") === caught.name);
      const takes = create?.params.map((p) => p.name) ?? [];
      const inputs: CallInputs = { takes, fromCaller: this.handedOn(fields), routed: false };
      this.gated(create?.statements, inputs, "workflow-start", `${context}.${caught.workflow}`);
      return;
    }
    const target = declaredHandler(caught.name, home)?.handler;
    const fromCaller = this.handedOn(fields);
    const inputs: CallInputs = {
      takes: (sentRecord(home, record)?.fields ?? fields).map((f) => f.name),
      fromCaller,
      routed: target !== undefined && this.scope.routed.has(target),
      record: new Set(target?.params.map((p) => p.name)),
    };
    if (target && hasOwnGate(target.statements)) {
      this.gated(target.statements, inputs, "handler", `${context}.${caught.name}`);
      return;
    }
    if (!target || this.path.includes(target)) {
      this.miss("handler", `${context}.${caught.name}`);
      return;
    }
    const inner = firstUnprotected(target, home, this.scope, { from: this.path, fromCaller });
    if (!inner) this.guarded = true;
    else if (inner.kind === "nothing" || inner.kind === "extern")
      this.miss("handler", `${context}.${caught.name}`);
    else this.found ??= inner;
  }

  private expression(top: ExprIR): void {
    // `can o.op()` answers whether the operation's own gates admit the caller, so the
    // rows those gates look at are not read by the handler.
    const asked = new Set<ExprIR>();
    const bare = (t: TypeIR): TypeIR => (t.kind === "optional" ? bare(t.inner) : t);
    const visit = (e: ExprIR): void => {
      switch (e.kind) {
        case "call":
          this.call(e);
          return;
        case "paren":
          if (e.can) walkExprDeep(e.inner, (x) => asked.add(x));
          return;
        case "exists":
          if (asked.has(e)) return;
          if (e.ignoring) this.miss("widened", e.aggregate);
          if (e.context !== undefined && e.context !== this.ctx.name)
            this.miss("read", `${e.context}.${e.aggregate}`);
          this.read(e.aggregate);
          return;
        // A field read through a reference is a read of the row it names.
        case "member": {
          const on = bare(e.receiverType);
          if (on.kind === "id" && !asked.has(e)) this.read(on.targetName);
          return;
        }
        case "method-call": {
          const on = bare(e.receiverType);
          if (on.kind === "entity" && lookupOp(this.ctx, on.name, e.member))
            this.miss("operation-in-expression", `${on.name}.${e.member}`);
          return;
        }
        case "ref":
          if (e.refKind === "unknown") this.miss("other", e.name);
          return;
        // These hold no read and no call of their own; the walk visits what is in them.
        case "literal":
        case "this":
        case "id":
        case "lambda":
        case "new":
        case "object":
        case "list":
        case "unary":
        case "coalesce":
        case "binary":
        case "ternary":
        case "convert":
        case "duration":
        case "i18nFormat":
        case "modelText":
        case "match":
          return;
        case "action-ref":
        case "authz-filter":
          this.miss("other", this.handler.name);
          return;
        default: {
          const _exhaustive: never = e;
          void _exhaustive;
          this.miss("other", this.handler.name);
        }
      }
    };
    walkReachedExprs(top, { functions: [] }, visit, this.ctx);
  }

  private call(e: Extract<ExprIR, { kind: "call" }>): void {
    switch (e.callKind) {
      case "function":
      case "workflow-fn":
      case "action":
      case "free":
      case "value-object-ctor": {
        // A criterion named inside another one is a predicate of its own.
        const criterion = this.ctx.criteria.find((c) => c.name === e.name);
        if (criterion && !this.followed.has(criterion)) {
          this.followed.add(criterion);
          this.query(e.name, { synthCriterion: criterion });
        }
        return;
      }
      case "domain-service": {
        // `walkReachedExprs` follows the operation's expressions.
        const { service, op } = e.serviceRef;
        const decl = this.ctx.domainServices
          .find((d) => d.name === service)
          ?.operations.find((o) => o.name === op);
        if (!decl) this.miss("outside-call", `${service}.${op}`);
        eachContextBody(this.ctx, {}, (b) => {
          if (b.decl !== decl || b.form !== "stmts") return;
          for (const s of b.stmts)
            walkStmtsDeep(s, (x) => {
              if (x.kind === "emit") this.miss("emit", x.eventName);
            });
        });
        return;
      }
      case "repo-read": {
        const r = e.repoRead;
        this.narrow(r.aggregate, r, r.key, r.bypassRead);
        this.read(r.aggregate);
        this.query(r.aggregate, r);
        return;
      }
      case "resource-op": {
        const r = e.resourceOp;
        const gate = this.ctx.policyReadGates?.find((g) => g.aggregate === r.resourceName)?.gate;
        if (findVerb(r.resourceKind, r.verb)?.effect !== false)
          this.miss("outside-call", `${r.resourceName}.${r.verb}`);
        else this.need(this.leads(gate), "resource", r.resourceName);
        return;
      }
      case "remote-api-op":
        this.miss("outside-call", `${e.remoteApiOp.resourceName}.${e.name}`);
        return;
      case "port-op":
        this.miss("outside-call", `${e.portRef.port}.${e.portRef.op}`);
        return;
      case "private-operation":
      case "part-operation":
        this.miss("operation-in-expression", e.name);
        return;
      case "page-api-op":
      case "store-action":
        this.miss("other", e.name);
        return;
      default: {
        const _exhaustive: never = e;
        void _exhaustive;
        this.miss("other", this.handler.name);
      }
    }
  }
}
