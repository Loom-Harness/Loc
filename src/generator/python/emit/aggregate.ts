import type { SourceMapSubRegion } from "../../../generator/_trace/sourcemap.js";
import { isTenantScopedStream, STREAM_TENANT_METADATA } from "../../../ir/enrich/stream-tenancy.js";
import {
  createInputFields,
  createOmissionValue,
  hasCreate,
  isRequiredCreateInput,
} from "../../../ir/enrich/wire-projection.js";
import { foldedEventNames } from "../../../ir/plan/index.js";
import {
  type AggregateIR,
  type BoundedContextIR,
  type ContainmentIR,
  type ContextStampAssignmentIR,
  type DerivedIR,
  type EntityPartIR,
  type ExprIR,
  exprUsesCurrentUser,
  type FieldIR,
  type FunctionIR,
  type InvariantIR,
  type OperationIR,
  type ParamIR,
  type StmtIR,
  type TypeIR,
} from "../../../ir/types/loom-ir.js";
import { directParentName, partsChildrenFirst } from "../../../ir/util/containment-parent.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import { readsRepository } from "../../../ir/util/in-app-exists.js";
import {
  createBodyParams,
  createBodyStatements,
  operationBody,
  operationBodyUsesCurrentUser,
} from "../../../ir/util/op-gates.js";
import { missingClaimMessage, requiredClaimStamps } from "../../../ir/util/principal-stamp.js";
import { serverInitSeed as sharedServerInitSeed } from "../../../ir/util/server-init-seed.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { domainFloorCode, domainFloorPointer } from "../../_i18n/domain-floor.js";
import { floorRuleText } from "../../_i18n/rule-text.js";
import { PY_IMPORTS, pyFrom, pyRef } from "../../_imports/python.js";
import { ref } from "../../_imports/symbol.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { constructionSeededFields } from "../../construction-default.js";
import { provColumn, provenancedFieldsOf } from "../emit/provenance.js";
import { externHookCall, externHookModuleName } from "../extern-builder.js";
import { instanceVar } from "../instance-names.js";
import { authModule, eventImportLines, vExternPackage } from "../layout.js";
import { PY, pyIdType, pyNewId } from "../py-symbols.js";
import { renderPyExpr, renderPyNegatedGuard, renderPyType } from "../render-expr.js";
import {
  declarationSubRegion,
  renderPyStatementChunks,
  renderPyStatements,
  statementSubRegions,
} from "../render-stmt.js";
import { capturesSaveWriter, SAVE_WRITER_ATTR } from "../save-precondition.js";
import {
  stampRules as insertOrUpdateStampRules,
  type StampEvent,
  stampEventsFor,
} from "../stamp-call.js";
import { pyRuleParams } from "../wire-policy-py.js";

/** One operation body's exact emitted text plus its per-statement
 *  sub-regions — surfaced by `renderPyAggregate` (when `opFragments` is
 *  passed) to the caller that owns the recorder and the final file content
 *  (`src/generator/python/index.ts`), which anchors it via
 *  `SourceMapRecorder.fragment`.  Covers only the REGULAR (non-extern)
 *  named-operation body path — see the call site in `renderEntity` below;
 *  extern check bodies / event-sourced init / appliers are out of scope for
 *  this milestone. */
export interface OpFragment {
  fragmentText: string;
  subRegions: SourceMapSubRegion[];
}

// ---------------------------------------------------------------------------
// Aggregate emission — `<context>/domain.py`.  One module per
// aggregate root: part classes first (so the root's containment
// annotations resolve without forward refs), then the root class.
//
// Shape per class (mirrors the TS emitter):
//   - `__init__(self, *, id, [parent_id], fields…, contains…)` assigns
//     the private backing fields and asserts invariants — the full-state
//     constructor repository hydration uses (via the `_create` alias).
//   - `@property` per field / containment / derived.
//   - `__repr__` delegates to the `inspect` derived when present.
//   - `_<snake>` private method per `function`; `<snake>` public /
//     `_<snake>` private method per operation, ending in
//     `_assert_invariants()` when void.
//   - Root-only: `_events` + `pull_events()`, the public `create`
//     classmethod (constructible aggregates only).
//
// Deferred to later slices: provenance backing fields, --trace
// instrumentation, extern mutators (S16), event-sourced create/appliers
// (S14 — the IR validator gates `persistedAs: eventLog` off python
// until then).
// ---------------------------------------------------------------------------

interface EntityShape {
  name: string;
  isRoot: boolean;
  hasCreate: boolean;
  rootName?: string;
  /** The entity that DIRECTLY contains this part — the aggregate root for a
   *  root-level part, or a sibling part for a nested one.  Drives the
   *  `parent_id` id-type branding (`ShipmentId`, not `OrderId`, for a Label
   *  nested under Shipment).  Equals `rootName` for root-level parts, so
   *  single-level output is byte-identical. */
  parentName?: string;
  fields: FieldIR[];
  /** The create factory's input fields — the aggregate's create-input
   *  contract (`createInputFields`); empty for an entity part. */
  createInputs: FieldIR[];
  contains: ContainmentIR[];
  derived: DerivedIR[];
  invariants: InvariantIR[];
  functions: FunctionIR[];
  operations: OperationIR[];
  /** Root-only, `persistedAs: eventLog`: fold appliers + the single
   *  create lifecycle action whose emit-only body drives the
   *  event-sourced factory (appliers A2). */
  eventSourced?: boolean;
  /** True when the event-sourced stream carries tenant metadata
   *  (`stream-tenancy.ts`): the repository adopts it onto the folded
   *  instance's `tenantOwned` fields. */
  streamTenant?: boolean;
  appliers?: import("../../../ir/types/loom-ir.js").ApplyIR[];
  esCreate?: OperationIR;
  /** The state-based canonical create's rendered body (`createBodyStatements`)
   *  and the params it reads (`createBodyParams`); absent on a part. */
  createBody?: StmtIR[];
  createParams?: ParamIR[];
  /** Root-only lifecycle stamps (audit / softDelete capability stamps, or
   *  hand-written `stamp onCreate`/`onUpdate`) — `_stamp_on_create` /
   *  `_stamp_on_update` methods the route calls before persist. */
  contextStamps?: import("../../../ir/types/loom-ir.js").ContextStampIR[];
  /** Root-only: the aggregate snapshots itself before an `onUpdate` stamp, so
   *  the repository's save-time precondition guard binds the writer's value of
   *  a field as it stood BEFORE the stamp rewrote it. */
  capturesSaveWriter?: boolean;
}

export function renderPyAggregate(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  emitTrace = false,
  /** The principal's id attribute (`actorIdAttr(sys.user)`) — a bare
   *  `currentUser` stamp value resolves to `current_user.<attr>`.  Only
   *  threaded for auth deployables; principal stamps without auth are
   *  gated upstream (loom.stamp-principal-without-auth). */
  principalIdAttr?: string | null,
  /** Collector for source-map statement sub-regions — only
   *  allocated by the caller when a recorder is present (zero cost
   *  otherwise).  Only the root shape carries operations, so only its
   *  `renderEntity` call contributes fragments. */
  opFragments?: OpFragment[],
): string {
  // Provenance (provenance.md): the runtime is emitted only when the
  // aggregate hosts a `provenanced` field (root fields only — captured at
  // named-operation write sites, which target root columns).
  const emitProvenance = provenancedFieldsOf(agg).length > 0;
  // Children-first so a part-in-part class (`Shipment` → `list[Label]`) is
  // defined after the sibling it references — no forward-ref NameError.
  const shapes = [...partsChildrenFirst(agg.parts).map((p) => partShape(p, agg)), rootShape(agg)];
  // Entity parts never carry operations (see `partShape`), so they never
  // contribute op fragments — only the root shape's render call does.
  const rendered = shapes.map((s) =>
    renderEntity(
      s,
      emitTrace,
      principalIdAttr,
      emitProvenance,
      ctx.name,
      s.isRoot ? opFragments : undefined,
    ),
  );
  const body = rendered.join("\n\n\n");

  // --- import resolution -------------------------------------------------
  // Every symbol this module spells is written through a `ref()` marker, so
  // its import is derived from the body (M-T9.84) — except the ones the
  // shared renderers still spell bare: event classes (`emit`), the provenance
  // capture (`ProvInput` / `ProvTarget` / `record`) and the `cast` of a
  // struct-member read (render-expr).
  const emittedEvents = [
    ...new Set(
      shapes.flatMap((s) => [
        ...s.operations.flatMap((op) =>
          op.statements.filter((st) => st.kind === "emit").map((st) => st.eventName),
        ),
        ...foldedEventNames(s),
        ...(s.esCreate?.statements ?? [])
          .filter((st) => st.kind === "emit")
          .map((st) => (st as { eventName: string }).eventName),
      ]),
    ),
  ].sort();

  return lines(
    `"""${agg.name} aggregate.  Auto-generated."""`,
    "",
    PY_IMPORTS,
    ...eventImportLines({ domainEvent: true, events: emittedEvents }),
    "",
    "",
    body,
    "",
  );
}

const USER = pyRef(authModule("user"), "User");

/** `<agg>_extern.<op>(self, …)` — the call into the user-owned extern hook
 *  module (docs/extern.md), its module written as a marker so the
 *  `from <context>.extern import <agg>_extern` line is derived.  That module's
 *  own aggregate import is TYPE_CHECKING-only, so this never cycles. */
function externHookRef(aggName: string, op: OperationIR): string {
  const mod = externHookModuleName(aggName);
  return `${ref(pyFrom(vExternPackage(aggName), mod))}${externHookCall(aggName, op).slice(mod.length)}`;
}

/** The provenanced fields on an entity shape (root only — provenance targets
 *  root columns at named-operation write sites). */
function provFieldsOf(e: EntityShape): FieldIR[] {
  return e.fields.filter((f) => f.provenanced);
}

/** The name of the generated private invariant-check method.  It is
 *  `_assert_invariants` unless the entity already binds that attribute: every
 *  field / part keeps its state in a `self._<snake>` backing attribute (so a
 *  member `assertInvariants` stored its string OVER the method — the first
 *  invariant check then raised `TypeError: 'str' object is not callable`),
 *  and a private operation is the method `_<snake>`.  On a collision the
 *  helper steps aside with trailing underscores (eval item 6, ruling D2);
 *  every other entity keeps the unchanged name. */
function invariantHelperName(e: EntityShape): string {
  const taken = new Set<string>([
    ...e.fields.map((f) => `_${snake(f.name)}`),
    ...e.fields.filter((f) => f.provenanced).map((f) => `_${provColumn(f.name)}`),
    ...e.contains.map((c) => `_${snake(c.name)}`),
    ...e.operations.map((op) => `_${DOMAIN_NAMES.python.binding(op.name)}`),
  ]);
  let name = "_assert_invariants";
  while (taken.has(name)) name += "_";
  return name;
}

function rootShape(a: AggregateIR): EntityShape {
  return {
    name: a.name,
    isRoot: true,
    hasCreate: hasCreate(a),
    fields: a.fields,
    createInputs: createInputFields(a),
    contains: a.contains,
    derived: a.derived,
    invariants: a.invariants,
    functions: a.functions,
    operations: a.operations,
    eventSourced: a.persistedAs === "eventLog",
    streamTenant: isTenantScopedStream(a),
    appliers: a.appliers,
    esCreate: a.creates?.[0],
    createBody: createBodyStatements(a),
    createParams: createBodyParams(a),
    contextStamps: a.contextStamps,
    capturesSaveWriter: capturesSaveWriter(a),
  };
}

function partShape(p: EntityPartIR, root: AggregateIR): EntityShape {
  return {
    name: p.name,
    isRoot: false,
    hasCreate: false,
    rootName: root.name,
    parentName: directParentName(root, p.name, root.name),
    fields: p.fields,
    createInputs: [],
    contains: p.contains,
    derived: p.derived,
    invariants: p.invariants,
    functions: p.functions,
    operations: [],
  };
}

/** Type-correct seed for a non-optional server-owned field the create
 *  factory must still populate (protected / stamped / token / internal).  WHICH types have
 *  a seed is the shared table (`src/ir/util/server-init-seed.ts`); this only
 *  spells it in Python.  `None` is the unreachable-by-valid-input arm — the
 *  constructibility gate refuses a type the table has no seed for. */
function serverInitSeed(t: TypeIR): string {
  const base = t.kind === "optional" ? t.inner : t;
  switch (sharedServerInitSeed(t)) {
    case "now":
      return `${PY.datetime}.now(${PY.UTC})`;
    case "zero":
      return base.kind === "primitive" && base.name === "decimal" ? "0.0" : "0";
    case "false":
      return "False";
    case "empty-string":
      return '""';
    case "empty-collection":
      return "[]";
    default:
      // A `guid` has no language-defined seed, but a lifecycle stamp may
      // write it later (`createdBy`): the factory still names a str placeholder.
      return base.kind === "primitive" && base.name === "guid" ? '""' : "None";
  }
}

function containsType(c: ContainmentIR): string {
  return c.collection ? `list[${c.partName}]` : `${c.partName} | None`;
}

function renderEntity(
  e: EntityShape,
  emitTrace = false,
  principalIdAttr?: string | null,
  emitProvenance = false,
  /** Bounded-context name — only needed to build the `ctx.agg.op` construct
   *  id for `opFragments`; unused when `opFragments` is undefined. */
  ctxName?: string,
  opFragments?: OpFragment[],
): string {
  // Provenanced fields (root-only) carry a co-located `_<field>_provenance`
  // backing field holding the current lineage — initialised to None in the
  // ctor and restored on hydrate from the row's jsonb column.  The save
  // persists it; `to_wire` surfaces it on the wire DTO.
  const provFields = emitProvenance && e.isRoot ? provFieldsOf(e) : [];
  const self = `"${e.name}"`;
  const instance = instanceVar(e);
  // Under --trace, `_assert_invariants` takes an `__op` label threaded by
  // each caller (the ctor passes "<init>", the extern wrapper "extern") so
  // the `invariant_evaluated` line carries the originating operation.
  const assertName = invariantHelperName(e);
  const assertCall = (op: string): string =>
    emitTrace
      ? `        self.${assertName}(${JSON.stringify(op)})`
      : `        self.${assertName}()`;

  // A NESTED part (contained by a sibling, not the root) has no parent id at
  // construction — its FK is stamped from tree position on save — so `parent_id`
  // is optional (keyword-only, so a default before required fields is legal) and
  // defaulted in `__init__`.  Root-level parts are byte-identical.
  const isNested = !e.isRoot && e.parentName != null && e.parentName !== e.rootName;
  const parentIdParam = (optional: boolean): string | null =>
    e.isRoot
      ? null
      : `parent_id: ${pyIdType(String(e.parentName ?? e.rootName))}${optional ? " | None = None" : ""}`;

  // Full-state keyword-only parameter list — shared by `__init__` and the
  // `_create` rehydration alias.
  const stateParams = [
    `id: ${pyIdType(e.name)}`,
    parentIdParam(isNested),
    ...e.fields.map((f) => `${DOMAIN_NAMES.python.binding(f.name)}: ${renderPyType(f.type)}`),
    ...e.contains.map((c) => `${DOMAIN_NAMES.python.binding(c.name)}: ${containsType(c)}`),
  ].filter((s): s is string => s != null);
  const stateArgs = [
    "id=id",
    !e.isRoot ? "parent_id=parent_id" : null,
    ...e.fields.map(
      (f) => `${DOMAIN_NAMES.python.binding(f.name)}=${DOMAIN_NAMES.python.binding(f.name)}`,
    ),
    ...e.contains.map(
      (c) => `${DOMAIN_NAMES.python.binding(c.name)}=${DOMAIN_NAMES.python.binding(c.name)}`,
    ),
  ].filter((s): s is string => s != null);

  // `_skip_invariants` opts repository rehydration out of the invariant run
  // (S6: invariants guard TRANSITIONS — reconstituted state was valid when
  // stored, and re-asserting on load makes every pre-existing row
  // unreadable the moment an invariant tightens, including the fix-it
  // update path).  Domain construction (`create`, in-op part builds via
  // `_create`) keeps the default and asserts.
  const ctor = [
    `    def __init__(self, *, ${stateParams.join(", ")}, _skip_invariants: bool = False) -> None:`,
    `        self._id = id`,
    e.isRoot
      ? null
      : isNested
        ? `        self._parent_id = parent_id if parent_id is not None else ${pyNewId(e.parentName ?? e.name)}()`
        : `        self._parent_id = parent_id`,
    ...e.fields.map(
      (f) => `        self._${snake(f.name)} = ${DOMAIN_NAMES.python.binding(f.name)}`,
    ),
    ...e.contains.map(
      (c) => `        self._${snake(c.name)} = ${DOMAIN_NAMES.python.binding(c.name)}`,
    ),
    e.isRoot ? `        self._events: list[DomainEvent] = []` : null,
    e.isRoot && e.capturesSaveWriter
      ? `        self.${SAVE_WRITER_ATTR}: ${self} | None = None`
      : null,
    // Event-sourced root (M-T6.98): the stream version this instance was folded
    // to — the expected version of its next append (repository `save`).
    e.isRoot && e.eventSourced ? `        self._stream_version: int = 0` : null,
    // Co-located provenance lineage, set on each provenanced write and
    // restored on hydrate; None until first written.
    ...provFields.map((f) => `        self._${provColumn(f.name)}: ProvLineage | None = None`),
    "        if not _skip_invariants:",
    `    ${assertCall("<init>")}`,
  ].filter((s): s is string => s != null);

  // Extern ops (docs/extern.md, extern (b)): the op body delegates its
  // mutation to a USER-OWNED hook function that receives the aggregate and
  // reaches its own private state directly — so the aggregate needs no per-field
  // setters (fields stay `private` behind read-only getters).  It keeps only
  // `raise_event`, the event API the hook calls.
  const hasExtern = e.operations.some((op) => op.extern);
  const getters: string[] = [];
  const prop = (name: string, type: string, value: string): string[] => [
    "",
    "    @property",
    `    def ${name}(self) -> ${type}:`,
    `        return ${value}`,
  ];
  getters.push(...prop("id", pyIdType(e.name), "self._id"));
  if (!e.isRoot) {
    getters.push(
      ...prop("parent_id", pyIdType(String(e.parentName ?? e.rootName)), "self._parent_id"),
    );
  }
  for (const f of e.fields) {
    getters.push(
      ...prop(DOMAIN_NAMES.python.binding(f.name), renderPyType(f.type), `self._${snake(f.name)}`),
    );
  }
  for (const c of e.contains) {
    getters.push(
      ...prop(DOMAIN_NAMES.python.binding(c.name), containsType(c), `self._${snake(c.name)}`),
    );
  }
  for (const d of e.derived) {
    getters.push(
      ...prop(DOMAIN_NAMES.python.binding(d.name), renderPyType(d.type), renderPyExpr(d.expr)),
    );
  }
  for (const f of provFields) {
    getters.push(...prop(provColumn(f.name), "ProvLineage | None", `self._${provColumn(f.name)}`));
  }
  if (e.derived.some((d) => d.name === "inspect")) {
    getters.push("", "    def __repr__(self) -> str:", "        return self.inspect");
  }

  const fns = e.functions.flatMap((fn) => {
    const params = [
      "self",
      ...fn.params.map((p) => `${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`),
    ];
    // PUBLIC (no `_` prefix), like the operations below.  Python's underscore
    // is a convention, not access control, so the route's hoisted `when` gate
    // (`found._is_open()`) happened to work — but a WORKFLOW calling the same
    // function across aggregates lowers to a plain `method-call`, which the
    // expression renderer spells without the prefix (`t.has_skill(…)`).  The
    // two halves disagreed on the NAME, so that path raised `AttributeError`
    // at request time on a model that validated `0 error(s)`.  One spelling
    // closes it, and matches what the other four backends now emit.
    const head = `    def ${DOMAIN_NAMES.python.method(fn.name)}(${params.join(", ")}) -> ${renderPyType(fn.returnType)}:`;
    // Expression form keeps the single `return expr` line (byte-identical);
    // block form (domain-services.md rev. 4) emits its lowered statements.
    const body =
      "expr" in fn.body
        ? `        return ${renderPyExpr(fn.body.expr)}`
        : renderPyStatements(fn.body.stmts);
    return ["", head, body];
  });

  // The `when` state gate (canCommand, criterion.md) rendered at the DOMAIN
  // method entry.  The route emits the same check post-load so the HTTP answer
  // (409 + problem envelope) is produced before the aggregate is touched; this
  // line is what makes the refusal a property of the DOMAIN rather than of one
  // transport, so the in-process workflow dispatcher, a saga cascade or an
  // extern handler calling `aggregate.<op>()` directly refuses too (M-T6.38).
  // A `when` that reads a repository (an in-app `exists`) is the route's
  // alone: the domain has no repository, and phase ⑦ refuses an in-app call
  // to such an operation (`loom.exists-outside-query#guarded-call`).
  const whenGate = (op: (typeof e.operations)[number]): string[] =>
    op.when && !readsRepository(op.when)
      ? [
          `        if ${renderPyNegatedGuard(op.when)}:`,
          `            raise ${PY.DisallowedError}(${JSON.stringify(
            disallowedDetail(op.name, e.name),
          )})`,
        ]
      : [];
  const ops = e.operations.flatMap((op) => {
    const params = [
      "self",
      ...op.params.map((p) => `${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`),
    ];
    // currentUser-gated ops pick up a trailing actor parameter — the
    // route threads `request.state.current_user` into it.
    if (operationBodyUsesCurrentUser(op)) params.push(`current_user: ${USER}`);
    const trace = emitTrace ? { aggregate: e.name, op: op.name } : undefined;
    // An extern op (extern (b), docs/extern.md) is a REAL method whose
    // DSL body carries only its preconditions: run them, delegate the mutation
    // to the user-owned hook (`<agg>_extern.<op>(self, …)`, which reaches the
    // aggregate's private state and may `raise_event`), then re-assert
    // invariants — the framework flow the proposal keeps (preconditions → hook
    // → invariants).  A missing hook impl raises `NotImplementedError` (500).
    if (op.extern) {
      const preconditions = renderPyStatements(operationBody(op), undefined, {
        eventSourced: e.eventSourced,
        trace,
        emitProvenance,
        domainFloorCodes: true,
      });
      const retType = op.returnType ? renderPyOperationReturnType(op.returnType) : "None";
      const hook = `        ${op.returnType ? "return " : ""}${externHookRef(e.name, op)}`;
      return [
        "",
        `    def ${DOMAIN_NAMES.python.method(op.name)}(${params.join(", ")}) -> ${retType}:`,
        ...whenGate(op),
        ...(preconditions.length > 0 ? [preconditions] : []),
        hook,
        // A void extern op re-asserts invariants after the hook; a returning
        // one ends in `return`, so the trailing assert would be unreachable.
        ...(op.returnType ? [] : [assertCall(op.name)]),
      ];
    }
    const prefix = op.visibility === "public" ? "" : "_";
    const retType = op.returnType ? renderPyOperationReturnType(op.returnType) : "None";
    // Chunked (one string per statement) rather than the pre-joined
    // `renderPyStatements` here — `renderPyStatements` IS `chunks.join("\n")`
    // by construction, so `body` below is byte-identical either way, but the
    // per-chunk list lets us surface per-statement sub-regions to the caller
    // that owns the recorder + this file's final content (source-map;
    // regular named-operation bodies only — see `OpFragment`).
    const opBody = operationBody(op);
    const chunks = renderPyStatementChunks(opBody, undefined, {
      eventSourced: e.eventSourced,
      trace,
      emitProvenance,
      domainFloorCodes: true,
    });
    const body = chunks.join("\n");
    if (opFragments && chunks.length > 0) {
      opFragments.push({
        fragmentText: body,
        subRegions: [
          // F-021 — see `declarationSubRegion`.
          ...declarationSubRegion(op.origin, chunks, `${ctxName}.${e.name}.${op.name}`),
          ...statementSubRegions(opBody, chunks, `${ctxName}.${e.name}.${op.name}`),
        ],
      });
    }
    return [
      "",
      `    def ${prefix}${DOMAIN_NAMES.python.method(op.name)}(${params.join(", ")}) -> ${retType}:`,
      ...whenGate(op),
      ...(body.length > 0 ? [body] : []),
      // Void operations re-assert invariants on the way out; a returning
      // one ends in `return`, so the trailing assert would be unreachable.
      ...(op.returnType ? [] : [assertCall(op.name)]),
    ];
  });

  const pullEvents = e.isRoot
    ? [
        "",
        "    def pull_events(self) -> list[DomainEvent]:",
        "        events = self._events",
        "        self._events = []",
        "        return events",
        // Extern hooks (docs/extern.md) mutate the aggregate directly and raise
        // events through this event API; invariants are re-asserted by the op
        // method itself (`self._assert_invariants()`), so no public assert seam
        // is exposed.
        ...(hasExtern
          ? [
              "",
              "    def raise_event(self, event: DomainEvent) -> None:",
              "        self._events.append(event)",
            ]
          : []),
      ]
    : [];

  // Lifecycle stamps (audit / softDelete capability stamps, or hand-written
  // `stamp onCreate`/`onUpdate`): `_stamp_on_create` / `_stamp_on_update`
  // methods the route calls right before persist.  A non-principal value
  // (e.g. `now()`) renders directly; a bare `currentUser` value resolves to
  // the principal id (`current_user.<idAttr>`, threaded from
  // `request.state.current_user`).  Root-only; event-sourced aggregates and
  // principal stamps without auth are gated upstream.
  // `_stamp_on_create` runs the `onCreate` rules only and `_stamp_on_update`
  // the `onUpdate` rules only (`stampRules` in `stamp-call.ts`).
  const stampRules = (event: StampEvent): ContextStampAssignmentIR[] =>
    e.isRoot ? insertOrUpdateStampRules(e, event) : [];
  const renderStampValue = (value: ExprIR): string =>
    value.kind === "ref" && value.refKind === "current-user"
      ? `current_user.${principalIdAttr ?? "id"}`
      : renderPyExpr(value);
  const stampMethod = (event: "create" | "update"): string[] => {
    const rules = stampRules(event);
    if (rules.length === 0) return [];
    const usesUser = rules.some((a) => exprUsesCurrentUser(a.value));
    // F-018 — refuse a principal whose claim is absent BEFORE assigning, or the
    // null is already on the aggregate and the NOT NULL violation is the
    // database's to report as an opaque 500.  An OPTIONAL target is left alone:
    // null is legal there, and guarding it would refuse the claim-less signup
    // bootstrap.
    const claimStamps = new Map(
      stampEventsFor(event).flatMap((ev) => requiredClaimStamps(e, ev).map((c) => [c.field, c])),
    );
    const guards = [...claimStamps.values()].flatMap((stamp) => [
      `        if not current_user.${snake(stamp.claim)}:`,
      `            raise ${PY.ForbiddenError}(${JSON.stringify(missingClaimMessage(stamp))})`,
    ]);
    return [
      "",
      `    def _stamp_on_${event}(self${usesUser ? `, current_user: ${USER}` : ""}) -> None:`,
      // The writer's values a save-time precondition binds are the ones before
      // this stamp rewrites them.
      ...(event === "update" && e.capturesSaveWriter
        ? [
            `        self.${SAVE_WRITER_ATTR} = None`,
            `        self.${SAVE_WRITER_ATTR} = ${pyRef("copy", "copy")}(self)`,
          ]
        : []),
      ...guards,
      ...rules.map((a) => `        self._${snake(a.field)} = ${renderStampValue(a.value)}`),
    ];
  };
  const stampMethods = [...stampMethod("create"), ...stampMethod("update")];

  const invariantLines = e.invariants.flatMap((inv, idx) => {
    // A NAMED rule carries its wire code + pointer THROUGH the raise; an
    // unnamed one keeps the text-only raise with the generic text.
    const code = domainFloorCode(inv.message);
    const text = JSON.stringify(floorRuleText(inv));
    const params = code ? pyRuleParams(inv, renderPyExpr) : undefined;
    const msg = code
      ? `${text}, "invariant", ${JSON.stringify(code)}, ${JSON.stringify(domainFloorPointer(inv))}${params ? `, ${params}` : ""}`
      : `${text}, "invariant"`;
    // Under --trace, evaluate into a temp, emit `invariant_evaluated`
    // (op label = the threaded `__op`), then check — matching Hono/.NET.
    if (emitTrace) {
      const ok = `__holds_${idx}`;
      const traceArgs = `aggregate=${JSON.stringify(e.name)}, op=__op, expr=${JSON.stringify(inv.source)}, passed=${ok}`;
      const evalCheck = (pad: string): string[] => [
        `${pad}${ok} = (${renderPyExpr(inv.expr)})`,
        `${pad}${PY.log}("trace", "invariant_evaluated", ${traceArgs})`,
        `${pad}if not ${ok}:`,
        `${pad}    raise ${PY.DomainError}(${msg})`,
      ];
      if (inv.guard) {
        return [`        if ${renderPyExpr(inv.guard)}:`, ...evalCheck("            ")];
      }
      return evalCheck("        ");
    }
    if (inv.guard) {
      return [
        `        if (${renderPyExpr(inv.guard)}) and ${renderPyNegatedGuard(inv.expr)}:`,
        `            raise ${PY.DomainError}(${msg})`,
      ];
    }
    return [
      `        if ${renderPyNegatedGuard(inv.expr)}:`,
      `            raise ${PY.DomainError}(${msg})`,
    ];
  });
  const assertInvariants = [
    "",
    emitTrace
      ? `    def ${assertName}(self, __op: str) -> None:`
      : `    def ${assertName}(self) -> None:`,
    ...(invariantLines.length > 0 ? invariantLines : ["        pass"]),
  ];

  // `_create` (the op-body `new <Part>` factory) defaults a part's OWN nested
  // containments — a freshly-constructed part starts with none, and callers
  // (`renderNew`) only pass declared fields.  Collections default via a safe
  // in-body `None`-coercion (never a shared mutable `[]` default); a single
  // containment's type is already `| None`.  Byte-identical for a part with no
  // containments (`createParams`/`createArgs` fall back to the shared state
  // lists); `__init__`/`_rehydrate` keep the full required state contract.
  //
  // An OPTIONAL field (`tag: Tag id?`) is defaulted the same way, and for the
  // same reason (F-010): `new NoteLine { text: text }` is legal `.ddd`, but
  // `renderNew` emits only the fields the construction literal spells, so a
  // keyword-only `tag: TagId | None` with NO default raised `TypeError:
  // _create() missing 1 required keyword-only argument: 'tag'` the first time
  // the operation ran.  `None` is what an omitted optional MEANS, and the
  // annotation already admits it, so the default needs no in-body coercion.
  // `T?` only — a field with a `= default` stays required here — and
  // `_rehydrate` keeps the full contract, since the store has every column.
  const hasContains = e.contains.length > 0;
  const hasOptionalField = e.fields.some((f) => f.type.kind === "optional");
  const relaxCreate = hasContains || hasOptionalField;
  const createParams = relaxCreate
    ? [
        `id: ${pyIdType(e.name)}`,
        parentIdParam(isNested),
        ...e.fields.map(
          (f) =>
            `${DOMAIN_NAMES.python.binding(f.name)}: ${renderPyType(f.type)}${f.type.kind === "optional" ? " = None" : ""}`,
        ),
        ...e.contains.map((c) =>
          c.collection
            ? `${DOMAIN_NAMES.python.binding(c.name)}: ${containsType(c)} | None = None`
            : `${DOMAIN_NAMES.python.binding(c.name)}: ${containsType(c)} = None`,
        ),
      ].filter((s): s is string => s != null)
    : stateParams;
  const createArgs = relaxCreate
    ? [
        "id=id",
        !e.isRoot ? "parent_id=parent_id" : null,
        ...e.fields.map(
          (f) => `${DOMAIN_NAMES.python.binding(f.name)}=${DOMAIN_NAMES.python.binding(f.name)}`,
        ),
        ...e.contains.map((c) =>
          c.collection
            ? `${DOMAIN_NAMES.python.binding(c.name)}=${DOMAIN_NAMES.python.binding(c.name)} if ${DOMAIN_NAMES.python.binding(c.name)} is not None else []`
            : `${DOMAIN_NAMES.python.binding(c.name)}=${DOMAIN_NAMES.python.binding(c.name)}`,
        ),
      ].filter((s): s is string => s != null)
    : stateArgs;

  const createAlias = [
    "",
    "    @classmethod",
    `    def _create(cls, *, ${createParams.join(", ")}) -> ${self}:`,
    `        return cls(${createArgs.join(", ")})`,
    "",
    "    # Reconstitution from the store — trusts persisted state, so no",
    "    # invariant run: invariants guard transitions (create + operations),",
    "    # not loads.  Repository hydration only; domain code constructs via",
    "    # `create`/`_create`, which assert.",
    "    @classmethod",
    `    def _rehydrate(cls, *, ${stateParams.join(", ")}) -> ${self}:`,
    `        return cls(${stateArgs.join(", ")}, _skip_invariants=True)`,
  ];

  // Event-sourcing (appliers A2): per-event fold methods, the
  // isinstance `_apply` dispatch, the `_from_events` rehydrator
  // (fold-from-zero over a __new__ shell), and the event-sourced
  // `create` factory running the create action's emit-only body.
  const esBlocks: string[] = [];
  if (e.isRoot && e.eventSourced) {
    const shellSeeds = [
      `        ${instance} = cls.__new__(cls)`,
      ...e.fields.map((f) => `        ${instance}._${snake(f.name)} = ${shellSeed(f)}`),
      `        ${instance}._events = []`,
    ];
    for (const ap of e.appliers ?? []) {
      esBlocks.push(
        "",
        `    def _apply_${snake(ap.event)}(self, ${DOMAIN_NAMES.python.binding(ap.param)}: ${ap.event}) -> None:`,
        renderPyStatements(ap.statements) || "        pass",
      );
    }
    esBlocks.push(
      "",
      "    def _apply(self, event: DomainEvent) -> None:",
      ...(e.appliers ?? []).flatMap((ap, i) => [
        `        ${i === 0 ? "if" : "elif"} isinstance(event, ${ap.event}):`,
        `            self._apply_${snake(ap.event)}(event)`,
      ]),
      "",
      "    @classmethod",
      `    def _from_events(cls, id: ${pyIdType(e.name)}, events: list[DomainEvent]) -> ${self}:`,
      `        ${instance} = cls.__new__(cls)`,
      `        ${instance}._id = id`,
      ...e.fields.map((f) => `        ${instance}._${snake(f.name)} = ${shellSeed(f)}`),
      `        ${instance}._events = []`,
      "        for event in events:",
      `            ${instance}._apply(event)`,
      // A stream is gap-free from 1, so the folded count IS its head version.
      `        ${instance}._stream_version = len(events)`,
      `        return ${instance}`,
      // The stream's tenant is metadata of its stored events, not folded
      // state: the repository adopts it after the fold (and after stamping a
      // new stream) so the instance answers like a `tenantOwned` row.
      ...(e.streamTenant
        ? [
            "",
            `    def _adopt_stream_tenant(self, ${STREAM_TENANT_METADATA.map((m) => `${m.column}: str | None`).join(", ")}) -> None:`,
            ...STREAM_TENANT_METADATA.map(
              (m) => `        self._${m.column} = ${PY.cast}(str, ${m.column})`,
            ),
          ]
        : []),
    );
    if (e.esCreate) {
      const params = e.esCreate.params.map(
        (p) => `${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`,
      );
      esBlocks.push(
        "",
        "    @classmethod",
        `    def create(cls${params.length > 0 ? `, *, ${params.join(", ")}` : ""}) -> ${self}:`,
        `        ${instance} = cls.__new__(cls)`,
        `        ${instance}._id = ${pyNewId(e.name)}()`,
        ...e.fields.map((f) => `        ${instance}._${snake(f.name)} = ${shellSeed(f)}`),
        `        ${instance}._events = []`,
        `        ${instance}._stream_version = 0`,
        `        ${instance}._init(${e.esCreate.params.map((p) => DOMAIN_NAMES.python.binding(p.name)).join(", ")})`,
        `        return ${instance}`,
        "",
        `    def _init(self${params.length > 0 ? `, ${params.join(", ")}` : ""}) -> None:`,
        renderPyStatements(e.esCreate.statements, undefined, { eventSourced: true }) ||
          "        pass",
      );
    }
    void shellSeeds;
  }

  // Public `create(...)` factory — constructible roots only.  Inputs are
  // the wire create set (incl. optionals); server-owned fields seed.
  let createFactory: string[] = [];
  if (e.isRoot && e.hasCreate && !e.eventSourced) {
    const inputs = e.createInputs;
    const inputNames = new Set(inputs.map((f) => f.name));
    // A declared default is a CONSTRUCTION rule, so the factory materializes
    // it and the caller may omit the argument.  Server-sourced defaults
    // (`now()`, `currentUser.*`) stay on their existing path — the wire treats
    // those as server-supplied rather than as defaults.
    const factoryDefault = (f: FieldIR): string | undefined => {
      if (isRequiredCreateInput(f)) return undefined;
      const omission = createOmissionValue(f);
      if (omission.kind === "default") {
        return isServerSourcedDefault(omission.expr) ? undefined : renderPyExpr(omission.expr);
      }
      if (omission.kind === "false") return "False";
      // A non-nullable collection materializes as the empty list.  Safe as a
      // rendered default because the caller emits it in the BODY (the `| None
      // = None` param above), never as a shared mutable default argument.
      if (omission.kind === "empty-collection") return "[]";
      return undefined; // plain optional — already `= None`
    };
    const factoryParams = inputs.map((f) => {
      // `T | None = None` rather than `T = <default>`: the default expression
      // is rendered once, in the body, so a mutable or non-literal default
      // (`[]`, `now()`) can never become a shared Python default argument.
      // mypy --strict narrows the `is not None` check back to `T`.
      if (factoryDefault(f) !== undefined) {
        return `${DOMAIN_NAMES.python.binding(f.name)}: ${renderPyType(f.type)} | None = None`;
      }
      return f.optional
        ? `${DOMAIN_NAMES.python.binding(f.name)}: ${renderPyType(f.type)} = None`
        : `${DOMAIN_NAMES.python.binding(f.name)}: ${renderPyType(f.type)}`;
    });
    // Server-seeded literal defaults (RS-11): a field outside the create-input
    // set (`token`/`protected`/`stamped`/`internal`) whose default is a construction-time
    // constant — the `versioned` capability's `token version: int = 1` is the
    // canonical case — must be constructed at its declared default, not the
    // type zero, or the created aggregate reads back at version 0 instead of 1.
    // `money` counts: `renderPyExpr` emits `Decimal("2.50")`, so a
    // `protected mm: money = money("2.50")` no longer lands as `None` under a
    // `Decimal` annotation.
    const defaultSeeds = new Map(
      constructionSeededFields(e.fields, inputNames).map((f) => [f.name, renderPyExpr(f.default)]),
    );
    const fieldInit = (f: FieldIR): string => {
      if (inputNames.has(f.name)) {
        const dflt = factoryDefault(f);
        // `is not None`, not a truthiness test: an explicit 0 / "" / False the
        // caller passed must survive.
        if (dflt !== undefined) {
          return `${DOMAIN_NAMES.python.binding(f.name)} if ${DOMAIN_NAMES.python.binding(f.name)} is not None else ${dflt}`;
        }
        return DOMAIN_NAMES.python.binding(f.name);
      }
      const seeded = defaultSeeds.get(f.name);
      if (seeded !== undefined) return seeded;
      if (f.optional) return "None";
      return serverInitSeed(f.type);
    };
    // The create body (`createBodyStatements`) runs against the constructed
    // instance, exactly like an operation body: params as locals, unlisted
    // fields already at their declared defaults.
    const createBody = e.createBody ?? [];
    const createParams = e.createParams ?? [];
    const bodyName = (() => {
      const taken = new Set(e.fields.map((f) => `_${snake(f.name)}`));
      let name = "_create_body";
      while (taken.has(name)) name += "_";
      return name;
    })();
    createFactory = [
      "",
      "    @classmethod",
      `    def create(cls${factoryParams.length > 0 ? `, *, ${factoryParams.join(", ")}` : ""}) -> ${self}:`,
      `        ${createBody.length > 0 ? `${instance} = ` : "return "}cls(`,
      `            id=${pyNewId(e.name)}(),`,
      ...e.fields.map((f) => `            ${DOMAIN_NAMES.python.binding(f.name)}=${fieldInit(f)},`),
      ...e.contains.map(
        (c) =>
          `            ${DOMAIN_NAMES.python.binding(c.name)}=${c.collection ? "[]" : "None"},`,
      ),
      "        )",
      ...(createBody.length > 0
        ? [
            `        ${instance}.${bodyName}(${createParams.map((p) => DOMAIN_NAMES.python.binding(p.name)).join(", ")})`,
            `        return ${instance}`,
            "",
            `    def ${bodyName}(self${createParams
              .map((p) => `, ${DOMAIN_NAMES.python.binding(p.name)}: ${renderPyType(p.type)}`)
              .join("")}) -> None:`,
            renderPyStatements(createBody, undefined, {
              eventSourced: false,
              trace: emitTrace ? { aggregate: e.name, op: "create" } : undefined,
              emitProvenance,
              domainFloorCodes: true,
            }),
          ]
        : []),
    ];
  }

  return lines(
    `class ${e.name}:`,
    ...ctor,
    ...getters,
    ...fns,
    ...ops,
    ...pullEvents,
    ...stampMethods,
    ...esBlocks,
    ...assertInvariants,
    ...createAlias,
    ...createFactory,
  );
}

/** Type-correct fold-from-zero shell seed — like `serverInitSeed`, but
 *  enum / VO shapes cast a None through so mypy accepts the shell (the
 *  appliers populate them before any read). */
function shellSeed(f: FieldIR): string {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  if (f.optional || f.type.kind === "optional") return "None";
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
      case "long":
        return "0";
      case "decimal":
        return "0.0";
      case "money":
        return `${PY.Decimal}("0")`;
      case "bool":
        return "False";
      case "string":
      case "guid":
        return '""';
      case "datetime":
        return `${PY.datetime}.now(${PY.UTC})`;
      case "date":
        return `${PY.datetime}.now(${PY.UTC}).date()`;
      default:
        return "None";
    }
  }
  if (t.kind === "array") return "[]";
  return `${PY.cast}(${renderPyType(f.type)}, None)`;
}

/** Exception-less `or`-union returns get their proper variant classes in
 *  S12; the tagged dict the statement renderer emits types as
 *  `dict[str, object]` until then. */
function renderPyOperationReturnType(t: TypeIR): string {
  if (t.kind === "union") return "dict[str, object]";
  // An operation returning an entity (its own aggregate, `return this`) names
  // the class being defined: a forward reference.
  if (t.kind === "entity") return JSON.stringify(renderPyType(t));
  return renderPyType(t);
}
