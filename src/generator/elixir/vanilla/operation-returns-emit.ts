// ---------------------------------------------------------------------------
// Vanilla operation `or`-union returns — exception-less.md (A3), global plan
// T2.c.  An `operation foo(): Success or NotFound { return NotFound { … } }`
// produces a tagged result the controller translates to HTTP: a success → 200
// with the wire body, an error variant → an RFC-7807 ProblemDetails at the
// variant's mapped status (`errorStatusOverrides[tag] ?? defaultErrorStatus`).
//
// Vanilla's natural carrier is a tagged tuple — the context function returns
// `{:ok, value} | {:error, <tag>, data_map}`, and the controller `case`s on it.
// No per-variant struct module is needed (the data rides as a plain map, the
// same RFC-7807 §3.2 extension shape the other backends emit).
// ---------------------------------------------------------------------------

import { operationVersionCheck, readsIfMatch } from "../../../ir/enrich/version-check.js";
import { operationLadder } from "../../../ir/plan/gate-ladder.js";
import { variantTag } from "../../../ir/stdlib/unions.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ChannelIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  ExprIR,
  OperationIR,
  PayloadIR,
  ProvSite,
  StmtIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { commandAudited } from "../../../ir/util/command-audited.js";
import { operationIdOf } from "../../../ir/util/declared-request.js";
import { branchesContain } from "../../../ir/util/if-normal-form.js";
import { operationGates } from "../../../ir/util/op-gates.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { eventsCarryRowTenant } from "../../../ir/util/tenant-stance.js";
import { valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { walkExprDeep, walkStmtsDeep } from "../../../ir/util/walk.js";
import { errorVariantCode } from "../../../ir/util/wire-policy.js";
import { elixirMatchRefusal } from "../../../ir/validate/checks/elixir-match-stmt-checks.js";
import {
  elixirLocal,
  elixirOpAction,
  escapeElixirIdent,
  snake,
  upperFirst,
} from "../../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { numericEncode } from "../../_numeric/target.js";
import { renderPhoenixDomainOperation, renderPhoenixLogCall } from "../../_obs/render-phoenix.js";
import { RFC7807_MEMBERS, type UnionMoneyKey, unionMoneyArms } from "../../_payload/union-wire.js";
import { camelId } from "../../_symbols/plan.js";
import { type SourceMapSubRegion, statementSubRegions } from "../../_trace/sourcemap.js";
import {
  type ElixirChannelsCfg,
  elixirDispatchCall,
  opEmitsDurableEvent,
} from "../channels-emit.js";
import { contextHasDispatcher } from "../dispatch-emit.js";
import { opBodyStmtsDeep, opUsesCurrentUser, stmtUsesParam } from "../domain/predicates.js";
import { areaNamespace, platformModule } from "../layout.js";
import { type RenderCtx, renderExpr } from "../render-expr.js";
import { exErrorVariant, exFixedDetail, exProblemResponse } from "../wire-policy-ex.js";
import { auditRecordCall, wireSnapshot } from "./audit-emit.js";
import { opPersistInvariantPipes } from "./changeset-emit.js";
import { exInstantWire, exLineageValue } from "./codec-spelling-ex.js";
import {
  appModuleOf,
  denialClause,
  denialOverrides,
  denialResponse,
  denialTerm,
  disallowedResponse,
  disallowedTerm,
  type ErrorStatusMap,
  guardErrorModule,
  guardRaiseLine,
  opGuardEnsureClauses,
  opHasWireDenial,
  wireValidationResponse,
} from "./denial.js";
import { opRowFreeGates } from "./gate.js";
import { renderElixirIfStmt } from "./if-stmt-emit.js";
import { renderElixirMatchStmt } from "./match-stmt-emit.js";
import { ELIXIR_NUMERIC } from "./numeric-codec.js";
import { applyFnName, opStagesForSave, saveFnName } from "./op-in-memory.js";
import { paramGuardClause } from "./op-param-guards.js";
import { isOpTree, opPaths, renderOpTree } from "./op-tree.js";
import { collectVanillaLeaves, provColumn, provenancedFieldsOf } from "./provenance-emit.js";
import { isRefCollFieldName, refCollPutAssocValue } from "./ref-collection-emit.js";
import {
  decideArmBeforePersist,
  renderElixirUnionReturn,
  returnAlwaysFails,
  returnCanFail,
} from "./union-return-emit.js";
import { valueRowFieldsOf } from "./value-collection-schema-emit.js";
import { EXPECTED_VERSION_BIND, recordAtExpected, savesLockVersion } from "./version-check-ex.js";

/** One operation body's exact emitted text plus its per-statement
 *  sub-regions — surfaced by `renderReturningOpFunction` (and the sibling
 *  `renderNamedOpFunction` in `context-emit.ts`, which shares this type) when
 *  `opFragments` is passed, to the caller that owns the recorder and the
 *  POOLED per-context module's final content (`emitVanillaContextModule` in
 *  `context-emit.ts`), which anchors it via `SourceMapRecorder.fragment`.
 *
 *  Vanilla has no pre-joined statement renderer to split into a chunked
 *  sibling — `renderReturningStmt` already renders one (possibly multi-line)
 *  string per statement, so the existing per-statement map each caller builds
 *  (`bodyLines`) IS the chunk list; no separate chunk-producing renderer is
 *  needed here (contrast the TS/.NET/Python backends, which pre-join and so
 *  need a `renderXStatementChunks` sibling).  Covers only the REGULAR
 *  (non-extern, non-event-sourced) named/returning operation body path —
 *  extern check bodies, event-sourced init, and appliers are out of scope for
 *  this milestone. */
export interface OpFragment {
  fragmentText: string;
  subRegions: SourceMapSubRegion[];
  /** The whole function the fragment sits in, when the file renders the same
   *  body in more than one function (an op and its apply step). */
  within?: string;
}

/** The wire field list a returning op's success branch serialises `record`
 *  into — the declared response record's rows the find/CRUD controllers
 *  expose, so the success body matches what `GET /<plural>/:id` returns for
 *  the same aggregate (an op success body is the same read boundary, RS-25). */
function wireFieldsOf(
  agg: AggregateIR,
  payloads: readonly PayloadIR[],
): { field: string; wire: string }[] {
  return responseWireFor(payloads, agg).map((f) => ({
    field: snake(f.name),
    wire: f.name,
  }));
}

/** The PRIVATE operations `op`'s body calls as bare statements, transitively
 *  and in call order, deduped.  A private op is not routed (no controller, no
 *  route) and exists to be called from a sibling operation — vanilla now emits
 *  each one it needs as a `defp __op_<name>/n` pure struct transform
 *  ({@link renderPrivateOpHelpers}).
 *
 *  The scan rides `walkStmtsDeep` rather than looping `op.statements`, so a call
 *  nested in a `variant-match` arm or a block-bodied lambda is seen too — the
 *  traversal dead-zone CLAUDE.md's "No hand-rolled IR walks" rule names. */
export function privateOpsCalledFrom(
  op: OperationIR,
  agg: Pick<AggregateIR, "operations">,
): OperationIR[] {
  const byName = new Map((agg.operations ?? []).map((o) => [o.name, o]));
  const out: OperationIR[] = [];
  const seen = new Set<string>([op.name]);
  const visitOp = (o: OperationIR): void => {
    for (const s of o.statements) {
      walkStmtsDeep(s, (inner) => {
        if (inner.kind !== "call" || inner.target !== "private-operation") return;
        if (seen.has(inner.name)) return;
        const callee = byName.get(inner.name);
        if (!callee) return;
        seen.add(inner.name);
        out.push(callee);
        visitOp(callee);
      });
    }
  };
  visitOp(op);
  return out;
}

/** Every statement of every private operation `op` transitively calls — the
 *  write set `persistPutBodies` has to union into the caller's persist tail. */
function calleeStatements(op: OperationIR, agg: Pick<AggregateIR, "operations">): StmtIR[] {
  return privateOpsCalledFrom(op, agg).flatMap((callee) => {
    const stmts: StmtIR[] = [];
    for (const s of callee.statements) walkStmtsDeep(s, (inner) => stmts.push(inner));
    return stmts;
  });
}

/** The `defp __op_<name>(record, <params…>)` pure struct transforms a module
 *  needs for the private operations its rendered op bodies call.
 *
 *  Shape: exactly the callee's own body statements, threading and returning
 *  `record`.  NOT the public `<op>_<agg>/2` context fn — that one persists and
 *  returns `{:ok, struct}`, so calling it mid-operation would commit a partial
 *  write inside the caller's optimistic-lock window.  Params bind positionally
 *  from the call-site arguments (the same spelling `renderExpr` gives a
 *  `refKind: "param"` reference), so no params-map marshalling is needed.
 *
 *  Deduped across the module's ops by callee name; empty (byte-identical
 *  output) when nothing calls a private operation. */
export function renderPrivateOpHelpers(
  ops: readonly OperationIR[],
  agg: Pick<AggregateIR, "operations">,
  ctx: BoundedContextIR,
  contextModule: string,
  aggForCtx?: EnrichedAggregateIR,
  /** Render the bodies in DOCUMENT struct mode (`shape: document` — the op runs
   *  over the rehydrated embed, not a flattened row), matching `docOpStructBody`'s
   *  own `RenderCtx`. */
  docStruct = false,
): string[] {
  const wanted = new Map<string, OperationIR>();
  for (const op of ops) {
    for (const callee of privateOpsCalledFrom(op, agg)) wanted.set(callee.name, callee);
  }
  if (wanted.size === 0) return [];
  const out: string[] = [];
  for (const callee of wanted.values()) {
    const rc: RenderCtx = {
      thisName: "record",
      contextModule,
      // No lineage capture and no emit fan-out in a helper: both are
      // persist-path effects owned by the CALLER's tail, which runs once.
      captureProvenance: false,
      dropEmits: true,
      ...(docStruct ? { docStruct: true } : {}),
      ...(aggForCtx ? { agg: aggForCtx } : {}),
    };
    const stmts = callee.statements.filter((s) => s.kind !== "emit");
    // An unused binding trips `mix compile --warnings-as-errors`, so a param the
    // callee's body never reads is underscored (the same rule the named-op and
    // pure-core renderers apply to their own param binds).
    const params = callee.params.map((p) => {
      const name = escapeElixirIdent(snake(p.name));
      return stmts.some((s) => stmtUsesParam(s, p.name)) ? name : `_${name}`;
    });
    const head = ["record", ...params].join(", ");
    out.push(
      "",
      `  # Private operation \`${callee.name}\` as a pure struct transform — the`,
      `  # CALLER persists the columns it assigns (persistPutBodies unions them).`,
      `  defp __op_${snake(callee.name)}(${head}) do`,
      ...stmts.map((s, i) => renderReturningStmt(s, ctx, rc, i)),
      "    record",
      "  end",
    );
  }
  return out;
}

/** The `Ecto.Changeset` put bodies that persist the columns an operation body
 *  assigned (deduped, declaration order) onto the threaded `record` — shared by
 *  the named-op persist tail (`context-emit.ts`) and the returning-op persist
 *  tail here.  An EMBEDDED containment (`embeds_many`/`embeds_one`) round-trips
 *  via `put_embed`; a RELATIONAL containment (`has_many`/`has_one` child table,
 *  §11c) round-trips via `put_assoc` — the schema's `on_replace: :delete` rewrites
 *  the child rows, and the body already rebound `record.<field>` to the mutated
 *  list of part STRUCTS (`renderNew` emits `%Ctx.Part{…}`, mixed with the
 *  preloaded structs), which `put_assoc` accepts.  Scalar columns (incl. the
 *  co-located `<field>_provenance` backing columns the body assigned) via
 *  `put_change`.  Each is a real schema column on the mutated `record`, so
 *  `put_change`/`put_embed`/`put_assoc` is safe.
 *
 *  `relationalContainments` is the set of (snake-cased) containment field names
 *  this aggregate persists as child tables rather than inline jsonb — computed
 *  once by the caller via `usesRelationalContainments`, so the embedded-vs-
 *  relational shape decision is NOT duplicated here (it stays the single
 *  schema-emit predicate). */
export function persistPutBodies(
  op: OperationIR,
  agg: AggregateIR,
  appModule: string,
  ctxModule: string,
  relationalContainments: ReadonlySet<string> = new Set(),
  /** The owner context's aggregates — a reference collection whose target is
   *  not among them persists through its join-row schema (`isForeignRefColl`). */
  pool: readonly { name: string }[] = [agg],
  valueRowFields: ReadonlySet<string> = new Set(),
  /** The save of an apply step's struct: a reference collection's new rows
   *  are on the struct (`op-in-memory.ts`), not in a body local. */
  refCollOnRecord = false,
): string[] {
  const containNames = new Set(agg.contains.map((c) => snake(c.name)));
  const assignedFields = opWrittenFields(op, agg);
  const provNames = new Set(provenancedFieldsOf(agg).map((f) => snake(f.name)));
  // Second-precision `:utc_datetime` columns — see the truncation note below.
  const datetimeColumns = new Set(
    agg.fields
      .filter((f) => {
        const t = f.type.kind === "optional" ? f.type.inner : f.type;
        return t.kind === "primitive" && t.name === "datetime";
      })
      .map((f) => snake(f.name)),
  );
  const provColumns = assignedFields.filter((f) => provNames.has(f)).map((f) => provColumn(f));
  return [
    ...assignedFields.map((f) => {
      // An EMBEDDED containment (`embeds_many`/`embeds_one`) round-trips via
      // `put_embed`; a RELATIONAL containment (`has_many`/`has_one` child table,
      // §11c) via `put_assoc` (the schema's `on_replace: :delete` rewrites the
      // child rows — `record.<field>` already holds the mutated part structs); a
      // reference collection (`X id[]` → `many_to_many`) resolves its mutated id
      // list back to target structs and `put_assoc`s them (the schema's
      // `on_replace: :delete` rewrites the join rows); plain scalar columns (incl.
      // the provenance backing columns) via `put_change`.
      if (containNames.has(f)) {
        // RELATIONAL: `put_assoc` over the mutated child list, NORMALISED to
        // put_assoc-ready maps by `__put_assoc_parts/1` (the context helper).
        // A bare part STRUCT with a nil PK is NOT inserted by `put_assoc`
        // (Ecto treats a struct as an already-persisted row → empty changeset,
        // verified by boot — the child row silently never persists); a plain map
        // WITH `id` is kept/updated, WITHOUT `id` is inserted.  The helper drops
        // the struct's `__meta__` / timestamps / unloaded `belongs_to` / nil
        // fields so existing rows keep their PK and new ones insert cleanly.
        return relationalContainments.has(f)
          ? `Ecto.Changeset.put_assoc(:${f}, __put_assoc_parts(record.${f}))`
          : `Ecto.Changeset.put_embed(:${f}, record.${f})`;
      }
      // A value-object collection (`charges: Charge[]`) is a `has_many` child
      // table, not a column: `force_change` on it raises ("changing assocs with
      // force_change/3 is not supported" — a 500 on every such op).  Rebuild its
      // rows and `put_assoc` them over the loaded struct (M-T6.94).
      if (valueRowFields.has(f)) {
        return `Ecto.Changeset.put_assoc(:${f}, __put_value_rows(record.${f}, record.__struct__, :${f}))`;
      }
      const refValue = refCollOnRecord
        ? isRefCollFieldName(agg, f)
          ? `record.${f}`
          : null
        : refCollPutAssocValue(appModule, ctxModule, agg, f, pool);
      if (refValue) {
        // The body bound a local `<field>` holding the new id list (it left
        // `record.<field>` as the loaded assoc so put_assoc can replace it).
        return `Ecto.Changeset.put_assoc(:${f}, ${refValue})`;
      }
      // FORCE the change: the op body rebinds `record = %{record | f: newval}`
      // BEFORE this changeset is built, so the changeset's DATA already carries the
      // new value.  `put_change/3` DROPS a change whose value equals the data
      // (`Ecto.Type.equal?`), leaving an EMPTY changeset — `Repo.update` then runs
      // no SQL and the operation's write is silently lost.  `force_change/3` stores
      // it regardless, so the assigned column actually persists.
      //
      // A `datetime` column is `:utc_datetime` (SECOND precision — schema-emit's
      // `mapTypeToEcto`), and `force_change` bypasses casting, so a microsecond
      // DateTime — which `now()` renders to (`DateTime.utc_now()`) — makes Ecto
      // refuse the DUMP:
      //
      //     ** (ArgumentError) :utc_datetime expects microseconds to be empty,
      //        got: ~U[2026-08-05 19:32:36.811626Z]
      //
      // …a raw 500 on the operation.  `stamp-emit` already truncates for exactly
      // this reason (its `stampFieldIsDatetime` seam, B7), and `audit-emit` /
      // `provenance-emit` truncate their own `:utc_datetime` writes — the
      // OPERATION assignment path was the one arm that never reached the same
      // rule.  Found 2026-08-05 by the caller-census drain: `softDelete()`
      // (`deletedAt := now()`) got its first runtime caller and 500'd.
      return datetimeColumns.has(f)
        ? `Ecto.Changeset.force_change(:${f}, __truncate_dt(record.${f}))`
        : `Ecto.Changeset.force_change(:${f}, record.${f})`;
    }),
    ...provColumns.map((c) => `Ecto.Changeset.force_change(:${c}, record.${c})`),
  ];
}

/** The (snake-cased) fields an operation body writes, deduped, in first-write
 *  order: the op's OWN writes plus those of every private operation its body
 *  calls (transitively).  A bare `recompute()` really runs
 *  (`renderReturningStmt`'s `call` arm → `record = __op_recompute(record)`), so
 *  the columns IT assigns have to reach the persist tail — walking only
 *  `op.statements` would compute the mutation and then silently drop it at
 *  persist.  `assign` (`field := v`), collection `add`/`remove`
 *  (`items += Item{…}`) and scalar compound `add`/`remove` (`total += n`) all
 *  re-bind a real schema column on `record`. */
export function opWrittenFields(op: OperationIR, agg: AggregateIR): string[] {
  const out: string[] = [];
  for (const s of [...opBodyStmtsDeep(op.statements), ...calleeStatements(op, agg)]) {
    if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") continue;
    const f = snake(s.target.segments[0] ?? "");
    if (f.length > 0 && !out.includes(f)) out.push(f);
  }
  return out;
}

/** Does this op (or a private op it calls) rewrite a RELATION-backed field — a
 *  containment (`has_many`/`has_one` child table, or `embeds_*`) or a value-object
 *  collection (`charges: Money[]` → a `has_many` child table)?
 *
 *  Such a field persists through `put_assoc` / `put_embed` / `force_change`, and
 *  all three DIFF the new value against the changeset's DATA.  The op body
 *  rebinds `record = %{record | lines: …}` before the persist tail builds its
 *  changeset, so when the changeset is built over that mutated `record` the
 *  data already lacks the removed child: Ecto diffs the list against itself,
 *  finds nothing missing, and issues no DELETE — `lines -= l` answered 2xx and
 *  left the row (M-T6.94).  (An ADD survived only because the new element has
 *  no PK, so it reads as an insert either way.)  When this holds, the persist
 *  tail builds its changeset over `__original` — the struct as loaded — so
 *  the relation diff sees the real before/after.  A reference collection
 *  (`X id[]`) is NOT listed: its body binds a separate id-list local and leaves
 *  `record.<field>` as loaded, so it already diffs correctly. */
export function opRewritesRelation(op: OperationIR, agg: AggregateIR): boolean {
  const relationFields = new Set([
    ...agg.contains.map((c) => snake(c.name)),
    ...valueCollectionsFor(agg).map((vc) => snake(vc.fieldName)),
  ]);
  if (relationFields.size === 0) return false;
  return [...opBodyStmtsDeep(op.statements), ...calleeStatements(op, agg)].some((s) => {
    if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return false;
    return relationFields.has(snake(s.target.segments[0] ?? ""));
  });
}

/** An operation that declares an `or`-union return type (exception-less). */
export function isReturningOperation(op: OperationIR): boolean {
  return !!op.returnType;
}

/** True when an operation body raises at least one domain event (`emit`).  Such
 *  a body is restructured to persist-then-dispatch (S5a) — the `emit`s are hoisted
 *  out of the interleaved body and fanned out AFTER `persist_change` commits, so
 *  no phantom event fires on a failed write and each event reaches the context
 *  `Dispatcher` (the saga seam), not just the subscriber-less raw broadcast. */
export function opEmitsEvent(op: OperationIR): boolean {
  return op.statements.some((s) => branchesContain(s, (n) => n.kind === "emit"));
}

/** Does an operation carry any `requires`/`precondition` guard?  A guarded op's
 *  HTTP-boundary context fn short-circuits to a typed denial tuple
 *  (`{:error, :forbidden}` / `{:error, :precondition_failed}`) instead of
 *  raising an `ArgumentError` (which the fallback handler would turn into a 500);
 *  the controller maps those to 403 / 422.  Gates both the `with ensure(...)`
 *  body wrap AND the matching controller denial clauses, so the two never
 *  disagree.  A guard-free op stays byte-identical. */
export function opHasGuards(op: OperationIR): boolean {
  return op.statements.some((s) =>
    branchesContain(s, (n) => n.kind === "requires" || n.kind === "precondition"),
  );
}

/** One `requires`/`precondition` statement → an `ensure/2` with-clause.  A
 *  `requires` (authorisation gate) denies with `:forbidden` → 403; a
 *  `precondition` denies with `:precondition_failed` → 422.  Identical atoms +
 *  status mapping to the vanilla workflow (`workflow-execution-emit.ts`) and
 *  ES-command (`eventsourced-emit.ts`) renderers, so every guard path across the
 *  Phoenix backend maps to the same HTTP status. */
export function renderOpGuardClause(
  s: Extract<StmtIR, { kind: "requires" | "precondition" }>,
  rc: RenderCtx,
  /** The operation's param names — the request body a wire-rung denial can
   *  point into.  A named `precondition` classified wire-translatable
   *  against this set denies with `{:validation_failed, errors}` instead of the
   *  domain floor; everything else denies as usual. */
  wireAvailable?: ReadonlySet<string>,
): string {
  return `:ok <- ensure(${renderExpr(s.expr, rc)}, ${denialTerm(s, wireAvailable, (e) => renderExpr(e, rc))})`;
}

/** Does the operation declare a `when` canCommand state gate (criterion.md use
 *  site 2)?  A `when`-gated op evaluates the predicate against the loaded
 *  aggregate BEFORE the body runs; false → 409 Conflict.  Parity gate for the
 *  controller's `{:error, :disallowed}` denial arm + the shared `ensure/2`. */
export function opHasWhenGate(op: OperationIR): boolean {
  return op.when !== undefined;
}

/** The `when` state gate → a leading `:ok <- ensure(<pred>, :disallowed)`
 *  with-clause.  The predicate reads the loaded `record`'s own state (op params
 *  are out of scope by design); a false predicate short-circuits the `with` to
 *  `{:error, {:disallowed, msg}}`, which the controller maps to 409 Conflict —
 *  parity with Hono/​.NET/​Java/​Python's `DisallowedError` → 409, message included
 *  (RS-17).  Rendered FIRST in the guard chain so the state gate precedes any
 *  `precondition`. */
function renderWhenGateClause(aggName: string, op: OperationIR, rc: RenderCtx): string {
  return `:ok <- ensure(${renderExpr(op.when as ExprIR, rc)}, ${disallowedTerm(aggName, op)})`;
}

/** All hoisted guard with-clauses for an op, in evaluation order: the `when`
 *  state gate (→ `:disallowed` / 409) first, then each `requires` (→ `:forbidden`
 *  / 403) and `precondition` (→ `:precondition_failed` / 422) in body order.
 *  An op with no `when` contributes only its requires/precondition clauses. */
export function collectOpGuardClauses(aggName: string, op: OperationIR, rc: RenderCtx): string[] {
  // The request body a wire-rung denial can point into is the op's own params —
  // the same `available` set `routes-builder.ts` / `_i18n/validation-catalog.ts`
  // classify an `<Op>Request` refine against.
  const wireAvailable = new Set(op.params.map((p) => p.name));
  // The gate ladder (`ir/plan/gate-ladder.ts`): the leading `requires` gates
  // that read no row, then those that read the row, then `when`, then the
  // remaining `requires`/`precondition`s in body order.
  const leading = new Set<StmtIR>(operationGates(op));
  const clauses: string[] = operationLadder(op, { readsIfMatch: false }).flatMap((step) => {
    switch (step.step) {
      case "requires":
      case "row-requires":
        return gateClauses(step.gate, rc, wireAvailable);
      case "when":
        return [renderWhenGateClause(aggName, op, rc)];
      case "read":
      case "load":
      case "version":
        return [];
      default: {
        const unreachable: never = step;
        return unreachable;
      }
    }
  });
  for (const s of op.statements) {
    if ((s.kind === "requires" || s.kind === "precondition") && !leading.has(s)) {
      clauses.push(...gateClauses(s, rc, wireAvailable));
    }
  }
  return clauses;
}

/** The `ensure/2` with-clauses of one `requires`/`precondition` statement: a
 *  declared field limit denies one side at a time, each under its own
 *  `field.<limit>` code; anything else is one clause. */
export function gateClauses(
  s: Extract<StmtIR, { kind: "requires" | "precondition" }>,
  rc: RenderCtx,
  wireAvailable: ReadonlySet<string>,
): string[] {
  return opGuardEnsureClauses(s, wireAvailable, (e) => renderExpr(e, rc));
}

/** Wrap an operation body (its rendered 4-space-indented `bodyLines` + persist
 *  tail) in a leading `with :ok <- ensure(...)` guard chain, so a failed
 *  `requires`/`precondition` short-circuits to `{:error, :forbidden}` /
 *  `{:error, :precondition_failed}` BEFORE any mutation or persist runs — the
 *  controller maps those to 403 / 422 (vs the old `raise(ArgumentError, …)`,
 *  which the fallback handler turned into a 500).  The `with` default `else`
 *  passes the `{:error, atom}` tuple straight through as the function's return
 *  value.  Mirrors the workflow / ES-command `ensure/2` guard shape.  Returns
 *  the wrapped lines (guards hoisted ahead of the body — the guards read only
 *  `record` fields + params, both bound before the `with`). */
export function wrapOpBodyWithGuards(guardClauses: string[], innerLines: string[]): string[] {
  const header = `    with ${guardClauses.join(",\n         ")} do`;
  // Re-indent the body + persist two spaces deeper for the `do` block; skip
  // blank lines so no trailing whitespace is emitted (`mix compile
  // --warnings-as-errors` / Biome would flag it).
  const inner = innerLines.join("\n").replace(/^(?=.)/gm, "  ");
  return [header, inner, "    end"];
}

/** A returning op whose body falls through to its aggregate success variant
 *  (`Order` in `Order or NotFound`) — the only branch that commits a state
 *  change (and thus the only one with an `{:ok, saved}` seam to dispatch after).
 *  Extracted so the controller's `{:error, changeset}` clause gating matches the
 *  body's persist decision exactly. */
export function returningOpHasSuccessPath(op: OperationIR, agg: AggregateIR): boolean {
  const lastIsReturn = op.statements[op.statements.length - 1]?.kind === "return";
  const succeedsWithAggregate =
    op.returnType?.kind === "union" &&
    op.returnType.variants.some((v) => v.kind === "entity" && v.name === agg.name);
  return !lastIsReturn && succeedsWithAggregate;
}

/** Does an op body mutate aggregate state (`assign` / collection or scalar
 *  `add`/`remove`)?  This is exactly the condition under which
 *  `persistPutBodies` is non-empty — its put bodies are keyed off those three
 *  statement kinds (plus the co-located provenance columns, a subset of the
 *  assigned fields).  A mutating returning op MUST persist regardless of its
 *  success-path SHAPE (fall-through vs explicit `return this`) — S12. */
export function opMutatesState(op: OperationIR): boolean {
  return opBodyStmtsDeep(op.statements).some(
    (s) => s.kind === "assign" || s.kind === "add" || s.kind === "remove",
  );
}

/** A returning op has a COMMIT path when its body reaches a success outcome —
 *  either it falls through to the aggregate success variant, or it ends in a
 *  SUCCESS `return` (`return this`, an aggregate-typed value, OR a non-aggregate
 *  success variant like `return Reserved {…}`).  An unconditional trailing ERROR
 *  return has no commit (returning an error must NOT persist a mutation).  This
 *  is what decouples the persist decision from the success-path SHAPE (S12). */
export function returningOpHasCommitPath(
  op: OperationIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): boolean {
  if (returningOpHasSuccessPath(op, agg)) return true; // fall-through to the aggregate
  const last = op.statements[op.statements.length - 1];
  if (last?.kind !== "return") return false;
  return !returnAlwaysFails(last, (tag) => isErrorTag(tag, ctx));
}

/** The body renderer's persist decision — a returning op persists whenever it
 *  has a commit path AND it mutates state / is audited / provenanced / emits
 *  (S5a + S12), or its aggregate is `versioned`: a successful command bumps
 *  the version whether or not it wrote a field, as the other four backends'
 *  save-after-command does.  A persisting body can return `{:error, %Ecto.Changeset{}}`, so
 *  the controller's matching validation clause is gated on the SAME predicate
 *  (an unreachable clause trips Elixir 1.18's `--warnings-as-errors`). */
export function returningOpPersistsChangeset(
  op: OperationIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): boolean {
  // Asked of every path: a body that branches per path (`op-tree.ts`) persists
  // on some paths (a success return) and not on others (an error return).
  return opPaths(op).some(
    (p) =>
      returningOpHasCommitPath(p, agg, ctx) &&
      (opMutatesState(p) ||
        commandAudited(p) ||
        opHasProvSite(p) ||
        opEmitsEvent(p) ||
        savesLockVersion(agg)),
  );
}

/** Render the post-commit event-dispatch block for an op body's `emit`
 *  statements (S5a).  Each event struct is bound, the `event_dispatched` catalog
 *  line logged, then the event routed through the context `Dispatcher` (saga
 *  seam — only when the context emits one, mirroring the event-sourced path's
 *  `dispatchLine` gating) AND the raw PubSub broadcast.  Emitted INSIDE the
 *  `{:ok, saved}` branch of `persist_change`, so an event is observed iff the
 *  write committed.  `baseIndent` is the leading whitespace for each line.
 *
 *  A hoisted `emit` renders OUTSIDE the regular body
 *  `OpFragment` (that fragment deliberately excludes hoisted emits, see its
 *  doc comment above), so it gets its OWN per-emit fragment here: pushed
 *  into the SAME `opFragments` out-param the regular body uses, keyed to
 *  the SAME `construct` — the caller's existing `sourcemap.fragment(path,
 *  content, frag.fragmentText, frag.subRegions)` loop over `opFragments`
 *  (context-emit.ts) picks it up with no changes of its own. */
export function renderEmitDispatchLines(
  op: OperationIR,
  rc: RenderCtx,
  hasDispatcher: boolean,
  baseIndent: string,
  /** Dotted construct id (`Ctx.Agg.op`) — only needed when `opFragments` is
   *  passed. */
  construct?: string,
  /** Source-map collector (`--sourcemap`) — only allocated by
   *  the caller when a recorder is present (zero cost otherwise). */
  opFragments?: OpFragment[],
  /** Broker channels — presence re-routes the dispatch
   *  line through the `<App>.Platform.Channels` tee (see channels-emit.ts). */
  channels?: ElixirChannelsCfg,
): string[] {
  const flat = { bind: baseIndent, dispatch: baseIndent, broadcast: baseIndent };
  const lines: string[] = [];
  for (const p of emitParts(op, rc, hasDispatcher, flat, channels)) {
    const emitLines = [...p.bind, ...p.dispatch, ...p.broadcast];
    lines.push(...emitLines);
    if (opFragments && construct) {
      opFragments.push({
        fragmentText: emitLines.join("\n"),
        subRegions: [{ rel: [1, emitLines.length], origin: p.origin, construct }],
      });
    }
  }
  return lines;
}

/** The three PHASES of one hoisted `emit`, kept separable because a DURABLE
 *  channel has to split them across the persist-transaction boundary. */
interface OneEmitParts {
  /** `__event_<i> = %<Ctx>.Events.<E>{…}` + the `event_dispatched` narrative
   *  line.  Reads only `record` / params, so it is hoistable ahead of the
   *  transaction — which is what puts the event variable in scope on BOTH
   *  sides of it. */
  bind: string[];
  /** The `Dispatcher` / `<App>.Platform.Channels` call.  For a DURABLE channel this is
   *  the `_outbox` INSERT, so it MUST run inside the persist transaction:
   *  "row saved" and "event owed" commit or roll back as one. */
  dispatch: string[];
  /** `<App>.Platform.PostCommit.broadcast(...)` — the SSE / LiveView wire.  MUST run AFTER
   *  the transaction commits — the op's own persist transaction here, and the
   *  enclosing transactional workflow's, which `PostCommit` waits for when one
   *  is open (M-T4.3 item 6).  Inside it, a commit failure still rolls the write
   *  back, but the broadcast has already left: a subscriber observes an event
   *  whose write never happened, and there is no compensating "unsend". */
  broadcast: string[];
  origin: Extract<StmtIR, { kind: "emit" }>["origin"];
  eventName: string;
}

interface EmitIndents {
  bind: string;
  dispatch: string;
  broadcast: string;
}

/** Per-`emit` phase builder shared by {@link renderEmitDispatchLines} (which
 *  concatenates the three phases back together at one indent — byte-identical
 *  to the pre-split rendering) and {@link renderDurableEmitDispatchParts}. */
function emitParts(
  op: OperationIR,
  rc: RenderCtx,
  hasDispatcher: boolean,
  indents: EmitIndents,
  channels?: ElixirChannelsCfg,
): OneEmitParts[] {
  const appModule = rc.contextModule.split(".")[0]!;
  const out: OneEmitParts[] = [];
  let i = 0;
  for (const s of op.statements) {
    if (s.kind !== "emit") continue;
    const fields = s.fields.map((f) => `${snake(f.name)}: ${renderExpr(f.value, rc)}`).join(", ");
    const struct = `%${areaNamespace(rc.contextModule, "events")}.${upperFirst(s.eventName)}{${fields}}`;
    const evVar = `__event_${i}`;
    // Narrative line at the dispatch seam — event_type stays a per-event LITERAL
    // (byte-similar to the pre-hoist emit arm; asserted by the obs / narrative-log
    // gates), so a heterogeneous emit list logs each event by name.
    const logCall = renderPhoenixLogCall("eventDispatched", [
      { name: "event_type", valueExpr: `"${upperFirst(s.eventName)}"` },
      ...(rc.agg ? [{ name: "aggregate", valueExpr: `"${upperFirst(rc.agg.name)}"` }] : []),
    ]);
    const call = elixirDispatchCall(evVar, rc.contextModule, hasDispatcher, channels, true);
    // An event raised on a tenantOwned row carries the ROW's tenant: the
    // dispatch runs in the row tenant's event-origin frame.
    const dispatchCall =
      call && rc.agg && eventsCarryRowTenant(rc.agg)
        ? `${appModule}Web.Platform.Auth.in_row_tenant(record.tenant_id, fn -> ${call} end)`
        : call;
    out.push({
      bind: [`${indents.bind}${evVar} = ${struct}`, `${indents.bind}${logCall}`],
      dispatch: dispatchCall ? [`${indents.dispatch}${dispatchCall}`] : [],
      broadcast: [
        `${indents.broadcast}${platformModule(appModule, "PostCommit")}.broadcast(${evVar})`,
      ],
      origin: s.origin,
      eventName: s.eventName,
    });
    i++;
  }
  return out;
}

/** The DURABLE-emit split of {@link renderEmitDispatchLines}: the event binds
 *  hoisted ahead of the persist transaction, the outbox INSERT inside it, and
 *  the PubSub broadcast after it commits.
 *
 *  Why the split exists.  A durable channel's `dispatch` is a table INSERT, so
 *  it has to share the persist transaction — but the broadcast rode along with
 *  it, which meant SSE and LiveView subscribers could observe an event whose
 *  write then failed to commit.  The non-durable branches already document (and
 *  do) the right thing: dispatch AFTER `{:ok, saved}`.  This makes the durable
 *  branch agree, without giving up the outbox's atomicity.
 *
 *  Hoisting the BIND is what makes it possible: `__event_<i>` is then in
 *  scope both inside the transaction fn and in the post-commit arm, and the
 *  struct's field expressions read `record` / params, which are bound earlier
 *  still. */
export function renderDurableEmitDispatchParts(
  op: OperationIR,
  rc: RenderCtx,
  hasDispatcher: boolean,
  indents: EmitIndents,
  construct?: string,
  opFragments?: OpFragment[],
  channels?: ElixirChannelsCfg,
): { bind: string[]; dispatch: string[]; broadcast: string[] } {
  const bind: string[] = [];
  const dispatch: string[] = [];
  const broadcast: string[] = [];
  for (const p of emitParts(op, rc, hasDispatcher, indents, channels)) {
    bind.push(...p.bind);
    dispatch.push(...p.dispatch);
    broadcast.push(...p.broadcast);
    // The three phases are not contiguous, so the source map anchors on the
    // BIND chunk — the lines that actually carry the `emit`'s own
    // expressions.  (`fragment()` silently skips text it cannot locate, so a
    // split fragment would just lose coverage.)
    if (opFragments && construct) {
      opFragments.push({
        fragmentText: p.bind.join("\n"),
        subRegions: [{ rel: [1, p.bind.length], origin: p.origin, construct }],
      });
    }
  }
  return { bind, dispatch, broadcast };
}

/** The emits of an op's apply step (`op-in-memory.ts`), split around the
 *  save that writes the handle: `bind` builds each event where the body ran,
 *  so it carries the values of its own position; `after` is the work the save
 *  runs once the row is written, inside the save's transaction.  A durable
 *  event's outbox INSERT runs there, so it commits with the row; every other
 *  dispatch and the broadcast wait for the commit (`PostCommit`). */
function renderStagedEmitParts(
  op: OperationIR,
  rc: RenderCtx,
  hasDispatcher: boolean,
  indents: { bind: string; after: string },
  channels?: ElixirChannelsCfg,
): { bind: string[]; after: string[] } {
  const appModule = rc.contextModule.split(".")[0]!;
  const bind: string[] = [];
  const after: string[] = [];
  const flat = { bind: indents.bind, dispatch: "", broadcast: indents.after };
  for (const p of emitParts(op, rc, hasDispatcher, flat, channels)) {
    const [struct, log] = p.bind;
    bind.push(struct!);
    after.push(`${indents.after}${log!.trimStart()}`);
    const durable = channels?.durableEvents.has(p.eventName) === true;
    for (const d of p.dispatch) {
      after.push(
        channels && !durable
          ? `${indents.after}${platformModule(appModule, "PostCommit")}.run(fn -> ${d} end)`
          : `${indents.after}${d}`,
      );
    }
    after.push(...p.broadcast);
  }
  return { bind, after };
}

/** A return variant is an *error* iff it names a `kind: "error"` payload in
 *  this context; the other (success) variant is the aggregate itself. */
function isErrorTag(tag: string, ctx: BoundedContextIR): boolean {
  return ctx.payloads.some((p) => p.name === tag && p.kind === "error");
}

/** The error variants of a returning op, with their resolved HTTP status. */
export function errorVariantsOf(
  op: OperationIR,
  ctx: BoundedContextIR,
): Array<{ tag: string; status: number; type: string; title: string; code: string }> {
  if (op.returnType?.kind !== "union") return [];
  return op.returnType.variants
    .map((v) => variantTag(v))
    .filter((tag) => isErrorTag(tag, ctx))
    .map((tag) => {
      const resp = exErrorVariant(tag, ctx.errorStatusOverrides);
      return {
        tag,
        status: resp.status,
        type: resp.type,
        title: resp.title,
        code: errorVariantCode(ctx.name, tag),
      };
    });
}

// ---------------------------------------------------------------------------
// Context function — runs the body, returns the tagged result.
// ---------------------------------------------------------------------------

/** `<op>_<agg>(record, params) :: {:ok, term()} | {:error, binary(), map()}`. */
export function renderReturningOpFunction(
  facadeMod: string,
  ctx: BoundedContextIR,
  agg: AggregateIR,
  op: OperationIR,
  /** Containment fields this aggregate persists as child tables (relational
   *  §11c) — those `put_assoc` rather than `put_embed`.  Caller computes via
   *  `usesRelationalContainments`; empty (the default) keeps embedded output. */
  relationalContainments: ReadonlySet<string> = new Set(),
  /** Source-map collector (`--sourcemap`) — only allocated by the
   *  caller when a recorder is present (zero cost otherwise). */
  opFragments?: OpFragment[],
  /** Broker channels — see renderEmitDispatchLines. */
  channels?: ElixirChannelsCfg,
  extraChannels: ChannelIR[] = [],
  /** `apply` renders `__apply_<op>_<agg>`: the same guards and body, answering
   *  `{:ok, record, value}` — the changed struct beside the op's value —
   *  instead of persisting (`save-plan.ts`).  Only an op
   *  `returningOpAppliesInMemory` admits takes it: its tail writes and does
   *  nothing else. */
  mode: "persist" | "apply" = "persist",
): string {
  const aggPascal = upperFirst(agg.name);
  const aggModule = `${facadeMod}.${aggPascal}`;
  const repoMod = `${aggModule}Repository`;
  const opSnake = snake(op.name);
  const aggSnake = snake(agg.name);
  const appModule = facadeMod.split(".")[0]!;
  // A provenanced write-site captures lineage inline and drains it into the
  // history table in a transaction; an audited op records a who/what/when +
  // before/after wire snapshot, INSIDE the same save transaction so the audit
  // row commits atomically with the state change.  Either forces the persist
  // tail to run inside a `Repo.transaction`; where both fire they SHARE one
  // transaction (parity with the non-returning `renderNamedOpFunction` path,
  // and with the node/.NET/Java/Python returning-op instrumentation).
  const hasProv = opHasProvSite(op);
  const hasAudit = commandAudited(op);
  const renderCtx: RenderCtx = {
    thisName: "record",
    contextModule: facadeMod,
    captureProvenance: hasProv,
    // The enriched aggregate, so the body renderer detects a reference-collection
    // (`X id[]` → `many_to_many`) add/remove and normalises it to an id-list local
    // (the persist tail then `put_assoc`s the resolved structs) — parity with the
    // non-returning `renderNamedOpFunction` path, which sets the same field.
    // Without it the add/remove falls through to the containment-jsonb branch,
    // silently miscompiling the join-table mutation.
    agg: agg as EnrichedAggregateIR,
    ...(mode === "apply" ? { applyAnswer: true } : {}),
    ...(mode === "apply" && opStagesForSave(op) ? { applyStaged: true } : {}),
  };

  // The `params` arg is always referenced by the `when is_map(params)` guard,
  // so it never trips the unused-variable check even when the op has no params
  // (an underscore-prefixed name used in a guard would itself warn).
  const paramReads = op.params.map(
    (p) => `    ${elixirLocal(p.name)} = Map.get(params, ${JSON.stringify(p.name)})`,
  );
  // The `before` wire snapshot — taken from the ORIGINAL `record` before the
  // body rebinds any field (parity with the non-returning path + the other
  // backends' returning-op `__before` capture).  Relational only: a document
  // aggregate can't carry a named operation on vanilla (validate-gated by
  // `loom.vanilla-document-unsupported`), so the relational projection always
  // applies here.
  const beforeBind = hasAudit
    ? [`    audit_before = ${wireSnapshot("record", false, appModule)}`]
    : [];
  // One linear body + its tail.  For a body that branches per path
  // (`op-tree.ts`) this runs once per leaf, over that path as its own linear
  // operation: `segment` names the statements the leaf renders as body lines
  // (the rest of the path already ran above it), and `indexBase` keeps the
  // per-statement temporaries distinct along the path.  A linear body is its
  // own single leaf.
  const leafParts = (
    op: OperationIR,
    segment?: ReadonlySet<StmtIR>,
    indexBase = 0,
  ): { bodyLines: string[]; tailLines: string[] } => {
    // A body that doesn't end in an explicit `return` falls through to its
    // aggregate success variant (`Order` in `Order or NotFound`) — the mutated
    // `record`.  That fall-through success branch is the only place a state change
    // commits, so it's also the only place an audit / provenance row is recorded.
    // S12: the persist decision is DECOUPLED from the success-path shape.  A
    // returning op persists whenever its body mutates (assign/add/remove →
    // `persistPutBodies` non-empty), is audited/provenanced, or emits — regardless
    // of whether it falls through to the aggregate variant or ends in an explicit
    // `return this`.  Only a body that never commits (a pure read/return, or one
    // ending in an unconditional ERROR return) stays in-memory (no DB round-trip).
    const fallThrough = returningOpHasSuccessPath(op, agg);
    const lastStmt = op.statements[op.statements.length - 1];
    const trailingReturn = lastStmt?.kind === "return" ? lastStmt : undefined;
    const trailingIsError =
      trailingReturn !== undefined &&
      returnAlwaysFails(trailingReturn, (tag) => isErrorTag(tag, ctx));
    // A trailing `return this` / aggregate-typed success return commits the same
    // mutated aggregate as a fall-through — normalize it onto the persist path
    // (the success wire projects off `saved`).  A trailing NON-aggregate success
    // return (shape C, `return Reserved {…}`) instead re-renders its own tuple
    // over the persisted struct.
    const trailingIsAggregate =
      trailingReturn !== undefined &&
      !trailingIsError &&
      (trailingReturn.value.kind === "this" || trailingReturn.variantTag === agg.name);
    const persists = returningOpPersistsChangeset(op, agg, ctx);
    // Project the aggregate wire off `saved` for a fall-through OR a normalized
    // trailing `return this` (both yield the aggregate success variant).
    const aggregateSuccess = persists && (fallThrough || trailingIsAggregate);
    // S5a: when the op both persists and emits, the `emit`s are hoisted out of the
    // interleaved body and fanned out (Dispatcher + broadcast) AFTER the write
    // commits, so no phantom event fires on a failed persist and the event reaches
    // the context Dispatcher (saga seam).  A non-persisting emit (a rare emit-only
    // body ending in a non-committing return) keeps the legacy inline emit.
    const hoistEmits = opEmitsEvent(op) && persists;
    const hasDispatcher = contextHasDispatcher(ctx as EnrichedBoundedContextIR, extraChannels);
    // Transactional outbox (docs/channels.md): a DURABLE emit is
    // an `_outbox` INSERT, not a fan-out, so it has to ride the SAME
    // `Repo.transaction` as the persist — see the `txWrapEmits` tail below.  The
    // dispatch lines then sit two columns deeper.
    const txWrapEmits = hoistEmits && opEmitsDurableEvent(op, channels);
    const dispatchLines =
      hoistEmits && !txWrapEmits
        ? renderEmitDispatchLines(
            op,
            renderCtx,
            hasDispatcher,
            "        ",
            `${ctx.name}.${agg.name}.${op.name}`,
            opFragments,
            channels,
          )
        : [];
    // Durable emit: the three phases straddle the transaction — binds ahead of it
    // (so the event var is in scope on both sides), the outbox INSERT inside it,
    // the PubSub broadcast only after it commits.
    const durableEmit = txWrapEmits
      ? renderDurableEmitDispatchParts(
          op,
          renderCtx,
          hasDispatcher,
          { bind: "    ", dispatch: "          ", broadcast: "        " },
          `${ctx.name}.${agg.name}.${op.name}`,
          opFragments,
          channels,
        )
      : { bind: [], dispatch: [], broadcast: [] };
    const lastIdx = op.statements.length - 1;
    // Per-statement index disambiguates provenance temp vars across writes.  When
    // persisting, the hoisted `emit`s and the relocated trailing success `return`
    // are rendered post-commit (below), not inline.  `bodyStmts` is kept
    // alongside `bodyLines` (rather than only the mapped-over result) so a
    // source-map collector can zip the two SAME-length, SAME-order arrays back
    // together via `statementSubRegions` — the hoisted `emit`(s) and the
    // relocated trailing return are deliberately excluded from both, matching
    // the "regular body" scope this milestone covers (see `OpFragment`).
    // The `when` state gate + `requires`/`precondition` guards are hoisted out of
    // the linear body into a leading `with :ok <- ensure(...)` chain (below), so a
    // failed guard returns a typed denial tuple (`:disallowed` 409 / `:forbidden`
    // 403 / `:precondition_failed` 422) instead of raising (→ 500).  The guard
    // STATEMENTS are excluded from the in-body statements, since they render in
    // that chain rather than inline; the `when` gate is a predicate field, not a
    // statement, so it needs no exclusion.
    const bodyStmts = op.statements.filter((s, idx) => {
      if (segment && !segment.has(s)) return false;
      if (s.kind === "requires" || s.kind === "precondition") return false;
      if (hoistEmits && s.kind === "emit") return false;
      // A body ending in an error return leaves no trace (D-FAILURE-MODEL): its
      // events are dropped with the unpersisted record, never broadcast.
      if (trailingIsError && s.kind === "emit") return false;
      if (persists && trailingReturn !== undefined && idx === lastIdx) return false;
      return true;
    });
    const bodyLines = bodyStmts.map((s, i) =>
      renderReturningStmt(s, ctx, renderCtx, indexBase + i),
    );
    if (opFragments && bodyLines.length > 0) {
      opFragments.push({
        fragmentText: bodyLines.join("\n"),
        subRegions: statementSubRegions(bodyStmts, bodyLines, `${ctx.name}.${agg.name}.${op.name}`),
      });
    }
    // Did the body add/remove a reference collection (`X id[]` → `many_to_many`)?
    // That mutation edits a join table, so the success path MUST round-trip the DB
    // (a `put_assoc` changeset) rather than return the in-memory projection — and
    // it guarantees the context's `__ref_id_list`/`__resolve_refs` helpers are
    // emitted (`contextUsesRefCollOp`), so the wire projection below can call them.
    const mutatesRefColl = opBodyStmtsDeep(op.statements).some(
      (s) =>
        (s.kind === "add" || s.kind === "remove") &&
        s.collection &&
        isRefCollFieldName(agg, snake(s.target.segments[0] ?? "")),
    );
    // The wire map the success branch returns — the same ordered `wireShape` the
    // CRUD controllers expose, projected off the SAVED struct so it reflects the
    // persisted state (no struct leaks `__meta__`/`__struct__` onto the wire).  A
    // reference-collection field projects to its id list (`__ref_id_list/1`, the
    // CRUD controller's `__ref_ids` analogue) so the wire carries ids, not the
    // loaded `many_to_many` structs — but only when the op mutated a ref coll,
    // which is exactly when that context helper is emitted.
    // RS-21 — the AGGREGATE success variant of a union-returning op
    // (`operation withdraw(): Account or Insufficient` falling through, or ending
    // in `return this`) carries its `type` tag like every other variant
    // (`_payload/union-wire.ts`): node answers `{ type: "Account", …wire }`, and
    // the `op-return-this` golden records exactly that.  A plain (non-union)
    // return type has no discriminator to carry.
    const aggTag =
      op.returnType?.kind === "union"
        ? `type: ${JSON.stringify(variantTag(op.returnType.variants.find((v) => v.kind === "entity" && v.name === agg.name) ?? { kind: "entity", name: agg.name, declKind: "aggregate" }))}, `
        : "";
    // The map key is the field's WIRE name: the struct field is snake-cased
    // (`unit_price`, `row_version`), but every backend answers the camelCase
    // name (`unitPrice`, `rowVersion`), so the key is the camel atom Jason
    // encodes as such.
    const wireKey = (f: string, wire: string): string =>
      f === ROW_VERSION_COLUMN ? ROW_VERSION_FIELD : wire;
    const wireMap = (recordVar: string, projectRefColls: boolean): string =>
      `%{${aggTag}${wireFieldsOf(agg, ctx.payloads)
        .map(({ field: f, wire }) =>
          projectRefColls && isRefCollFieldName(agg, f)
            ? `${wireKey(f, wire)}: __ref_id_list(${recordVar}.${f})`
            : `${wireKey(f, wire)}: ${recordVar}.${f}`,
        )
        .join(", ")}}`;

    // The persist put bodies + changeset assignment are shared by every persisting
    // shape (6-space indent, inside the `changeset =` block).
    const putBodies = persistPutBodies(
      op,
      agg,
      appModule,
      facadeMod.split(".").slice(1).join("."),
      relationalContainments,
      ctx.aggregates,
      valueRowFieldsOf(agg, ctx),
    );
    const putBlock = putBodies.map((b) => `\n      |> ${b}`).join("");

    // The `versioned` counter bump, on the RETURNING-operation write path.
    //
    // `versioned` declares `token version: int = 1`, incremented per command
    // (`src/macros/prelude.ts`), and the named-operation path in `context-emit.ts`
    // bumps it the same way.  Without the bump here an exception-less
    // `T or Error` operation would persist its field write and leave `version`
    // untouched — `corpus/operation-returns`' `accept()` (`reserved := true`,
    // returning `: string or NotFound`) must read back the same `version` on
    // every backend.
    //
    // Not the RS-20 shape (java's Hibernate `@Version` tracks ROW DIRTINESS, so it
    // misses a bump only when nothing actually changed).  Here the write is a real
    // change, against a capability all five backends honour.
    //
    // The bump rides `optimistic_lock(:version)` rather than a plain
    // `change(%{version: …+1})` — same +1 on the wire, plus the CAS filter a
    // plain bump lacks, so a raced returning operation raises
    // `Ecto.StaleEntryError` (rescued to `{:error, :conflict}` → 409 in
    // `persist_change/1`) instead of silently overwriting the other writer.
    const versionLock = savesLockVersion(agg)
      ? `\n      |> Ecto.Changeset.optimistic_lock(:${ROW_VERSION_COLUMN})`
      : "";
    // The persisted changeset is built with `change(%{}) |> force_change`, which
    // runs no validator — re-run the aggregate's invariants on it (both halves,
    // see `opPersistInvariantPipes`) so a violating op answers 422 instead of
    // committing.
    const invPipes = opPersistInvariantPipes(agg, ctx, `${aggModule}Changeset`, 6);
    // A trailing NON-aggregate success return (shape C), re-rendered to sit inside
    // the `{:ok, saved}` commit arm over the persisted struct — a preceding
    // `record = saved` rebinds `record`, so the return's `this.*` reads reflect the
    // saved values.  It sits 8 columns in, 4 deeper than a body statement, so a
    // multi-line return (a per-arm `cond`) shifts its continuation lines to match.
    const shapeCReturn = (): string =>
      renderReturningStmt(trailingReturn!, ctx, renderCtx, lastIdx)
        .trimStart()
        .split("\n")
        .map((l, i) => (i === 0 || l.trim() === "" ? l : `    ${l}`))
        .join("\n");

    // `record = saved` only when the trailing return reads `record` — a return
    // built from params alone would leave the binding unused
    // (`--warnings-as-errors`).
    const rebindSaved =
      trailingReturn !== undefined &&
      /\brecord\b/.test([shapeCReturn(), ...dispatchLines, ...durableEmit.broadcast].join("\n"))
        ? ["        record = saved"]
        : ["        _ = saved"];

    // Derived rows that must commit with the state change (provenance flush /
    // audit record) — hoisted out of the prov/audit branch so the durable-outbox
    // branch below can reuse the same transaction tail.
    const txTail: string[] = [];
    if (hasProv) txTail.push(`          ${appModule}.Provenance.flush(${appModule}.Repo)`);
    if (hasAudit) {
      txTail.push(
        auditRecordCall({
          appModule,
          operationId: camelId(operationIdOf(ctx.payloads, agg, op.name)),
          action: op.name,
          targetType: aggPascal,
          targetId: "saved.id",
          before: "audit_before",
          after: wireSnapshot("saved", false, appModule),
          indent: "          ",
        }),
      );
    }

    // A relation-backed rewrite (`lines -= l`, `charges += c`, …) persists off the
    // struct AS LOADED, so `put_assoc`/`put_embed` diff the real before/after and a
    // removed child is DELETEd (M-T6.94) — see `opRewritesRelation`.  Bound only
    // when the op persists, so a pure read never carries an unused binding.
    const persistBase = persists && capturesBefore ? "__original" : "record";
    let tailLines: string[];
    if (mode === "apply") {
      // Nothing is written here: a value the persisting op projects off the
      // saved row is projected off the changed struct, and a trailing
      // `return` (one per arm included) answers beside it.
      const answers =
        persists && trailingReturn !== undefined && !aggregateSuccess
          ? [renderReturningStmt(trailingReturn, ctx, renderCtx, lastIdx)]
          : persists && trailingReturn?.armVariants
            ? [renderReturningStmt(trailingReturn, ctx, renderCtx, lastIdx)]
            : fallThrough || aggregateSuccess
              ? [
                  `    {:ok, record, ${wireMap("record", false)}${renderCtx.applyStaged ? ", [__after_save | __callbacks]" : ""}}`,
                ]
              : [];
      // An op that stages work for its save builds that work where the body ran
      // and answers it beside the value.
      tailLines =
        renderCtx.applyStaged && answers.length === 1
          ? [
              stagedApplyTail(
                op,
                renderCtx,
                contextHasDispatcher(ctx as EnrichedBoundedContextIR, extraChannels),
                channels,
                () => answers[0]!.trimStart(),
                (ctx as EnrichedBoundedContextIR).payloads,
              ),
            ]
          : answers;
      return { bodyLines, tailLines };
    }
    if (!persists) {
      // Non-committing: a pure read/return (or one ending in an unconditional ERROR
      // return) never touches the DB.  A fall-through returns the in-memory wire
      // projection; an explicit `return` is rendered inline in `bodyLines`.
      // Byte-identical to pre-S12 for these shapes.
      tailLines = fallThrough ? [`    {:ok, ${wireMap("record", false)}}`] : [];
    } else if (txWrapEmits) {
      // Durable emit (docs/channels.md): `Channels.dispatch/2`
      // INSERTs an `_outbox` row instead of fanning out, so persist + the
      // outbox INSERT (+ any prov/audit rows) run in ONE `Repo.transaction` —
      // commit records "this event is owed", rollback erases both.  The result is
      // unwrapped post-commit so the returned tuple shape is unchanged.
      //
      // The PubSub BROADCAST does NOT ride that transaction.  It is the
      // SSE / LiveView wire, and a broadcast inside the tx is observable before
      // the commit: a rollback then leaves subscribers holding an event whose
      // write never happened, with no way to retract it.  So the event struct is
      // bound BEFORE the transaction (that is what keeps `__event_<i>` in
      // scope on both sides), the outbox INSERT stays inside, and the broadcast
      // fires in the `{:ok, saved}` arm — the same after-commit ordering the
      // non-durable branch below already documents.
      const txBody = [
        `    tx_result =`,
        `      ${appModule}.Repo.transaction(fn ->`,
        `      case ${repoMod}.persist_change(changeset) do`,
        `        {:ok, saved} ->`,
        ...txTail,
        ...durableEmit.dispatch,
        `          saved`,
        ``,
        `        {:error, reason} ->`,
        `          ${appModule}.Repo.rollback(reason)`,
        `      end`,
        `    end)`,
        ``,
      ];
      tailLines = [
        ...durableEmit.bind,
        ...(durableEmit.bind.length > 0 ? [``] : []),
        `    changeset =`,
        `      ${persistBase}`,
        `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
        ``,
        ...txBody,
        `    case tx_result do`,
        `      {:ok, saved} ->`,
        ...durableEmit.broadcast,
        ...(aggregateSuccess
          ? [`        {:ok, ${wireMap("saved", mutatesRefColl)}}`]
          : [...rebindSaved, `        ${shapeCReturn()}`]),
        ``,
        `      {:error, reason} ->`,
        `        {:error, reason}`,
        `    end`,
      ];
    } else if (hasProv || hasAudit) {
      // Forced transaction: persist the assigned columns, flush provenance and/or
      // record the audit row — all in ONE transaction so the derived rows commit
      // atomically with the state change.  A persist failure rolls back to
      // `{:error, changeset}` (the controller's `_result/2` gains a matching
      // validation clause).
      tailLines = aggregateSuccess
        ? hoistEmits
          ? [
              // Emit + prov/audit: the transaction commits the state change (+ derived
              // rows), then the events are dispatched AFTER commit (outside the tx fn),
              // so a rollback drops them too.
              `    changeset =`,
              `      ${persistBase}`,
              `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
              ``,
              `    tx_result =`,
              `      ${appModule}.Repo.transaction(fn ->`,
              `      case ${repoMod}.persist_change(changeset) do`,
              `        {:ok, saved} ->`,
              ...txTail,
              `          saved`,
              ``,
              `        {:error, reason} ->`,
              `          ${appModule}.Repo.rollback(reason)`,
              `      end`,
              `    end)`,
              ``,
              `    case tx_result do`,
              `      {:ok, saved} ->`,
              ...dispatchLines,
              `        {:ok, ${wireMap("saved", mutatesRefColl)}}`,
              ``,
              `      {:error, reason} ->`,
              `        {:error, reason}`,
              `    end`,
            ]
          : [
              `    changeset =`,
              `      ${persistBase}`,
              `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
              ``,
              `    ${appModule}.Repo.transaction(fn ->`,
              `      case ${repoMod}.persist_change(changeset) do`,
              `        {:ok, saved} ->`,
              ...txTail,
              `          ${wireMap("saved", mutatesRefColl)}`,
              ``,
              `        {:error, reason} ->`,
              `          ${appModule}.Repo.rollback(reason)`,
              `      end`,
              `    end)`,
            ]
        : // Shape C under prov/audit (rare): the transaction returns `saved` so the
          // derived rows commit with it, then the trailing non-aggregate success
          // return is rendered over `saved` post-commit — the tagged tuple is NOT
          // wrapped by `Repo.transaction` (which would double-tag it).
          [
            `    changeset =`,
            `      ${persistBase}`,
            `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
            ``,
            `    tx_result =`,
            `      ${appModule}.Repo.transaction(fn ->`,
            `      case ${repoMod}.persist_change(changeset) do`,
            `        {:ok, saved} ->`,
            ...txTail,
            `          saved`,
            ``,
            `        {:error, reason} ->`,
            `          ${appModule}.Repo.rollback(reason)`,
            `      end`,
            `    end)`,
            ``,
            `    case tx_result do`,
            `      {:ok, saved} ->`,
            ...rebindSaved,
            ...dispatchLines,
            `        ${shapeCReturn()}`,
            ``,
            `      {:error, reason} ->`,
            `        {:error, reason}`,
            `    end`,
          ];
    } else if (mutatesRefColl) {
      // Reference-collection mutation (`X id[]` add/remove → a `many_to_many` join
      // table): the body bound an id-list local, so persist it via a `put_assoc`
      // changeset and return the saved wire.  No provenance/audit → no transaction
      // is needed (a single state write); a validation failure surfaces as
      // `{:error, changeset}` (the controller's `_result/2` validation clause).
      tailLines = hoistEmits
        ? [
            `    changeset =`,
            `      ${persistBase}`,
            `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
            ``,
            `    case ${repoMod}.persist_change(changeset) do`,
            `      {:ok, saved} ->`,
            ...dispatchLines,
            `        {:ok, ${wireMap("saved", true)}}`,
            ``,
            `      {:error, changeset} ->`,
            `        {:error, changeset}`,
            `    end`,
          ]
        : [
            `    changeset =`,
            `      ${persistBase}`,
            `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
            ``,
            `    case ${repoMod}.persist_change(changeset) do`,
            `      {:ok, saved} -> {:ok, ${wireMap("saved", true)}}`,
            `      {:error, changeset} -> {:error, changeset}`,
            `    end`,
          ];
    } else if (aggregateSuccess) {
      // S12: a mutating (or emitting) success body — a fall-through OR a normalized
      // trailing `return this` — persists the assigned columns and projects the
      // aggregate wire off the SAVED struct.  Dispatch (if any) fires AFTER
      // `{:ok, saved}`; a validation failure surfaces as `{:error, changeset}` (the
      // controller gains the matching clause via `returningOpPersistsChangeset`).
      tailLines = [
        `    changeset =`,
        `      ${persistBase}`,
        `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
        ``,
        `    case ${repoMod}.persist_change(changeset) do`,
        `      {:ok, saved} ->`,
        ...dispatchLines,
        `        {:ok, ${wireMap("saved", false)}}`,
        ``,
        `      {:error, changeset} ->`,
        `        {:error, changeset}`,
        `    end`,
      ];
    } else {
      // Shape C: a mutating body ending in a NON-aggregate success return
      // (`return Reserved {…}`).  Persist FIRST, rebind `record = saved`, then
      // render the return over the persisted struct so it references saved values.
      tailLines = [
        `    changeset =`,
        `      ${persistBase}`,
        `      |> Ecto.Changeset.change(%{})${putBlock}${versionLock}${invPipes}`,
        ``,
        `    case ${repoMod}.persist_change(changeset) do`,
        `      {:ok, saved} ->`,
        ...rebindSaved,
        ...dispatchLines,
        `        ${shapeCReturn()}`,
        ``,
        `      {:error, changeset} ->`,
        `        {:error, changeset}`,
        `    end`,
      ];
    }
    // A trailing `return match { … }` that can answer an error arm decides its
    // arm before the write, so the error arm persists nothing.
    if (
      persists &&
      trailingReturn?.armVariants &&
      returnCanFail(trailingReturn, (tag) => isErrorTag(tag, ctx))
    ) {
      tailLines = decideArmBeforePersist(
        renderReturningStmt(trailingReturn, ctx, renderCtx, lastIdx),
        tailLines,
      );
    }
    return { bodyLines, tailLines };
  };
  // Guards the whole operation leads with — the `when` gate and the top-level
  // `requires` / `precondition`s.  A guard inside a path's branch leads that
  // branch instead (`op-tree.ts`).
  const guardClauses = collectOpGuardClauses(agg.name, op, renderCtx);
  // A relation-backed rewrite (`lines -= l`, …) persists off the struct AS
  // LOADED — see `opRewritesRelation`.  Bound once, ahead of every path, when
  // any persisting path rewrites one; scalar columns `force_change` from
  // `record` either way, so a path that rewrites none persists the same.
  const capturesBefore = opPaths(op).some(
    (p) => returningOpPersistsChangeset(p, agg, ctx) && opRewritesRelation(p, agg),
  );
  const captureBase = capturesBefore ? ["    __original = record"] : [];
  const linear = isOpTree(op.statements) ? undefined : leafParts(op);
  const innerLines = linear
    ? [...linear.bodyLines, ...linear.tailLines]
    : renderOpTree(op.statements, {
        renderStmt: (s, i) => renderReturningStmt(s, ctx, renderCtx, i),
        renderCond: (e) => renderExpr(e, renderCtx),
        guardClauses: (guards) =>
          guards.map((g) =>
            renderOpGuardClause(g, renderCtx, new Set(op.params.map((p) => p.name))),
          ),
        renderLeaf: (path, segment) => {
          const parts = leafParts(
            { ...op, statements: path },
            new Set(segment),
            path.length - segment.length,
          );
          return [...parts.bodyLines, ...parts.tailLines];
        },
      });
  // A guarded op wraps its body + persist in a leading `with ensure(...)` chain
  // (guards short-circuit to `{:error, atom}` before any write); a guard-free op
  // keeps the flat linear body (byte-identical).
  const body = (
    guardClauses.length > 0
      ? [
          ...beforeBind,
          ...captureBase,
          ...paramReads,
          ...wrapOpBodyWithGuards(guardClauses, innerLines),
        ]
      : [...beforeBind, ...captureBase, ...paramReads, ...innerLines]
  ).join("\n");
  // The guard denial adds a TYPED-DENIAL outcome to the result union; the
  // controller's `<op>_<agg>_result/2` gains the matching 403/409/422 clauses.
  //
  // The reason is a 2-TUPLE, not a bare atom: since the typed denial protocol
  // (`denial.ts`) a guard short-circuits to `{:error, {:forbidden, msg}}` /
  // `{:precondition_failed, msg}` / `{:disallowed, msg}` /
  // `{:validation_failed, [%{…}]}` — the tag carries the rung and the second
  // element the RFC 7807 `detail` (or the `errors[]` list).  The spec said
  // `{:error, atom()}`, which no denial this function can produce matches.
  const denialSpec =
    guardClauses.length > 0 || opHasGuards(op) ? " | {:error, {atom(), term()}}" : "";

  if (mode === "apply") {
    const fn = applyFnName(op.name, agg.name);
    const staging = opStagesForSave(op);
    return `  @doc "Returning operation \`${op.name}\` on \`${aggPascal}\` over the struct, unsaved — answers the changed struct beside the value${staging ? " and the work it stages" : ""}; a workflow body saves it once through \`${saveFnName(agg.name)}\`."
  @spec ${fn}(${aggModule}.t(), map()${staging ? ", list()" : ""}) ::
          {:ok, ${aggModule}.t(), term()${staging ? `, [(${aggModule}.t() -> term())]` : ""}} | {:error, binary(), map()}${denialSpec}
  def ${fn}(%${aggModule}{} = record, params${staging ? ", __callbacks" : ""}${opUsesCurrentUser(op) ? ", current_user \\\\ nil" : ""}) when is_map(params) do
${body}
  end`;
  }
  return `  @doc "Returning operation \`${op.name}\` on \`${aggPascal}\` (exception-less)."
  @spec ${opSnake}_${aggSnake}(${aggModule}.t(), map()) ::
          {:ok, term()} | {:error, binary(), map()} | {:error, Ecto.Changeset.t()}${denialSpec}
  def ${opSnake}_${aggSnake}(%${aggModule}{} = record, params${opUsesCurrentUser(op) ? ", current_user \\\\ nil" : ""}) when is_map(params) do
${body}
  end`;
}

/** RS-21 — the TAGGED-WIRE shape a SUCCESS variant carries out of a union-
 *  returning operation (`_payload/union-wire.ts`; docs/payloads.md).  Vanilla's
 *  carrier is `{:ok, <value>}`, and the controller `json/2`s `<value>` straight
 *  through — so if the value isn't tagged HERE, the tag never reaches the wire.
 *  That is what diverged: node/.NET/Java/Python ship
 *  `{"type":"string","value":"OR1"}` for `operation accept(): string or NotFound`
 *  while vanilla shipped a bare `"OR1"`, so a client narrowing on `type` (the
 *  whole point of the discriminated union) saw nothing to narrow on.
 *
 *  The three shapes come straight off the IR (`StmtIR.return.variantShape`),
 *  which lowering already resolved:
 *    - `scalar` → `%{type: "<tag>", value: <v>}`
 *    - `none`   → `%{type: "none"}`
 *    - `record` → the value's own map with `type` merged in
 *  An UNTAGGED return (a plain non-union `: string` return) passes through
 *  verbatim — there is no union to discriminate.
 *
 *  `record` is tagged only when the returned value is an OBJECT LITERAL
 *  (`return Reserved { sku: sku }`), which renders to a plain Elixir map that
 *  `Map.put/3` can extend.  A `return this` is left alone: its value is an Ecto
 *  STRUCT, and there is no oracle to copy — node's `{ type, ...this }` spreads
 *  the domain class's PRIVATE `_`-prefixed fields, so no shipped backend gets
 *  that shape right (same gap as the aggregate fall-through; see the wireMap
 *  note below and docs/conformance-semantics.md RS-21). */
function taggedSuccess(value: string, s: Extract<StmtIR, { kind: "return" }>): string {
  const { variantTag, variantShape: shape } = s;
  if (!variantTag || !shape) return value;
  const tag = JSON.stringify(variantTag);
  if (shape === "none") return `%{type: ${tag}}`;
  if (shape === "scalar") return `%{type: ${tag}, value: ${value}}`;
  if (s.value.kind !== "object") return value;
  return `Map.put(${value}, :type, ${tag})`;
}

/** A statement in a returning-op body.  `return` is the terminal tagged tuple;
 *  the guard/mutation/emit forms mirror what the other backends render for a
 *  returning op (exception-less.md "Two-regime split"):
 *
 *  - `precondition`/`requires` render as `if not (…), do: raise(ArgumentError,…)`
 *    guards.  This raise form is used ONLY by the paths where raising is the
 *    correct contract: the PURE domain core (`domain-core-emit.ts`, a Repo-free
 *    in-memory fn the generated ExUnit tests `assert_raise` against), the
 *    document-op body, and pure `function` bodies.  The HTTP-boundary context
 *    fns (`renderReturningOpFunction` here + `renderNamedOpFunction` in
 *    `context-emit.ts`) DON'T reach this arm — they hoist their guards into a
 *    leading `with :ok <- ensure(…)` chain (`renderOpGuardClause` /
 *    `wrapOpBodyWithGuards`) so an expected denial returns `{:error, :forbidden}`
 *    (403) / `{:error, :precondition_failed}` (422), never a 500.
 *  - `assign field := value` mutates the threaded `record` struct so the
 *    fall-through success branch serialises the updated aggregate.
 *  - `emit` broadcasts a domain event over `Phoenix.PubSub` (the same form the
 *    vanilla workflow body emits).
 *
 *  `add`/`remove` collection mutations struct-rebind the threaded `record`'s
 *  containment list (jsonb `{:array, :map}`) or arithmetic on a scalar column.
 *  A bare `call` (`f(args)`) lowers to a discarding no-op — vanilla emits no
 *  aggregate-`function` helpers, so there is no callable target, and a bare
 *  call discards its result anyway.  The switch is exhaustive over `StmtIR` —
 *  there is no `# TODO` fallthrough. */
export function renderReturningStmt(
  s: StmtIR,
  ctx: BoundedContextIR,
  rc: RenderCtx,
  /** Statement position in the body — disambiguates the per-capture temp
   *  vars (`__lin_<i>` / `__prov_inputs_<i>`) when an op has multiple
   *  provenanced writes.  Unused unless `rc.captureProvenance` is set. */
  index = 0,
): string {
  switch (s.kind) {
    case "return": {
      // A tail sibling-operation self-call (`return reserve()`) passes its
      // tagged tuple through UNCHANGED — the callee's context fn already returns
      // `{:ok,_} | {:error,_}`, the same shape this op returns, so wrapping it in
      // another `{:ok, …}` would double-tag.  (`render-expr.ts` renders the call
      // as `<op>_<agg>(record, params)`; non-tail op-calls are rejected up front
      // by `loom.vanilla-op-call-position`, so an op-call only ever reaches here
      // as the whole return value.)
      if (s.value.kind === "call" && s.value.callKind === "private-operation") {
        return `    ${renderExpr(s.value, rc)}`;
      }
      // `return match { … }` tagged per arm: each arm answers its own tuple.
      const perArm = renderElixirUnionReturn(s, {
        indent: "    ",
        renderExpr: (e) => renderExpr(e, rc),
        renderReturn: (r) => renderReturningStmt(r, ctx, rc, index),
      });
      if (perArm !== null) return perArm;
      const value = renderExpr(s.value, rc);
      if (s.variantTag && isErrorTag(s.variantTag, ctx)) {
        // Error variant → `{:error, "<tag>", <fields-map>}`, and that map is
        // `Map.merge`d verbatim into the RFC 7807 body by `problem_variant/5`
        // as §3.2 extension members.  So it is a WIRE surface, and its keys
        // must be camelCase like every other wire key — but rendering the
        // object through `renderExpr` runs the shared `object` leaf, which
        // snakes names because every OTHER object literal in elixir is a
        // domain-side Ecto map.  That produced `%{min_amount: …,
        // offered_amount: …}` against node/python/dotnet/java's `minAmount` /
        // `offeredAmount` — a cross-backend casing break at the one wire site
        // that does not go through `wireShape`.
        //
        // Fixed by keying off the DECLARED field names and rendering only the
        // VALUES through `renderExpr`, so the domain-side leaf still applies
        // where it should.  It survived every gate because the only golden
        // recording a declared-error body (`operation-returns.json`) uses
        // `error NotFound { resource: string }` — a single-word field, where
        // snake and camel coincide.
        // ATOM keys, matching the base map `problem_variant/5` merges into.
        // A string key would not collide with the base map's `:type` in the
        // MAP, but both would encode to `"type"` in the JSON — so a field
        // named `type` would emit a duplicate key. Atom keys let `Map.merge`
        // resolve that the way it already does for every other member.
        const data =
          s.value.kind === "object"
            ? `%{${s.value.fields.map((f) => `${f.name}: ${renderExpr(f.value, rc)}`).join(", ")}}`
            : `%{value: ${value}}`;
        return `    {:error, ${JSON.stringify(s.variantTag)}, ${data}}`;
      }
      // A payload-literal success value is a WIRE surface (Jason encodes atom
      // keys verbatim), so it is keyed by the declared camelCase field names,
      // not the snake keys the shared `object` leaf gives domain-side maps.
      const wireValue =
        s.value.kind === "object"
          ? `%{${s.value.fields.map((f) => `${f.name}: ${renderExpr(f.value, rc)}`).join(", ")}}`
          : value;
      return rc.applyAnswer
        ? `    {:ok, ${rc.thisName}, ${taggedSuccess(wireValue, s)}${rc.applyStaged ? ", [__after_save | __callbacks]" : ""}}`
        : `    {:ok, ${taggedSuccess(wireValue, s)}}`;
    }
    case "let":
      return `    ${escapeElixirIdent(snake(s.name))} = ${renderExpr(s.expr, rc)}`;
    case "precondition":
    case "requires":
      // Raise form — reached only by the pure-core / document / function paths
      // (HTTP-boundary ops hoist guards to `with ensure(…)` for a 422 / 403
      // denial).  The typed `<App>.Kernel.GuardError` carries the classification in its
      // `:kind` field, so the `:message` is the SAME `denialMessage(s)` the
      // `ensure` path emits — a named rule's text when it has one.
      return guardRaiseLine(s, renderExpr(s.expr, rc), appModuleOf(rc.contextModule));
    case "assign": {
      // `field := value` → struct-update the threaded `record`, so the
      // fall-through success branch serialises the mutated aggregate.
      const field = snake(s.target.segments[0] ?? "");
      const write = `    record = %{record | ${field}: ${renderExpr(s.value, rc)}}`;
      // A provenanced write (named-op persist path only) wraps the struct
      // update with lineage capture: snapshot the leaf inputs BEFORE the
      // mutation (so a self-referential `x := x + n` records the pre-write
      // value), do the write, build the lineage, route it to the co-located
      // backing column AND the per-process trace buffer (drained in the save
      // transaction).
      if (rc.captureProvenance && s.prov) {
        return renderProvenancedAssign(field, s.prov, s.value, s.targetType, rc, index);
      }
      return write;
    }
    case "add": {
      // `items += Item{...}` (collection) appends to the threaded record's
      // containment list (stored `{:array, :map}` jsonb); a scalar `total += n`
      // (collection:false) is arithmetic on the column.  Both re-bind `record`
      // so the persist step (context-emit) `put_change`s the mutated field.
      const field = snake(s.target.segments[0] ?? "");
      const value = renderExpr(s.value, rc);
      // A reference collection (`party += pokemon`, `X id[]`) is a `many_to_many`
      // relationship whose preloaded value is target STRUCTS — not ids.  Bind the
      // new id set to a local (`party = __ref_id_list(record.party) ++ [id]`)
      // WITHOUT overwriting `record.party` (it must stay the loaded assoc so the
      // persist's `put_assoc` can replace it cleanly).  The persist reads the
      // local, resolves to structs, and `put_assoc`s.
      if (s.collection && rc.agg && isRefCollFieldName(rc.agg, field)) {
        return `    ${field} = __ref_id_list(record.${field}) ++ [${value}]`;
      }
      return s.collection
        ? `    record = %{record | ${field}: (record.${field} || []) ++ [${value}]}`
        : `    record = %{record | ${field}: record.${field} + ${value}}`;
    }
    case "remove": {
      // `items -= x` drops every matching element; scalar `n -= x` subtracts.
      const field = snake(s.target.segments[0] ?? "");
      const value = renderExpr(s.value, rc);
      if (s.collection && rc.agg && isRefCollFieldName(rc.agg, field)) {
        return `    ${field} = Enum.reject(__ref_id_list(record.${field}), fn __item -> __item == ${value} end)`;
      }
      return s.collection
        ? `    record = %{record | ${field}: Enum.reject(record.${field} || [], fn __item -> __item == ${value} end)}`
        : `    record = %{record | ${field}: record.${field} - ${value}}`;
    }
    case "emit": {
      // A body that owns no dispatch (a pure core, a private-operation helper)
      // renders no event — its caller's persist path dispatches.
      if (rc.dropEmits) return "";
      // Broadcast a domain event — same form the vanilla workflow body emits.
      const fields = s.fields.map((f) => `${snake(f.name)}: ${renderExpr(f.value, rc)}`).join(", ");
      const appModule = rc.contextModule.split(".")[0]!;
      const struct = `%${areaNamespace(rc.contextModule, "events")}.${upperFirst(s.eventName)}{${fields}}`;
      // Narrative line at the dispatch seam (catalog `event_dispatched`) before
      // the broadcast.  The host module declares `require Logger`.
      const logCall = renderPhoenixLogCall("eventDispatched", [
        { name: "event_type", valueExpr: `"${upperFirst(s.eventName)}"` },
        ...(rc.agg ? [{ name: "aggregate", valueExpr: `"${upperFirst(rc.agg.name)}"` }] : []),
      ]);
      return `    ${logCall}\n    ${platformModule(appModule, "PostCommit")}.broadcast(${struct})`;
    }
    case "expression":
      return `    _ = ${renderExpr(s.expr, rc)}`;
    case "call": {
      const args = s.args.map((a) => renderExpr(a, rc));
      if (s.target === "function") {
        // `f(args)` — a bare call to an aggregate `function` (§11b).  Those are
        // now emitted (`function-emit.ts` on the context-facade module, the pure
        // core on the schema module — whichever module this body renders into),
        // taking the aggregate struct as the first arg, so the call resolves.
        // The result is discarded (a bare call is a statement); bind to `_`.
        const call =
          args.length > 0
            ? `${snake(s.name)}(${rc.thisName}, ${args.join(", ")})`
            : `${snake(s.name)}(${rc.thisName})`;
        return `    _ = ${call}`;
      }
      // A bare call to a PRIVATE operation (`recompute()` inside `bump`).  The
      // emitting module carries a `defp __op_<name>/n` for exactly this
      // (`renderPrivateOpHelpers`), so the call must run it — a no-op
      // placeholder would compile clean and be behaviourally absent.
      // The mutation is a PURE struct rebind, so the helper returns the new
      // `record` and the caller's own persist tail writes the columns it assigned
      // (`persistPutBodies` unions the callee's targets).
      return `    ${rc.thisName} = __op_${snake(s.name)}(${[rc.thisName, ...args].join(", ")})`;
    }
    case "variant-match": {
      // A value-producing `case` (or, over a `T?`, `if`): every clause ends in
      // the threaded `record` and the whole expression rebinds it.  The
      // sub-shapes it cannot express are refused by
      // `loom.elixir-match-stmt-unsupported`; this arm re-classifies with the
      // SAME predicate, so a bypassed validator fails loudly instead of
      // emitting a body that drops an early exit or hides an `emit`.
      const refusal = elixirMatchRefusal([s], "operation", ctx);
      if (refusal) {
        throw new Error(
          `platform: elixir — a statement 'match' with a ${refusal} sub-shape reached the ` +
            "vanilla operation emitter; it is refused at validation " +
            `(loom.elixir-match-stmt-unsupported#${refusal}).`,
        );
      }
      return renderElixirMatchStmt(s, {
        indent: "    ",
        threadVar: rc.thisName,
        subject: renderExpr(s.subject, rc),
        renderInner: (stmts) => stmts.map((st, i) => renderReturningStmt(st, ctx, rc, index + i)),
      });
    }
    case "if": {
      // A value-producing `if`.  In a body that threads `record` every arm ends
      // in it and the whole expression rebinds it, so a branch that assigns IS
      // observable after the `if`.  An `if` holding a `return` is always the
      // last statement of its block (lowering's branch-total form), so it is
      // the block's VALUE instead: each arm ends in its own result.  An
      // operation renderer never hands this arm an `if` whose branches decide
      // a persist, guard or emit per path — it renders those as a path tree
      // (`op-tree.ts`); the bodies that do reach here with a guard in a branch
      // (a pure core, a private-operation helper) raise it in place.
      const returns = branchesContain(s, (n) => n.kind === "return");
      return renderElixirIfStmt(s, {
        indent: "    ",
        ...(returns ? {} : { threadVar: rc.thisName }),
        cond: renderExpr(s.cond, rc),
        renderInner: (stmts) => stmts.map((st, i) => renderReturningStmt(st, ctx, rc, index + i)),
      });
    }
    case "append":
      // Phase ⑦ refuses an `observe` member on this target.
      throw new Error(
        "internal: an `append` statement reached a frozen emitter; phase ⑦ refuses `observe` on this target",
      );
    case "for-each":
      // Phase ⑦ refuses a `for` in an operation on this target.
      throw new Error("internal: a `for` in an operation reached a frozen emitter");
    default: {
      // CR1-f (wave CR1, audit row P0-2b): total by case count already — all
      // 12 `StmtIR` kinds are listed — so the never-check costs nothing and
      // turns a future "function lacks ending return" into a named failure.
      const _exhaustive: never = s;
      return `    # unreachable: ${JSON.stringify(_exhaustive)}`;
    }
  }
}

/** Render a provenanced `field := value` write with inline lineage capture.
 *  Mirrors the Hono `withTrace` / .NET `withProvCapture` shape, in Elixir's
 *  immutable struct-rebind idiom. */
function renderProvenancedAssign(
  field: string,
  prov: ProvSite,
  value: ExprIR,
  fieldType: TypeIR,
  rc: RenderCtx,
  index: number,
): string {
  const appModule = rc.contextModule.split(".")[0]!;
  // No leading underscore — these are READ after being set, and Elixir's
  // `--warnings-as-errors` flags a used `_`-prefixed var.  The `loom_` prefix
  // avoids collision with any snake-cased param/let local.
  const inputsVar = `__rule_inputs_${index}`;
  const linVar = `__lineage_${index}`;
  const inputs = collectVanillaLeaves(value, rc)
    .map(
      (l) =>
        `%{path: ${JSON.stringify(l.path)}, value: ${exLineageValue(l.value, l.type, appModule)}}`,
    )
    .join(", ");
  const computed = exLineageValue(`record.${field}`, fieldType, appModule);
  const targetLit = `%{type: ${JSON.stringify(prov.target.type)}, field: ${JSON.stringify(prov.target.field)}}`;
  return [
    `    ${inputsVar} = [${inputs}]`,
    `    record = %{record | ${field}: ${renderExpr(value, rc)}}`,
    // RS-1 — the lineage map's OWN members are camelCase, because this map goes
    // on the wire verbatim (RS-18) and every other backend's `ProvLineage`
    // spells them `snapshotId` / `computedValue`.  Only the OUTER key
    // (`<field>_provenance`) is the documented snake_case exception; the
    // `provenance_records` COLUMNS stay snake_case, which is a SQL name, not a
    // wire one.
    `    ${linVar} = %{snapshotId: ${JSON.stringify(prov.snapshotId)}, target: ${targetLit}, inputs: ${inputsVar}, computedValue: ${computed}}`,
    `    record = %{record | ${provColumn(field)}: ${linVar}}`,
    `    _ = ${appModule}.Provenance.record(${linVar})`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Controller action — case over the tagged result.
// ---------------------------------------------------------------------------

/** The `POST /<plural>/:id/<op>` member action for a returning operation:
 *  load the aggregate, run the op, then translate the tagged result — a success
 *  to 200 + body, each error variant to its RFC-7807 ProblemDetails status. */
// A rejected `requires` / `precondition` in an operation / function /
// domain-service body RAISES the typed `<App>.Kernel.GuardError` (`guardRaise` in
// `denial.ts`, shared with the `function-emit` / `domain-service-emit`
// siblings).  A controller action appends this `rescue` clause so the raise maps
// to the same HTTP status the other backends return — `requires` → 403 (Hono
// `ForbiddenError`), `precondition` → 422 (RS-15 — a domain-floor rejection is
// well-formed-but-semantically-rejected, not malformed; the typed-denial path
// below answers 422 too) — instead of propagating to Phoenix's default 500.
//
// The ROUTING KEY is the exception's `:kind` FIELD, never its message.  A
// `cond` over a prefix of `__message` would make the message load-bearing and
// therefore unwritable: a named rule's text carries no fixed prefix and would
// fall to the `reraise` → 500.  With the
// classification out of band the detail is free text, and no `reraise`
// arm is needed either — an exception that is not a `<App>.Kernel.GuardError` is
// simply not rescued and propagates with its own stacktrace (still a 500 for a
// genuine bug, one construct less to keep in lockstep).  Only the STATUS +
// TITLE are resolved.
export function guardRescue(appModule: string, overrides?: ErrorStatusMap): string {
  return `  rescue
    __error in ${guardErrorModule(appModule)} ->
      __message = Exception.message(__error)

      case __error.kind do
        :forbidden ->
          ${denialResponse("forbidden", "__message", overrides)}

        :overflow ->
          ${exProblemResponse("arithmetic-overflow", exFixedDetail("arithmetic-overflow"), overrides)}

        _ ->
          ${denialResponse("precondition", "__message", overrides)}
      end`;
}

export function renderReturningOpControllerAction(
  /** The APP module (`Api`), not the aliased context (`Sales`) — the rescue
   *  below names `<App>.Kernel.GuardError`, which lives in the domain root. */
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  op: OperationIR,
  ctx: BoundedContextIR,
  /** The controller's command-load seam: the context fn that loads the row
   *  (`get_<agg>` or `get_<agg>_for_write`), the trailing actor arg it takes,
   *  and whether the controller already binds `current_user` for it (a
   *  principal-filtered aggregate's reads are scoped by the request actor). */
  load: { loadFn: string; loadActor: string; bindsActor: boolean },
): string {
  const opSnake = snake(op.name);
  const aggSnake = snake(agg.name);
  const aggPascal = upperFirst(agg.name);
  // The tagged-result dispatch lives in a dedicated `<op>_<agg>_result/2`
  // helper rather than an inline `case` so Elixir 1.18's type checker can't
  // narrow the scrutinee to the op's exact inferred result (e.g. an op whose
  // body always rejects infers `{:error, …}`-only, which would flag the
  // `{:ok, _}` arm — and vice-versa).  A multi-clause private fn keeps every
  // outcome reachable.
  const resultFn = `${opSnake}_${aggSnake}_result`;
  // Public (not `defp`): Elixir 1.18 infers a private fn's parameter type
  // from its (single) call site, so a `defp` helper would re-trigger an
  // "unused clause" warning for whichever outcome this op's body can't
  // produce.  A public fn keeps the parameter at its full clause domain.
  // A returning op that MUTATES, is audited/provenanced, or emits from a commit
  // path persists (S12) — a persist validation failure surfaces as
  // `{:error, %Ecto.Changeset{}}`, translated to a 422 (the same shape the
  // generic update/create paths use).  A non-persisting op never produces this
  // 2-tuple, so the clause is omitted (an unreachable clause would trip Elixir
  // 1.18's type checker / `--warnings-as-errors`).  Gated on the SAME predicate
  // as the body renderer so the two never disagree.
  const persists = returningOpPersistsChangeset(op, agg, ctx);
  // A guarded op's body can short-circuit to `{:error, :forbidden}` (403) or
  // `{:error, :precondition_failed}` (422) — the typed denials that replace the
  // old `raise(ArgumentError, …)` (→ 500).  Emit the matching clauses only when
  // the op has a guard (else the clauses would be unreachable — `--warnings-as-
  // errors`).  Same status + ProblemDetails body as the ES-command controller.
  const denialClauses = [
    // The `when` state gate denies with `:disallowed` → 409 Conflict (parity with
    // Hono/​.NET/​Java/​Python's DisallowedError → 409).  Gated on `op.when` alone so
    // a guard-free `when`-gated op still gets its 409 arm (and a `when`-free op
    // never emits an unreachable clause).
    ...(opHasWhenGate(op)
      ? [
          `  def ${resultFn}(conn, {:error, {:disallowed, detail}}),
    do: ${disallowedResponse("detail", denialOverrides(ctx))}`,
        ]
      : []),
    // The WIRE-VALIDATION rung: a named `precondition` over the op's
    // own request params denies with the `errors[]` 422 the other four backends'
    // lifted request validator produces, not the domain floor.
    ...(opHasWireDenial(op)
      ? [
          `  def ${resultFn}(conn, {:error, {:validation_failed, errors}}),
    do: ${wireValidationResponse()}`,
        ]
      : []),
    ...(opHasGuards(op)
      ? (["forbidden", "precondition"] as const).map((rung) => {
          const { head, body } = denialClause(rung, resultFn, denialOverrides(ctx));
          return `  ${head},\n    do: ${body}`;
        })
      : []),
  ];
  // A scalar money RETURN carries the FIXED money wire scale (RS-12), same as a
  // money field — a bare `%Decimal{}` Jason-encodes at its own scale.  Rounded
  // inline (not via the wire-serialize `__money_round/1`, which is only emitted
  // when the aggregate's own wire shape carries money) for parity with the
  // node/.NET/java/python scalar-return path.
  const scalarMoneyReturn = op.returnType?.kind === "primitive" && op.returnType.name === "money";
  const okClause = scalarMoneyReturn
    ? `  def ${resultFn}(conn, {:ok, success}), do: json(conn, ${numericEncode(ELIXIR_NUMERIC, "money", "dto-map", "success")})`
    : `  def ${resultFn}(conn, {:ok, success}), do: json(conn, success)`;
  // A `money` field of a payload SUCCESS variant rides as the fixed-scale
  // string (RS-12) — the tagged map holds a `%Decimal{}` at domain precision,
  // which Jason would encode at its own scale.  The arm list is the shared
  // `unionMoneyArms` node / python read; keys are the camelCase wire-name atoms of the map.
  const moneyArmClauses =
    op.returnType?.kind === "union"
      ? unionMoneyArms(op.returnType.variants, ctx).map((arm) => {
          const pipe = arm.keys.map((k) => exMoneyUpdate(k, `:${k.key}`)).join(" |> ");
          return `  def ${resultFn}(conn, {:ok, %{type: ${JSON.stringify(arm.tag)}} = success}),
    do: json(conn, success |> ${pipe})`;
        })
      : [];
  const resultClauses = [
    ...moneyArmClauses,
    okClause,
    ...errorVariantsOf(op, ctx).map(
      (v) => `  def ${resultFn}(conn, {:error, ${JSON.stringify(v.tag)}, data}),
    do: problem_variant(conn, ${v.status}, ${JSON.stringify(v.type)}, ${JSON.stringify(v.title)}, ${JSON.stringify(v.code)}, data)`,
    ),
    ...denialClauses,
    ...(persists
      ? [
          `  def ${resultFn}(conn, {:error, %Ecto.Changeset{} = changeset}),
    do: ProblemDetails.validation_error_response(conn, changeset)`,
        ]
      : []),
    // A persisting op on a `versioned` aggregate can lose the optimistic-lock
    // race (`persist_change/1` rescues `Ecto.StaleEntryError` to
    // `{:error, :conflict}`) — map it to the shared 409 responder.  Gated so an
    // unversioned/non-persisting op emits no unreachable clause
    // (`--warnings-as-errors`).
    ...(persists && savesLockVersion(agg)
      ? [
          `  def ${resultFn}(conn, {:error, :conflict}),
    do: ProblemDetails.conflict_response(conn, "${agg.name}", conn.path_params["id"])`,
        ]
      : []),
  ].join("\n\n");
  // An op whose guard/body references `currentUser` needs `current_user`
  // threaded into the context call (the context fn carries the matching
  // `current_user \\ nil` arity); bind it off `conn.assigns`.
  const opActor = opUsesCurrentUser(op);
  const opReadsIfMatch = readsIfMatch(operationVersionCheck(agg, op));
  const opCuBind =
    opActor || load.bindsActor ? "    current_user = Map.get(conn.assigns, :current_user)\n" : "";
  const opCallActor = opActor ? ", current_user" : "";
  // The gate ladder: the `requires` gates that read no row refuse (403) before
  // the load — and before the `If-Match` header is parsed.
  const preGate = opRowFreeGates(op).length > 0;
  // A parameter a gate reads is parsed first, and a malformed one is the
  // changeset error the gate function returns.
  const gateReads = new Set<string>();
  for (const g of opRowFreeGates(op)) {
    walkExprDeep(g.expr, (x) => {
      if (x.kind === "ref" && x.refKind === "param") gateReads.add(x.name);
    });
  }
  const gateGuarded = op.params.some(
    (p) => gateReads.has(p.name) && paramGuardClause(p.name, p.type, ctx) != null,
  );
  const gateClause = preGate
    ? `:ok <- ${ctxModule}.${opSnake}_${aggSnake}_gate(attrs${opCallActor}),\n         `
    : "";
  const versionClause =
    preGate && opReadsIfMatch ? `expected_version = __expected_version(conn),\n         ` : "";
  // A returning op's denial arms live in its result helper, so the gate's
  // `{:error, term}` is routed through it.
  const loaded = preGate
    ? `with ${gateClause}${versionClause}{:ok, record} <- ${ctxModule}.${load.loadFn}(id${load.loadActor}) do
      ${resultFn}(conn, ${ctxModule}.${opSnake}_${aggSnake}(${opReadsIfMatch ? recordAtExpected(agg) : "record"}, attrs${opCallActor}))
    else
      {:error, :not_found} ->
        ProblemDetails.not_found_response(conn, "${aggPascal}", id)

${gateGuarded ? `      {:error, %Ecto.Changeset{} = changeset} ->\n        ProblemDetails.validation_error_response(conn, changeset)\n\n` : ""}      {:error, _} = denied ->
        ${resultFn}(conn, denied)
    end`
    : `with {:ok, record} <- ${ctxModule}.${load.loadFn}(id${load.loadActor}) do
      ${resultFn}(conn, ${ctxModule}.${opSnake}_${aggSnake}(${opReadsIfMatch ? recordAtExpected(agg) : "record"}, attrs${opCallActor}))
    else
      {:error, :not_found} ->
        ProblemDetails.not_found_response(conn, "${aggPascal}", id)
    end`;
  return `
  def ${elixirOpAction(op.name)}(conn, %{"id" => id} = params) do
    attrs = Map.drop(params, ["id"])
${opCuBind}${opReadsIfMatch && !preGate ? EXPECTED_VERSION_BIND : ""}    ${renderPhoenixLogCall(
    "operationInvoked",
    [
      { name: "aggregate", valueExpr: `"${aggPascal}"` },
      { name: "op", valueExpr: `"${op.name}"` },
      { name: "id", valueExpr: "id" },
    ],
  )}
    ${renderPhoenixDomainOperation(appModule, aggPascal, op.name)}

    ${loaded}
${guardRescue(appModule, denialOverrides(ctx))}
  end

${resultClauses}`;
}

/** The shared per-controller responder for an error variant — RFC-7807
 *  envelope + the variant's own fields as §3.2 extension members. */
export function renderProblemVariantHelper(): string {
  const reserved = [...RFC7807_MEMBERS].sort();
  const reservedKeys = `[${[...reserved.map((m) => `:${m}`), ...reserved.map((m) => JSON.stringify(m))].join(", ")}]`;
  return `  defp problem_variant(conn, status, type, title, code, data) do
    # \`code\` is the error's catalog key (\`<Ctx>.<Error>.message\`); its record
    # fields ride both as extension members and as \`params\`.
    # A record field named like an RFC-7807 member (\`code\`, \`params\`, …)
    # rides \`params\` only, never over the envelope member it shares a name with.
    body =
      Map.merge(
        Map.drop(data, ${reservedKeys}),
        %{type: type, title: title, status: status, detail: title, instance: conn.request_path, code: code}
      )

    body = if map_size(data) > 0, do: Map.put(body, :params, data), else: body

    conn
    |> put_resp_content_type("application/problem+json")
    |> put_status(status)
    |> json(body)
  end`;
}

/** One `Map.update` step of a union variant's money re-encode.  `atom` is the
 *  key in the enclosing map: the camelCase wire atom at the top of the tagged
 *  map, the snake field atom inside a value object's map.  A value object is
 *  updated in place, one nested step per money position. */
function exMoneyUpdate(k: UnionMoneyKey, atom: string): string {
  if (k.kind === "instant") {
    const wire = exInstantWire("&1");
    return k.optional ? `Map.update(${atom}, nil, &(${wire}))` : `Map.update!(${atom}, &(${wire}))`;
  }
  if (k.kind === "money") {
    const round = numericEncode(ELIXIR_NUMERIC, "money", "dto-map", "&1");
    return k.optional
      ? `Map.update(${atom}, nil, &(&1 && ${round}))`
      : `Map.update!(${atom}, &(${round}))`;
  }
  const inner = k.fields
    .flatMap((f) => (f.money ? [exMoneyUpdate(f.money, `:${snake(f.name)}`)] : []))
    .join(" |> ");
  const fn = `fn vo -> vo |> ${inner} end`;
  return k.optional
    ? `Map.update(${atom}, nil, &(&1 && (${fn}).(&1)))`
    : `Map.update!(${atom}, ${fn})`;
}

/** The end of an apply step that stages work for its save: each event built
 *  where the body ran, the provenance it captured taken off the trace buffer,
 *  and one function the save calls with the written row — the audit row
 *  (`before` as the step found the record, `after` as saved), the provenance
 *  rows, the events' dispatch.  Prepended to the handle's staged list; the
 *  save runs the list oldest first. */
export function stagedApplyTail(
  op: OperationIR,
  rc: RenderCtx,
  hasDispatcher: boolean,
  channels: ElixirChannelsCfg | undefined,
  /** The answer the tail ends with, given the handle's staged list; the
   *  default answers the struct beside it. */
  answer: (staged: string) => string = (staged) => `{:ok, record, ${staged}}`,
  payloads: readonly PayloadIR[] = [],
): string {
  const appModule = rc.contextModule.split(".")[0]!;
  const aggPascal = upperFirst(rc.agg!.name);
  const emits = renderStagedEmitParts(
    op,
    rc,
    hasDispatcher,
    { bind: "    ", after: "      " },
    channels,
  );
  const hasProv = opHasProvSite(op);
  const hasAudit = commandAudited(op);
  const after = [
    ...(hasProv ? [`      ${appModule}.Provenance.flush(${appModule}.Repo, traces)`] : []),
    ...(hasAudit
      ? [
          auditRecordCall({
            appModule,
            operationId: camelId(operationIdOf(payloads, rc.agg!, op.name)),
            action: op.name,
            targetType: aggPascal,
            targetId: "saved.id",
            before: "audit_before",
            after: wireSnapshot("saved", false, appModule),
            indent: "      ",
          }),
        ]
      : []),
    ...emits.after,
  ];
  return [
    ...(hasProv ? [`    traces = ${appModule}.Provenance.drain()`] : []),
    ...emits.bind,
    `    __after_save = fn ${hasAudit ? "saved" : "_saved"} ->`,
    ...after,
    `    end`,
    ``,
    `    ${answer("[__after_save | __callbacks]")}`,
  ].join("\n");
}
