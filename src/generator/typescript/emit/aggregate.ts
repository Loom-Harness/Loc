import { type UnionMemberField, unionMembers } from "../../../generator/_payload/union-wire.js";
import type { SourceMapSubRegion } from "../../../generator/_trace/sourcemap.js";
import {
  isTenantScopedStream,
  type StreamTenantMetadataField,
  streamTenantMetadata,
} from "../../../ir/enrich/stream-tenancy.js";
import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import {
  createInputFields,
  createOmissionValue,
  hasCreate,
  isRequiredCreateInput,
} from "../../../ir/enrich/wire-projection.js";
import { operationsJudgedAtCall } from "../../../ir/plan/called-operations.js";
import { type CheckedStamp, checkedStamps } from "../../../ir/plan/checked-stamps.js";
import { createBodyCallsOperation } from "../../../ir/plan/create-body.js";
import { aggregateImportedFields } from "../../../ir/plan/imported-stamps.js";
import { inputOnlyCreateParams } from "../../../ir/plan/input-only-create.js";
import { invariantBreakIsDefect } from "../../../ir/plan/invariant-answer.js";
import { unprintedMembers } from "../../../ir/plan/mask-points.js";
import { copiedParts, partHost, withPartCopies } from "../../../ir/plan/part-copies.js";
import { type PartWrites, partWritesOf } from "../../../ir/plan/part-writes.js";
import { type FoldRowZero, foldStart } from "../../../ir/plan/projection-fold.js";
import { snapshottedAggregates } from "../../../ir/plan/snapshot.js";
import type {
  AggregateIR,
  ApplyIR,
  BoundedContextIR,
  ContainmentIR,
  DerivedIR,
  EntityPartIR,
  ExprIR,
  FieldIR,
  FunctionIR,
  InvariantIR,
  OperationIR,
  ParamIR,
  StmtIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import { readsRepository } from "../../../ir/util/in-app-exists.js";
import { provenancedPatchFields } from "../../../ir/util/merge-patch.js";
import {
  createBodyParams,
  createBodyStatements,
  createBodyUsesCurrentUser,
  createBodyWrites,
  operationBody,
  operationGates,
} from "../../../ir/util/op-gates.js";
import { operationTakesCaller } from "../../../ir/util/operation-calls.js";
import { opHasProvSite } from "../../../ir/util/prov-id.js";
import { gateForAnyPrincipal } from "../../../ir/util/row-scope.js";
import { serverInitSeed } from "../../../ir/util/server-init-seed.js";
import { runtimeTableStore } from "../../../util/builtin-aggregates.js";
import { lines } from "../../../util/code-builder.js";
import { MONEY_SIZE } from "../../../util/exact-decimal.js";
import { lowerFirst } from "../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { isLong } from "../../_expr/js-long.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { HOOK_CONTRACT_NOTE } from "../../_hatch-note.js";
import { domainFloorCode, nodeRulePointer } from "../../_i18n/domain-floor.js";
import { floorRuleText } from "../../_i18n/rule-text.js";
import { spellMarkers } from "../../_imports/symbol.js";
import { tsImportSlot, tsPrivate } from "../../_imports/ts.js";
import { provenancedEntries } from "../../_payload/provenanced-wire.js";
import { DOMAIN_NAMES, tsBackingSlot } from "../../_symbols/plan.js";
import { constructionSeededFields } from "../../construction-default.js";
import { tsLineageValue } from "../codec-spelling.js";
import { authModule, barrel, contextFiles, NODE_MODULES, obsModule } from "../layout.js";
import { tsExact } from "../numeric-codec.js";
import { tsProvSibling } from "../prov-names.js";
import {
  CALL_PART,
  holdsDates,
  judgedMethod,
  ownValue,
  ownValueOf,
  PART_HOOKS,
  partOperationKey,
  readOnlyListType,
  siblingCall,
  type TsRenderContext,
} from "../render-expr.js";
import { renderModuleExpr, renderModuleType } from "../render-module-expr.js";
import {
  declarationSubRegion,
  renderTsStatementChunks,
  renderTsStatements,
  statementExprMarks,
  statementSubRegions,
  type TraceCtx,
  tracedRule,
} from "../render-stmt.js";
import { T, TT } from "../ts-symbols.js";
import { tsAndOperand, tsBare, tsNot } from "../ts-syntax.js";
import { refusalWith, tsRuleParams } from "../wire-policy-ts.js";
import {
  isBareCurrentUserRef,
  type PrincipalSeed,
  principalSeeds,
  stampReflectLines,
  suppliedStampsSlot,
} from "./audit-stamp.js";
import { observerMethodLines } from "./observe.js";
import { renderToSnapshot } from "./snapshot.js";

/** One operation body's exact emitted text plus its per-statement
 *  sub-regions — surfaced by `renderAggregate` (when `opFragments` is
 *  passed) to the caller that owns the recorder and the final file content
 *  (`src/platform/hono/shared/emit.ts`), which anchors it via
 *  `SourceMapRecorder.fragment`.  Covers only the REGULAR (non-extern,
 *  non-lifecycle) operation-body path — see the call site in `renderEntity`
 *  below. */
export interface OpFragment {
  fragmentText: string;
  subRegions: SourceMapSubRegion[];
}

// ---------------------------------------------------------------------------
// Aggregate emission.  One file per aggregate root, containing the root
// class plus a class for each entity-part declared inside it.  Every part
// carries a `parentId` field; only the root carries `_events` and
// `pullEvents()`.  Both shapes share the private constructor + static
// `_create` factory (used by repository hydration); only the root gets
// the public `create` factory.
// ---------------------------------------------------------------------------

/** The operation as a body of its own row calls it, where the gates are judged at the call.
 *  A route and a handler judge them in the gates module instead. */
function calledMethod(
  op: OperationIR,
  ctx: BoundedContextIR,
  as: {
    /** A part declares it. */
    ofPart: boolean;
    /** The aggregate has a hand-written operation, which calls it too. */
    open: boolean;
    /** The operation itself is handed the caller. */
    takesCaller: boolean;
  },
): string[] {
  const { ofPart, open, takesCaller } = as;
  const gates = operationGates(op).map((g) => ({ ...g, expr: gateForAnyPrincipal(g.expr) }));
  const readsUser = takesCaller || gates.some((g) => exprUsesCurrentUser(g.expr));
  const names = op.params.map((p) => DOMAIN_NAMES.ts.binding(p.name));
  const params = [
    ...op.params.map((p, i) => `${names[i]}: ${renderModuleType(p.type)}`),
    ...(readsUser ? [`currentUser: ${TT.User}`] : []),
  ];
  const given = [...names, ...(takesCaller ? ["currentUser"] : [])];
  const call = ofPart
    ? `this[${partOperationKey(op.name)}](${given.join(", ")})`
    : `this.${siblingCall(op.name, given.join(", "))}`;
  const returns = op.returnType
    ? renderOperationReturnType(op.returnType, ctx, renderModuleType)
    : "void";
  return [
    ofPart
      ? `  /** @internal \`${op.name}\` with its gates judged first. */`
      : `  /** \`${op.name}\` as a body of this row calls it: its gates are judged first. */`,
    `  ${ofPart ? `[${partOperationKey(op.name, true)}]` : `${open ? "protected" : "private"} ${judgedMethod(op.name)}`}(${params.join(", ")}): ${returns} {`,
    // Widened: a refused claim would narrow the principal, and a later gate that compares the
    // claim to another literal would not compile (TS2367).
    ...gates.map(
      (g) =>
        `    if (!((${renderModuleExpr(g.expr)}) as boolean)) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)});`,
    ),
    op.returnType ? `    return ${call};` : `    ${call};`,
    "  }",
    "",
  ];
}

interface EntityShape {
  name: string;
  isRoot: boolean;
  /** A built-in aggregate's root: its operations record the runtime effect
   *  the repository's `save` applies (`src/util/builtin-aggregates.ts`). */
  builtin?: boolean;
  /** Whether the root aggregate is constructible (see `isConstructible`).
   *  Gates the public `create(...)` factory; always false for entity parts
   *  (they have no factory). */
  hasCreate: boolean;
  rootName?: string;
  /** The entity that DIRECTLY contains this part — the aggregate root for a
   *  root-level part, a sibling part for a nested one.  Drives the `parentId`
   *  id-type branding (`ShipmentId`, not `OrderId`, for a Label nested under
   *  Shipment); equals `rootName` for root-level parts (byte-identical). */
  parentName?: string;
  fields: FieldIR[];
  /** The create factory's input fields — the aggregate's create-input
   *  contract (`createInputFields`); empty for an entity part. */
  createInputs: FieldIR[];
  /** The canonical create's body statements the factory runs after
   *  construction (`createBodyStatements`) and the params they read
   *  (`createBodyParams`); empty for an entity part and for a create with
   *  nothing to render. */
  createParams: ParamIR[];
  /** The create's input-only params (`inputOnlyCreateParams`): on the factory
   *  input beside `createInputs`, never stored. */
  inputOnlyParams: ParamIR[];
  createBody: StmtIR[];
  /** True when the create body changes the row (`createBodyWrites`). */
  createBodyWrites: boolean;
  /** True when the create body calls an operation of the aggregate. */
  createBodyCalls: boolean;
  /** True when the create body reads `currentUser`: the factory and the
   *  private body method then take a trailing `currentUser` argument, as an
   *  operation method does. */
  createUsesUser: boolean;
  /** Principal-valued `onCreate` stamps, for the factory to seed. */
  principalSeeds?: PrincipalSeed[];
  /** The `onCreate` stamps an invariant reads: the factory evaluates them
   *  before it asserts. */
  checkedStamps?: CheckedStamp[];
  /** Stamped fields some `create … ignoring X` supplies itself: the factory
   *  takes them under `_imported`, and the insert keeps them. */
  importable?: string[];
  contains: ContainmentIR[];
  /** The aggregate's parts some body changes in place (`partWritesOf`). */
  partWrites: PartWrites;
  /** A part some body puts in a second place (`part-copies.ts`). */
  copied?: boolean;
  derived: DerivedIR[];
  invariants: InvariantIR[];
  functions: FunctionIR[];
  operations: OperationIR[];
  /** The ones a body calls where their `requires` is judged at the call. */
  judgedAtCall: ReadonlySet<string>;
  /** Event-fold appliers — root-only, present iff the aggregate is
   *  event-sourced.  Drive the `_apply` fold dispatch + `_fromEvents`
   *  rehydrator (appliers A2). */
  appliers?: ApplyIR[];
  /** True when the aggregate is `persistedAs: eventLog` — gates the
   *  fold/rehydrate emission and flips `emit` to push-and-apply. */
  eventSourced?: boolean;
  /** A part of an event-sourced aggregate, whose folds build it. */
  foldsParts?: boolean;
  /** The tenant metadata the event-sourced stream carries
   *  (`stream-tenancy.ts`) — the repository adopts it onto the folded
   *  instance's `tenantOwned` fields. */
  streamTenant?: readonly StreamTenantMetadataField[];
  /** Explicit `create` lifecycle actions (root only).  On an event-sourced
   *  aggregate the (single) create's emit-only body drives an event-sourced
   *  `create(...)` factory — construct an empty shell, run the body so it
   *  emits-and-folds the creation event (appliers A2.2). */
  creates?: OperationIR[];
  /** The `token` field a row-version-guarded root's save advances
   *  (`rowVersionGuarded`) — drives `_applyVersion`.  Absent otherwise. */
  versionField?: string;
  /** The `observe` methods the repository calls after a write (root only;
   *  `emit/observe.ts`). */
  observerMethods?: string[];
}

export function renderAggregate(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  emitProvenance = false,
  emitTrace = false,
  opFragments?: OpFragment[],
  /** The operation emits that raise their event in another tenant
   *  (`aggregateCrossOrgEmits`). */
  crossOrg: ReadonlySet<StmtIR> = new Set(),
): string {
  // A lineage of this aggregate may record a part.
  const recordsParts = emitProvenance && agg.fields.some((f) => f.provenanced);
  const partsRendered = agg.parts.map((p) =>
    renderEntity(
      partShape(p, agg),
      ctx,
      emitProvenance,
      emitTrace,
      opFragments,
      undefined,
      new Set(),
      recordsParts,
    ),
  );
  const rootRendered = renderEntity(
    rootShape(agg, ctx),
    ctx,
    emitProvenance,
    emitTrace,
    opFragments,
    snapshottedAggregates(ctx).has(agg.name) ? renderToSnapshot(agg, ctx) : undefined,
    crossOrg,
  );
  const partOperations = new Map(
    agg.parts.flatMap((p) => {
      const judged = operationsJudgedAtCall(agg, p.name);
      return p.operations.flatMap((o) => [
        [partOperationKey(o.name), o.name] as const,
        ...(judged.has(o.name) ? [[partOperationKey(o.name, true), o.name] as const] : []),
      ]);
    }),
  );
  const classes = partsRendered.map((p) => `${p}\n\n`).join("") + rootRendered;
  // Every name the classes use from another module is a reference in their
  // text; the import finalizer fills the slots from it.
  return (
    lines(
      "// Auto-generated.",
      tsImportSlot("decimal.js"),
      tsImportSlot(barrel("ids")),
      tsImportSlot(barrel("value-objects")),
      tsImportSlot(barrel("services")),
      tsImportSlot(barrel("events")),
      tsImportSlot(NODE_MODULES.errors, {
        order: [
          "DisallowedError",
          "DomainError",
          "ForbiddenError",
          "assertKept",
          "heldPart",
          "partOf",
        ],
      }),
      tsImportSlot(NODE_MODULES.provenance),
      tsImportSlot(obsModule("als")),
      tsImportSlot(NODE_MODULES.refusedParams),
      tsImportSlot(authModule("user-types")),
      "",
      ...partHooks(classes, partOperations),
      classes,
    ) + "\n\n"
  );
}

/** Who the factory is told creates the row, for a default or a stamp that reads it. */
const CREATED_BY = "__by";

/** What the values the factory gives fields read of the one who creates the row: their
 *  user, their id. */
function factoryAsks(e: EntityShape): { user: boolean; actor: boolean } {
  const asks = { user: false, actor: false };
  if (!e.isRoot || !e.hasCreate || e.eventSourced) return asks;
  const inputs = new Set(e.createInputs.map((f) => f.name));
  const checked = new Set((e.checkedStamps ?? []).map((s) => s.field));
  const seeds = new Map(
    (e.principalSeeds ?? [])
      .filter(
        (s) =>
          e.fields.some((f) => f.name === s.field) &&
          !inputs.has(s.field) &&
          (e.createBody.length > 0 || checked.has(s.field)),
      )
      .map((s) => [s.field, s] as const),
  );
  const read = (value: ExprIR): void => {
    if (!exprUsesCurrentUser(value)) return;
    if (isBareCurrentUserRef(value)) asks.actor = true;
    else asks.user = true;
  };
  for (const s of seeds.values()) asks[s.actorId ? "actor" : "user"] = true;
  const stamped = new Set<string>();
  for (const s of e.checkedStamps ?? []) {
    if (inputs.has(s.field) || seeds.has(s.field)) continue;
    if (s.readsInstance) asks.user ||= exprUsesCurrentUser(s.value);
    else stamped.add(s.field);
  }
  for (const f of e.fields) {
    if (seeds.has(f.name) || stamped.has(f.name)) continue;
    if (!inputs.has(f.name)) {
      if (f.default) read(f.default);
      continue;
    }
    if (isRequiredCreateInput(f)) continue;
    const omission = createOmissionValue(f);
    if (omission.kind === "default") read(omission.expr);
  }
  return asks;
}

/** Whether it takes `CREATED_BY`: a create body that reads the user has it already. */
function takesCreatedBy(e: EntityShape): boolean {
  const { user, actor } = factoryAsks(e);
  return actor || (user && !e.createUsesUser);
}

/** Whether the factory of `agg` is told who creates the row (`stampedBy(caller)`). */
export const createTakesCreator = (agg: AggregateIR, ctx: BoundedContextIR): boolean =>
  takesCreatedBy(rootShape(agg, ctx));

/** The arguments are evaluated before `part`, which one of them may have put there.  The
 *  types are spelled out: `Parameters` and the other global helpers are names a type of the
 *  model may have, and a part's class stands in this module. */
const CALL_PART_TS = [
  "/** Runs `part[op]` on arguments that run an operation themselves: they are evaluated first,",
  " *  so `part` is the one the aggregate holds after them. */",
  `function ${CALL_PART}<K extends symbol, P extends { readonly [key in K]: (...args: never[]) => unknown }>(`,
  "  args: P[K] extends (...args: infer A) => unknown ? A : never,",
  "  part: P,",
  "  op: K,",
  "): P[K] extends (...args: never[]) => infer R ? R : never {",
  "  const run = part[op] as unknown as (...args: unknown[]) => never;",
  "  return run.apply(part, args);",
  "}",
  "",
];

/** The keys of what an aggregate's bodies do to its parts.  The module exports none,
 *  so code outside it, which holds a row's parts as the classes themselves, cannot
 *  change one past the operation's gates. */
function partHooks(
  classes: string,
  /** The operations the parts declare, each key once. */
  operations: ReadonlyMap<string, string>,
): string[] {
  const used = PART_HOOKS.filter((hook) => classes.includes(`[${hook}$](`)).map(
    (hook) => [`${hook}$`, hook] as const,
  );
  const keys = [...used, ...operations];
  return keys.length === 0
    ? []
    : [
        "// Only this module changes a part: the keys are not exported.",
        ...keys.map(([key, says]) => `const ${key}: unique symbol = Symbol("${says}");`),
        "",
        ...(classes.includes(`${CALL_PART}(`) ? CALL_PART_TS : []),
      ];
}

/** The name of the generated private invariant-check method.  It is
 *  `_assertInvariants` unless the entity already binds that member: every
 *  field / part keeps its state in a private `_<name>` backing field, so a
 *  member `assertInvariants` declared a field with the method's own name
 *  (esbuild: `Duplicate member "_assertInvariants"`).  On a collision the
 *  helper steps aside with trailing underscores (eval item 6, ruling D2);
 *  every other entity keeps the unchanged name. */
function invariantHelperName(e: EntityShape): string {
  const taken = new Set<string>([
    ...e.fields.map((f) => tsBackingSlot(f.name)),
    ...e.fields.filter((f) => f.provenanced).map((f) => tsBackingSlot(tsProvSibling(f.name))),
    ...e.contains.map((c) => tsBackingSlot(c.name)),
  ]);
  let name = "_assertInvariants";
  while (taken.has(name)) name += "_";
  return name;
}

function rootShape(a: AggregateIR, ctx: BoundedContextIR): EntityShape {
  return {
    name: a.name,
    isRoot: true,
    ...(a.builtin && runtimeTableStore(a.name) ? { builtin: true } : {}),
    hasCreate: hasCreate(a),
    fields: a.fields,
    createInputs: createInputFields(a),
    createParams: createBodyParams(a),
    inputOnlyParams: inputOnlyCreateParams(a),
    createBody: withPartCopies(a, createBodyStatements(a)),
    createBodyWrites: createBodyWrites(a).length > 0,
    createBodyCalls: createBodyCallsOperation(a),
    createUsesUser: createBodyUsesCurrentUser(a),
    contains: a.contains,
    partWrites: partWritesOf(a),
    // A field, containment or callable called `inspect` takes the name: the synthesized
    // debug string (a declared one beside it is refused) gives way.
    derived: [...a.fields, ...a.contains, ...a.operations, ...a.functions].some(
      (m) => m.name === "inspect",
    )
      ? a.derived.filter((d) => d.name !== "inspect")
      : a.derived,
    invariants: a.invariants,
    functions: a.functions,
    judgedAtCall: operationsJudgedAtCall(a),
    operations: a.operations.map((o) => ({ ...o, statements: withPartCopies(a, o.statements) })),
    appliers: a.appliers?.map((p) => ({ ...p, statements: withPartCopies(a, p.statements) })),
    eventSourced: a.persistedAs === "eventLog",
    streamTenant: isTenantScopedStream(a) ? streamTenantMetadata(a) : undefined,
    creates: a.creates,
    versionField: rowVersionGuarded(a)
      ? a.fields.find((f) => f.name === ROW_VERSION_FIELD)?.name
      : undefined,
    // An observer body never assigns, so it has no provenance write to trace.
    observerMethods: [
      ...stampReflectLines(a, aggregateImportedFields(ctx, a)),
      ...observerMethodLines(a, false, ctx),
    ],
    importable: aggregateImportedFields(ctx, a),
    principalSeeds: principalSeeds(a),
    checkedStamps: checkedStamps(a),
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
    createParams: [],
    inputOnlyParams: [],
    createBody: [],
    createBodyWrites: false,
    createBodyCalls: false,
    createUsesUser: false,
    contains: p.contains,
    partWrites: partWritesOf(root),
    copied: copiedParts(root).has(p.name),
    foldsParts: root.persistedAs === "eventLog",
    derived: p.derived,
    invariants: p.invariants,
    functions: p.functions,
    judgedAtCall: operationsJudgedAtCall(root, p.name),
    operations: p.operations.map((o) => ({
      ...o,
      statements: withPartCopies(partHost(root, p), o.statements),
    })),
  };
}

/** The TS type of an exception-less operation's `or`-union return, rendered
 *  inline from the resolved wire members so the domain method signature carries
 *  no external payload-type reference (payloads aren't emitted as domain
 *  interfaces).  Mirrors the route's `z.discriminatedUnion` field-for-field
 *  (both derive from `unionMembers`): a record variant flattens its wire fields
 *  beside `type`, a scalar wraps a `value`, `none` is the bare unit. */
/** Type-correct seed value for a non-optional, non-input field the create
 *  factory must name in its all-fields state literal but the server owns
 *  (`managed`/`token`/`internal`).
 *
 *  WHICH types have a seed is not this emitter's call — it is
 *  `src/ir/util/server-init-seed.ts`, the same table
 *  `loom.unconstructible-server-field` refuses from.  This function only
 *  SPELLS the answer in TypeScript.  Keeping the two in one place is what
 *  stops the gate refusing a shape the emitter could seed, or the emitter
 *  fabricating one the gate believes has no value.
 *
 *  `null` here is reached only for a type the table has no seed for, which
 *  the gate has already refused — it is the unreachable-by-valid-input arm,
 *  kept because the emitter must still return a string. */
function serverInitSeedExpr(t: TypeIR): string {
  switch (serverInitSeed(t)) {
    case "now":
      return "new Date()";
    case "zero":
      return "0";
    case "false":
      return "false";
    case "empty-string":
      return '""';
    case "empty-collection":
      return "[]";
    default:
      // A `guid` has no language-defined seed (the gate refuses an unwritten
      // one), but a lifecycle stamp may write it later (`createdBy`), so the
      // factory still needs a string-typed placeholder for the state literal.
      return isGuid(t) ? '""' : "null";
  }
}

/** What `f` holds before any event assigns it (`foldStart`), or undefined for a
 *  required field whose type has no start value. */
function foldStartExpr(f: FieldIR): string | undefined {
  const start = foldStart(f);
  switch (start?.kind) {
    case undefined:
      return undefined;
    case "default":
      return renderModuleExpr(start.expr);
    case "null":
      return "null";
    case "zero":
      return isLong(f.type) ? "0n" : FOLD_ZERO[start.zero]();
  }
}

const FOLD_ZERO: Readonly<Record<FoldRowZero, () => string>> = {
  int: () => "0",
  decimal: () => "0",
  money: () => tsExact(MONEY_SIZE, "repo-read", "0"),
  bool: () => "false",
  string: () => '""',
  list: () => "[]",
};

function isGuid(t: TypeIR): boolean {
  const base = t.kind === "optional" ? t.inner : t;
  return base.kind === "primitive" && base.name === "guid";
}

export function renderOperationReturnType(
  returnType: TypeIR,
  ctx: BoundedContextIR,
  typeText: (t: TypeIR) => string,
): string {
  if (returnType.kind !== "union") return typeText(returnType);
  const members = unionMembers(returnType.variants, ctx).map((m) => {
    if (m.shape === "none") return `{ type: "none" }`;
    if (m.shape === "scalar") return `{ type: "${m.tag}"; value: ${typeText(m.type)} }`;
    const body = m.fields
      .map((f) => `${f.name}: ${f.isId ? "string" : unionFieldType(f, typeText)}`)
      .join("; ");
    return `{ type: "${m.tag}"${body ? `; ${body}` : ""} }`;
  });
  return `(${members.join(" | ")})`;
}

/** The type of one field of a union arm.  A contained part is typed as the
 *  aggregate's getter answers it: a list is read-only, a single part that may be
 *  absent is null. */
function unionFieldType(f: UnionMemberField, typeText: (t: TypeIR) => string): string {
  const part = (t: TypeIR): boolean => t.kind === "entity" && t.declKind === "part";
  const text = typeText(f.type);
  if (f.type.kind === "array" && part(f.type.element)) return `readonly ${text}`;
  return part(f.type) && f.optional ? `${text} | null` : text;
}

function renderEntity(
  e: EntityShape,
  ctx: BoundedContextIR,
  emitProvenance = false,
  emitTrace = false,
  opFragments?: OpFragment[],
  snapshotMethod?: string[],
  crossOrg: ReadonlySet<StmtIR> = new Set(),
  recordedInLineage = false,
): string {
  const assertName = invariantHelperName(e);
  // Only an entity with rules is checked as it is built.  `checked` also holds for an
  // aggregate without rules of its own whose bodies change parts: the end of the body
  // asks those parts.
  const ruled = e.invariants.length > 0;
  const trusted = ruled ? ", true" : "";
  const settling = e.contains.filter((c) => e.partWrites.settled.has(c.partName));
  const checked = ruled || (e.isRoot && settling.length > 0);
  // The check after `op`'s body.  A break there is the model's bug, except
  // after an update that only stores what the request carried
  // (`invariantBreakIsDefect`).
  const assertAfter = (op: OperationIR): string => {
    const check = `this.${assertName}(${emitTrace ? JSON.stringify(op.name) : ""})`;
    return invariantBreakIsDefect(op)
      ? `${T.assertKept}(${JSON.stringify(`${e.name}.${op.name}`)}, () => ${check})`
      : check;
  };
  const unprinted = unprintedMembers(
    e,
    ctx.valueObjects,
    ctx.aggregates.flatMap((a) => a.parts),
  );
  const containsType = (c: ContainmentIR): string =>
    `${c.partName}${c.collection ? "[]" : " | null"}`;
  // A part that is always there: the `create` sets it (`loom.containment-required-unset`),
  // so only the state a row is built from may leave it out.
  const heldType = (c: ContainmentIR): string =>
    c.collection || c.optional ? containsType(c) : c.partName;
  const containsGetterType = (c: ContainmentIR): string =>
    c.collection ? `readonly ${c.partName}[]` : heldType(c);
  // Extern operations (extern-domain-extension-point.md §3a, decision (b))
  // re-home to a DOMAIN extension point that is a MEMBER of the
  // aggregate — a `protected abstract <op>Extern(...)` hook the operation
  // method calls, implemented by a co-located scaffold-once subclass the user
  // owns (`domain/<agg>.ts`, extending this generated base `domain/<agg>.base.ts`).
  // Because the hook is a subclass member it reaches the aggregate's own state
  // directly — no injected handler registry, no app-wide setter leak (S10).
  // For extern roots the class is emitted as `<Agg>Base` (abstract, regenerated);
  // the concrete `<Agg>` subclass is the user-owned file everyone imports.
  const hasExtern = e.operations.some((o) => o.extern);
  const isExternRoot = hasExtern && e.isRoot;
  // The emitted class name — the abstract base for extern roots, the concrete
  // class otherwise.  Consumers still import the concrete `<Agg>` (the
  // scaffold-once subclass, exported from `domain/<agg>.ts`), so nothing
  // downstream changes.
  const className = isExternRoot ? `${e.name}Base` : e.name;
  // Extern roots relax backing fields from `private` to `protected` (the
  // subclass hook mutates them directly) and open the constructor to `public`
  // (the inherited generic factories construct the concrete subclass via
  // `new this(...)`).  `protected` is NOT a public setter — no code outside the
  // aggregate's own class hierarchy can write, so the S10 app-wide leak is gone
  // by construction.  Non-extern aggregates keep `private` (byte-identical).
  const fieldVis = isExternRoot ? "protected" : "private";
  const ctorVis = isExternRoot ? "public" : "private";

  // Constructor parameter list — `id`, then optional `parentId`, then
  // every field, then every containment.  Used in three places: the
  // private ctor signature, the static `_create` signature, and (for
  // the root) the static `create` factory body.
  // Provenanced fields carry a co-located `_<field>Provenance` backing
  // field (current lineage, persisted on the row) threaded through the
  // ctor state so repository hydration can restore it.  `_provTraces`
  // (the append-only history buffer drained by the route handler) is
  // emitted only where domain logic actually writes a provenanced field.
  const provFields = emitProvenance ? e.fields.filter((f) => f.provenanced) : [];
  const hasOwnProvWrite =
    emitProvenance && [...e.operations, { statements: e.createBody }].some(opHasProvSite);

  // A NESTED part (contained by a sibling, not the root) has no parent id at
  // construction — its FK is stamped from tree position on save — so `parentId`
  // is optional in construction and defaulted in the ctor.  Root-level parts are
  // byte-identical (parentName === rootName).
  const isNested = !e.isRoot && e.parentName != null && e.parentName !== e.rootName;
  const parentIdField = (optional: boolean): string | null =>
    e.isRoot ? null : `parentId${optional ? "?" : ""}: ${TT.Ids}.${e.parentName ?? e.rootName}Id`;

  const stateFields = [
    `id: ${TT.Ids}.${e.name}Id`,
    parentIdField(isNested),
    ...e.fields.map((f) => `${f.name}: ${renderModuleType(f.type)}`),
    ...provFields.map((f) => `${tsProvSibling(f.name)}: ${TT.ProvLineage} | null`),
    ...e.contains.map((c) => `${c.name}: ${containsType(c)}`),
  ].filter((s): s is string => s != null);
  const state = tsPrivate(`${e.name}State`);
  const ctorParams = (skip: string): string =>
    `state: ${state}${ruled ? `, skipInvariants${skip}` : ""}`;

  // The op-body `new <Part>` factory (`_create`) defaults a part's OWN nested
  // containments — a freshly-constructed part starts with none, and callers
  // (`renderNew`) only pass declared fields (and, for a nested part, no
  // parentId).  Byte-identical for a non-nested part with no containments;
  // `_rehydrate` keeps the full required state contract.
  //
  // An OPTIONAL field (`tag: Tag id?`) is relaxed the same way, and for the
  // same reason (F-010): `new NoteLine { text: text }` is legal `.ddd` — the
  // DSL lets an optional be omitted — but `renderNew` passes only the fields
  // the construction literal spells, so a REQUIRED-but-nullable `tag` slot in
  // the `_create` state made every such construction a TS2345 ("Property 'tag'
  // is missing … but required").  `null` is what an omitted optional MEANS, so
  // `_create` accepts the omission and writes it, exactly as it already does
  // for an omitted containment.  Note `T?` only: a field with a `= default`
  // stays required here (its default is applied on the create-input path, not
  // by this factory), and `_rehydrate` keeps the full contract — the store
  // always has a value for every column.
  const optionalFields = e.fields.filter((f) => f.type.kind === "optional");
  const mayOmit = [...optionalFields, ...e.contains].map((m) => JSON.stringify(m.name)).join(" | ");
  const createState =
    mayOmit === "" ? state : `Omit<${state}, ${mayOmit}> & Partial<Pick<${state}, ${mayOmit}>>`;
  // Callee is `new this` for an extern-root base class (the static factory is
  // polymorphic so `<Agg>Base._create` constructs the concrete subclass and
  // never forward-references it), else the plain `new <Agg>` form.
  const createCallee = isExternRoot ? "this" : e.name;
  const createDefaults = [
    ...e.contains.map((c) => `${c.name}: state.${c.name} ?? ${c.collection ? "[]" : "null"}`),
    ...optionalFields.map((f) => `${f.name}: state.${f.name} ?? null`),
  ];
  const createBody =
    createDefaults.length > 0
      ? `new ${createCallee}({ ...state, ${createDefaults.join(", ")} })`
      : `new ${createCallee}(state)`;

  const fieldDecls: string[] = [];
  fieldDecls.push(`  ${fieldVis} _id: ${TT.Ids}.${e.name}Id;`);
  if (!e.isRoot) {
    fieldDecls.push(`  ${fieldVis} _parentId: ${TT.Ids}.${e.parentName ?? e.rootName}Id;`);
  }
  if (e.isRoot) {
    fieldDecls.push(`  ${fieldVis} _events: ${TT.Events}.DomainEvent[] = [];`);
  }
  for (const f of e.fields) {
    fieldDecls.push(`  ${fieldVis} ${tsBackingSlot(f.name)}: ${renderModuleType(f.type)};`);
  }
  for (const f of provFields) {
    fieldDecls.push(
      `  ${fieldVis} ${tsBackingSlot(tsProvSibling(f.name))}: ${TT.ProvLineage} | null;`,
    );
  }
  for (const c of e.contains) {
    fieldDecls.push(`  ${fieldVis} ${tsBackingSlot(c.name)}: ${heldType(c)};`);
  }
  if (hasOwnProvWrite) {
    fieldDecls.push(`  ${fieldVis} _provTraces: ${TT.ProvLineage}[] = [];`);
  }

  const ctorAssignments: string[] = [];
  ctorAssignments.push("    this._id = state.id;");
  if (!e.isRoot) {
    // A nested part built via `new` carries no parentId — mint a placeholder so
    // `_parentId` is always a valid id; the real FK is stamped from tree
    // position on save and the real parentId is set from the DB row on hydrate.
    ctorAssignments.push(
      isNested
        ? `    this._parentId = state.parentId ?? ${T.Ids}.new${e.parentName}Id();`
        : "    this._parentId = state.parentId;",
    );
  }
  for (const f of e.fields) {
    ctorAssignments.push(
      `    this.${tsBackingSlot(f.name)} = ${tsBare(ownValue(`state.${f.name}`, f.type))};`,
    );
  }
  for (const f of provFields) {
    ctorAssignments.push(
      `    this.${tsBackingSlot(tsProvSibling(f.name))} = state.${tsProvSibling(f.name)};`,
    );
  }
  for (const c of e.contains) {
    const held = c.collection || c.optional ? "" : ` as ${c.partName}`;
    ctorAssignments.push(`    this.${tsBackingSlot(c.name)} = state.${c.name}${held};`);
  }
  // Constructor runs invariants on domain construction (`create`, in-op
  // part builds via `_create`); repository rehydration opts out through
  // `_rehydrate` (S6: invariants guard TRANSITIONS — reconstituted state
  // was valid when stored, and re-asserting on load makes every
  // pre-existing row unreadable the moment an invariant tightens,
  // including the fix-it update path).  The op context isn't meaningful
  // here, so trace-on passes the sentinel "<init>" so the
  // invariant_evaluated lines for ctor runs are distinguishable from
  // in-operation evaluations.
  // A root is constructed from a create's input, which the rules refuse; a part
  // is only ever built by a body, whose break is a bug.
  const initCheck = `this.${assertName}(${emitTrace ? '"<init>"' : ""})`;
  if (ruled) {
    ctorAssignments.push(
      "    if (!skipInvariants) {",
      e.isRoot
        ? `      ${initCheck};`
        : `      ${T.assertKept}(${JSON.stringify(e.name)}, () => ${initCheck});`,
      "    }",
    );
  }

  const getters: string[] = [];
  getters.push(`  get id(): ${TT.Ids}.${e.name}Id { return this._id; }`);
  if (!e.isRoot) {
    getters.push(
      `  get parentId(): ${TT.Ids}.${e.parentName ?? e.rootName}Id { return this._parentId; }`,
    );
  }
  for (const f of e.fields) {
    const type = renderModuleType(f.type);
    const slot = `this.${tsBackingSlot(f.name)}`;
    getters.push(
      `  get ${DOMAIN_NAMES.ts.field(f.name)}(): ${e.isRoot ? type : readOnlyListType(type, f.type)} { return ${holdsDates(f.type) ? tsBare(ownValue(slot, f.type)) : slot}; }`,
    );
  }
  for (const f of provFields) {
    getters.push(
      `  get ${tsProvSibling(f.name)}(): ${TT.ProvLineage} | null { return this.${tsBackingSlot(tsProvSibling(f.name))}; }`,
    );
  }
  for (const c of e.contains) {
    getters.push(
      `  get ${DOMAIN_NAMES.ts.field(c.name)}(): ${containsGetterType(c)} { return this.${tsBackingSlot(c.name)}; }`,
    );
  }
  for (const d of e.derived) {
    getters.push(
      `  get ${DOMAIN_NAMES.ts.field(d.name)}(): ${renderModuleType(d.type)} { return ${tsBare(ownValueOf(renderModuleExpr(d.expr), d.expr, d.type))}; }`,
    );
  }
  // `JSON.stringify` would send every stored field, masked and `secret` ones
  // included, so an exit that forgot the serializer fails instead.  The class
  // owns the name: a model's own `toJSON` member is spelled around it.
  const refusal = JSON.stringify(`${e.name} is answered through its serializer`);
  getters.push(`  toJSON(): never { throw new Error(${refusal}); }`);
  if (recordedInLineage) {
    const members = [
      "id: this.id",
      ...e.fields.map((f) => {
        const name = DOMAIN_NAMES.ts.field(f.name);
        return `${name}: ${tsLineageValue(`this.${name}`, f.type)}`;
      }),
      ...e.contains.map((c) => {
        const name = DOMAIN_NAMES.ts.field(c.name);
        const part: TypeIR = { kind: "entity", name: c.partName, declKind: "part" };
        const type: TypeIR = c.collection ? { kind: "array", element: part } : part;
        return `${name}: ${tsLineageValue(`this.${name}`, type)}`;
      }),
    ];
    getters.push(
      `  /** The part as a provenance lineage records it. */`,
      `  __lineage(): Record<string, unknown> { return { ${members.join(", ")} }; }`,
    );
  }
  // Host-language debug-string hooks delegate to the `inspect` getter
  // emitted by the loop above.  Two slots: `toString()` for
  // `String(x)` / `${x}` interpolation, and `util.inspect.custom` for
  // `console.log` + Node debugger inspection.  Both return the same
  // structural form so library consumers see a consistent debug
  // representation regardless of the call shape.
  if (e.derived.some((d) => d.name === "inspect")) {
    getters.push(`  toString(): string { return this.inspect; }`);
    getters.push(`  [Symbol.for("nodejs.util.inspect.custom")](): string { return this.inspect; }`);
  }

  // An event-sourced root's applier may build a part through a `function`, so
  // both render their part mints fold-aware.
  const foldCtx: TsRenderContext = {
    thisName: "this",
    ...(e.isRoot && e.eventSourced ? { foldPartIds: true } : {}),
  };
  const fns = e.functions.flatMap((fn) => {
    const params = fn.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderModuleType(p.type)}`)
      .join(", ");
    // PUBLIC, like the operations below.  A `function` is not an internal
    // helper the class keeps to itself: the generated code calls it from
    // OUTSIDE the class in three places the model itself asks for — the
    // hoisted `when` gate in `<agg>.routes.ts`, the `GET /{id}/can_<op>`
    // companion that exists precisely to evaluate that gate for a UI, and a
    // workflow body reusing a named rule across aggregates
    // (`precondition t.hasSkill(…)`).  Emitted `private`, every one of those
    // was a TS2341 on a model that validated `0 error(s)`.  The generator's
    // own `docs/diagrams/domain.mmd` has always rendered the member as `+<fn>()`.
    const head = `  public ${DOMAIN_NAMES.ts.method(lowerFirst(fn.name))}(${params}): ${renderModuleType(fn.returnType)}`;
    // Expression form stays the single-line `{ return expr; }` (byte-identical);
    // block form (domain-services.md rev. 4) emits its lowered statements.
    if ("expr" in fn.body) {
      return [
        `${head} { return ${tsBare(ownValueOf(renderModuleExpr(fn.body.expr, foldCtx), fn.body.expr, fn.returnType))}; }`,
        "",
      ];
    }
    return [`${head} {`, renderTsStatements(fn.body.stmts, false, undefined, foldCtx), `  }`, ""];
  });

  // Extern extension points (extern-domain-extension-point.md §3a,
  // decision (b)).  The hook is a MEMBER of the aggregate (`protected abstract
  // <op>Extern(...)`, emitted per op in the ops loop below); the operation
  // method calls it between preconditions and invariants.  The co-located
  // scaffold-once subclass implements each hook, reaching the (now `protected`)
  // fields directly — so there is NO injected handler registry and NO editor.
  // `_raiseEvent` lets a hook emit a domain event through the same buffer the
  // framework drains (`pullEvents`).
  const externHookLines: string[] = [];
  if (isExternRoot) {
    externHookLines.push(
      "  /** Raise a domain event from within an `extern` operation hook.  Buffered",
      "   *  like any other emitted event; drained by `pullEvents()`. */",
      `  protected _raiseEvent(ev: ${TT.Events}.DomainEvent): void { this._events.push(ev); }`,
    );
  }

  // A returned `error` variant discards what the body did to the row, so the
  // state it leaves behind is never kept and no rule judges it.
  const errorTags = new Set(ctx.payloads.filter((p) => p.kind === "error").map((p) => p.name));
  const ops: string[] = [];
  // True when ANY op references currentUser — drives whether the
  // file imports the User type from auth/.  Per-op signatures still
  // get the parameter conditionally so a non-auth op stays
  // un-burdened with a User param.
  const _anyOpUsesCurrentUser = e.operations.some((op) => operationTakesCaller(op, e));
  // The `when` state gate (canCommand, criterion.md) rendered at the DOMAIN
  // method entry.  The route emits the same check pre-load so the HTTP answer
  // (409 + problem envelope) is produced before the aggregate is touched; this
  // line is what makes the refusal a property of the DOMAIN rather than of one
  // transport, so a workflow step, saga cascade or extern handler that calls
  // `aggregate.<op>()` directly refuses too (M-T6.38).
  // A `when` that reads a repository (an in-app `exists`) is the handler's
  // alone: the domain has no repository, and phase ⑦ refuses an in-app call
  // to such an operation (`loom.exists-outside-query#guarded-call`).
  const whenGate = (op: (typeof e.operations)[number]): string | null =>
    op.when && !readsRepository(op.when)
      ? `    if (${tsNot(renderModuleExpr(op.when))}) throw new ${T.DisallowedError}(${JSON.stringify(
          disallowedDetail(op.name, e.name),
        )});`
      : null;
  // The rules of a part hold when the aggregate's body is done.
  const checksAfter = checked && e.isRoot;
  for (const op of e.operations) {
    if (e.judgedAtCall.has(op.name) || (isExternRoot && operationGates(op).length > 0))
      ops.push(
        ...calledMethod(op, ctx, {
          ofPart: !e.isRoot,
          open: isExternRoot,
          takesCaller: operationTakesCaller(op, e),
        }),
      );
    // A private `patch` operation is a handler's `n.patch(cmd)`
    // (`lower-patch.ts`): called from outside the class, served by no route.
    const visibility = op.visibility === "public" || op.patch ? "public" : "private";
    const usesUser = operationTakesCaller(op, e);
    // The authorization gate is the CALLER's job — the handler evaluates it
    // post-load, before this method is entered (op-gates.ts).
    const opBody = operationBody(op);
    const baseParams = op.params
      .map((p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderModuleType(p.type)}`)
      .join(", ");
    const userParam = usesUser ? `currentUser: ${TT.User}` : "";
    // A merge patch says which provenanced fields it carries; a call that says
    // nothing writes them all.
    const patched = emitProvenance ? provenancedPatchFields(op) : [];
    const patchParam =
      patched.length > 0
        ? `__carries: { ${patched.map((n) => `${n}?: boolean`).join("; ")} } = {}`
        : "";
    const params = [baseParams, userParam, patchParam].filter(Boolean).join(", ");
    if (op.extern) {
      // Extern operation (case-1 domain logic): the route/workflow calls
      // `aggregate.<op>(...)`, which runs preconditions → the aggregate-owned
      // hook → invariants (the framework flow, unchanged).  The hook is a
      // `protected abstract <op>Extern(...)` the scaffold-once subclass fills.
      const checkName = `check${op.name[0]!.toUpperCase()}${op.name.slice(1)}`;
      const hookName = `${lowerFirst(op.name)}Extern`;
      const callArgs = [
        op.params.map((p) => DOMAIN_NAMES.ts.binding(p.name)).join(", "),
        usesUser ? "currentUser" : "",
      ]
        .filter(Boolean)
        .join(", ");
      const retType = op.returnType
        ? renderOperationReturnType(op.returnType, ctx, renderModuleType)
        : "void";
      // Preconditions kept as their own method (parity with the prior shape).
      ops.push(`  ${checkName}(${params}): void {`);
      const checkBody = renderTsStatements(
        opBody,
        emitProvenance && e.functions,
        {
          emitTrace,
          aggregate: e.name,
          unprinted,
          op: op.name,
          eventSourced: e.eventSourced,
          domainFloorCodes: ctx,
          owner: e,
        },
        undefined,
      );
      if (checkBody.length > 0) ops.push(checkBody);
      ops.push("  }");
      ops.push("");
      // The operation method — state gate → preconditions → hook → invariants.
      ops.push(`  public ${DOMAIN_NAMES.ts.method(lowerFirst(op.name))}(${params}): ${retType} {`);
      const externGate = whenGate(op);
      if (externGate) ops.push(externGate);
      ops.push(`    this.${checkName}(${callArgs});`);
      if (op.returnType) {
        ops.push(`    return this.${hookName}(${callArgs});`);
      } else {
        ops.push(`    this.${hookName}(${callArgs});`);
        if (checked) ops.push(`    ${assertAfter(op)};`);
      }
      ops.push("  }");
      ops.push("");
      // The extension point — a member of the aggregate, implemented by the
      // co-located scaffold-once `${e.name}` subclass.
      ops.push(
        `  /** Extension point for \`extern\` operation \`${op.name}\` — hand-written`,
        `   *  domain logic.  Implement in the co-located \`${e.name}\` subclass`,
        `   *  (\`${contextFiles(ctx.name).aggregate(e.name)}\`): mutate this aggregate's fields and`,
        `   *  \`_raiseEvent(...)\` as needed; the framework re-asserts invariants after.`,
        `   *  ${HOOK_CONTRACT_NOTE} */`,
        `  protected abstract ${hookName}(${params}): ${retType};`,
        "",
      );
      continue;
    }
    // An exception-less operation (`operation foo(): X or NotFound`) returns its
    // declared `or`-union; lowering tags each `return` with the matching variant
    // so the method body emits the tagged-wire shape.  A void operation keeps the
    // `void` signature and asserts invariants on the way out; a returning one
    // ends in `return`, so the trailing assert would be unreachable — skip it.
    const retType = op.returnType
      ? renderOperationReturnType(op.returnType, ctx, renderModuleType)
      : "void";
    if (e.isRoot)
      ops.push(
        `  ${visibility} ${DOMAIN_NAMES.ts.method(lowerFirst(op.name))}(${params}): ${retType} {`,
      );
    else
      ops.push(
        "  /** @internal A body of the aggregate calls it, and checks the rules when it ends. */",
        `  [${partOperationKey(op.name)}](${params}): ${retType} {`,
      );
    const gate = whenGate(op);
    if (gate) ops.push(gate);
    // Chunked (one string per statement) rather than the pre-joined
    // `renderTsStatements` here — `renderTsStatements` IS `chunks.join("\n")`
    // by construction, so `body` below is byte-identical either way, but the
    // per-chunk list lets us surface per-statement sub-regions to the caller
    // that owns the recorder + this file's final content (source-map;
    // Hono-only for now — see `OpFragment`).
    // The aggregate's own union arm (`Order or NotFound`'s `Order`), whose wire
    // fields a `return this` builds — the same member the return type above
    // declares.
    const selfArm =
      op.returnType?.kind === "union"
        ? unionMembers(op.returnType.variants, ctx).find(
            (m) => m.tag === e.name && m.shape === "record",
          )
        : undefined;
    const bodyCtx: TraceCtx = {
      emitTrace,
      aggregate: e.name,
      unprinted,
      op: op.name,
      eventSourced: e.eventSourced,
      domainFloorCodes: ctx,
      owner: e,
      ...(crossOrg.size > 0 ? { crossOrg } : {}),
      ...(op.returnType && checksAfter
        ? {
            assertBeforeReturn: assertAfter(op),
            assertReturnType: retType,
            discardingReturns: errorTags,
          }
        : {}),
      ...(selfArm?.shape === "record"
        ? {
            selfWireMembers: selfArm.fields.map((f) => {
              const prop = `this.${DOMAIN_NAMES.ts.field(f.name)}`;
              // The arm's type declares a provenanced field as its wire
              // carrier around the domain value, as its serializer folds it.
              return f.type.kind === "genericInstance" && f.type.ctor === "provenanced"
                ? `${f.name}: { ${provenancedEntries(prop, `${tsProvSibling(prop)} ?? null`)
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(", ")} }`
                : `${f.name}: ${prop}`;
            }),
          }
        : {}),
    };
    const chunks = renderTsStatementChunks(opBody, emitProvenance && e.functions, bodyCtx).map(
      (chunk, i) => {
        const s = opBody[i]!;
        const field = s.kind === "assign" ? s.target.segments[0] : undefined;
        return field !== undefined && patched.includes(field)
          ? `    if (__carries.${field} !== false) {\n${chunk}\n    }`
          : chunk;
      },
    );
    const body = chunks.join("\n");
    if (opFragments && chunks.length > 0) {
      // Expression-level marks (span-tracking-emission.md)
      // — only computed on this recording path (`opFragments`
      // present); the flag-off run above never re-renders the RHS
      // expressions through the marks-carrying entry.
      // Marks and regions are offsets, so they are taken from the text as it is
      // emitted, not from its references.
      const spelled = chunks.map(spellMarkers);
      const exprMarks = opBody.map((s, i) => statementExprMarks(s, spelled[i]!));
      opFragments.push({
        fragmentText: body,
        subRegions: [
          // The member's own declaration region first (F-021) — what
          // `ddd breakpoints --line <the `operation` header>` resolves
          // through; the per-statement regions below stay narrower in origin
          // terms and keep winning for the lines they cover.
          ...declarationSubRegion(op.origin, spelled, `${ctx.name}.${e.name}.${op.name}`),
          ...statementSubRegions(opBody, spelled, `${ctx.name}.${e.name}.${op.name}`, exprMarks),
        ],
      });
    }
    if (body.length > 0) ops.push(body);
    if (e.builtin) ops.push(`    this._runtimeEffect = ${JSON.stringify(op.name)};`);
    if (!op.returnType && checksAfter) {
      ops.push(`    ${assertAfter(op)};`);
    }
    ops.push("  }");
    ops.push("");
  }

  // The parts a body changed keep their own rules first.  `settle$` leaves each
  // part untouched again, checked or not: a fold's changes were kept when they
  // were raised.
  const settleParts = (check: string): string[] =>
    settling.map((c) => {
      const slot = `this.${tsBackingSlot(c.name)}`;
      const args = [check, ...(emitTrace ? [check === "false" ? '"<fold>"' : "__op"] : [])];
      return c.collection
        ? `    for (const part of ${slot}) part[settle$](${args.join(", ")});`
        : `    ${slot}?.[settle$](${args.join(", ")});`;
    });
  const changed = e.isRoot ? undefined : e.partWrites.written.get(e.name);
  const settles = !e.isRoot && e.partWrites.settled.has(e.name);
  const tracked = settles && changed !== undefined && ruled;
  const memberType = (name: string): string => {
    const f = e.fields.find((x) => x.name === name);
    const c = e.contains.find((x) => x.name === name);
    return f ? renderModuleType(f.type) : c ? heldType(c) : "never";
  };
  const partWriteBlock = [
    ...(changed
      ? [
          "  /** @internal The aggregate changes this part in place; its rules are checked at the end of the body. */",
          `  [assign$](changes: { ${[...changed].map((m) => `${m}?: ${memberType(m)}`).join("; ")} }): void {`,
          ...[...changed].map(
            (m) => `    if (changes.${m} !== undefined) this.${tsBackingSlot(m)} = changes.${m};`,
          ),
          ...(tracked ? ["    this._touched$ = true;"] : []),
          "  }",
          "",
        ]
      : []),
    ...(settles
      ? [
          "  /** @internal The end of a body: the rules of each part it changed. */",
          `  [settle$](check: boolean${emitTrace ? ", __op: string" : ""}): void {`,
          ...settleParts("check"),
          ...(tracked
            ? [
                `    if (check && this._touched$) this.${assertName}(${emitTrace ? "__op" : ""});`,
                "    this._touched$ = false;",
              ]
            : []),
          "  }",
          "",
        ]
      : []),
  ];
  if (e.copied) {
    // The fold of an event gives a copy the id every fold of it gives.
    const mints = e.foldsParts;
    const state = [
      `id: ${mints ? `${T.Ids}.${e.name}Id(id() ?? ${T.Ids}.new${e.name}Id())` : `${T.Ids}.new${e.name}Id()`}`,
      "parentId: this._parentId",
      ...e.fields.map((f) => `${f.name}: this.${tsBackingSlot(f.name)}`),
      ...provFields.map(
        (f) => `${tsProvSibling(f.name)}: this.${tsBackingSlot(tsProvSibling(f.name))}`,
      ),
      ...e.contains.map((c) => {
        const slot = `this.${tsBackingSlot(c.name)}`;
        return `${c.name}: ${c.collection ? `${slot}.map((part) => part[copy$](${mints ? "id" : ""}))` : `${slot}?.[copy$](${mints ? "id" : ""}) ?? null`}`;
      }),
    ].join(", ");
    partWriteBlock.push(
      "  /** @internal A part of its own with the value of this one, for the body that puts it in a second place. */",
      `  [copy$](${mints ? "id: () => string | undefined" : ""}): ${e.name} {`,
      `    ${tracked ? "const copy = " : "return "}${e.name}._rehydrate({ ${state} });`,
      ...(tracked ? ["    copy._touched$ = this._touched$;", "    return copy;"] : []),
      "  }",
      "",
    );
  }
  if (tracked) fieldDecls.push("  private _touched$ = false;");

  // When `--trace` is on, each invariant logs its result, passed or
  // failed (`tracedRule`).  A guarded invariant logs only when its guard
  // applies (so an inapplicable invariant doesn't pollute the stream).
  // Op context comes from the implicit `__op` parameter on the trace-on
  // signature of `_assertInvariants`.
  const invariants = e.invariants.map((inv) => {
    // The rule's floor text (`floorRuleText`) is the domain-floor detail — never its
    // source expression.
    const text = JSON.stringify(floorRuleText(inv));
    // A NAMED invariant / field check carries its wire code and pointer
    // THROUGH the throw — the domain floor then answers the same
    // `errors[]` entry the wire rung carries for the rule.
    const code = domainFloorCode(inv.message);
    const params = code ? tsRuleParams(inv, renderModuleExpr, e, ctx) : undefined;
    const refusal = refusalWith(params, (given) =>
      code
        ? `new ${T.DomainError}(${text}, "invariant", ${JSON.stringify(code)}, ${JSON.stringify(nodeRulePointer(inv))}${given})`
        : `new ${T.DomainError}(${text}, "invariant")`,
    );
    if (!emitTrace) {
      const check = inv.guard
        ? `if (${tsAndOperand(renderModuleExpr(inv.guard), inv.guard)} && ${tsNot(renderModuleExpr(inv.expr))})`
        : `if (${tsNot(renderModuleExpr(inv.expr))})`;
      return `    ${check} throw ${refusal};`;
    }
    const check = tracedRule(
      inv.guard ? "      " : "    ",
      renderModuleExpr(inv.expr),
      (passed) =>
        `${T.requestLog}().trace({ event: "invariant_evaluated", aggregate: "${e.name}", op: __op, expr: ${JSON.stringify(inv.source)}, passed: ${passed} });`,
      `throw ${refusal}`,
    );
    return inv.guard ? `    if (${renderModuleExpr(inv.guard)}) {\n${check}\n    }` : check;
  });

  // Create-factory input — the create-input contract (`createInputFields`,
  // incl. optionals; narrowed to a declared `create(…)`'s params) matching the
  // wire DTO.  Every constructible aggregate's create is parameterized by this
  // set; there is no parameterless form.
  const createInputs = e.createInputs;
  const createInputNames = new Set(createInputs.map((f) => f.name));
  // A declared default is a CONSTRUCTION rule, so the factory — not the wire —
  // materializes it.  Returns the TS expression for "what this field becomes
  // when the caller omits it", or undefined when the caller must supply it.
  //
  // A server-sourced default (`now()`, `currentUser.*`) is evaluated here too:
  // the request door fills it for a create that arrives over the wire, a
  // handler that calls the factory itself has no door.
  /** What of `CREATED_BY` the values below read (`factoryAsks`). */
  const askedFor = { user: false, actor: false };
  /** What a field holds before anything wrote it, typed to its slot. */
  const placeholderInit = (f: FieldIR): string => {
    const seed = f.optional ? "null" : serverInitSeedExpr(f.type);
    return seed === "null" && !f.optional
      ? `(null as unknown as ${renderModuleType(f.type)})`
      : seed;
  };
  /** A principal-read value: absent outside a request, where the field takes
   *  its placeholder. */
  const principalValue = (f: FieldIR, actorId: boolean, expr: string): string => {
    if (actorId) {
      askedFor.actor = true;
      return `(${CREATED_BY}.actorId ?? ${placeholderInit(f)}) as ${renderModuleType(f.type)}`;
    }
    askedFor.user = true;
    return `(currentUser ? ${expr} : undefined) ?? ${placeholderInit(f)}`;
  };
  const defaultValue = (f: FieldIR, expr: ExprIR): string =>
    exprUsesCurrentUser(expr)
      ? principalValue(f, isBareCurrentUserRef(expr), renderModuleExpr(expr))
      : renderModuleExpr(expr);
  const factoryDefault = (f: FieldIR): string | undefined => {
    if (isRequiredCreateInput(f)) return undefined;
    const omission = createOmissionValue(f);
    if (omission.kind === "default") return defaultValue(f, omission.expr);
    if (omission.kind === "false") return "false";
    // A non-nullable collection materializes as the empty array.  Without this
    // arm it would fall to `undefined` and take the `?? null` path below,
    // assigning `null` to a field typed `T[]` (audit #2864 G4).
    if (omission.kind === "empty-collection") return "[]";
    return undefined; // plain optional — the `?? null` path below already covers it
  };
  // Server-seeded literal defaults (RS-11): a field outside the create-input
  // set (`token`/`managed`/`internal`) whose default is a construction-time
  // constant.  Hono used to ignore these entirely and seed the TYPE ZERO, so
  // `nm: int managed = 7` constructed at `0` and `mm: money managed =
  // money("2.50")` at `null` — the latter not even type-correct against the
  // non-nullable `Decimal` in the ctor state literal (TS2322).  The ORM
  // backends already seeded the plain-literal half of this; seeding it here
  // closes the node gap and the shared predicate closes the `money` half on
  // all four.
  const defaultSeeds = new Map(
    constructionSeededFields(e.fields, createInputNames).map((f) => [
      f.name,
      renderModuleExpr(f.default),
    ]),
  );
  // A principal-valued `onCreate` stamp is known before the create body runs,
  // and the body (and the events it emits) reads the field, so the factory
  // seeds it from the request principal.  Persist-time stamping writes the
  // same value, so without a create body only a field an invariant reads needs
  // the seed.
  const stampsToCheck = e.isRoot && e.hasCreate && !e.eventSourced ? (e.checkedStamps ?? []) : [];
  const checkedFields = new Set(stampsToCheck.map((s) => s.field));
  const principalInit = new Map<string, string>();
  if (e.isRoot && e.hasCreate && !e.eventSourced) {
    for (const s of e.principalSeeds ?? []) {
      const f = e.fields.find((x) => x.name === s.field);
      if (!f || createInputNames.has(f.name)) continue;
      if (e.createBody.length === 0 && !checkedFields.has(f.name)) continue;
      principalInit.set(f.name, principalValue(f, s.actorId, s.expr));
    }
  }
  // The other stamps an invariant reads: one of the clock or of constants is a
  // field's first value too; one that reads the aggregate is assigned on the
  // constructed instance, and the invariants are asserted after it.
  const stampInit = new Map<string, string>();
  const stampAssigns: string[] = [];
  for (const s of stampsToCheck) {
    if (createInputNames.has(s.field) || principalInit.has(s.field)) continue;
    if (!s.readsInstance) {
      stampInit.set(s.field, renderModuleExpr(s.value));
      continue;
    }
    const conditions: string[] = [];
    if (exprUsesCurrentUser(s.value)) {
      askedFor.user = true;
      conditions.push("currentUser");
    }
    if (e.importable?.includes(s.field)) {
      conditions.push(`input._imported?.${s.field} === undefined`);
    }
    const guard = conditions.length > 0 ? `if (${conditions.join(" && ")}) ` : "";
    stampAssigns.push(
      `    ${guard}inst.${tsBackingSlot(s.field)} = ${renderModuleExpr(s.value, { thisName: "inst" })};`,
    );
  }
  const importable = new Set(e.importable ?? []);
  const fieldInit = (f: FieldIR): string =>
    importable.has(f.name) ? `input._imported?.${f.name} ?? ${ownInit(f)}` : ownInit(f);
  const ownInit = (f: FieldIR): string => {
    const principal = principalInit.get(f.name);
    if (principal !== undefined) return principal;
    const stamp = stampInit.get(f.name);
    if (stamp !== undefined) return stamp;
    if (createInputNames.has(f.name)) {
      const dflt = factoryDefault(f);
      // `??`, not `||`: a caller passing an explicit `0`/`""`/`false` must keep
      // it.  Only an absent (or null) value falls through to the default.
      if (dflt !== undefined) return `input.${f.name} ?? ${dflt}`;
      return f.optional ? `input.${f.name} ?? null` : `input.${f.name}`;
    }
    // Outside the create input (managed/token/internal): server-initialised.
    // A DECLARED default wins — it is a construction rule the server owns.
    const seeded = defaultSeeds.get(f.name);
    if (seeded !== undefined) return seeded;
    // Any other default is one too: built from constants, computed, or read
    // from the clock or the principal.  None of them reads the instance
    // (`loom.field-default-not-constant`).
    if (f.default) return defaultValue(f, f.default);
    // Otherwise: an optional field may simply be null; a non-optional one is
    // server-stamped (e.g. a `datetime managed` placement timestamp) and needs
    // a type-correct seed so the all-fields ctor state literal type-checks —
    // `null` against a non-nullable `Date`/`number` is the bug.  The .NET
    // backend sidesteps this by leaving such fields at their property
    // default; Hono's state object has to name every field, so it seeds one.
    return placeholderInit(f);
  };
  // The create body sees each param as the value its field was seeded with,
  // so an omitted optional input is `null` (or its default) there too, never
  // `undefined`.  A param naming no create-input field reads the input as is.
  const createInputByName = new Map(createInputs.map((f) => [f.name, f]));
  const inputOnlyOptional = new Set(
    e.inputOnlyParams.filter((p) => p.type.kind === "optional").map((p) => p.name),
  );
  const createBodyArg = (name: string): string => {
    const f = createInputByName.get(name);
    // A clock or principal default is evaluated once, by the field.
    if (f?.default && isServerSourcedDefault(f.default)) {
      return `inst.${DOMAIN_NAMES.ts.field(f.name)}`;
    }
    if (f) return fieldInit(f);
    // An omitted optional input-only param reads `null` in the body.
    return inputOnlyOptional.has(name) ? `input.${name} ?? null` : `input.${name}`;
  };
  // Factory shape helpers.  An extern root is an ABSTRACT base whose concrete
  // subclass (`${e.name}`, scaffold-once) is what callers reference, so its
  // static factories are `this`-polymorphic (`new this(...)`) — typed so the
  // `this` receiver must be a CONCRETE constructor (calling a factory on the
  // abstract base is a tsc error, calling it on `${e.name}` yields `${e.name}`).
  // Non-extern aggregates keep the plain `new ${e.name}(...)` form
  // (byte-identical).
  const newSelf = (args: string): string =>
    isExternRoot ? `new this(${args})` : `new ${e.name}(${args})`;
  // Bare constructor callee (`new this` / `new ${e.name}`) for the multi-line
  // object-literal create factory, whose `({` / `});` framing is emitted around it.
  const newSelfCallee = isExternRoot ? "new this" : `new ${e.name}`;
  const factoryHead = (name: string, param: string, ret: string): string =>
    isExternRoot
      ? `  static ${name}<T extends ${className}>(this: new (${ctorParams("?: boolean")}) => T, ${param}): T {`
      : `  static ${name}(${param}): ${ret} {`;
  // Event-sourced create factory (appliers A2.2): an event-sourced
  // aggregate is constructed from its creation event, not by writing state.
  // The single `create` lifecycle action's emit-only body runs against a
  // fresh empty shell (`_init`), where each `emit` records-and-folds — so
  // after `create(...)` the instance holds the folded state AND carries the
  // creation event for the repository to append.  Input is the create
  // action's params (the command shape), not the field set.
  //
  // The shell is built with `skipInvariants = true` so the constructor does NOT
  // assert invariants against the still-empty, pre-fold state (that check
  // races the fold and 400s a valid create — e.g. `invariant balance >= 0`
  // before `apply(Opened)` sets `balance := 0`).  Invariants are asserted
  // ONCE after `_init` has emitted-and-folded the creation event(s), so they
  // guard the initial folded state — matching the fold-then-check order the
  // Java/Python backends use.
  // The pre-fold shell carries the id and what each member starts at
  // (`foldStart`): no applier is obliged to assign a field before one reads it.
  // Both ways an event-sourced aggregate comes to life (`create` and
  // `_fromEvents`) start from this literal.
  const emptyShell = (id: string): string =>
    `{ ${[
      id,
      ...e.fields.flatMap((f) => {
        const start = foldStartExpr(f);
        return start === undefined ? [] : [`${f.name}: ${start}`];
      }),
      ...provFields.map((f) => `${f.name}_provenance: null`),
      ...e.contains.map((c) => `${c.name}: ${c.collection ? "[]" : "null"}`),
    ].join(", ")} } as unknown as ${state}`;
  const esCreate = e.creates?.[0];
  const esCreateFactory =
    e.isRoot && e.eventSourced && esCreate
      ? [
          factoryHead(
            "create",
            `input: { ${esCreate.params
              .map((p) => `${p.name}: ${renderModuleType(p.type)}`)
              .join("; ")} }${e.createUsesUser ? `, currentUser: ${TT.User}` : ""}`,
            e.name,
          ),
          `    const inst = ${newSelf(`${emptyShell(`id: ${T.Ids}.new${e.name}Id()`)}${trusted}`)};`,
          `    inst._init(${[
            ...esCreate.params.map((p) => `input.${p.name}`),
            ...(e.createUsesUser ? ["currentUser"] : []),
          ].join(", ")});`,
          ...(checked
            ? [`    inst.${assertName}(${emitTrace ? JSON.stringify(esCreate.name) : ""});`]
            : []),
          `    return inst;`,
          `  }`,
          "",
          `  private _init(${[
            ...esCreate.params.map(
              (p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderModuleType(p.type)}`,
            ),
            ...(e.createUsesUser ? [`currentUser: ${TT.User}`] : []),
          ].join(", ")}): void {`,
          renderTsStatements(
            esCreate.statements,
            emitProvenance && e.functions,
            {
              emitTrace,
              aggregate: e.name,
              unprinted,
              op: esCreate.name,
              eventSourced: true,
            },
            undefined,
          ),
          `  }`,
        ]
      : [];

  // Public `create(...)` factory gated on constructibility — a
  // non-constructible aggregate exposes no factory; it is reconstructed
  // only via `_create` (repository hydration).  Suppressed for event-sourced
  // aggregates, which use the event-sourced factory above.
  /** `base`, clear of every `_<field>` backing slot, like the invariant helper. */
  const clearOfFields = (base: string): string => {
    const taken = new Set(e.fields.map((f) => tsBackingSlot(f.name)));
    let name = base;
    while (taken.has(name)) name += "_";
    return name;
  };
  // The private method the factory runs the create body through.
  const createBodyName = (() => {
    if (e.createBody.length === 0) return undefined;
    return clearOfFields("_createBody");
  })();
  // An operation the create body calls judges the invariants at its own end,
  // before the row is whole; this slot holds that check back until the body is
  // done.  Only a body that calls one needs it.
  const buildingSlot = checked && e.createBodyCalls ? clearOfFields("_building") : undefined;
  if (buildingSlot) fieldDecls.push(`  private ${buildingSlot} = false;`);
  const importedInputType =
    importable.size === 0
      ? []
      : [
          `_imported?: { ${e.fields
            .filter((f) => importable.has(f.name))
            .map((f) => `${f.name}?: ${renderModuleType(f.type)}`)
            .join("; ")} }`,
        ];
  // The instance remembers which columns the caller supplied, so the insert
  // does not stamp over them.
  const keepImported =
    importable.size === 0
      ? []
      : [`    inst.${suppliedStampsSlot(e.fields)} = Object.keys(input._imported ?? {});`];
  const bindInstance =
    createBodyName !== undefined || keepImported.length > 0 || stampAssigns.length > 0;
  // Rendered ahead of the factory: a default that reads the principal decides
  // whether the factory binds one.
  const initLines = e.fields.map((f) => `      ${f.name}: ${fieldInit(f)},`);
  const asks = factoryAsks(e);
  if (e.isRoot && (asks.user !== askedFor.user || asks.actor !== askedFor.actor))
    throw new Error(`internal: what the factory of '${e.name}' asks of its caller was misjudged`);
  const createFactory =
    e.isRoot && e.hasCreate && !e.eventSourced
      ? [
          factoryHead(
            "create",
            // A field the factory can default is `?` on the input type, so a
            // domain caller may genuinely omit it — which is what makes
            // `Item.create({ name: "N" })` compile, and what makes the emitted
            // `test "an omitted default is applied at construction"` a real
            // assertion instead of one the emitter pre-satisfied.
            `input: { ${[
              ...createInputs.map(
                (f) =>
                  `${f.name}${f.optional || factoryDefault(f) !== undefined ? "?" : ""}: ${renderModuleType(f.type)}`,
              ),
              // An input-only param rides the input into the create body.
              ...e.inputOnlyParams.map(
                (p) =>
                  `${p.name}${p.type.kind === "optional" ? "?" : ""}: ${renderModuleType(p.type)}`,
              ),
              ...importedInputType,
            ].join(
              "; ",
            )} }${e.createUsesUser ? `, currentUser: ${TT.User}` : ""}${takesCreatedBy(e) ? `, ${CREATED_BY}: { readonly currentUser: ${TT.User} | null; readonly actorId: string | null }` : ""}`,
            e.name,
          ),
          ...(asks.user && !e.createUsesUser ? [`    const { currentUser } = ${CREATED_BY};`] : []),
          `    ${bindInstance ? "const inst = " : "return "}${newSelfCallee}({`,
          `      id: ${T.Ids}.new${e.name}Id(),`,
          ...initLines,
          ...provFields.map((f) => `      ${tsProvSibling(f.name)}: null,`),
          ...e.contains.map((c) => `      ${c.name}: ${c.collection ? "[]" : "null"},`),
          // Invariants are judged once, on the whole row: after the stamps
          // that wait for the instance and after a body that changes it.
          `    }${stampAssigns.length > 0 || e.createBodyWrites ? trusted : ""});`,
          ...stampAssigns,
          ...(stampAssigns.length > 0 && !e.createBodyWrites
            ? [`    inst.${assertName}(${emitTrace ? '"<init>"' : ""});`]
            : []),
          ...keepImported,
          // The create body (`createBodyStatements`) runs against the
          // constructed instance, exactly like an operation body: params as
          // locals, unlisted fields already at their declared defaults.
          ...(buildingSlot ? [`    inst.${buildingSlot} = true;`] : []),
          ...(createBodyName
            ? [
                `    inst.${createBodyName}(${[
                  ...e.createParams.map((p) => createBodyArg(p.name)),
                  ...(e.createUsesUser ? ["currentUser"] : []),
                ].join(", ")});`,
              ]
            : []),
          ...(buildingSlot ? [`    inst.${buildingSlot} = false;`] : []),
          ...(e.createBodyWrites && checked
            ? [`    inst.${assertName}(${emitTrace ? '"create"' : ""});`]
            : []),
          ...(bindInstance ? ["    return inst;"] : []),
          "  }",
          ...(createBodyName
            ? [
                "",
                `  private ${createBodyName}(${[
                  ...e.createParams.map(
                    (p) => `${DOMAIN_NAMES.ts.binding(p.name)}: ${renderModuleType(p.type)}`,
                  ),
                  ...(e.createUsesUser ? [`currentUser: ${TT.User}`] : []),
                ].join(", ")}): void {`,
                renderTsStatements(
                  e.createBody,
                  emitProvenance && e.functions,
                  {
                    emitTrace,
                    aggregate: e.name,
                    unprinted,
                    op: "create",
                    eventSourced: false,
                    domainFloorCodes: ctx,
                    owner: e,
                  },
                  undefined,
                ),
                "  }",
              ]
            : []),
        ]
      : [];

  // History drain — the route handler calls this inside the save
  // transaction and inserts one `provenance_records` row per lineage.
  const provDrain = hasOwnProvWrite
    ? [
        `  drainLineage(): ${TT.ProvLineage}[] {`,
        "    const out = this._provTraces;",
        "    this._provTraces = [];",
        "    return out;",
        "  }",
        "",
      ]
    : [];

  const pullEvents = e.isRoot
    ? [
        `  pullEvents(): ${TT.Events}.DomainEvent[] {`,
        "    const pendingEvents = this._events;",
        "    this._events = [];",
        "    return pendingEvents;",
        "  }",
        "",
      ]
    : [];

  // A built-in's operation only names its effect; the runtime applies it on
  // save (`buildBuiltinSaveMethod`, repository-save-builder.ts).
  const runtimeEffect = e.builtin
    ? [
        "  private _runtimeEffect: string | undefined;",
        "",
        "  /** The runtime effect the last operation asked for, once. */",
        "  pullRuntimeEffect(): string | undefined {",
        "    const out = this._runtimeEffect;",
        "    this._runtimeEffect = undefined;",
        "    return out;",
        "  }",
        "",
      ]
    : [];

  // Lifecycle stamps (audit / softDelete capability stamps) are NOT emitted on
  // the domain entity.  Stamping happens persist-time in the drizzle `save()`
  // (db/audit-stamp.ts), with the principal of the save's `work`, so the aggregate stays pure (no
  // `_stampOnCreate`/`_stampOnUpdate`) and the route handler never stamps.
  // The audit FIELDS + getters (createdAt/createdBy/updatedAt/updatedBy) are
  // still emitted.

  // The stream version this instance was folded to (M-T6.98) — the EXPECTED
  // version of its next append.  `_fromEvents` sets it to the folded count (a
  // stream is gap-free from 1), a fresh instance starts at 0, and the
  // repository's `save` appends the versions after it and then advances it.
  // A second handle loaded at the same version therefore appends a version the
  // first already wrote and loses the `(stream_type, stream_id, version)` key —
  // the RS-40 409 — instead of committing a decision taken on a stale fold.
  const streamVersionField =
    e.isRoot && e.eventSourced
      ? [
          "  /** @internal Stream version this instance was folded to; the expected version of its next append. */",
          "  _streamVersion = 0;",
          "",
          // The stream's tenant is metadata of its stored events, not folded
          // state: the repository adopts it onto the `tenantOwned` fields
          // after the fold (and after stamping a new stream), so the instance
          // answers like a `tenantOwned` row.
          ...(e.streamTenant
            ? [
                "  /** @internal Adopt the stream's tenant metadata (stored-event metadata, never an event payload). */",
                `  _adoptStreamTenant(meta: { ${e.streamTenant.map((m) => `${m.field}: string | null`).join("; ")} }): void {`,
                ...e.streamTenant.map(
                  (m) =>
                    `    this.${tsBackingSlot(m.field)} = meta.${m.field} as ${renderModuleType(e.fields.find((f) => f.name === m.field)!.type)};`,
                ),
                "  }",
                "",
              ]
            : []),
        ]
      : [];

  // The repository's guarded save writes `expected + 1` to the row; it then
  // reflects that counter onto the saved instance through this mutator, so a
  // handle read after its save (`a.version`, the audited `after` snapshot, the
  // response DTO) carries the version the row now holds, not the one it was
  // loaded at — and the same handle saved again is checked against the right
  // version.
  const applyVersion = e.versionField
    ? [
        "  /** @internal Repository save only: reflect the persisted version counter onto this instance. */",
        `  _applyVersion(next: number): void { this.${tsBackingSlot(e.versionField)} = next; }`,
        "",
      ]
    : [];

  // Event-sourcing fold (appliers A2): one `_apply<Event>` method per
  // applier (body rendered at the natural method-body depth), a `_apply`
  // dispatcher that switches on `ev.type`, and a `_fromEvents` rehydrator
  // that folds a stream from an empty shell.  Emitted root-only and only
  // for `persistedAs: eventLog` aggregates; the repository calls
  // `_fromEvents` on load, and the push-and-apply `emit` calls `_apply`.
  const applierBodies = (e.isRoot && e.eventSourced ? (e.appliers ?? []) : []).map((ap) => ({
    ap,
    body: renderTsStatements(
      ap.statements,
      emitProvenance && e.functions,
      { emitTrace, aggregate: e.name, unprinted, op: `apply(${ap.event})`, eventSourced: true },
      foldCtx,
    ),
  }));
  // A part is not stored: the fold rebuilds it from the stream on every load.
  // Its id is therefore a function of the event's stream position and the
  // part's place among those that event builds.  The position of a fresh
  // event and of a stored one agree: the version the instance was folded to
  // plus the events raised on it since.
  const foldsParts = [...applierBodies.map((a) => a.body), ...fns].some((text) =>
    text.includes("this._foldPartId()"),
  );
  const foldPartIdBlock = foldsParts
    ? [
        "  /** Parts built so far by the event being folded; -1 outside a fold. */",
        "  private _foldOrdinal = -1;",
        "",
        "  private _foldPartId(): string | undefined {",
        "    if (this._foldOrdinal < 0) return undefined;",
        "    const seed = `${this._id}:${this._streamVersion + this._events.length}:${this._foldOrdinal++}`;",
        "    // FNV-1a, 128 bit, spelled as a version-8 UUID.",
        "    let hash = 0x6c62272e07bb014262b821756295c58dn;",
        "    for (let i = 0; i < seed.length; i++) {",
        "      hash = BigInt.asUintN(128, (hash ^ BigInt(seed.charCodeAt(i))) * 0x0000000001000000000000000000013bn);",
        "    }",
        '    const hex = hash.toString(16).padStart(32, "0");',
        "    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;",
        "  }",
        "",
      ]
    : [];
  const appliersBlock =
    e.isRoot && e.eventSourced && (e.appliers?.length ?? 0) > 0
      ? [
          ...foldPartIdBlock,
          ...applierBodies.flatMap(({ ap, body }) => {
            return [
              `  private _apply${ap.event}(${DOMAIN_NAMES.ts.binding(ap.param)}: ${TT.Events}.${ap.event}): void {`,
              ...(body.length > 0 ? [body] : []),
              "  }",
              "",
            ];
          }),
          "  /** Record an event and fold it, so the state shows it before the command returns. */",
          `  private _raise(ev: ${TT.Events}.DomainEvent): void {`,
          "    this._events.push(ev);",
          "    this._apply(ev);",
          "  }",
          "",
          `  private _apply(ev: ${TT.Events}.DomainEvent): void {`,
          ...(foldsParts ? ["    this._foldOrdinal = 0;"] : []),
          "    switch (ev.type) {",
          ...(e.appliers ?? []).flatMap((ap) => [
            `      case ${JSON.stringify(ap.event)}:`,
            `        this._apply${ap.event}(ev as ${TT.Events}.${ap.event});`,
            "        break;",
          ]),
          "    }",
          ...(foldsParts ? ["    this._foldOrdinal = -1;"] : []),
          "  }",
          "",
          isExternRoot
            ? `  static _fromEvents<T extends ${className}>(this: new (${ctorParams("?: boolean")}) => T, id: ${TT.Ids}.${e.name}Id, events: ${TT.Events}.DomainEvent[]): T {`
            : `  static _fromEvents(id: ${TT.Ids}.${e.name}Id, events: ${TT.Events}.DomainEvent[]): ${e.name} {`,
          isExternRoot
            ? `    const inst = new this(${emptyShell("id")}${trusted});`
            : `    const inst = ${e.name}._rehydrate(${emptyShell("id")});`,
          ...(foldsParts
            ? [
                "    for (const ev of events) {",
                "      inst._streamVersion++;",
                "      inst._apply(ev);",
                "    }",
              ]
            : ["    for (const ev of events) inst._apply(ev);"]),
          "    inst._streamVersion = events.length;",
          ...settleParts("false").map((l) => l.replaceAll("this.", "inst.")),
          "    return inst;",
          "  }",
          "",
        ]
      : [];

  return lines(
    `interface ${state} {`,
    ...stateFields.map((s) => `  ${s};`),
    "}",
    "",
    `export ${isExternRoot ? "abstract " : ""}class ${className} {`,
    ...fieldDecls,
    "",
    `  ${ctorVis} constructor(${ctorParams(" = false")}) {`,
    ...ctorAssignments,
    "  }",
    "",
    ...getters,
    "",
    ...externHookLines,
    ...(externHookLines.length > 0 ? [""] : []),
    ...fns,
    ...ops,
    ...provDrain,
    ...pullEvents,
    ...(snapshotMethod ?? []),
    ...(e.observerMethods ?? []),
    ...runtimeEffect,
    ...streamVersionField,
    ...applyVersion,
    ...appliersBlock,
    // Under --trace, the helper takes an `__op` string param threaded by
    // each call site (ctor → "<init>", per-op → op name, extern public
    // wrapper → "extern") so the invariant_evaluated trace line carries
    // op context.  Trace off: byte-identical no-arg signature.
    ...(checked
      ? [
          `  private ${assertName}(${emitTrace ? "__op: string" : ""}): void {`,
          ...(buildingSlot ? [`    if (this.${buildingSlot}) return;`] : []),
          ...(e.isRoot ? settleParts("true") : []),
          ...invariants,
          "  }",
          "",
        ]
      : []),
    ...partWriteBlock,
    ...(e.isRoot
      ? []
      : [
          factoryHead("_create", `state: ${createState}`, e.name),
          `    return ${createBody};`,
          "  }",
          "",
        ]),
    ruled
      ? "  /** @internal Repository only: a stored row is trusted, so no rule is checked. */"
      : "  /** @internal Repository only: a stored row is trusted. */",
    factoryHead("_rehydrate", `state: ${state}`, e.name),
    `    return ${newSelf(`state${trusted}`)};`,
    "  }",
    ...(createFactory.length + esCreateFactory.length > 0 ? [""] : []),
    ...createFactory,
    ...esCreateFactory,
    "}",
  );
}
