import type { AstNode } from "langium";
import {
  type Aggregate,
  type BoundedContext,
  type Expression,
  isFilterDecl,
  isObserveDecl,
  isSavePrecondition,
  isStampDecl,
  type ObserveDecl,
  type SavePrecondition,
} from "../../language/generated/ast.js";
import { CAPABILITIES_TAG, FILTER_ORIGIN_TAG } from "../../util/capability-tag.js";
import { COMMAND_NAME, observesReads, SERVED_NAME } from "../../util/observe-ambient.js";
import { PERSISTED_NAME, SAVE_PRECONDITION_DEFAULT_ERROR } from "../../util/save-precondition.js";
import type {
  ContextStampIR,
  ExprIR,
  ObserveEventIR,
  ObserverIR,
  ReadEventIR,
  ReadObserverIR,
  SavePreconditionIR,
} from "../types/loom-ir.js";
import { criterionRefOf, lowerExpr } from "./lower-expr.js";
import { lowerStatements } from "./lower-stmt.js";
import { COMMAND_TYPE, type Env, SERVED_TYPE, withLocal } from "./lower-types.js";
import { originFor } from "./origin.js";

/** A lowered capability-filter predicate plus, when the source expression is
 *  *exactly* one named `criterion` reference, that reference (mirrors
 *  `FindIR.criterionRef`) — so reifying backends can call the criterion's
 *  module-level predicate fn instead of re-inlining its body.  `capabilityOrigin`
 *  carries the name of the capability that contributed this filter (set by the
 *  expander on the spliced `FilterDecl`), or `undefined` for a hand-written /
 *  context-level bare filter — the provenance the `ignoring <Cap>` bypass
 *  surface resolves against. */
export interface FilterEntry {
  predicate: ExprIR;
  criterionRef?: { name: string; args: ExprIR[] };
  capabilityOrigin?: string;
}

/** A `FilterDecl` AST node carries its `expr` plus, when spliced from a
 *  capability, the transient origin tag. */
interface FilterDeclLike {
  expr: Expression;
  [FILTER_ORIGIN_TAG]?: string;
}

function filterEntry(m: FilterDeclLike, env: Env): FilterEntry {
  return {
    predicate: lowerExpr(m.expr, env),
    criterionRef: criterionRefOf(m.expr, env),
    capabilityOrigin: m[FILTER_ORIGIN_TAG],
  };
}

// ---------------------------------------------------------------------------
// Capability collection — reads structurally from `members[]` (no side
// tables).  Context-level capabilities, when present, are appended
// first.  Lowering is pure concatenation; the validator layer is
// responsible for any per-aggregate override semantics.
// ---------------------------------------------------------------------------

export interface ContextLevelCapabilities {
  /** Context-level filter DECLARATIONS — propagate to every aggregate in the
   *  context, and are lowered ONCE PER AGGREGATE (see below). */
  filterDecls: FilterDeclLike[];
  /** Context-level stamp DECLARATIONS — same, for stamps. */
  stampDecls: StampDeclLike[];
  /** Context-level save-time precondition DECLARATIONS — same. */
  savePreconditionDecls: SavePrecondition[];
  /** Context-level `observe` DECLARATIONS of write join points — same. */
  observeDecls: ObserveDecl[];
  /** Context-level `observe onRead | onDisclose` DECLARATIONS: lowered once,
   *  on the context (`collectReadObservers`), since they have no host row. */
  readObserveDecls: ObserveDecl[];
}

export const EMPTY_CONTEXT_CAPABILITIES: ContextLevelCapabilities = Object.freeze({
  filterDecls: [],
  stampDecls: [],
  savePreconditionDecls: [],
  observeDecls: [],
  readObserveDecls: [],
}) as ContextLevelCapabilities;

/** Scan a BoundedContext's members for FilterDecl/StampDecl nodes.  Context-
 * level filters/stamps apply to every aggregate inside (there is no
 * capability-scoped `for "<name>"` qualifier — a capability co-locates its own
 * filter/stamp).  Context-level `implements <Cap>` is applied by the expander
 * (it splices the capability into each aggregate), so there is nothing to
 * lower here.
 *
 * The AST nodes are carried UNLOWERED on purpose.  A context's env binds no
 * `this`, so lowering here typed `this.<field>` against nothing: `context Sales
 * { filter !this.isDeleted }` reached every aggregate with the ref's `type`
 * defaulted rather than resolved, on an `isDeleted: bool` column.  Nothing read
 * the type, so the emitters were right and the defect was invisible — until a
 * validator read it and reported "'this.isDeleted' (string) has no truth
 * value", naming a type the field never had.  `LoomModel` promises every ref
 * arrives resolved (`docs/technical.md`), so the lowering moves to
 * `collectFilters` / `collectStamps`, which run in the AGGREGATE's env. */
export function collectContextLevelCapabilities(ctx: BoundedContext): ContextLevelCapabilities {
  const filterDecls: FilterDeclLike[] = [];
  const stampDecls: StampDeclLike[] = [];
  const savePreconditionDecls: SavePrecondition[] = [];
  const observeDecls: ObserveDecl[] = [];
  const readObserveDecls: ObserveDecl[] = [];
  for (const m of ctx.members ?? []) {
    if (isFilterDecl(m)) filterDecls.push(m);
    else if (isStampDecl(m)) stampDecls.push(m);
    else if (isSavePrecondition(m)) savePreconditionDecls.push(m);
    else if (isObserveDecl(m)) (observesReads(m.events) ? readObserveDecls : observeDecls).push(m);
  }
  return { filterDecls, stampDecls, savePreconditionDecls, observeDecls, readObserveDecls };
}

export function collectFilters(
  agg: Aggregate,
  env: Env,
  ctxCaps: ContextLevelCapabilities,
): FilterEntry[] {
  const own = (agg.members ?? []).filter(isFilterDecl).map((m) => filterEntry(m, env));
  // The context-level decls lower HERE, in this aggregate's env, so their
  // `this.<field>` refs resolve against the columns they will actually run
  // against — see `collectContextLevelCapabilities`.
  const inherited = ctxCaps.filterDecls.map((m) => filterEntry(m, env));
  return [...inherited, ...own];
}

export function collectStamps(
  agg: Aggregate,
  env: Env,
  ctxCaps: ContextLevelCapabilities,
): ContextStampIR[] {
  const lower = (m: StampDeclLike) => {
    const origin = (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG];
    return lowerStampDecl(m, env).map((stamp) => ({
      stamp: origin
        ? { ...stamp, assignments: stamp.assignments.map((a) => ({ ...a, capability: origin })) }
        : stamp,
      origin,
    }));
  };
  const own = (agg.members ?? []).filter(isStampDecl).flatMap(lower);
  const inherited = ctxCaps.stampDecls.flatMap(lower);
  return joinAuditStamps([...inherited, ...own]);
}

/** The order in which the pair's four columns are assigned: the creation pair,
 *  then the update pair, the time before the actor in each. */
const AUDIT_STAMP_ORDER = ["createdAt", "createdBy", "updatedAt", "updatedBy"];

/** `timestamped` and `attributed` on one aggregate describe one write, so their
 *  assignments for an event form one rule, in {@link AUDIT_STAMP_ORDER}, at the
 *  place of the first of the two.  Every other stamp keeps its own rule. */
function joinAuditStamps(entries: { stamp: ContextStampIR; origin?: string }[]): ContextStampIR[] {
  const isAudit = (origin?: string) => origin === "timestamped" || origin === "attributed";
  const out: ContextStampIR[] = [];
  const joined = new Map<ContextStampIR["event"], ContextStampIR>();
  for (const { stamp, origin } of entries) {
    if (!isAudit(origin)) {
      out.push(stamp);
      continue;
    }
    const rule = joined.get(stamp.event);
    if (!rule) {
      const first = { ...stamp, assignments: [...stamp.assignments] };
      joined.set(stamp.event, first);
      out.push(first);
      continue;
    }
    rule.assignments = [...rule.assignments, ...stamp.assignments].sort(
      (a, b) => AUDIT_STAMP_ORDER.indexOf(a.field) - AUDIT_STAMP_ORDER.indexOf(b.field),
    );
  }
  return out;
}

/** The aggregate's save-time preconditions: the context-level ones (lowered
 *  here, in this aggregate's env) first, then its own (hand-written or spliced
 *  from a capability). */
export function collectSavePreconditions(
  agg: Aggregate,
  env: Env,
  ctxCaps: ContextLevelCapabilities,
): SavePreconditionIR[] {
  const own = (agg.members ?? []).filter(isSavePrecondition);
  return [...ctxCaps.savePreconditionDecls, ...own].flatMap((m) =>
    lowerSavePrecondition(m, agg, env),
  );
}

/** The aggregate's `observe` members: the context-level ones (lowered here,
 *  in this aggregate's env) first, then its own (hand-written or spliced from
 *  a capability). */
export function collectObservers(
  agg: Aggregate,
  env: Env,
  ctxCaps: ContextLevelCapabilities,
): ObserverIR[] {
  const own = (agg.members ?? []).filter(isObserveDecl).filter((m) => !observesReads(m.events));
  return [...ctxCaps.observeDecls, ...own].map((m) => lowerObserver(m, agg, env));
}

/** The read observers among `members`: an aggregate's own, or a context's. */
export function collectReadObservers(members: readonly ObserveDecl[], env: Env): ReadObserverIR[] {
  return members.filter((m) => observesReads(m.events)).map((m) => lowerReadObserver(m, env));
}

const READ_EVENT: Record<string, ReadEventIR> = { onRead: "read", onDisclose: "disclose" };

/** `served` binds the row an answer serves and `command` the call that serves
 *  it.  There is no `persisted`, and `this` names nothing
 *  (`loom.observe-read-body`).  A write join point listed beside a read one is
 *  refused (`loom.observe-mixed-join-points`) and dropped here. */
function lowerReadObserver(m: ObserveDecl, env: Env): ReadObserverIR {
  const inner = withLocal(
    withLocal(env, SERVED_NAME, "served", SERVED_TYPE),
    COMMAND_NAME,
    "command",
    COMMAND_TYPE,
  );
  const capabilityOrigin = (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG];
  return {
    events: [...new Set(m.events)].flatMap((e) => READ_EVENT[e] ?? []),
    ...(m.tags.length > 0 ? { tags: Object.freeze([...new Set(m.tags)].sort()) } : {}),
    ...(m.guard ? { guard: lowerExpr(m.guard, inner) } : {}),
    body: lowerStatements(m.body ?? [], inner),
    ...(capabilityOrigin ? { capabilityOrigin } : {}),
    origin: originFor(m),
  };
}

const OBSERVE_EVENT: Record<string, ObserveEventIR> = {
  onCreate: "create",
  onUpdate: "update",
  onDelete: "delete",
};

/** `this` is the row after the write; `persisted` binds the row before it,
 *  exactly as in a save-time precondition; `command` binds the invocation the
 *  write runs in. */
function lowerObserver(m: ObserveDecl, agg: Aggregate, env: Env): ObserverIR {
  const inner = withLocal(
    withLocal(env, PERSISTED_NAME, "persisted", {
      kind: "entity",
      name: agg.name,
      declKind: "aggregate",
    }),
    COMMAND_NAME,
    "command",
    COMMAND_TYPE,
  );
  const capabilityOrigin = (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG];
  return {
    events: [...new Set(m.events)].map((e) => OBSERVE_EVENT[e] ?? "update"),
    ...(m.guard ? { guard: lowerExpr(m.guard, inner) } : {}),
    body: lowerStatements(m.body ?? [], inner),
    ...(capabilityOrigin ? { capabilityOrigin } : {}),
    origin: originFor(m),
  };
}

/** `persisted` binds as a local of the aggregate's entity type, so it lowers
 *  to a `ref` with `refKind: "persisted"` and `persisted.f` to an ordinary
 *  typed member access; bare names keep resolving against the aggregate.  A
 *  precondition listing several join points lowers to one entry per join
 *  point, so every reader sees one event per entry. */
function lowerSavePrecondition(
  m: SavePrecondition,
  agg: Aggregate,
  env: Env,
): SavePreconditionIR[] {
  const inner = withLocal(env, PERSISTED_NAME, "persisted", {
    kind: "entity",
    name: agg.name,
    declKind: "aggregate",
  });
  const capabilityOrigin = (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG];
  return [...new Set(m.events)].map((event) => ({
    event: event === "onDelete" ? "delete" : "update",
    predicate: lowerExpr(m.expr, inner),
    error: m.error ?? SAVE_PRECONDITION_DEFAULT_ERROR,
    ...(capabilityOrigin ? { capabilityOrigin } : {}),
    origin: originFor(m),
  }));
}

/** The typed capabilities an aggregate implements — read from the transient
 * annotation the expander records for every `with <Cap>` / `implements <Cap>`
 * application (aggregate- and context-scope).  Deduped + sorted for a
 * deterministic order.  Capability application has already spliced the
 * fields/filter/stamp; this is the surviving identity record. */
export function collectCapabilities(agg: Aggregate): string[] {
  const names = (agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];
  return [...new Set(names)].sort();
}

/** Resolve the `ignoring`-clause grammar fields (`bypassAll` flag, `bypass`
 *  bare-ID list) on a read node (FindDecl / View / PostfixChain) into the
 *  IR's `{ bypassAll?, bypassCaps? }` shape (named-filter-bypass.md §11).
 *  Returns an empty object when neither is set, so it spreads cleanly into a
 *  read IR without polluting it.  Capability names stay as authored strings —
 *  resolution against the aggregate's implemented capabilities / contributed
 *  filters happens in the IR validator, not here (the IR carries the resolved
 *  *names*; the EF-filter identity is derived per backend). */
export function resolveBypass(node: { bypassAll?: boolean; bypass?: string[] }): {
  bypassAll?: boolean;
  bypassCaps?: string[];
} {
  if (node.bypassAll) return { bypassAll: true };
  const caps = node.bypass ?? [];
  return caps.length > 0 ? { bypassCaps: [...caps] } : {};
}

/** Shape we rely on from a `StampDecl` AST node.  Local alias so the
 * import surface stays narrow. */
interface StampDeclLike {
  events: Array<"onCreate" | "onUpdate">;
  assignments: Array<AstNode & { target: { head: string }; value?: Expression }>;
}

/** One `ContextStampIR` per listed join point (`stamp onCreate, onUpdate {…}`
 *  lowers to two), so every reader sees one event per entry. */
function lowerStampDecl(s: StampDeclLike, env: Env): ContextStampIR[] {
  // The grammar's `stamp <event> { <assign>* }` produces a sequence
  // of `AssignOrCallStmt` nodes whose LValue is a single-segment
  // path (the target field name) and whose value is the assigned
  // expression.  Both sides are lowered through the existing
  // operation-body pipeline.  Stamps with chained / multi-segment
  // targets (`this.foo.bar`) are flagged by the validator.
  return [...new Set(s.events)].map((event) => ({
    event: event === "onCreate" ? "create" : "update",
    assignments: s.assignments.map((a) => ({
      field: a.target.head,
      value: a.value ? lowerExpr(a.value, env) : (lowerExpr(undefined, env) as never),
      origin: originFor(a),
    })),
  }));
}
