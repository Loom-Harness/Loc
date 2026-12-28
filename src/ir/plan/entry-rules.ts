// The model's rules on one entry: what the entry checks besides its gate
// ladder, stated as data for the readers that describe an entry to someone
// who implements it in another stack (the reference OpenAPI document's
// `x-rules`, the briefs, the conformance probes).
//
// Every fact here is decided elsewhere in the plan or in the enriched IR and
// is only gathered per entry:
//
//   - the save rules — each aggregate the entry writes checks its invariants
//     on every save, an operation's `precondition`s before its body, the
//     aggregate's save-time preconditions atomically with the write, and
//     admits each persisted reference in the scope `ref-scope.ts` decides;
//   - the update semantics — a canonical `update` is a merge patch
//     (`ir/util/merge-patch.ts`): a field the body leaves out keeps its value;
//   - the concurrency rung — `version-rung.ts`: which writes read `If-Match`
//     and which reads send an `ETag`;
//   - the tenancy floor — the predicate the aggregate's read scope starts
//     from, with the registry's self-scope and how its claim binds;
//   - the operating-scope switch — `version-rung.ts`'s sibling
//     `tenantContextDeclared`: the `x-tenant-context` header is part of the
//     contract only where the model reads `currentTenant`.
//
// A reader takes these from `entryRules` and renders them; it never reads the
// underlying IR fields itself (`test/system/entry-rules-census.test.ts`).

import type {
  AggregateIR,
  BoundedContextIR,
  ExprIR,
  OperationIR,
  SavePreconditionIR,
  SystemIR,
  WorkflowIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { bodyEffects, type EffectBodyIR } from "../util/effects.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import { declaringContext } from "../util/projection-source.js";
import { tenancySlot } from "../util/row-scope.js";
import {
  classifyTenantStance,
  TENANCY_SELF_SCOPE_ORIGIN,
  type TenancyClaimBinding,
  type TenantStance,
  tenancyClaimBinding,
} from "../util/tenant-stance.js";
import { walkStmtsDeep, walkWorkflowStmtsDeep } from "../util/walk.js";
import { wireCode, wireStatus } from "../util/wire-policy.js";
import { handlerFor } from "./command-bus.js";
import type { Entry } from "./entry-surface.js";
import { type CallDoor, callGates, routedRefusals } from "./gate-ladder.js";
import { invariantBreakIsDefect } from "./invariant-answer.js";
import { type ScopedReference, scopedReferences } from "./ref-scope.js";
import { declaredHandler, type RoutedHandler } from "./route-handler.js";
import { type RowScopeTarget, workflowInstanceTarget } from "./route-scope.js";
import { savePreconditionsOf } from "./save-preconditions.js";
import { type EntryConcurrency, entryConcurrency, tenantContextDeclared } from "./version-rung.js";
import { sendsIn } from "./workflow-sends.js";
import { workflowRunsInTransaction } from "./workflow-transaction.js";

export { tenantContextDeclared } from "./version-rung.js";

/** One rule a save checks, with the wire `code` a refusal carries when the
 *  rule is named. */
export interface SaveRule {
  /** The rule's identity key `<Ctx>.<Owner>.rule.<name>` (the 422's
   *  `errors[].code`), for a named rule. */
  readonly key?: string;
  readonly expr: ExprIR;
  /** The rule as written in the model. */
  readonly source: string;
  readonly guard?: ExprIR;
  /** Also checked at the wire, before the handler runs; a `server-only` rule
   *  is checked in the domain alone. */
  readonly wire: boolean;
}

/** An aggregate's invariant on one entry, with who can break it there
 *  (`invariantBreakIsDefect`). */
export interface InvariantRule extends SaveRule {
  /** The entry stores what the request carried, so a break refuses the
   *  request: 422. */
  readonly refuses: boolean;
  /** The entry runs an operation body, so a break is the implementation's
   *  bug: 500. */
  readonly defect: boolean;
}

/** What a write to one aggregate checks before the row is stored. */
/** How an entry writes a row. */
export type RowWrite = "insert" | "update" | "delete";

export interface AggregateSave {
  readonly context: string;
  readonly aggregate: string;
  /** The writes the entry makes to the aggregate's rows. */
  readonly writes: readonly RowWrite[];
  /** Checked on every insert and update of the row, whatever wrote it.  A
   *  delete checks none. */
  readonly invariants: readonly InvariantRule[];
  /** The running operation's own `precondition`s, before its body: 422. */
  readonly preconditions: readonly SaveRule[];
  /** Checked atomically with the UPDATE / DELETE against the stored row. */
  readonly saveGuards: readonly SavePreconditionIR[];
  /** Every persisted reference and where it must resolve.  A `row-tenant`
   *  reference outside the caller's scope is refused exactly like a missing
   *  one: 422 `dangling-reference`. */
  readonly references: readonly ScopedReference[];
}

/** The tenancy floor an entry's aggregate starts its read scope from. */
export interface EntryFloor {
  readonly stance: TenantStance;
  /** The floor predicate (`this.tenantId == …`, or the registry's
   *  self-scope `this.id == currentUser.<claim>`). */
  readonly predicate?: ExprIR;
  /** The registry self-scope's claim binding: a `string` claim is parsed to
   *  the id type and a claim that does not parse reads no row (never 500). */
  readonly selfScope?: TenancyClaimBinding;
}

/** A `requires` gate on the entry's ladder, with the predicate as written. */
export interface RuleGate {
  /** `read` is the row's read gate a write passes first, `requires` the
   *  gates that read no row, `row-requires` the ones that read it, `domain`
   *  the ones a handler or workflow body runs. */
  readonly step: "read" | "requires" | "row-requires" | "domain";
  /** Where the gate runs: before the row is loaded, on the loaded row, or as
   *  the body runs.  A write's `requires` gates sit after the load when its
   *  ladder opens with the read gate. */
  readonly rung: "beforeLoad" | "afterLoad" | "inBody";
  readonly expr: ExprIR;
  /** The predicate's source text, where the model spells one. */
  readonly source?: string;
  /** On a `can_<op>` probe the operation's gates fold into its `{ allowed }`
   *  answer instead of refusing.  The row's read gate refuses there too. */
  readonly folds?: true;
}

export interface EntryRules {
  /** The entry's `requires` gates, in ladder order.  Refused with 403. */
  readonly gates: readonly RuleGate[];
  /** The aggregates the entry writes, each with its save rules, in the order
   *  the entry's row scopes name them. */
  readonly saves: readonly AggregateSave[];
  /** `merge-patch` on a canonical `update`: a field the body leaves out keeps
   *  its stored value; a field sent as `null` clears an optional field. */
  readonly update?: "merge-patch";
  readonly concurrency: EntryConcurrency;
  /** The floor of the entry's own aggregate (aggregate routes only). */
  readonly floor?: EntryFloor;
  /** The request may carry the `x-tenant-context` operating-scope switch. */
  readonly tenantContext: boolean;
  /** How the entry's writes commit:
   *  - `save` — the one row (with its admission probes) in one transaction;
   *  - `body` — the whole handler or workflow body in one transaction;
   *  - `each-save` — every save on its own, so a failure keeps the earlier
   *    ones;
   *  - `none` — the entry writes nothing. */
  readonly commits: "save" | "body" | "each-save" | "none";
  /** The events the entry's writes raise, by name, once each. */
  readonly emits: readonly string[];
}

/** What {@link entryRules} reads: the system and the contexts the entry's
 *  deployable hosts. */
export interface EntryRulesArgs {
  readonly sys: SystemIR;
  readonly contexts: readonly BoundedContextIR[];
}

/** The model's rules on `entry`. */
export function entryRules(entry: Entry, args: EntryRulesArgs): EntryRules {
  const { sys, contexts } = args;
  const ctx = entry.owner.context
    ? contexts.find((c) => c.name === entry.owner.context)
    : undefined;
  const agg = entry.owner.aggregate
    ? ctx?.aggregates.find((a) => a.name === entry.owner.aggregate)
    : undefined;
  const op = agg && entry.owner.operation ? operationNamed(agg, entry.owner.operation) : undefined;
  const writes = entry.kind === "gateProbe" ? [] : writtenAggregates(entry, contexts);
  const saves = writes.map(({ ctx: c, agg: a, writes: w }) =>
    aggregateSave(
      c,
      a,
      (entry.kind === "create" ? canonicalCreate(a) : a === agg ? op : undefined) ?? undefined,
      w,
      calledOperations(entry, contexts, a),
    ),
  );
  const update =
    op && entry.kind === "operation" && isMergePatchUpdate(op) ? "merge-patch" : undefined;
  const sources = gateSources(
    agg,
    entryBodies(entry, contexts),
    ctx && routedOf(entry, ctx),
    ctx,
    entry.kind === "workflowStart" ? "start" : "in-process",
  );
  let loaded = false;
  const gates: RuleGate[] = entry.ladder.flatMap((r) => {
    if (r.step === "load") loaded = true;
    if (
      !(
        r.step === "read" ||
        r.step === "requires" ||
        r.step === "row-requires" ||
        r.step === "domain"
      ) ||
      !r.gate
    ) {
      return [];
    }
    return [
      {
        step: r.step,
        rung: r.step === "domain" ? "inBody" : loaded ? "afterLoad" : "beforeLoad",
        expr: r.gate,
        ...(r.source !== undefined ? { source: r.source } : sourceOf(sources, r.gate)),
        ...(entry.kind === "gateProbe" && r.step !== "read" ? { folds: true as const } : {}),
      } satisfies RuleGate,
    ];
  });
  return {
    gates,
    saves,
    ...(update ? { update } : {}),
    concurrency: entryConcurrency(entry, agg, op),
    ...(agg && sys.tenancy ? { floor: entryFloor(agg, sys) } : {}),
    tenantContext: entry.principal === "caller" && tenantContextDeclared(sys),
    commits: commitsOf(entry, saves.length > 0, ctx),
    emits: emitsOf(
      op,
      reachedBodies(entry, contexts).map((r) => r.body),
    ),
  };
}

function operationNamed(agg: AggregateIR, name: string): OperationIR | undefined {
  return [...agg.operations, ...(agg.creates ?? []), ...(agg.destroys ?? [])].find(
    (o) => o.name === name,
  );
}

/** The rows `entry` writes, itself or through the commands it sends: each
 *  aggregate's, and the instance of each workflow it starts or continues.  An
 *  entry that writes a tenant-owned row needs a tenant to write it in. */
export function entryWrites(entry: Entry, contexts: readonly BoundedContextIR[]): RowScopeTarget[] {
  if (entry.kind === "gateProbe") return [];
  const instances = reachedBodies(entry, contexts).flatMap(({ context, workflow }) =>
    workflow?.correlationField ? [workflowInstanceTarget(context, workflow.name)] : [],
  );
  return [
    ...writtenAggregates(entry, contexts).map(
      ({ ctx, agg }): RowScopeTarget => ({
        kind: "aggregate",
        context: ctx.name,
        aggregate: agg.name,
        access: "write",
        via: "body",
      }),
    ),
    ...new Map(instances.map((t) => [JSON.stringify(t), t])).values(),
  ];
}

/** The aggregates an entry writes, once each: a derived route's `write` row
 *  scopes, and the aggregates a handler or workflow body creates, mutates,
 *  saves or deletes (`bodyEffects`), itself or through the commands it
 *  sends. */
function writtenAggregates(
  entry: Entry,
  contexts: readonly BoundedContextIR[],
): { ctx: BoundedContextIR; agg: AggregateIR; writes: RowWrite[] }[] {
  const out = new Map<string, { ctx: BoundedContextIR; agg: AggregateIR; writes: RowWrite[] }>();
  const add = (ctxName: string | undefined, aggName: string, write: RowWrite): void => {
    const named = contexts.find((c) => c.name === ctxName);
    const ctx = named ? declaringContext(aggName, named, contexts) : undefined;
    const agg = ctx?.aggregates.find((a) => a.name === aggName);
    if (!ctx || !agg) return;
    const key = `${ctx.name}.${agg.name}`;
    const row = out.get(key) ?? { ctx, agg, writes: [] };
    if (!row.writes.includes(write)) row.writes.push(write);
    out.set(key, row);
  };
  const routeWrite: RowWrite =
    entry.kind === "create" ? "insert" : entry.kind === "destroy" ? "delete" : "update";
  for (const t of entry.rowScopes) {
    if (t.kind === "aggregate" && t.access === "write") add(t.context, t.aggregate, routeWrite);
  }
  for (const { context, body } of reachedBodies(entry, contexts)) {
    for (const e of bodyEffects(body, undefined)) {
      if (e.kind === "create") add(context, e.aggName, "insert");
      else if (e.kind === "delete") add(context, e.aggName, "delete");
      else if (e.kind === "persist") add(context, e.aggName, "update");
      else if (e.kind === "mutate" && e.target.kind === "aggregate") {
        add(context, e.target.aggName, "update");
      }
    }
  }
  return [...out.values()];
}

function commitsOf(
  entry: Entry,
  writes: boolean,
  ctx: BoundedContextIR | undefined,
): EntryRules["commits"] {
  if (!writes) return "none";
  switch (entry.kind) {
    case "workflowStart": {
      const wf = ctx?.workflows.find((w) => w.name === entry.owner.workflow);
      return wf && workflowRunsInTransaction(wf, ctx) ? "body" : "each-save";
    }
    case "explicitRoute":
    case "reactor":
    case "workflowEventStart":
      return "body";
    default:
      return "save";
  }
}

function emitsOf(op: OperationIR | undefined, bodies: readonly EffectBodyIR[]): string[] {
  const out = new Set<string>();
  for (const st of op?.statements ?? []) {
    walkStmtsDeep(st, (s) => {
      if (s.kind === "emit") out.add(s.eventName);
    });
  }
  for (const body of bodies) {
    for (const e of bodyEffects(body, undefined)) if (e.kind === "emit") out.add(e.eventName);
  }
  return [...out];
}

/** The `requires` statements the entry's aggregate and bodies hold, by
 *  predicate. */
function gateSources(
  agg: AggregateIR | undefined,
  bodies: readonly EffectBodyIR[],
  routed: { routed: RoutedHandler; ctx: BoundedContextIR } | undefined,
  ctx: BoundedContextIR | undefined,
  door: CallDoor,
): Map<ExprIR, string> {
  const out = new Map<ExprIR, string>();
  for (const g of routed ? routedRefusals(routed.routed, routed.ctx) : [])
    out.set(g.expr, g.source);
  const ops = agg ? [...agg.operations, ...(agg.creates ?? []), ...(agg.destroys ?? [])] : [];
  for (const op of ops) {
    for (const st of op.statements) {
      walkStmtsDeep(st, (s) => {
        if (s.kind === "requires") out.set(s.expr, s.source);
      });
    }
  }
  for (const body of bodies) {
    for (const st of body.statements) {
      walkWorkflowStmtsDeep(st, (s) => {
        if (s.kind === "requires") out.set(s.expr, s.source);
        if ((s.kind === "repo-delete" || s.kind === "factory-let") && ctx) {
          for (const g of callGates(s, ctx, door)) out.set(g.expr, g.source);
        }
      });
    }
  }
  return out;
}

function sourceOf(sources: ReadonlyMap<ExprIR, string>, expr: ExprIR): { source?: string } {
  const direct = sources.get(expr);
  if (direct !== undefined) return { source: direct };
  const shape = JSON.stringify(expr);
  for (const [e, source] of sources) if (JSON.stringify(e) === shape) return { source };
  return {};
}

/** The handler an explicit route dispatches to, with its context. */
function routedOf(
  entry: Entry,
  ctx: BoundedContextIR,
): { routed: RoutedHandler; ctx: BoundedContextIR } | undefined {
  const routed =
    entry.kind === "explicitRoute" && entry.owner.handler
      ? declaredHandler(entry.owner.handler, ctx)
      : undefined;
  return routed ? { routed, ctx } : undefined;
}

/** The handler or workflow bodies an entry runs. */
function entryBodies(entry: Entry, contexts: readonly BoundedContextIR[]): EffectBodyIR[] {
  const ctx = contexts.find((c) => c.name === entry.owner.context);
  if (!ctx) return [];
  const wf = entry.owner.workflow
    ? ctx.workflows.find((w) => w.name === entry.owner.workflow)
    : undefined;
  switch (entry.kind) {
    case "workflowStart":
      return (wf?.creates ?? []).filter((c) => c.triggerKind === "command");
    case "workflowEventStart":
      return (wf?.creates ?? []).filter((c) => c.triggerKind === "event");
    case "reactor":
      return wf?.subscriptions ?? [];
    case "explicitRoute": {
      const name = entry.owner.handler;
      const h =
        ctx.commandHandlers.find((x) => x.name === name) ??
        ctx.queryHandlers.find((x) => x.name === name);
      return h ? [h] : [];
    }
    default:
      return [];
  }
}

/** The bodies an entry runs, and those its sends reach: a workflow changes
 *  aggregates only through the commands it sends, so what the entry writes and
 *  raises is written in their handlers.  Each body comes once, with the context
 *  that declares it and the workflow it is a body of, if any. */
function reachedBodies(
  entry: Entry,
  contexts: readonly BoundedContextIR[],
): { context: string; body: EffectBodyIR; workflow?: WorkflowIR }[] {
  const workflowIn = (ctx: BoundedContextIR | undefined, name: string | undefined) =>
    ctx?.workflows.find((w) => w.name === name);
  const own = workflowIn(
    contexts.find((c) => c.name === entry.owner.context),
    entry.owner.workflow,
  );
  const out: { context: string; body: EffectBodyIR; workflow?: WorkflowIR }[] = entryBodies(
    entry,
    contexts,
  ).map((body) => ({ context: entry.owner.context ?? "", body, workflow: own }));
  const seen = new Set<EffectBodyIR>(out.map((r) => r.body));
  // `out` grows while it is walked: a sent handler's own sends are reached too.
  for (const { body } of out) {
    for (const send of sendsIn(body.statements)) {
      const ctx = contexts.find((c) => c.name === send.context);
      const target = ctx && handlerFor(ctx, send.record)?.handler;
      if (!ctx || !target) continue;
      const workflow =
        target.form === "workflow-create" ? workflowIn(ctx, target.workflow) : undefined;
      const handler =
        target.form === "workflow-create"
          ? workflow?.creates.find((c) => (c.name ?? "create") === target.name)
          : declaredHandler(target.name, ctx)?.handler;
      if (!handler || seen.has(handler)) continue;
      seen.add(handler);
      out.push({ context: ctx.name, body: handler, workflow });
    }
  }
  return out;
}

/** The operations of `agg` the bodies behind `entry` call. */
function calledOperations(
  entry: Entry,
  contexts: readonly BoundedContextIR[],
  agg: AggregateIR,
): OperationIR[] {
  const out = new Set<OperationIR>();
  for (const { body } of reachedBodies(entry, contexts)) {
    for (const st of body.statements) {
      walkWorkflowStmtsDeep(st, (s) => {
        if (s.kind !== "op-call" || s.aggName !== agg.name) return;
        const op = agg.operations.find((o) => o.name === s.op);
        if (op) out.add(op);
      });
    }
  }
  return [...out];
}

function aggregateSave(
  ctx: BoundedContextIR,
  agg: AggregateIR,
  op: OperationIR | undefined,
  writes: readonly RowWrite[],
  called: readonly OperationIR[],
): AggregateSave {
  const stores = writes.includes("insert") || writes.includes("update");
  const ops = op ? [op] : called;
  const defect = ops.some(invariantBreakIsDefect);
  const refuses = writes.includes("insert") || ops.some((o) => !invariantBreakIsDefect(o));
  return {
    context: ctx.name,
    aggregate: agg.name,
    writes,
    invariants: (stores ? agg.invariants : []).map((inv) => ({
      ...(inv.message ? { key: inv.message.key } : {}),
      expr: inv.expr,
      source: inv.source,
      ...(inv.guard ? { guard: inv.guard } : {}),
      wire: inv.scope !== "server-only",
      refuses,
      defect,
    })),
    preconditions: (op?.statements ?? []).flatMap((s) =>
      s.kind === "precondition"
        ? [
            {
              ...(s.message ? { key: s.message.key } : {}),
              expr: s.expr,
              source: s.source,
              wire: true,
            },
          ]
        : [],
    ),
    saveGuards: [
      ...(writes.includes("update") ? savePreconditionsOf(agg, "update") : []),
      ...(writes.includes("delete") ? savePreconditionsOf(agg, "delete") : []),
    ],
    references: stores ? scopedReferences(agg, ctx.aggregates) : [],
  };
}

/** The floor `agg`'s read scope starts from under `sys`'s tenancy. */
function entryFloor(agg: AggregateIR, sys: SystemIR): EntryFloor {
  const stance = classifyTenantStance(agg, sys);
  const slot = tenancySlot(agg);
  const predicate =
    slot === undefined
      ? undefined
      : (agg.tenancyFloor ?? loweredAggregate(agg).contextFilters[slot]);
  const self =
    slot !== undefined &&
    loweredAggregate(agg).contextFilterOrigins[slot] === TENANCY_SELF_SCOPE_ORIGIN
      ? tenancyClaimBinding(sys.user?.fields.find((f) => f.name === sys.tenancy?.claimField)?.type)
      : undefined;
  return {
    stance,
    ...(predicate ? { predicate } : {}),
    ...(self ? { selfScope: self } : {}),
  };
}

/** The refusals a brief names, each with its default status and problem
 *  `code` (`ir/util/wire-policy.ts`).  An api's `httpStatus` override may
 *  retarget a status; the reference OpenAPI document carries the resolved
 *  set. */
export type BriefRefusal =
  | "unauthenticated"
  | "malformed-body"
  | "field-invalid"
  | "forbidden"
  | "not-found"
  | "state-gate"
  | "domain-floor"
  | "version-conflict"
  | "malformed-if-match"
  | "dangling-reference"
  | "referenced-in-use"
  | "internal";

export function refusal(cls: BriefRefusal): { status: number; code: string } {
  return { status: wireStatus(cls), code: wireCode(cls) };
}
