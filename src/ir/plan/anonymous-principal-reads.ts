// What the routes answered without sign-in read off the principal.
//
// On an `auth: required` deployable the plan's anonymous routes
// (`anonymousRoutes`, `entry-surface.ts`) answer a caller who presents no token,
// so there may be no principal there.  A handler body may read `currentUser`
// behind a test that it is not null (`src/ir/util/principal-presence.ts`), on a
// route that knows a signed-in caller (`optionalSignInRoutes`).  Any other read
// on such a route fails for a visitor: an operation body, an `observe` block, a
// server-evaluated default, a row filter on a read, a projection's query, and a
// claim stamped into a required id.  This follows each route to the places it
// runs.
//
// What the reference backend serves without a principal is not listed: a
// `mask unless` read redacts the field, a bare `currentUser` stamp takes the
// system actor, an update stamp keeps the stored value, and a claim stamped
// into any other field leaves it at its create default.

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  OperationIR,
  ProjectionIR,
  StmtIR,
  SystemIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { aggregateArg } from "../types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../util/canonical-lifecycle.js";
import {
  leavesPrincipalPresent,
  namesPrincipal,
  untestedPrincipalReads,
  untestedPrincipalReadsInWorkflowStmt,
} from "../util/principal-presence.js";
import { callerStatements } from "../util/run-as.js";
import { tenantField } from "../util/tenant-field.js";
import { isTenantData } from "../util/tenant-stance.js";
import { walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { needsCaller } from "./caller-reads.js";
import { handlerFor } from "./command-bus.js";
import {
  anonymousRoutes,
  type Entry,
  entrySurface,
  optionalSignInRoutes,
  requiresSignIn,
} from "./entry-surface.js";
import { observersOf } from "./observers.js";
import { projectionReadTargets } from "./route-scope.js";
import { type ReadBypass, rowScopeRestrictions } from "./row-scope.js";
import { serverDefaultedFields } from "./server-default.js";
import { workflowBodyReads } from "./tenant-scope.js";

/** A place a route reaches, and the context it is declared in. */
interface Site {
  readonly site: string;
  readonly context: BoundedContextIR;
}

/** Everything one route runs in `ctx` that reads the principal, as named places. */
class RouteReads {
  constructor(
    private readonly ctx: BoundedContextIR,
    private readonly sys: SystemIR,
    /** The route knows a caller who presents a token, so testing for one means
     *  something. */
    private readonly knowsCallers: boolean,
    /** By context and name; shared with the other contexts the route's sends reach. */
    readonly sites = new Map<string, Site>(),
    private readonly seen = new Set<object>(),
  ) {}

  /** The same route in the context `name`, where a record it sends is handled. */
  private within(name: string): RouteReads | undefined {
    if (name === this.ctx.name) return this;
    const ctx = this.contextNamed(name);
    return ctx && new RouteReads(ctx, this.sys, this.knowsCallers, this.sites, this.seen);
  }

  /** Needs a caller, for itself or for the rows an `exists` in it looks at.
   *  `home` is the context `e` is written in. */
  private asks(e: ExprIR | undefined, home: BoundedContextIR = this.ctx): boolean {
    return needsCaller(e, home, (name) => this.contextNamed(name));
  }

  private contexts(): BoundedContextIR[] {
    return this.sys.subdomains.flatMap((sd) => sd.contexts);
  }

  private contextNamed(name: string): BoundedContextIR | undefined {
    return this.contexts().find((c) => c.name === name);
  }

  private note(site: string): void {
    this.sites.set(`${this.ctx.name}/${site}`, { site, context: this.ctx });
  }

  private once(node: object): boolean {
    if (this.seen.has(node)) return false;
    this.seen.add(node);
    return true;
  }

  private aggregate(name: string): AggregateIR | undefined {
    return this.ctx.aggregates.find((a) => a.name === name);
  }

  /** The row filters one read of `name` applies.  A tenant-owned aggregate is
   *  `loom.anonymous-route-tenant-data`'s.  `home` is the context that declares
   *  the aggregate: a projection may read and join another one's. */
  rowFilters(name: string, ignoring?: ReadBypass, home: BoundedContextIR = this.ctx): void {
    const agg = home.aggregates.find((a) => a.name === name);
    if (!agg || (this.sys.tenancy && isTenantData(agg))) return;
    const scope = rowScopeRestrictions(agg, home.aggregates, { ignoring });
    const own = [...scope.restrictions, ...scope.subtypeRestrictions.map((g) => g.restriction)];
    for (const r of own) {
      if (this.asks(r.predicate, home)) this.note(`the row filter on '${name}'`);
    }
  }

  private statement(site: string, s: StmtIR, agg: AggregateIR | undefined): void {
    walkStmtExprsDeep(s, (e) => {
      if (e.kind === "ref" && e.refKind === "current-user") this.note(site);
      if (e.kind === "exists" && this.asks(e)) this.note(site);
      if (e.kind === "call" && e.callKind === "private-operation") this.operationNamed(agg, e.name);
      if (e.kind === "call" && e.callKind === "part-operation") {
        const part = agg?.parts.find((p) => p.name === e.part);
        const op = part?.operations.find((o) => o.name === e.name);
        if (agg && part && op) this.operation(agg, op, `${part.name}.${op.name}`);
      }
    });
    walkStmtsDeep(s, (inner) => {
      if (inner.kind === "call" && inner.target === "private-operation") {
        this.operationNamed(agg, inner.name);
      }
    });
  }

  private operationNamed(agg: AggregateIR | undefined, name: string): void {
    const op = agg?.operations.find((o) => o.name === name);
    if (agg && op) this.operation(agg, op);
  }

  operation(agg: AggregateIR, op: OperationIR, name = op.name): void {
    if (!this.once(op)) return;
    const site = `operation '${agg.name}.${name}'`;
    if (this.asks(op.when) || this.asks(op.rateLimit?.key)) this.note(site);
    for (const s of op.statements) this.statement(site, s, agg);
    this.observers(agg, "update");
  }

  private observers(agg: AggregateIR, event: "create" | "update" | "delete"): void {
    for (const o of observersOf(agg)) {
      if (!o.events.includes(event) || !this.once(o)) continue;
      const site = `the observe block of '${agg.name}'`;
      if (this.asks(o.guard)) this.note(site);
      for (const s of o.body) this.statement(site, s, agg);
    }
  }

  create(agg: AggregateIR): void {
    const create = canonicalCreate(agg);
    for (const s of create?.statements ?? []) {
      this.statement(`the create of '${agg.name}'`, s, agg);
    }
    this.observers(agg, "create");
    for (const stamp of agg.contextStamps ?? []) {
      if (stamp.event !== "create") continue;
      for (const a of stamp.assignments) {
        // A bare `currentUser` takes the system actor; a claim is left out of
        // the row, which an id column cannot hold.
        if (a.value.kind === "ref" || !this.asks(a.value)) continue;
        const field = agg.fields.find((f) => f.name === a.field);
        if (!field || field.optional || !isIdType(field.type)) continue;
        // `loom.anonymous-route-tenant-data` names the write itself.
        if (field === tenantField(agg)) continue;
        this.note(`the onCreate stamp of '${agg.name}.${a.field}'`);
      }
    }
  }

  /** The `currentUser` defaults a create request leaves to the server. */
  defaults(owner: string, fields: readonly { name: string; default?: ExprIR }[]): void {
    for (const f of serverDefaultedFields(fields)) {
      if (this.asks(f.default)) this.note(`the default of '${owner}.${f.name}'`);
    }
  }

  private destroy(agg: AggregateIR): void {
    for (const s of canonicalDestroy(agg)?.statements ?? []) {
      this.statement(`the destroy of '${agg.name}'`, s, agg);
    }
    this.observers(agg, "delete");
  }

  /** A read of `p`: its query, and the row filters of what it reads and joins. */
  projection(p: ProjectionIR): void {
    for (const t of projectionReadTargets(p, this.ctx, this.contexts())) {
      if (t.kind === "aggregate") {
        this.rowFilters(t.aggregate, p.query, this.contextNamed(t.context));
      }
    }
    const q = p.query;
    if (!q) return;
    const exprs = [
      q.filter,
      ...(q.groupBy ?? []),
      ...q.joins.map((j) => j.idRef),
      ...(q.selects ?? []).flatMap((s) => [s.expr, aggregateArg(s.aggregate)]),
    ];
    if (exprs.some((e) => this.asks(e))) this.note(`projection '${p.name}'`);
  }

  /** A workflow or handler body.  Statements under `with currentUser = …` run
   *  with a principal bound and are not read. */
  body(
    site: string,
    statements: readonly WorkflowStmtIR[],
    returnValue?: ExprIR,
    /** The body may test `currentUser` and read it behind the test. */
    mayTest = false,
    /** What its calls are counted by, ahead of the body. */
    countedBy?: ExprIR,
  ): void {
    const tests = mayTest && this.knowsCallers;
    if (tests ? untestedPrincipalReads(countedBy).length > 0 : this.asks(countedBy)) {
      this.note(site);
    }
    for (const read of workflowBodyReads(callerStatements(statements), this.ctx, [returnValue])) {
      this.rowFilters(read.aggName, read.ignoring);
    }
    let present = false;
    for (const s of statements) {
      this.bodyStatement(site, s, tests, present);
      present ||= tests && leavesPrincipalPresent(s);
    }
    if (tests ? untestedPrincipalReads(returnValue, present).length > 0 : this.asks(returnValue)) {
      this.note(site);
    }
  }

  private bodyStatement(site: string, s: WorkflowStmtIR, tests: boolean, present: boolean): void {
    if (s.kind === "with-user") return;
    const nested: { stmt: WorkflowStmtIR; present: boolean }[] = [];
    const untested = untestedPrincipalReadsInWorkflowStmt(s, present, (stmt, known) =>
      nested.push({ stmt, present: known }),
    );
    if (tests ? untested.length > 0 : namesPrincipal(s)) this.note(site);
    switch (s.kind) {
      case "repo-let":
      case "repo-run":
      case "if-let": {
        const retrieval = this.ctx.retrievals.find((r) => r.name === s.retrievalName);
        if (this.asks(retrieval?.where)) this.note(`the criterion read of '${s.aggName}'`);
        break;
      }
      case "op-call": {
        const agg = this.aggregate(s.aggName);
        this.operationNamed(agg, s.op);
        break;
      }
      case "repo-delete": {
        const agg = this.aggregate(s.aggName);
        if (agg) this.destroy(agg);
        break;
      }
      case "factory-let": {
        const agg = this.aggregate(s.aggName);
        if (agg) this.create(agg);
        break;
      }
      case "projection-let": {
        const p = this.ctx.projections?.find((x) => x.name === s.projectionName);
        if (p) this.projection(p);
        break;
      }
      case "send":
        this.within(s.context)?.sent(s.record);
        break;
      // No body or load of their own beyond the expressions read above.
      case "precondition":
      case "requires":
      case "emit":
      case "expr-let":
      case "history-let":
      case "event-stream-let":
      case "instance-let":
      case "resource-call":
      case "domain-service-call":
      case "assign":
      case "for-each":
      case "if":
      case "not-found":
      case "fail":
      case "with-tenant":
      case "variant-match":
        break;
      default: {
        const never: never = s;
        void never;
      }
    }
    for (const n of nested) this.bodyStatement(site, n.stmt, tests, n.present);
  }

  /** What handles the record `record` of this context. */
  private sent(record: string): void {
    const target = handlerFor(this.ctx, record)?.handler;
    if (target?.form === "workflow-create") this.commandCreates(target.workflow);
    else if (target) {
      const h = this.handlerNamed(target.name);
      if (h && this.once(h)) {
        this.body(`handler '${h.name}'`, h.statements, h.returnValue, true, h.rateLimit?.key);
      }
    }
  }

  private handlerNamed(name: string) {
    return [...(this.ctx.commandHandlers ?? []), ...(this.ctx.queryHandlers ?? [])].find(
      (h) => h.name === name,
    );
  }

  private commandCreates(workflow: string): void {
    const wf = this.ctx.workflows.find((w) => w.name === workflow);
    for (const c of wf?.creates ?? []) {
      if (c.triggerKind === "command" && this.once(c)) {
        this.body(`workflow '${workflow}'`, c.statements, undefined, false, c.rateLimit?.key);
      }
    }
  }

  /** What the route `e` runs. */
  entry(e: Entry): void {
    const { aggregate, operation, workflow, projection, handler } = e.owner;
    const agg = aggregate ? this.aggregate(aggregate) : undefined;
    // A permission probe answers the operation's gate, so it is read off the
    // operation rather than off a handler that restates it.
    const routed = handler && e.kind !== "gateProbe" ? this.handlerNamed(handler) : undefined;
    if (routed) {
      this.body(
        `handler '${routed.name}'`,
        routed.statements,
        routed.returnValue,
        true,
        routed.rateLimit?.key,
      );
      // The door fills the record's omitted server defaults before dispatch.
      for (const p of routed.params) {
        const type = p.type;
        if (type.kind !== "entity" && type.kind !== "valueobject") continue;
        const record = this.ctx.payloads.find((x) => x.name === type.name);
        if (!record) continue;
        this.defaults(e.kind === "create" && agg ? agg.name : record.name, record.fields);
      }
    } else if (agg) {
      // A command route loads the row before it writes it; a create does not.
      if (e.kind !== "create") this.rowFilters(agg.name);
      if (e.kind === "create") {
        this.create(agg);
        this.defaults(agg.name, agg.fields);
      }
      if (e.kind === "destroy") this.destroy(agg);
      const op = agg.operations.find((o) => o.name === operation);
      if (op && e.kind === "operation") this.operation(agg, op);
      if (op && e.kind === "gateProbe" && this.asks(op.when)) {
        this.note(`operation '${agg.name}.${op.name}'`);
      }
    }
    if (workflow && e.kind === "workflowStart") this.commandCreates(workflow);
    if (projection) {
      const p = this.ctx.projections?.find((x) => x.name === projection);
      if (p) {
        this.projection(p);
      }
    }
  }
}

function isIdType(t: AggregateIR["fields"][number]["type"]): boolean {
  return t.kind === "id" || (t.kind === "primitive" && t.name === "guid");
}

/** One place that reads the principal, and every anonymous route reaching it. */
export interface AnonymousPrincipalRead {
  readonly site: string;
  readonly context: BoundedContextIR;
  readonly routes: ReadonlySet<string>;
}

export function anonymousPrincipalReads(sys: SystemIR): AnonymousPrincipalRead[] {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const sd of sys.subdomains) for (const c of sd.contexts) ctxByName.set(c.name, c);
  // One report per place read, naming every anonymous route that reaches it.
  const found = new Map<string, { site: string; context: BoundedContextIR; routes: Set<string> }>();
  for (const d of sys.deployables) {
    if (!requiresSignIn(d, sys)) continue;
    const contexts = d.contextNames.flatMap((n) => ctxByName.get(n) ?? []);
    if (contexts.length === 0) continue;
    const surface = entrySurface({ deployable: d, contexts, sys });
    // The middleware matches on method and path, so every entry behind an open
    // route runs unsigned.
    const open = new Set(anonymousRoutes(surface));
    const knowing = new Set(optionalSignInRoutes(surface));
    for (const e of surface.entries) {
      if (e.role !== "api" || e.trigger.via !== "http" || !e.owner.context) continue;
      const route = `${e.trigger.method.toUpperCase()} ${e.trigger.path}`;
      const context = ctxByName.get(e.owner.context);
      if (!open.has(route) || !context) continue;
      const reads = new RouteReads(context, sys, knowing.has(route));
      reads.entry(e);
      for (const [key, at] of reads.sites) {
        const hit = found.get(key) ?? { ...at, routes: new Set<string>() };
        hit.routes.add(route);
        found.set(key, hit);
      }
    }
  }
  return [...found.values()];
}
