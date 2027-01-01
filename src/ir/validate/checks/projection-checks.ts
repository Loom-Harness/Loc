// -------------------------------------------------------------------------
// Projection checks (projection.md) — the read-model fold contract.
//
// A `projection <Name> key: <field>` folds FOREIGN events into a derived,
// queryable read model.  It is the passive read-half of an event-sourced
// workflow, so its handlers carry the same PURE-fold discipline as an
// aggregate/workflow `apply(...)`:
//
//   - `key: X` must name a declared, id-shaped state field.
//   - every subscribed event must be routable to the key (carry the key field,
//     or supply an explicit `by <expr>`).
//   - one handler per event type.
//   - fold bodies are pure: assignments / derivations only — no `emit`, no
//     repository / operation calls, no guards.  A handler that must read a repo
//     is a reactor, not a projection.
//
// Grammar makes `key:` mandatory, so a missing key is a parse error, not a
// check here.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { nearestName } from "../../../util/edit-distance.js";
import { foldSplitProblems } from "../../plan/fold-parts.js";
import { assignsFoldKey, foldRowUnseeded } from "../../plan/index.js";
import { isMoneyType } from "../../plan/money-ops.js";
import { serviceOpReadRepos } from "../../plan/service-read-repos.js";
import type {
  BoundedContextIR,
  ExprIR,
  ProjectionAggregateIR,
  ProjectionIR,
  StmtIR,
  TypeIR,
} from "../../types/loom-ir.js";
import {
  aggregateArg,
  isMaterializedProjection,
  isQueryTimeProjection,
  isShorthandProjection,
} from "../../types/loom-ir.js";

import { loweredProjection } from "../../types/lowered.js";
import type { SystemIR } from "../../types/system.js";
import { eachContextBody } from "../../util/bodies.js";
import { joinReadFieldNames } from "../../util/join-read.js";

import {
  aggregateHasZero,
  type GroupKey,
  groupKeyOf,
  hasExtremum,
  isSummable,
  sameGroupKey,
} from "../../util/projection-aggregate.js";
import { sourceMemberChain } from "../../util/projection-column.js";
import { isQueryStringType } from "../../util/query-string-type.js";
import { typeLabel } from "../../util/type-label.js";
import { walkExprDeep, walkStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { firstNonQueryablePredicate, firstUnknownColumnRef } from "./shared.js";

/** The whole-table (keyless) aggregation vocabulary a singleton projection's
 *  `select` reaches for (read-path-architecture.md rev. 8).  Spelled bare
 *  (`select orders = count`) it lowers to an unknown ref, since there is no
 *  collection receiver to bind it to — which is exactly how it slips into the
 *  generated source as a free identifier.  Kept as a set so the diagnostic can
 *  say "this is the unimplemented aggregation" rather than "typo". */
const WHOLE_TABLE_AGGREGATIONS: ReadonlySet<string> = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
]);

/** A `select` written as an aggregation call the lowering could not recognise
 *  because of its ARITY — `count(o.flag)` (count takes no column) or
 *  `sum()` / `sum(a, b)` (the others take exactly one) — else `null`.  Such a
 *  select is neither an aggregate nor a resolvable per-row expression, so
 *  without this pre-check it would draw two contradictory diagnostics (an
 *  unresolved name AND, under `group by`, a per-row select not grouped); it
 *  gets exactly one, `loom.projection-aggregate-arity`. */
function misAritiedAggregation(e: ExprIR): { op: string; argCount: number } | null {
  if (e.kind !== "call" || e.callKind !== "free" || !WHOLE_TABLE_AGGREGATIONS.has(e.name)) {
    return null;
  }
  const ok = e.name === "count" ? e.args.length === 0 : e.args.length === 1;
  return ok ? null : { op: e.name, argCount: e.args.length };
}

/** The member path an expression reads (`this.amount` → `this.amount`), or
 *  undefined when it is not a plain chain of member reads. */
function memberPath(e: ExprIR): string | undefined {
  if (e.kind === "member") {
    const head = memberPath(e.receiver);
    return head === undefined ? undefined : `${head}.${e.member}`;
  }
  return e.kind === "this" ? "this" : undefined;
}

/** An aggregate over the `amount` leaf of a built-in `Money` column that no
 *  `group by` key splits by that column's `currency` leaf: the SQL sums
 *  amounts across currencies. */
function unsegregatedMoneyAmount(arg: ExprIR, groupBy: readonly ExprIR[]): boolean {
  if (arg.kind !== "member" || arg.member !== "amount" || !isMoneyType(arg.receiverType))
    return false;
  const column = memberPath(arg.receiver);
  if (column === undefined) return false;
  return !groupBy.some((g) => memberPath(g) === `${column}.currency`);
}

/** First unresolved NAME anywhere in a `select` expression, or `null` when
 *  every name resolves.  Two shapes, because the aggregation vocabulary lowers
 *  to both: a bare `count` becomes `refKind: "unknown"`, while `sum(o.total)`
 *  becomes `callKind: "free"` — which the CallKind union documents as
 *  *"unresolved free call"*.  Either one is the precise condition that makes an
 *  emitter write an undeclared identifier, since every backend's query-time
 *  projection emitter renders the `select` expr verbatim into its row mapper
 *  with no further name resolution. */
function firstUnresolvedRefName(e: ExprIR): string | null {
  let found: string | null = null;
  walkExprDeep(e, (node) => {
    if (found) return;
    if (node.kind === "ref" && node.refKind === "unknown") found = node.name;
    else if (node.kind === "call" && node.callKind === "free") found = node.name;
  });
  return found;
}

export function validateProjections(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  sys?: SystemIR,
): void {
  for (const proj of ctx.projections) {
    // Keyed projections name a routing key; a SINGLETON (no `key:`) has no
    // key to validate — its `correlationField` is undefined (the singleton
    // discriminant).
    if (proj.correlationField !== undefined) validateKey(ctx, proj, diags);
    validateHandlers(ctx, proj, diags);
    validateSharedFields(ctx, proj, diags);
    validateQueryComprehension(ctx, proj, diags);
    validateJoinKeys(ctx, proj, diags, sys);
    validateWorkflowSource(ctx, proj, diags);
    validateProjectionSource(ctx, proj, diags);
    validateParams(ctx, proj, diags);
  }
}

/** A projection is read over a query string, which carries a scalar, an id, an
 *  enum value or a list of them. */
function validateParams(ctx: BoundedContextIR, proj: ProjectionIR, diags: LoomDiagnostic[]): void {
  for (const p of loweredProjection(proj).params) {
    if (isQueryStringType(p.type)) continue;
    diags.push({
      severity: "error",
      code: "loom.projection-param-type",
      message: diagMessage("loom.projection-param-type", { projection: proj.name, param: p.name }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
  }
}

/** A fold over shared and tenant events stores the two apart, so each field and
 *  each handler belongs to one side (`foldSplitProblems`). */
function validateSharedFields(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  diags: LoomDiagnostic[],
): void {
  const at = { source: `${ctx.name}/${proj.name}`, origin: proj.origin };
  for (const p of foldSplitProblems(proj)) {
    switch (p.kind) {
      case "both":
        diags.push({
          severity: "error",
          code: "loom.projection-shared-field",
          message: diagMessage("loom.projection-shared-field#both", {
            name: proj.name,
            field: p.field,
          }),
          ...at,
        });
        break;
      case "start":
        diags.push({
          severity: "error",
          code: "loom.projection-shared-field",
          message: diagMessage("loom.projection-shared-field#start", {
            name: proj.name,
            field: p.field,
          }),
          ...at,
        });
        break;
      case "read":
        diags.push({
          severity: "error",
          code: "loom.projection-shared-field",
          message: diagMessage("loom.projection-shared-field#read", {
            name: proj.name,
            field: p.field,
            event: p.handler.event,
            writer: p.readsShared ? "shared" : "tenant",
          }),
          ...at,
        });
        break;
    }
  }
}

/** A `join <Agg> as x on <key>` loads rows by id, so the key is a stored field
 *  (of the source or of an earlier join's row) holding an `<Agg> id`
 *  (`loom.projection-join-key-mismatch`). */
function validateJoinKeys(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  diags: LoomDiagnostic[],
  _sys: SystemIR | undefined,
): void {
  for (const j of proj.query?.joins ?? []) {
    if (!isFieldPath(j.idRef)) {
      diags.push({
        severity: "error",
        code: "loom.projection-join-key-mismatch",
        message: diagMessage("loom.projection-join-key-mismatch#shape", {
          name: proj.name,
          aggregate: j.aggregate,
          alias: j.alias,
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
      continue;
    }
    const type = joinKeyType(j.idRef);
    // Only an unresolved name carries no type, and that is reported as such.
    if (!type) continue;
    const key = type.kind === "optional" ? type.inner : type;
    if (key.kind === "id" && key.targetName === j.aggregate) continue;
    diags.push({
      severity: "error",
      code: "loom.projection-join-key-mismatch",
      message: diagMessage("loom.projection-join-key-mismatch", {
        name: proj.name,
        aggregate: j.aggregate,
        alias: j.alias,
        type: typeLabel(type),
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
  }
}

/** True for a field reference: a name, or a member chain off one. */
function isFieldPath(e: ExprIR): boolean {
  if (e.kind === "paren") return isFieldPath(e.inner);
  if (e.kind === "member") return e.receiver.kind === "this" || isFieldPath(e.receiver);
  return e.kind === "ref";
}

/** The type of a field reference. */
function joinKeyType(e: ExprIR): TypeIR | undefined {
  if (e.kind === "paren") return joinKeyType(e.inner);
  if (e.kind === "member") return e.memberType;
  return e.kind === "ref" ? e.type : undefined;
}

/** Workflow-source query-time projection gates (the projection twin of the
 *  removed workflow-source view; workflow-instance-views.md).  A projection
 *  `from <Workflow>` reads the workflow's persisted instance rows
 *  (`instanceWireShape`) at query time.  Option A: NON-event-sourced (saga-state
 *  table) sources with `where`/`select` only.
 *
 *   - `loom.projection-workflow-source-not-observable` — the workflow has no
 *     readable instance state (no id-shaped correlation field).
 *   - `loom.projection-workflow-source-eventsourced-invalid` — an
 *     event-sourced workflow source (its instances are a per-request fold, no
 *     state table); the emit path for it is deferred (honest gate).
 *   - `loom.projection-workflow-source-join-invalid` — a `join` follow over
 *     a workflow source (by-id follows are aggregate-rooted).
 *   - `loom.projection-workflow-source-ignoring-no-effect` — an `ignoring`
 *     bypass over a workflow source (a workflow has no capability query-filters
 *     to bypass). */
function validateWorkflowSource(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  diags: LoomDiagnostic[],
): void {
  const q = proj.query;
  if (q?.sourceKind !== "workflow" || !q.source) return;
  const at = `${ctx.name}/${proj.name}`;
  const wf = ctx.workflows.find((w) => w.name === q.source);
  if (!wf) return; // an unresolved source is reported elsewhere.
  if (!wf.instanceWireShape) {
    diags.push({
      severity: "error",
      code: "loom.projection-workflow-source-not-observable",
      message: diagMessage("loom.projection-workflow-source-not-observable", {
        name: proj.name,
        wfName: wf.name,
      }),
      source: at,
      origin: proj.origin,
    });
    return;
  }
  if (wf.eventSourced) {
    diags.push({
      severity: "error",
      code: "loom.projection-workflow-source-eventsourced-invalid",
      message: diagMessage("loom.projection-workflow-source-eventsourced-invalid", {
        name: proj.name,
        wfName: wf.name,
      }),
      source: at,
      origin: proj.origin,
    });
  }
  if (q.joins.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-workflow-source-join-invalid",
      message: diagMessage("loom.projection-workflow-source-join-invalid", { name: proj.name }),
      source: at,
      origin: proj.origin,
    });
  }
  if (q.bypassAll || (q.bypassCaps?.length ?? 0) > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-workflow-source-ignoring-no-effect",
      message: diagMessage("loom.projection-workflow-source-ignoring-no-effect", {
        name: proj.name,
      }),
      source: at,
      origin: proj.origin,
    });
  }
}

/** Projection-source query-time projection gates (the projection twin of the
 *  removed projection-source view; projection.md v1.1).  A projection
 *  `from <OtherProjection>` reads the source projection's persisted `<Proj>Row`
 *  read-model table at query time, with `where`/`select` only.
 *
 *   - `loom.projection-source-not-materialized` — the source projection is
 *     itself query-time (a live read with NO row table), so there is nothing to
 *     read from. Source it from a folded (`on(e)`) projection, or from the
 *     aggregate directly.
 *   - `loom.projection-source-self` — a projection sourcing itself (`from` its
 *     own name) is a cycle.
 *   - `loom.projection-source-join-invalid` — a `join` follow over a
 *     projection source (by-id follows are aggregate-rooted).
 *   - `loom.projection-source-ignoring-no-effect` — an `ignoring` bypass over
 *     a projection source (a read-model row carries no capability query-filters). */
function validateProjectionSource(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  diags: LoomDiagnostic[],
): void {
  const q = proj.query;
  if (q?.sourceKind !== "projection" || !q.source) return;
  const at = `${ctx.name}/${proj.name}`;
  if (q.source === proj.name) {
    diags.push({
      severity: "error",
      code: "loom.projection-source-self",
      message: diagMessage("loom.projection-source-self", { name: proj.name }),
      source: at,
      origin: proj.origin,
    });
    return;
  }
  const src = ctx.projections.find((p) => p.name === q.source);
  if (!src) return; // an unresolved source is reported elsewhere.
  if (!isMaterializedProjection(src)) {
    diags.push({
      severity: "error",
      code: "loom.projection-source-not-materialized",
      message: diagMessage("loom.projection-source-not-materialized", {
        name: proj.name,
        srcName: src.name,
      }),
      source: at,
      origin: proj.origin,
    });
    return;
  }
  if (q.joins.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-source-join-invalid",
      message: diagMessage("loom.projection-source-join-invalid", { name: proj.name }),
      source: at,
      origin: proj.origin,
    });
  }
  if (q.bypassAll || (q.bypassCaps?.length ?? 0) > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-source-ignoring-no-effect",
      message: diagMessage("loom.projection-source-ignoring-no-effect", { name: proj.name }),
      source: at,
      origin: proj.origin,
    });
  }
}

/** The query-time comprehension gates (read-path-architecture.md rev.13).  A
 *  query-time / `join` projection is parsed, lowered, and validated here; every
 *  backend emits it (ported PR-C onward).
 *
 *   - `loom.projection-query-and-fold-invalid` — a query clause (`from`,
 *     `where`, `join`, `group by`, `select`) AND `on(e)` folds together.  A fold
 *     stores its row and no backend computes a clause over a stored one; a
 *     `requires` gate is no such clause.
 *   (The per-backend "not yet emitted" gate that once sat beside these was
 *   deleted when every backend ported the query-time projection emitter.)
 */
function validateQueryComprehension(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  diags: LoomDiagnostic[],
): void {
  const q = proj.query;
  if (!q) return;
  const clauses = [
    ...(q.source ? [`from ${q.source}`] : []),
    ...(q.filter ? ["where"] : []),
    ...(q.joins.length > 0 ? ["join"] : []),
    ...(q.groupBy?.length ? ["group by"] : []),
    ...(q.selects?.length ? ["select"] : []),
  ];
  if (clauses.length > 0 && proj.handlers.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-query-and-fold-invalid",
      message: diagMessage("loom.projection-query-and-fold-invalid", {
        name: proj.name,
        clauses: clauses.map((c) => `'${c}'`).join(", "),
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
    return;
  }
  // The `where` is a SELECTION position, exactly like a `find … where` and a
  // `retrieval` `where` — so it carries the SAME queryable-subset contract, and
  // for the same reason: every backend pushes it down to SQL.  It reaches SQL by
  // three different roads (a synthesised repository find, a direct-table read
  // for a workflow-/projection-sourced projection, a direct-table read for an
  // aggregation) and each one lowers through a predicate lowerer that can only
  // render the queryable subset.  Until this check existed, a richer `where`
  // (arithmetic, a collection op, a lambda) parsed and validated CLEAN and then
  // took one of two bad exits: node/drizzle threw the "validator should have
  // caught this" internal error at generate time, while the direct-table paths
  // on node and python DROPPED the filter silently — an endpoint returning
  // every row.  Reject it here, where the find/retrieval twins already do.
  if (q.filter) {
    const source = ctx.aggregates.find((a) => a.name === q.source);
    const offending =
      firstNonQueryablePredicate(q.filter) ??
      (source && firstUnknownColumnRef(q.filter, source, ctx, { allowSelfId: true })?.text);
    if (offending) {
      diags.push({
        severity: "error",
        code: "loom.projection-where-not-queryable",
        message: diagMessage("loom.projection-where-not-queryable", {
          name: proj.name,
          offending,
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
    }
  }
  // Row-fill discipline for a query-time projection (read-path-architecture.md
  // rev.13).  A `select` fills the declared row; its absence has two legal /
  // illegal shapes:
  //   - SHORTHAND (no declared fields + no `select`): the row IS the source's
  //     own wire shape — supported for an AGGREGATE source only (the `view X = A
  //     where P` replacement).  A workflow / projection shorthand source is
  //     gated: its wire shape is served by the native instance / read-model read
  //     already, so require an explicit `select`.
  //   - DECLARED FIELDS but no `select`: the fields would never be filled (an
  //     empty row).  Rejected — add a `select` (or drop the fields for shorthand).
  if (isQueryTimeProjection(proj) && (q.selects?.length ?? 0) === 0) {
    if (isShorthandProjection(proj)) {
      if (q.sourceKind === "workflow" || q.sourceKind === "projection") {
        diags.push({
          severity: "error",
          code: "loom.projection-shorthand-nonaggregate",
          message: diagMessage("loom.projection-shorthand-nonaggregate", {
            name: proj.name,
            source: q.source,
            sourceKind: q.sourceKind,
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
      }
    } else {
      diags.push({
        severity: "error",
        code: "loom.projection-fields-without-select",
        message: diagMessage("loom.projection-fields-without-select", {
          name: proj.name,
          source: q.source,
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
    }
  }
  // A `select` expression must RESOLVE.  Every backend's query-time emitter
  // renders each `select` expr straight into the per-row projection mapper, so
  // an unresolved name reaches the generated source as a FREE IDENTIFIER —
  // `{ orders: count }` — which is a hard compile error on the typed backends
  // and `undefined` on the untyped ones, from a model that otherwise validates
  // clean.
  //
  // A recognised WHOLE-TABLE AGGREGATION is exempt here: lowering normalises it
  // into `select.aggregate` (a disciplined shape a ported emitter consumes), so
  // it is a real feature rather than a bad name.  Whether the HOSTING backend
  // has ported that emit would be a deployable-level fact — and every backend
  // has, so there is no such gate.  What is left here is the genuine typo.
  // MIXING an aggregation with a per-row `select` is a GROUP BY — one row per
  // distinct value of the per-row column, not one row for the table.  That is
  // the GROUPED read model (M-T4.2): declare it with an explicit `group by`
  // clause (validated in `validateGroupBy` below); the mix WITHOUT the clause
  // stays an error, now with the fix in the message.
  const selects = q.selects ?? [];
  const aggregating = selects.filter((s) => s.aggregate);
  const grouped = (q.groupBy?.length ?? 0) > 0;
  if (!grouped && aggregating.length > 0 && aggregating.length < selects.length) {
    const perRow = selects.filter((s) => !s.aggregate).map((s) => s.field);
    diags.push({
      severity: "error",
      code: "loom.projection-groupby-missing",
      message: diagMessage("loom.projection-groupby-missing", {
        name: proj.name,
        aggregating: aggregating.map((s) => s.field).join(", "),
        perRow: perRow.join(", "),
        perRow2: perRow.join("/"),
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
  }
  if (grouped) validateGroupBy(ctx, proj, diags);
  else if (selects.length > 0 && aggregating.length === selects.length && q.joins.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-groupby-join-invalid",
      message: diagMessage("loom.projection-groupby-join-invalid#whole-table", {
        name: proj.name,
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
  }
  // A `select` fills a declared row field: its target must be one of them.  A
  // projection that declares none is a select-only row, whose fields ARE the
  // select targets.
  if (proj.stateFields.length > 0) {
    const declared = new Set(proj.stateFields.map((f) => f.name));
    for (const s of selects) {
      if (declared.has(s.field)) continue;
      diags.push({
        severity: "error",
        code: "loom.projection-select-unknown-field",
        message: diagMessage("loom.projection-select-unknown-field", {
          name: proj.name,
          field: s.field,
          declared: [...declared].join(", "),
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
    }
  }
  const joinRead = joinReadFieldNames(proj);
  for (const s of selects) {
    if (s.aggregate) {
      // An aggregation ARGUMENT must be a plain source column (`sum(o.total)`)
      // — every backend renders it as the bare column inside SQL's own
      // aggregate (`SUM(total)` / `g.Sum(o => o.Total)` / `sum(e.total)`), so
      // a computed expression (`sum(o.total + o.tax)`) or a bare unqualified
      // name (`sum(total)`) has no rendering at all and would CRASH codegen
      // with an internal error.  Gate it honestly.
      const arg = aggregateArg(s.aggregate);
      // The emitters read the argument with `sourceMemberChain`, so this asks the
      // same question: a chain broken by parentheses (`(o).total`) is a computed
      // expression too.  A joined row's member is refused by
      // `loom.projection-groupby-join-invalid`, which says why.
      if (
        arg &&
        (arg.kind !== "member" || (q.joins.length === 0 && sourceMemberChain(arg) === null))
      ) {
        diags.push({
          severity: "error",
          code: "loom.projection-aggregate-arg-not-columnar",
          message: diagMessage("loom.projection-aggregate-arg-not-columnar", {
            name: proj.name,
            field: s.field,
            op: s.aggregate.op,
            source: q.source,
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
        continue;
      }
      // Read off the COLUMN: an `avg`'s own type is `decimal` whatever it averages.
      const column = arg?.memberType;
      const ordering = s.aggregate.op === "min" || s.aggregate.op === "max";
      if (column && ordering && !hasExtremum(column)) {
        diags.push({
          severity: "error",
          code: "loom.projection-aggregate-unordered",
          message: diagMessage("loom.projection-aggregate-unordered", {
            name: proj.name,
            field: s.field,
            op: s.aggregate.op,
            type: typeLabel(column.kind === "optional" ? column.inner : column),
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
        continue;
      }
      if (column && !ordering && !isSummable(column)) {
        diags.push({
          severity: "error",
          code: "loom.projection-aggregate-not-numeric",
          message: diagMessage("loom.projection-aggregate-not-numeric", {
            name: proj.name,
            field: s.field,
            op: s.aggregate.op,
            type: typeLabel(column.kind === "optional" ? column.inner : column),
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
        continue;
      }
      checkAggregateDeclaredType(ctx, proj, s, diags);
      checkAggregateAbsence(ctx, proj, s, diags);
      if (arg && unsegregatedMoneyAmount(arg, q.groupBy ?? [])) {
        diags.push({
          severity: "warning",
          code: "loom.projection-money-sum-mixed-currency",
          message: diagMessage("loom.projection-money-sum-mixed-currency", {
            name: proj.name,
            field: s.field,
            op: s.aggregate.op,
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
      }
      continue;
    }
    // A row is built from what the query read, by a function that is handed no
    // repository, so a service that reads one has no place in it.
    const reading = readingServiceCall(s.expr, ctx);
    if (reading) {
      diags.push({
        severity: "error",
        code: "loom.projection-select-reads",
        message: diagMessage("loom.projection-select-reads", {
          name: proj.name,
          field: s.field,
          call: `${reading.service}.${reading.op}`,
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
      continue;
    }
    // A select-only row takes each field's type from its expression, and
    // `datetime - datetime` is a `duration` — a type with no column and no
    // wire form on any backend (it has no field syntax for the same reason).
    const selType = s.type?.kind === "optional" ? s.type.inner : s.type;
    if (selType?.kind === "primitive" && selType.name === "duration") {
      diags.push({
        severity: "error",
        code: "loom.projection-select-duration",
        message: diagMessage("loom.projection-select-duration", {
          name: proj.name,
          field: s.field,
        }),
        source: `${ctx.name}/${proj.name}`,
      });
      continue;
    }
    // The row's schema says a required field is never null, so a value that may
    // be absent cannot fill it.  A field read through a `join` is published
    // nullable whatever it declares (`joinReadFieldNames`), and an aggregate
    // has its own rule (`checkAggregateAbsence`).
    const declared = proj.stateFields.find((f) => f.name === s.field);
    if (
      s.type?.kind === "optional" &&
      declared &&
      !declared.optional &&
      declared.type.kind !== "optional" &&
      !joinRead.has(s.field)
    ) {
      const type = typeLabel(s.type.inner);
      diags.push({
        severity: "error",
        code: "loom.projection-select-optional",
        message: q.groupBy?.length
          ? diagMessage("loom.projection-select-optional#group-key", {
              name: proj.name,
              field: s.field,
              type,
            })
          : diagMessage("loom.projection-select-optional", {
              name: proj.name,
              field: s.field,
              type,
            }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
      continue;
    }
    const misAritied = misAritiedAggregation(s.expr);
    if (misAritied) {
      diags.push({
        severity: "error",
        code: "loom.projection-aggregate-arity",
        message:
          misAritied.op === "count"
            ? diagMessage("loom.projection-aggregate-arity#count", {
                name: proj.name,
                field: s.field,
              })
            : diagMessage("loom.projection-aggregate-arity#column", {
                name: proj.name,
                field: s.field,
                op: misAritied.op,
                argCount: misAritied.argCount,
              }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
      continue;
    }
    const unresolved = firstUnresolvedRefName(s.expr);
    if (!unresolved) {
      continue;
    }
    const hint = !WHOLE_TABLE_AGGREGATIONS.has(unresolved)
      ? ""
      : unresolved === "count"
        ? ` ('count' / 'count()' counts the rows)`
        : ` (a whole-table '${unresolved}' needs the aggregated column — write ` +
          `'${unresolved}(<alias>.<field>)')`;
    diags.push({
      severity: "error",
      code: "loom.projection-select-unresolved",
      message: diagMessage("loom.projection-select-unresolved", {
        name: proj.name,
        field: s.field,
        unresolved,
        source: q.source,
        hint,
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
  }
}

/** The first call in `e` to a domain service operation that reads a repository,
 *  itself or through another service. */
function readingServiceCall(
  e: ExprIR,
  ctx: BoundedContextIR,
): { service: string; op: string } | undefined {
  let found: { service: string; op: string } | undefined;
  walkExprDeep(e, (n) => {
    if (found || n.kind !== "call" || n.callKind !== "domain-service" || !n.serviceRef) return;
    const { service, op } = n.serviceRef;
    if (serviceOpReadRepos(ctx, service, op).length > 0) found = { service, op };
  });
  return found;
}

/** A required row field cannot hold an aggregate that may have no value: SQL
 *  answers NULL over no rows, and over a group whose every value is absent.  A
 *  number answers zero there; no other type has one. */
function checkAggregateAbsence(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  s: { field: string; type: TypeIR; aggregate?: ProjectionAggregateIR },
  diags: LoomDiagnostic[],
): void {
  if (aggregateHasZero(s.type)) return;
  const declared = proj.stateFields.find((f) => f.name === s.field);
  if (declared?.optional || declared?.type.kind === "optional") return;
  const grouped = (proj.query?.groupBy?.length ?? 0) > 0;
  // A group has at least one row, so a required column always has a value in it.
  if (grouped && s.type.kind !== "optional") return;
  diags.push({
    severity: "error",
    code: "loom.projection-select-optional",
    message: diagMessage("loom.projection-select-optional#aggregate", {
      name: proj.name,
      field: s.field,
      op: s.aggregate?.op,
      type: typeLabel(s.type.kind === "optional" ? s.type.inner : s.type),
      over: grouped ? "a group with no value" : "no rows",
    }),
    source: `${ctx.name}/${proj.name}`,
    origin: proj.origin,
  });
}

/** The declared row field an aggregate `select` fills must have the
 *  aggregation's OWN result type (M-T5.24 / `D-LONG-AVG-DEFAULTS`).
 *
 *  Load-bearing, not tidiness: the DECLARED type is what every backend's
 *  coercion dispatches on (`aggregateCoercion` reads `wireShape`, and
 *  `AggregateSelect.type` documents why — the response schema is built from the
 *  declared row).  So a declaration that disagrees with the aggregation SILENTLY
 *  re-codes the value, and each disagreement had its own failure:
 *
 *    `revenue: decimal = sum(o.total)`   money summed exactly in SQL, then
 *                                       shipped as a lossy float64 JSON number
 *                                       (measured: `Number(row.revenue ?? 0)`)
 *    `biggest: string  = max(o.total)`   the published schema says `z.string()`,
 *                                       the route ships a NUMBER — a response
 *                                       contradicting its own OpenAPI, hidden
 *                                       behind the row mapper's `as` cast
 *    `lines: money     = sum(o.qty)`     an int count dressed as a 4dp money
 *                                       string
 *
 *  ONE widening is admitted: `int` → `long`.  SQL's own `sum(int)` is a bigint
 *  and `count(*)` a bigint, so declaring `long` is the honest spelling for a
 *  total that can outgrow int32 — and it is how an author OPTS OUT of the
 *  range refusal an integral aggregate now carries (M-T5.23).  Nothing else
 *  widens: `money`→`decimal` loses exactness, `int`→`decimal` loses exactness
 *  past 2^53, and both are the defects above. */
function checkAggregateDeclaredType(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  s: { field: string; type: TypeIR; aggregate?: ProjectionAggregateIR },
  diags: LoomDiagnostic[],
): void {
  const declared = proj.stateFields.find((f) => f.name === s.field)?.type;
  // No declared field at all is `loom.projection-shorthand-*` / the row-shape
  // gates' business, not this one.
  if (!declared || !s.aggregate) return;
  // OPTIONALITY is not part of this check, on either side, and for a different
  // reason each way.  A declared `money?` is how the author says "SQL's NULL
  // over an empty table stays null instead of collapsing to 0"
  // (`AggregateCoercion.optional`) — their call, not a mismatch.  And the
  // RESULT inherits the aggregated COLUMN's nullability (`max(o.rate)` over a
  // `decimal?` column is `decimal?`), which says nothing about how the row
  // field should be declared.  Only the underlying type is the contract.
  const declaredInner = declared.kind === "optional" ? declared.inner : declared;
  const resultInner = s.type.kind === "optional" ? s.type.inner : s.type;
  const want = typeLabel(resultInner);
  const got = typeLabel(declaredInner);
  if (got === want) return;
  if (want === "int" && got === "long") return;
  diags.push({
    severity: "error",
    code: "loom.projection-aggregate-type-mismatch",
    message: diagMessage("loom.projection-aggregate-type-mismatch", {
      name: proj.name,
      field: s.field,
      op: s.aggregate.op,
      declared: got,
      result: want,
      hint:
        want === "money"
          ? " — the mean/total of a money column is money, and money crosses the wire as a fixed-scale string, not a float"
          : want === "int"
            ? " — or declare it 'long', which SQL's own sum/count already is"
            : "",
    }),
    source: `${ctx.name}/${proj.name}`,
    origin: proj.origin,
  });
}

/** The GROUPED read model's shape gates (M-T4.2).  A `group by` projection
 *  returns MANY rows — one per distinct value of the grouping columns — with
 *  the aggregate `select`s computed per group in SQL.  These checks pin the
 *  disciplined shape `groupedAggregates` (projection-aggregate.ts) hands every
 *  backend, so an emitter never guesses:
 *
 *   - `loom.projection-groupby-source-invalid` — grouping needs a plain
 *     AGGREGATE `from` source (the table the SQL groups over); no source,
 *     or a workflow / projection source, is rejected.
 *   - `loom.projection-groupby-keyed-invalid` — a grouped projection's
 *     rows are the groups, not id-keyed entities; `key:` doesn't apply.
 *   - `loom.projection-groupby-join-invalid` — a `join` is an app-level
 *     bulk load AFTER the query, so its columns can't participate in a SQL
 *     GROUP BY.
 *   - `loom.projection-groupby-no-aggregate` — a `group by` whose selects
 *     aggregate nothing is just DISTINCT; not the grouped read model.
 *   - `loom.projection-groupby-key-not-columnar` — every grouping column must
 *     be a bare source column (`o.status`) so it pushes down to SQL; computed
 *     keys (`o.placedAt.date`) are a later refinement.
 *   - `loom.projection-groupby-select-not-grouped` — a per-row `select` must
 *     name one of the grouping columns; anything else has no single value per
 *     group (the same rule SQL enforces). */
function validateGroupBy(ctx: BoundedContextIR, proj: ProjectionIR, diags: LoomDiagnostic[]): void {
  const q = proj.query;
  if (!q?.groupBy || q.groupBy.length === 0) return;
  const at = `${ctx.name}/${proj.name}`;

  if (proj.handlers.length > 0) {
    // A clause beside folds is `loom.projection-query-and-fold-invalid`;
    // nothing more to say here.
    return;
  }
  if (!q.source || q.sourceKind === "workflow" || q.sourceKind === "projection") {
    const why = q.source
      ? `its 'from ${q.source}' source is a ${q.sourceKind}`
      : "it has no 'from' source";
    diags.push({
      severity: "error",
      code: "loom.projection-groupby-source-invalid",
      message: diagMessage("loom.projection-groupby-source-invalid", { name: proj.name, why }),
      source: at,
      origin: proj.origin,
    });
    return;
  }
  if (proj.correlationField !== undefined) {
    diags.push({
      severity: "error",
      code: "loom.projection-groupby-keyed-invalid",
      message: diagMessage("loom.projection-groupby-keyed-invalid", {
        name: proj.name,
        correlationField: proj.correlationField,
      }),
      source: at,
      origin: proj.origin,
    });
  }
  if (q.joins.length > 0) {
    diags.push({
      severity: "error",
      code: "loom.projection-groupby-join-invalid",
      message: diagMessage("loom.projection-groupby-join-invalid", { name: proj.name }),
      source: at,
      origin: proj.origin,
    });
  }
  const selects = q.selects ?? [];
  if (!selects.some((s) => s.aggregate)) {
    diags.push({
      severity: "error",
      code: "loom.projection-groupby-no-aggregate",
      message: diagMessage("loom.projection-groupby-no-aggregate", { name: proj.name }),
      source: at,
      origin: proj.origin,
    });
  }
  // Grouping keys must be source columns — bare, or wrapped in ONE of the
  // supported computed-key transforms (`startOfDay()`) — so every backend can
  // render them into the SQL SELECT, GROUP BY and (deterministic) ORDER BY as
  // the same expression.  Arithmetic and every other computed shape stays out:
  // it has no single agreed SQL rendering across the five dialects.
  const keys: GroupKey[] = [];
  for (const g of q.groupBy) {
    const key = groupKeyOf(g);
    if (key === null) {
      diags.push({
        severity: "error",
        code: "loom.projection-groupby-key-not-columnar",
        message: diagMessage("loom.projection-groupby-key-not-columnar", {
          name: proj.name,
          source: q.source,
        }),
        source: at,
        origin: proj.origin,
      });
    } else if (!keys.some((k) => sameGroupKey(k, key))) {
      keys.push(key);
    }
  }
  // Each per-row select must project one of the grouping keys — one value
  // per group.  (An aggregate select is per-group by construction.)  The whole
  // key matches, transform included: `select day = o.placedAt` against
  // `group by o.placedAt.startOfDay()` is per-row, not per-group.
  for (const s of selects) {
    // A mis-aritied aggregation call is reported once, as such, above.
    if (s.aggregate || misAritiedAggregation(s.expr)) continue;
    const key = groupKeyOf(s.expr);
    if (key === null || !keys.some((k) => sameGroupKey(k, key))) {
      diags.push({
        severity: "error",
        code: "loom.projection-groupby-select-not-grouped",
        message: diagMessage("loom.projection-groupby-select-not-grouped", {
          name: proj.name,
          field: s.field,
        }),
        source: at,
        origin: proj.origin,
      });
    }
  }
}

function validateKey(ctx: BoundedContextIR, proj: ProjectionIR, diags: LoomDiagnostic[]): void {
  const keyField = proj.stateFields.find((f) => f.name === proj.correlationField);
  if (!keyField) {
    diags.push({
      severity: "error",
      code: "loom.projection-key-unknown",
      message: diagMessage("loom.projection-key-unknown", {
        name: proj.name,
        correlationField: proj.correlationField,
        suggestion: nearestName(
          proj.correlationField ?? "",
          proj.stateFields.map((f) => f.name),
        ),
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
    return;
  }
  if (keyField.type.kind !== "id") {
    diags.push({
      severity: "error",
      code: "loom.projection-key-not-id",
      message: diagMessage("loom.projection-key-not-id", {
        name: proj.name,
        correlationField: proj.correlationField,
      }),
      source: `${ctx.name}/${proj.name}`,
      origin: proj.origin,
    });
  }
}

function validateHandlers(
  ctx: BoundedContextIR,
  proj: ProjectionIR,
  diags: LoomDiagnostic[],
): void {
  // A fold allocates a row on an unseen key, and a required column must start
  // at a value: its default, else its type's zero.  A type with no zero has
  // nothing to start from (D-PROJECTION-ROW-SEED).
  if (proj.handlers.length > 0) {
    for (const field of foldRowUnseeded(proj)) {
      diags.push({
        severity: "error",
        code: "loom.projection-field-no-start",
        message: field.default
          ? diagMessage("loom.projection-field-no-start#caller", {
              name: proj.name,
              field: field.name,
            })
          : diagMessage("loom.projection-field-no-start", {
              name: proj.name,
              field: field.name,
              type: typeLabel(field.type),
            }),
        source: `${ctx.name}/${proj.name}`,
        origin: field.origin ?? proj.origin,
      });
    }
  }
  const seen = new Set<string>();
  const folds = new Map<object, readonly StmtIR[]>();
  eachContextBody(
    ctx,
    {
      expr: "a fold is a statement block",
      workflow: "a fold is a statement block, not a workflow body",
      test: "a fold is not a test",
    },
    (b) => {
      if (b.form === "stmts" && b.kind === "projection-fold") folds.set(b.decl, b.stmts);
    },
  );
  for (const h of proj.handlers) {
    const body = folds.get(h) ?? [];
    if (seen.has(h.event)) {
      diags.push({
        severity: "error",
        code: "loom.projection-duplicate-on",
        message: diagMessage("loom.projection-duplicate-on", {
          name: proj.name,
          param: h.param,
          event: h.event,
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
    }
    seen.add(h.event);

    // Routability: with no explicit `by`, the event must carry the key field
    // by name so the runtime can route by `e.<key>`.  With no `key:` at
    // all there is no key column to route to, so an explicit `by` does not
    // help either — the row has nowhere to store the routed key.
    const keyless = proj.correlationField === undefined;
    if (!h.correlation || keyless) {
      const event = ctx.events.find((e) => e.name === h.event);
      const carriesKey = !keyless && event?.fields.some((f) => f.name === proj.correlationField);
      if ((event || keyless) && !carriesKey) {
        diags.push({
          severity: "error",
          code: "loom.projection-event-unkeyed",
          message:
            proj.correlationField === undefined
              ? diagMessage("loom.projection-event-unkeyed#singleton", {
                  name: proj.name,
                  event: h.event,
                })
              : diagMessage("loom.projection-event-unkeyed#no-key-field", {
                  name: proj.name,
                  event: h.event,
                  correlationField: proj.correlationField,
                  param: h.param,
                }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
      }
    }

    // A running total needs a starting value.  A required field starts at its
    // type's zero; an optional one starts absent, and `absent + n` has no
    // answer, so it must declare the value it starts from.
    for (const stmt of body) {
      if ((stmt.kind !== "add" && stmt.kind !== "remove") || stmt.collection) continue;
      const fieldName = stmt.target.segments[stmt.target.segments.length - 1];
      const field = proj.stateFields.find((f) => f.name === fieldName);
      if (!field?.optional || field.default) continue;
      diags.push({
        severity: "error",
        code: "loom.projection-accumulate-optional",
        message: diagMessage("loom.projection-accumulate-optional", {
          name: proj.name,
          param: h.param,
          event: h.event,
          field: field.name,
          op: stmt.kind === "add" ? "+=" : "-=",
        }),
        source: `${ctx.name}/${proj.name}`,
        origin: proj.origin,
      });
    }

    // The key is immutable: the row is addressed by it, so a fold that assigns
    // it would move the row (or, under `by <expr>`, write a key the routing
    // never reads).  The allocation stamps the key from the routing value.
    for (const stmt of body) {
      if (assignsFoldKey(proj, stmt)) {
        diags.push({
          severity: "error",
          code: "loom.projection-key-assign",
          message: diagMessage("loom.projection-key-assign", {
            name: proj.name,
            param: h.param,
            event: h.event,
            key: proj.correlationField,
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
      }
    }

    // Fold purity — the projection/reactor boundary (reuses the applier
    // discipline).  A handler that emits or calls out is a reactor, not a
    // projection (a derived read model must be replayable).
    for (const stmt of body) {
      const impurity = foldImpurity(stmt);
      if (impurity) {
        diags.push({
          severity: "error",
          code: "loom.projection-fold-impure",
          message: diagMessage("loom.projection-fold-impure", {
            name: proj.name,
            param: h.param,
            event: h.event,
            impurity,
          }),
          source: `${ctx.name}/${proj.name}`,
          origin: proj.origin,
        });
      }
    }
  }
}

/** The impurity phrase for a fold statement, or `undefined` when it is a pure
 *  fold statement (assign / add / remove / let).
 *
 *  FAIL-CLOSED, deliberately.  This used to list the impure kinds and return
 *  `undefined` in the `default:` arm, so every kind nobody had thought about
 *  was silently *admitted* — and the backends' fold emitters then dropped it
 *  just as silently.  A `files.put(k, v)` in a fold lowers to `kind:
 *  "expression"` (`lower-stmt.ts`, the resource-op statement arm) and so
 *  passed this check, generated nothing on node, and shipped a projection
 *  whose declared effect never ran.  The four kinds a replayable fold can
 *  express are now the allowlist; everything else — present or future — is an
 *  error here, which is also what makes the node/elixir emitters' loud
 *  `default:` arms unreachable rather than merely unlikely. */
function foldImpurity(stmt: StmtIR): string | undefined {
  switch (stmt.kind) {
    // The pure, replayable fold vocabulary.
    case "assign":
    case "add":
    case "remove":
    case "let":
      // Pure by KIND, but a value is an expression, and an expression can
      // reach outside the event: `blob := files.get(k)` reads a bucket on
      // every replay.  No fold emitter has a resource client in scope either
      // (.NET / Java / Phoenix threw mid-generation).
      return outboundCallIn(stmt);
    case "emit":
      return "emits an event";
    case "call":
      return `calls '${stmt.name}'`;
    case "precondition":
    case "requires":
      return `contains a '${stmt.kind}' guard`;
    case "expression":
      // A bare call written for its EFFECT — a resource verb
      // (`files.put(…)`), a domain-service member call, a method call on some
      // receiver.  Every one of them reaches outside the event, which is
      // precisely the projection/reactor boundary this check draws.
      return `calls '${effectCallName(stmt.expr)}' for its effect`;
    case "return":
      return "contains a 'return'";
    case "append":
      return `appends a '${stmt.aggName}' row`;
    case "for-each":
      return "contains a 'for'";
    case "variant-match":
      return "contains an effect-form 'match'";
    case "if":
      // A conditional fold is not replayable the way the four pure kinds are:
      // the projection emitters render a straight-line fold, so a branch would
      // be dropped silently.  Fail closed, like every other non-allowlisted
      // kind.
      return "contains an 'if' branch";
    default: {
      // Wave 2 packet 2.3 — every `StmtIR` kind is already listed above
      // (this function's own docstring explains why that allowlist shape is
      // load-bearing); this turns it into a compile-time guarantee too.
      const _exhaustive: never = stmt;
      return _exhaustive;
    }
  }
}

/** The impurity phrase for the first resource / remote-api call anywhere
 *  under a fold statement's expressions, or `undefined` when there is none. */
function outboundCallIn(stmt: StmtIR): string | undefined {
  let found: string | undefined;
  walkStmtExprsDeep(stmt, (e) => {
    // A read of another aggregate (`T.get(id)`): a fold has no repository, so
    // the call stays unresolved on the repository's name.
    if (!found && e.kind === "method-call" && e.receiver.kind === "ref") {
      if (e.receiver.refKind === "unknown" && e.receiver.name.endsWith("Repository")) {
        found = `reads '${e.receiver.name.slice(0, -"Repository".length)}.${e.member}(...)'`;
        return;
      }
    }
    if (found || e.kind !== "call") return;
    if (e.callKind === "resource-op" && e.resourceOp) {
      found = `${e.resourceOp.resourceName}.${e.resourceOp.verb}`;
    } else if (e.callKind === "remote-api-op" && e.remoteApiOp) {
      found = `${e.remoteApiOp.resourceName}.${e.remoteApiOp.operationId}`;
    }
  });
  if (found?.startsWith("reads ")) return found;
  return found ? `calls the resource operation '${found}(...)'` : undefined;
}

/** Best-effort name of the call a bare expression-statement performs, for the
 *  impurity phrase.  Falls back to the expression kind when the statement is
 *  not call-shaped (the message stays readable either way). */
function effectCallName(e: ExprIR): string {
  if (e.kind === "call") return e.name;
  if (e.kind === "method-call") return e.member;
  return e.kind;
}
