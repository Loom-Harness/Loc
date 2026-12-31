import type { SourceMapSubRegion } from "../../../generator/_trace/sourcemap.js";
import { offsetToLineCol } from "../../../generator/_trace/sourcemap.js";
import { isTenantScopedStream, STREAM_TENANT_METADATA } from "../../../ir/enrich/stream-tenancy.js";
import {
  createInputFields,
  createOmissionValue,
  forCreateInput,
  hasCreate,
  isRequiredCreateInput,
} from "../../../ir/enrich/wire-projection.js";
import type {
  ContextStampIR,
  EnrichedAggregateIR,
  EnrichedEntityPartIR,
  ExprIR,
  FieldIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { exprUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import type { OriginRef } from "../../../ir/types/origin.js";
import { resolveToSource } from "../../../ir/types/origin.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import { typeIsFile } from "../../../ir/util/file-field.js";
import { readsRepository } from "../../../ir/util/in-app-exists.js";
import {
  createBodyParams,
  createBodyStatements,
  operationBody,
  operationBodyUsesCurrentUser,
} from "../../../ir/util/op-gates.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import type { ServerInitSeed } from "../../../ir/util/server-init-seed.js";
import { lines } from "../../../util/code-builder.js";
import { plural, upperFirst } from "../../../util/naming.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { HOOK_CONTRACT_NOTE } from "../../_hatch-note.js";
import { domainFloorCode, domainFloorPointer } from "../../_i18n/domain-floor.js";
import { floorRuleText } from "../../_i18n/rule-text.js";
import type { UnionMember } from "../../_payload/union-wire.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { constructionSeededFields, serverSeededFields } from "../../construction-default.js";
import { csMemberScope, csParamIdent, csProjectType, typeMemberNames } from "../bcl-collision.js";
import { reservedLocal } from "../cs-names.js";
import { CS_NAME, sortedCsUsings } from "../cs-symbols.js";
import { ROLE_ROOT } from "../layout.js";
import { collectCsExprUsings, csNewIdValue, renderCsExpr, renderCsType } from "../render-expr.js";
import {
  collectCsStmtUsings,
  csDomainLog,
  declarationSubRegion,
  renderCsStatementChunks,
  renderCsStatements,
  statementSubRegions,
} from "../render-stmt.js";
import { isVoList } from "../vo-collection-copy.js";
import { csRuleParams } from "../wire-policy-cs.js";
import { CS_STATE_HOLDER } from "./state-holder.js";

/** One operation body's exact emitted text plus its per-statement
 *  sub-regions — surfaced by `renderEntity` (when `opFragments` is passed)
 *  to the caller that owns the recorder and the final file content
 *  (`src/generator/dotnet/index.ts`'s `emitAggregate`/`place`), which
 *  anchors it via `SourceMapRecorder.fragment`.  Covers only the REGULAR
 *  (non-extern) named-operation body path — see the call site in
 *  `renderEntity` below.  Extern check bodies, event-sourced init and
 *  appliers are out of scope. */
export interface OpFragment {
  fragmentText: string;
  subRegions: SourceMapSubRegion[];
}

/** A statement shape narrow enough to cover both a real `StmtIR` and the
 *  bare `{ origin }` fixtures `weave-line-directives.test.ts` exercises —
 *  `value`/`expr` mirror the `assign`/`return`/`let` StmtIR fields (see
 *  `src/ir/types/loom-ir.ts`), each narrowed to just the inner `origin` a
 *  weave needs. */
interface NarrowableStmt {
  kind?: string;
  origin?: OriginRef;
  value?: { origin?: OriginRef };
  expr?: { origin?: OriginRef };
}

/** Prefer an `assign`/`return`/`let` statement's INNER expression origin
 *  (the RHS span) over the whole statement's span — the statement span
 *  always includes the LHS/keyword too, so the narrower expression span
 *  gives column-precise `#line` stepping for free (the origin is already
 *  stamped by `lowerExpr`'s wrapper, `src/ir/lower/lower-expr.ts`; no new
 *  mechanism here).  Falls back to the statement's own origin for every
 *  other statement kind, and when the inner expression has no origin of
 *  its own (e.g. it lowered to a synthetic node). */
function narrowedOrigin(stmt: NarrowableStmt): OriginRef | undefined {
  if (stmt.kind === "assign" || stmt.kind === "return") return stmt.value?.origin ?? stmt.origin;
  if (stmt.kind === "let") return stmt.expr?.origin ?? stmt.origin;
  return stmt.origin;
}

/** Weave enhanced C#10 `#line (a,b)-(c,d) "path"` directives
 *  (source-map-and-debugging.md §6.C) into a REGULAR named-operation's
 *  per-statement chunk list, one directive per statement whose origin
 *  resolves to a span in `sourceTexts`.  A statement with no usable origin
 *  gets `#line hidden` instead (the debugger steps over it) — but only once
 *  at least one OTHER statement in this body resolved; an all-unmapped body
 *  is left untouched (`wove: false`), never a body of bare `#line hidden`s.
 *  Directives sit flush-left (column 0) ahead of the original chunk text,
 *  matching generated-code readability over C#'s tolerance for indented
 *  directives.  `stmts`/`chunks` must be the same 1:1 arrays
 *  `statementSubRegions` walks, so the returned chunks stay line-countable
 *  the same way.  An `assign`/`return`/`let` statement narrows to its inner
 *  expression's span via `narrowedOrigin` — see there. */
/** The `.ddd` path a `#line` directive names, relative to the common parent
 *  directory of every source file in this model.
 *
 *  The directive used to carry the ABSOLUTE path it was generated from:
 *
 *      #line (97,11)-(97,35) "/home/alice/work/shop/model.ddd"
 *
 *  which makes the emitted C# depend on where the generator ran.  It was the
 *  only reason the .NET output was not byte-identical across otherwise
 *  identical runs — six distinct file hashes across six frontend cells of one
 *  sweep, against one hash for every other backend — and it means two
 *  developers generating the same `.ddd` get different source files.
 *
 *  Relative to the model's own common root, rather than a bare basename,
 *  because a multi-file model may hold two `.ddd`s of the same name in
 *  different directories; the common root keeps them distinct while staying
 *  machine-independent.  A single-file model therefore yields just
 *  `model.ddd`.
 *
 *  This is the C#-native PDB path only.  `debug/sourcemap.json` — what
 *  `ddd trace`, `ddd breakpoints` and the DAP adapter read — keeps its
 *  absolute paths deliberately: it is a build artifact, never committed, and a
 *  debugger resolves those off disk (see `sourceTexts` in src/system/index.ts).
 *
 *  Paths come from `OriginRef.path`, i.e. a Langium `uri.path`, so they are
 *  always POSIX-separated; this stays string-only because `src/generator/` is
 *  browser-safe and may not import `node:path`. */
export function lineDirectivePath(path: string, allSources: Iterable<string>): string {
  const dirsOf = (p: string) => p.split("/").slice(0, -1);
  let common: string[] | undefined;
  for (const other of allSources) {
    const segs = dirsOf(other);
    if (common === undefined) {
      common = segs;
      continue;
    }
    let i = 0;
    while (i < common.length && i < segs.length && common[i] === segs[i]) i++;
    common = common.slice(0, i);
  }
  const prefix = (common ?? []).join("/");
  // `+ 1` drops the separator the prefix does not include.
  return prefix.length > 0 && path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : path;
}

export function weaveLineDirectives(
  stmts: readonly NarrowableStmt[],
  chunks: readonly string[],
  sourceTexts: ReadonlyMap<string, string>,
): { chunks: string[]; wove: boolean } {
  const resolved = stmts.map((s) => {
    const src = resolveToSource(narrowedOrigin(s));
    if (!src) return undefined;
    const text = sourceTexts.get(src.path);
    return text === undefined ? undefined : { path: src.path, span: src.span, text };
  });
  if (!resolved.some((r) => r !== undefined)) return { chunks: [...chunks], wove: false };
  const woven = chunks.map((chunk, i) => {
    const r = resolved[i];
    if (!r) return `#line hidden\n${chunk}`;
    const from = offsetToLineCol(r.text, r.span.start);
    const to = offsetToLineCol(r.text, r.span.end);
    return `#line (${from.line},${from.col})-(${to.line},${to.col}) "${lineDirectivePath(r.path, sourceTexts.keys())}"\n${chunk}`;
  });
  return { chunks: woven, wove: true };
}

// ---------------------------------------------------------------------------
// Aggregate root + entity-part class emission for .NET.  The shape is a
// sealed class with private setters everywhere, an explicit
// parameterless ctor for EF Core, an explicit `_Create(State)` factory
// used by repository hydration, and (for the root) a public `Create`
// factory + `PullEvents()` drainage hook.
//
// Extern operations (extern (b)): when an aggregate declares
// `operation X(...) extern { precondition ... }`, the generated `X(...)`
// method runs the preconditions, then delegates the hand-written business
// decision to a `private partial X Core(...)` HOOK the aggregate OWNS, then
// re-asserts invariants.  The hook is a MEMBER of the aggregate, so it reaches
// its own `private` state natively — no setter widening (finding S10 is fixed
// by construction, not contained).  The class is emitted `partial` and the
// user supplies the implementing half of the hook in a co-located
// scaffold-once `<Agg>.Extern.cs` file (see `emit/extern.ts`); a MISSING
// implementation is a COMPILE error (extended partial method, CS8795).
// ---------------------------------------------------------------------------

/** Identifies the abstract base a concrete aggregate `extends`, so the
 *  concrete declares `: <Base>` and leaves the base's fields to the inherited
 *  declarations (see `renderAbstractBaseEntity`).  `fieldNames` is the set of
 *  base-declared field names the concrete must NOT re-declare (re-declaring
 *  would trip CS0108 hidden-member → fatal under `/warnaserror`).
 *
 *  `sharesIdentity` distinguishes TPH (`sharedTable`) from TPC (`ownTable`):
 *  a TPH concrete shares the base's single-table primary key, so the base
 *  owns the `Id` property and the concrete must NOT declare its own (it
 *  inherits the strongly-typed `<Base>Id`).  A TPC concrete leaves it unset
 *  and keeps its own `<Concrete>Id`. */
export interface SuperTypeInfo {
  readonly name: string;
  readonly fieldNames: ReadonlySet<string>;
  /** Base-declared derived members (e.g. the synthesized `inspect`) the
   *  concrete must NOT re-declare — it inherits them, and re-declaring would
   *  hide the inherited member (CS0108, fatal under `/warnaserror`). */
  readonly derivedNames?: ReadonlySet<string>;
  readonly sharesIdentity?: boolean;
}

/** Claim-valued principal stamps (`tenantId := currentUser.tenantId`) for one
 *  lifecycle event.  A BARE `currentUser` value is excluded — the interceptor
 *  stamps that one as the actor id.
 *
 *  THE SINGLE SOURCE both halves of the document-stamp contract read: this file
 *  emits `_StampOnCreate()` when it returns non-empty, and repository.ts emits
 *  the call when it does.  A method with no caller stamps nothing; a caller with
 *  no method does not compile — computing the predicate twice is how those two
 *  halves drift (experience_gathered.md §89). */
export function csClaimStampsFor(
  agg: { contextStamps?: ContextStampIR[] },
  event: "create" | "update",
): { field: string; value: ExprIR }[] {
  return (agg.contextStamps ?? [])
    .filter((r) => r.event === event)
    .flatMap((r) => r.assignments)
    .filter(
      (a) =>
        exprUsesCurrentUser(a.value) &&
        !(a.value.kind === "ref" && a.value.refKind === "current-user"),
    )
    .map((a) => ({ field: a.field, value: a.value }));
}

/** The name of the generated private invariant-check method.  It is
 *  `AssertInvariants` unless a member already takes that C# name — a field
 *  `assertInvariants` is the property `AssertInvariants`, and a class cannot
 *  declare both (CS0102).  On a collision the helper steps aside with
 *  trailing underscores (eval item 6, ruling D2); every other entity keeps the
 *  unchanged name. */
function invariantHelperName(entity: EnrichedAggregateIR | EnrichedEntityPartIR): string {
  const ops = "parentName" in entity ? [] : entity.operations;
  const taken = new Set<string>([
    ...entity.fields.map((f) => upperFirst(f.name)),
    ...entity.fields.map((f) => `${upperFirst(f.name)}Provenance`),
    ...entity.contains.map((c) => upperFirst(c.name)),
    ...entity.derived.map((d) => upperFirst(d.name)),
    ...entity.functions.map((fn) => upperFirst(fn.name)),
    ...ops.flatMap((op) => [upperFirst(op.name), `${upperFirst(op.name)}Core`]),
  ]);
  let name = "AssertInvariants";
  while (taken.has(name)) name += "_";
  return name;
}

/** The local a factory of `entity` builds the instance in. */
const instanceLocal = (entity: string): string =>
  reservedLocal(DOMAIN_NAMES.csharp.stem(entity), "instance");

/** The parameter `_Create` reads the stored state from. */
const STATE_LOCAL = reservedLocal("state", "stored");

export function renderEntity(
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  isRoot: boolean,
  ns: string,
  rootName: string,
  /** The entity whose id brands this part's `ParentId` — its DIRECT parent (a
   *  sibling part for a part-in-part, else the aggregate root).  Distinct from
   *  `rootName`, which still names the aggregate folder/namespace all parts
   *  share.  Equals `rootName` for a root-level part (byte-identical). */
  parentName: string,
  emitTrace = false,
  /** When true, the entity is part of a document-shaped
   *  (`shape: document`) aggregate: emit the `ToSnapshot()` /
   *  `FromSnapshot(...)` mapping methods the JSONB repository serialises
   *  through.  Additive — byte-identical output when false. */
  document = false,
  /** Present when this aggregate is a concrete TPC subtype (`extends` an
   *  abstract `ownTable` base): the class declares `: <Base>` and inherits the
   *  base fields rather than re-declaring them.  Undefined ⇒ byte-identical
   *  with the standalone-aggregate output. */
  superType?: SuperTypeInfo,
  /** Exception-less operation returns (exception-less.md): opName → the Domain
   *  union the method returns + its variant members (field order), precomputed
   *  where the bounded context is in scope.  A return-typed op renders its
   *  signature with the union type and threads `returnUnion` into the body's
   *  render context so tagged `return`s build the right variant record. */
  operationReturnUnions?: Map<string, { name: string; members: UnionMember[] }>,
  /** Source-map (statement regions) — when passed, the REGULAR
   *  named-operation body loop below pushes one `OpFragment` per operation.
   *  Only the root render call gets this (entity parts carry no
   *  operations); allocated by the caller ONLY when a recorder is present
   *  (`src/generator/dotnet/index.ts`), so a no-`--sourcemap` run pays no
   *  per-statement bookkeeping cost. */
  opFragments?: OpFragment[],
  /** Dotted construct prefix for this entity's operations, e.g.
   *  `"Sales.Order"` — combined with each op's name to build the
   *  `statementSubRegions` construct id `"Sales.Order.confirm"`.  Required
   *  whenever `opFragments` is passed. */
  constructPrefix?: string,
  /** `.ddd` source text keyed by `OriginRef` source path —
   *  present only alongside `opFragments` (same recorder-present gate).
   *  When set, the REGULAR named-operation body loop below weaves C#
   *  enhanced `#line` directives (see `weaveLineDirectives`) so the PDB
   *  carries `.ddd` sequence points.  Absent ⇒ byte-identical output;
   *  only dotnet consumes this today, and only the root render call
   *  passes it (entity parts carry no operations). */
  sourceTexts?: ReadonlyMap<string, string>,
): string {
  const assertName = invariantHelperName(entity);
  // `parentName` is the discriminator between EnrichedEntityPartIR and
  // EnrichedAggregateIR — wrapped in a type predicate so the union
  // narrows in every downstream consumer without per-site casts.
  const isAgg = (e: typeof entity): e is EnrichedAggregateIR => !("parentName" in e);
  // TPH (`sharesIdentity`): the concrete shares the base's single-table key,
  // so its `Id` / `State.Id` / `Create` mint the inherited `<Base>Id`.  TPC
  // and standalone aggregates use their own id class.
  const idClass = superType?.sharesIdentity ? `${superType.name}Id` : `${entity.name}Id`;
  const operations = isAgg(entity) ? entity.operations : [];
  // Public `Create(...)` factory params — the create-input set
  // (`forCreateInput`, incl. optionals), matching the CreateCommand/handler
  // call order + wire DTO, so `Agg.Create(cmd.Field, ...)` binds
  // positionally.  Every constructible aggregate's create is parameterized
  // by this set; there is no parameterless form.
  const createInputFieldList = isAgg(entity) ? createInputFields(entity) : [];
  // Event sourcing (appliers A2.2b): an event-sourced aggregate folds
  // events into state via appliers, is rehydrated by `_FromEvents`, and is
  // constructed by its single `create` action's emit-only body (not a
  // state-writing factory).  `eventSourced` gates all of that; `appliers` /
  // `esCreate` drive the fold + construction emission.
  const eventSourced = isAgg(entity) && entity.persistedAs === "eventLog";
  const appliers = isAgg(entity) ? (entity.appliers ?? []) : [];
  const esCreate = isAgg(entity) ? entity.creates?.[0] : undefined;
  const hasExtern = operations.some((o) => o.extern);
  // Extern (b): an `extern` op never widens any setter.  The extern
  // hook (`<Op>Core`) is a member of the aggregate, so it mutates the `private`
  // setters directly — no `internal`/`public` leak (finding S10 fixed by
  // construction).  Setters stay `private` for every aggregate.
  const setterVisibility = "private";
  // Auditable capability (capability-stamp-dedup): an aggregate with any
  // `contextStamps` carries audit columns the AuditableInterceptor stamps at
  // SaveChanges.  The interceptor writes them through EF's metadata accessor
  // via the compile-checked lambda (`ctx.Entry(e).Property(x => x.CreatedAt)
  // .CurrentValue = …`), NOT the CLR setter, so the stamped fields stay
  // `{ get; private set; }` — no `internal set` leak — while the write stays
  // bound to a real property at compile time (per-aggregate switch arm, no
  // marker interface, no string-keyed property lookup).
  // Non-implicit namespaces this entity's rendered expressions reach
  // into (`System.Text.RegularExpressions` when an invariant uses
  // `email.matches(...)`), collected over the same derived / function /
  // invariant / operation bodies rendered below so the file imports
  // only what its own expressions actually use.
  const usings = new Set<string>();
  for (const d of entity.derived) collectCsExprUsings(d.expr, usings, ns);
  for (const fn of entity.functions) {
    if ("expr" in fn.body) collectCsExprUsings(fn.body.expr, usings, ns);
    else collectCsStmtUsings(fn.body.stmts, usings, ns);
  }
  for (const inv of entity.invariants) {
    collectCsExprUsings(inv.expr, usings, ns);
    if (inv.guard) collectCsExprUsings(inv.guard, usings, ns);
  }
  for (const op of operations) {
    collectCsStmtUsings(op.statements, usings, ns);
    // The `when` state gate renders a predicate at the domain method entry
    // (see `whenGate` below) — `Regex.IsMatch` there needs
    // `System.Text.RegularExpressions` exactly as an invariant's would
    // (audit A17).
    if (op.when) collectCsExprUsings(op.when, usings, ns);
  }
  // Applier + event-sourced-create bodies render through the same path, so
  // their expressions can pull in the same namespaces (e.g. regex).
  for (const ap of appliers) collectCsStmtUsings(ap.statements, usings, ns);
  if (esCreate) collectCsStmtUsings(esCreate.statements, usings, ns);
  const renderCtx = {
    thisName: "this",
    // Threaded through so render-stmt's collection-mutation path can
    // distinguish ref-collection fields (writable public `Party`)
    // from containment fields (private `_lines` backing).  Entity
    // parts don't have associations, but typing as the union keeps
    // the ctx shape stable across the two callers.
    agg: isAgg(entity) ? entity : undefined,
    // The class's own + inherited member names: one spelled like a static
    // receiver (`Math`, `Regex`, `DomainLog`, the `System` root, …) shadows it
    // here, so that receiver renders `global::`-qualified (bcl-collision.ts).
    memberScope: csMemberScope(typeMemberNames(entity, superType?.fieldNames), ns),
  };

  const propLines: string[] = [];
  // A TPH concrete inherits `Id` from its base (the shared-table key); declaring
  // it again would shadow the inherited member (CS0108, fatal under /warnaserror).
  if (!superType?.sharesIdentity) {
    propLines.push(`    public ${entity.name}Id Id { get; ${setterVisibility} set; }`);
    // A TPC concrete (`extends` an `ownTable` base) implements the base's
    // boxed-id accessor so the base's derived members can read the id
    // polymorphically (the base owns no typed `Id` — each concrete's is its
    // own strongly-typed record-struct, which can't covariantly override an
    // `object` property, so we box through this getter instead).
    if (superType) {
      propLines.push(`    public override object IdBoxed => Id;`);
    }
  }
  if (!isRoot) {
    propLines.push(`    public ${parentName}Id ParentId { get; ${setterVisibility} set; }`);
  }
  for (const f of entity.fields) {
    // A concrete TPC subtype inherits its base fields from the abstract base
    // class (renderAbstractBaseEntity declares them).  Re-declaring here would
    // shadow the inherited member (CS0108, fatal under /warnaserror), so skip
    // them — the State/ctor/_Create/factory below still set them via the
    // inherited (internal-set) accessors.
    if (superType?.fieldNames.has(f.name)) continue;
    // Optional fields default to null on their own — emitting `= default`
    // explicitly trips CA1805 ("redundant initialization to default").
    // Non-optional reference types still need the null-forgiving `= default!`
    // so the non-null analyzer accepts the auto-property declaration.
    const def = f.optional ? "" : " = default!;";
    // Reference-collection (`Id<T>[]`) fields are persisted via a
    // separate join table; the repository (in the Infrastructure
    // assembly) needs to write the `List<TargetId>` after loading
    // join rows post-`FirstOrDefaultAsync`.  Widening the setter from
    // `private` to `internal` keeps the field unwritable from
    // user/application code but lets the same-assembly hydration
    // succeed without reflection.
    const fieldSetter = isRefCollectionType(f.type) ? "internal" : setterVisibility;
    propLines.push(
      `    public ${renderCsType(f.type)} ${upperFirst(f.name)} { get; ${fieldSetter} set; }${def}`,
    );
  }
  for (const c of entity.contains) {
    if (c.collection) {
      propLines.push(`    private readonly List<${c.partName}> _${c.name} = new();`);
      propLines.push(
        `    public IReadOnlyList<${c.partName}> ${upperFirst(c.name)} => _${c.name}.AsReadOnly();`,
      );
    } else {
      propLines.push(
        `    public ${c.partName} ${upperFirst(c.name)} { get; private set; } = default!;`,
      );
    }
  }

  const eventBlock = isRoot
    ? [
        "",
        `    private readonly List<IDomainEvent> _domainEvents = new();`,
        `    public IReadOnlyList<IDomainEvent> DomainEvents => _domainEvents.AsReadOnly();`,
      ]
    : [];

  // Provenance runtime (provenance.md): each `provenanced` ROOT field carries a
  // co-located `<Field>Provenance` lineage property (persisted on the row via a
  // jsonb value-converter — see efcore.ts) holding the lineage of its current
  // value; `_provTraces` buffers every write's lineage for the repository to
  // drain into provenance_records inside the save transaction.  Root-only —
  // operations (the write sites) live on the root; a containment write-through
  // carries no co-located slot (render-stmt's segment guard).
  const provFields = isRoot ? entity.fields.filter((f) => f.provenanced) : [];
  const provBlock =
    provFields.length > 0
      ? [
          "",
          ...provFields.map(
            (f) => `    public ProvLineage? ${upperFirst(f.name)}Provenance { get; private set; }`,
          ),
          "    private readonly List<ProvLineage> _provTraces = new();",
          "    public IReadOnlyList<ProvLineage> DrainProv()",
          "    {",
          "        var __copy = _provTraces.ToArray();",
          "        _provTraces.Clear();",
          "        return __copy;",
          "    }",
        ]
      : [];

  const ctorLines: string[] = [];
  ctorLines.push(`    private ${entity.name}()`);
  ctorLines.push("    {");
  ctorLines.push("        Id = default!;");
  if (!isRoot) ctorLines.push("        ParentId = default!;");
  for (const f of entity.fields) {
    ctorLines.push(`        ${upperFirst(f.name)} = default!;`);
  }
  ctorLines.push("    }");

  // A concrete subtype inherits the base's derived members; re-declaring one
  // hides the inherited member (CS0108 under /warnaserror), so skip any the
  // base already declares (same rule as the inherited fields above).
  const ownDerived = superType?.derivedNames
    ? entity.derived.filter((d) => !superType.derivedNames!.has(d.name))
    : entity.derived;
  const derivedLines = ownDerived.map(
    (d) =>
      `    public ${renderCsType(d.type)} ${upperFirst(d.name)} => ${renderCsExpr(d.expr, renderCtx)};`,
  );
  // Override `ToString()` on aggregate roots to delegate to the
  // `Inspect` derived — gives a useful debug form in exceptions,
  // debugger watches, Serilog destructuring, etc.
  if (isRoot && entity.derived.some((d) => d.name === "inspect")) {
    derivedLines.push("    public override string ToString() => Inspect;");
  }
  // A param spelled like a member of this class (`Guid` beside a `Guid`
  // field) is renamed so it cannot hide the member (bcl-collision.ts).
  const paramIdent = (name: string): string => csParamIdent(name, renderCtx.memberScope);
  const fnLines = entity.functions.flatMap((fn) => {
    const params = fn.params.map((p) => `${renderCsType(p.type)} ${paramIdent(p.name)}`).join(", ");
    // PUBLIC, like the operations below — see the matching note in the node
    // emitter.  The generated code calls a `function` from outside the class
    // (`CloseHandler`, `CanCloseHandler`, a workflow handler's hoisted
    // precondition), so `private` made each of those a CS0122 on a model that
    // validated `0 error(s)`.
    const head = `    public ${renderCsType(fn.returnType)} ${upperFirst(fn.name)}(${params})`;
    // Expression form keeps the expression-bodied `=> expr;` shape
    // (byte-identical); block form (domain-services.md rev. 4) emits a
    // statement body whose `return`s carry the value out.
    if ("expr" in fn.body) {
      return [`${head} => ${renderCsExpr(fn.body.expr, renderCtx)};`];
    }
    const body = renderCsStatements(fn.body.stmts, renderCtx);
    return [head, "    {", ...(body.length > 0 ? [body] : []), "    }"];
  });

  const opLines: string[] = [];
  // Extern-operation domain hooks (extern (b)): a `private partial`
  // method the aggregate OWNS, declared here and implemented by the user in a
  // co-located scaffold-once partial file (`renderExternHookImpl`).  Collected
  // here and appended to the (now `partial`) class body below.
  const partialHookLines: string[] = [];
  // Whether any operation references `currentUser`.  When true, we
  // pull in the Auth namespace alongside the existing usings so the
  // `User` type resolves; per-op signatures append a `User currentUser`
  // parameter (and the Mediator handler passes _currentUser.User).
  const anyOpUsesCurrentUser = operations.some(operationBodyUsesCurrentUser);
  // The `when` state gate (canCommand, criterion.md) rendered at the DOMAIN
  // method entry.  The Mediator command handler emits the same check post-load
  // so the HTTP answer (409 + problem envelope) is produced before the
  // aggregate is touched; this line is what makes the refusal a property of the
  // DOMAIN rather than of one transport, so a workflow step, saga cascade or
  // extern handler calling `aggregate.<Op>()` directly refuses too (M-T6.38).
  // A `when` that reads a repository (an in-app `exists`) is the handler's
  // alone: the domain has no repository, and phase ⑦ refuses an in-app call
  // to such an operation (`loom.exists-outside-query#guarded-call`).
  const whenGate = (op: (typeof operations)[number]): string | null =>
    op.when && !readsRepository(op.when)
      ? `        if (!(${renderCsExpr(op.when, renderCtx)})) throw new ${CS_NAME.DisallowedException}(${JSON.stringify(
          disallowedDetail(op.name, entity.name),
        )});`
      : null;
  for (const op of operations) {
    const usesUser = operationBodyUsesCurrentUser(op);
    // The leading `requires` gates are hoisted to the calling handler
    // (op-gates.ts) — the entity renders only what remains.
    const opBody = operationBody(op);
    const userParam = usesUser ? "User currentUser" : "";
    const baseParams = op.params
      .map((p) => `${renderCsType(p.type)} ${paramIdent(p.name)}`)
      .join(", ");
    const params = [baseParams, userParam].filter(Boolean).join(", ");
    if (op.extern) {
      // Extern op (extern (b)): a REAL method that runs the
      // preconditions, delegates the hand-written business decision to a
      // partial-method HOOK the aggregate OWNS (`<Op>Core`), then re-asserts
      // invariants.  The framework flow (load → preconditions → hook →
      // invariants → save) is unchanged; only *what the hook is* changed —
      // from an injected external holder of the entity to a member of the
      // aggregate, so it reaches its own `private` state natively (no setter
      // widening — S10 fixed by construction).  The hook is declared `private
      // partial`: an extended partial method whose MISSING implementation is a
      // COMPILE error (CS8795), never a silent no-op.  The user fills it in
      // the co-located scaffold-once `<Agg>.Extern.cs` partial
      // (`renderExternHookImpl`).
      const hookName = `${upperFirst(op.name)}Core`;
      const callArgs = [
        ...op.params.map((p) => paramIdent(p.name)),
        ...(usesUser ? ["currentUser"] : []),
      ].join(", ");
      const retType = op.returnType ? renderCsType(op.returnType) : "void";
      opLines.push(`    public ${retType} ${upperFirst(op.name)}(${params})`);
      opLines.push("    {");
      const externGate = whenGate(op);
      if (externGate) opLines.push(externGate);
      const body = renderCsStatements(opBody, renderCtx, {
        emitTrace,
        aggregate: entity.name,
        op: op.name,
        eventSourced,
        domainFloorCodes: true,
      });
      if (body.length > 0) opLines.push(body);
      if (op.returnType) {
        // A return-typed (exception-less) extern op returns the hook's tagged
        // value; the trailing AssertInvariants would be unreachable (mirrors
        // the regular return-typed op path).
        opLines.push(`        return ${hookName}(${callArgs});`);
      } else {
        opLines.push(`        ${hookName}(${callArgs});`);
        opLines.push(
          emitTrace ? `        ${assertName}("${op.name}");` : `        ${assertName}();`,
        );
      }
      opLines.push("    }");
      // The partial DECLARATION keeps the declared parameter spelling: it must
      // match the scaffold-once implementation (extern.ts `hookParams`) — a
      // differing name is CS8826 — and, body-less, it hides nothing.
      const hookParams = [
        op.params
          .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.binding(p.name)}`)
          .join(", "),
        userParam,
      ]
        .filter(Boolean)
        .join(", ");
      partialHookLines.push(`    // ${HOOK_CONTRACT_NOTE}`);
      partialHookLines.push(`    private partial ${retType} ${hookName}(${hookParams});`);
      opLines.push("");
      continue;
    }
    const visibility = op.visibility === "public" ? "public" : "private";
    // Exception-less return-typed op: the method returns its Domain union and
    // ends in `return` (so the trailing AssertInvariants would be unreachable —
    // skip it, mirroring the Hono producer).  Thread `returnUnion` so tagged
    // returns construct the variant records.
    const retUnion = operationReturnUnions?.get(op.name);
    const retType = op.returnType ? renderCsType(op.returnType) : "void";
    opLines.push(`    ${visibility} ${retType} ${upperFirst(op.name)}(${params})`);
    opLines.push("    {");
    const gate = whenGate(op);
    if (gate) opLines.push(gate);
    // Chunked (one string per statement) rather than the pre-joined
    // `renderCsStatements` here — `renderCsStatements` IS `chunks.join("\n")`
    // by construction, so `body` below is byte-identical either way, but the
    // per-chunk list lets us surface per-statement sub-regions to the caller
    // that owns the recorder + this file's final content (source-map).
    const opRenderCtx = retUnion ? { ...renderCtx, returnUnion: retUnion } : renderCtx;
    const rawChunks = renderCsStatementChunks(opBody, opRenderCtx, {
      emitTrace,
      aggregate: entity.name,
      op: op.name,
      eventSourced,
      domainFloorCodes: true,
    });
    // Weave enhanced `#line` directives BEFORE the join, so
    // `chunks`/`body`/`fragmentText` and the sub-region cursor walk below
    // all see the exact same (post-weave) text that lands in the file —
    // never post-process the joined `body`, that would desync
    // `content.indexOf(fragmentText)` in `SourceMapRecorder.fragment`.
    const woven = sourceTexts ? weaveLineDirectives(opBody, rawChunks, sourceTexts) : undefined;
    const chunks = woven?.chunks ?? rawChunks;
    const body = chunks.join("\n");
    if (opFragments && chunks.length > 0) {
      opFragments.push({
        fragmentText: body,
        subRegions: [
          // F-021 — the member's declaration region, so the `operation` header
          // line resolves to the body's first generated line, not `:1`.
          ...declarationSubRegion(
            op.origin,
            chunks,
            `${constructPrefix ?? entity.name}.${op.name}`,
          ),
          ...statementSubRegions(opBody, chunks, `${constructPrefix ?? entity.name}.${op.name}`),
        ],
      });
    }
    if (body.length > 0) opLines.push(body);
    if (woven?.wove) opLines.push("#line default");
    if (!op.returnType) {
      opLines.push(emitTrace ? `        ${assertName}("${op.name}");` : `        ${assertName}();`);
    }
    opLines.push("    }");
    opLines.push("");
  }

  // The extern write surface is NOT an injected `I<Agg>Mutator`: the
  // `<Op>Core` partial hooks (collected in `partialHookLines`) are MEMBERS of
  // the aggregate, so they reach its own `private` state natively and nothing
  // here widens a setter.  The hook declarations are appended to the class body
  // below.

  const pullEventsLines = isRoot
    ? [
        "    public IReadOnlyList<IDomainEvent> PullEvents()",
        "    {",
        "        var copy = _domainEvents.ToArray();",
        "        _domainEvents.Clear();",
        "        return copy;",
        "    }",
        "",
      ]
    : [];

  // Event-sourcing fold (appliers A2.2b): one `_Apply<Event>` method per
  // applier, a `_Apply(IDomainEvent)` dispatch (C# type-pattern switch over
  // the sealed event records), and a `_FromEvents` rehydrator that folds a
  // stream from an empty shell.  Root-only, event-sourced-only; the
  // repository calls `_FromEvents` on load and the record-and-apply `emit`
  // calls `_Apply`.
  const applierLines: string[] = [];
  if (isRoot && eventSourced && appliers.length > 0) {
    for (const ap of appliers) {
      applierLines.push(`    private void _Apply${ap.event}(${ap.event} ${paramIdent(ap.param)})`);
      applierLines.push("    {");
      const body = renderCsStatements(ap.statements, renderCtx, {
        emitTrace,
        aggregate: entity.name,
        op: `apply(${ap.event})`,
        eventSourced,
      });
      if (body.length > 0) applierLines.push(body);
      applierLines.push("    }");
      applierLines.push("");
    }
    applierLines.push("    private void _Apply(IDomainEvent ev)");
    applierLines.push("    {");
    applierLines.push("        switch (ev)");
    applierLines.push("        {");
    for (const ap of appliers) {
      applierLines.push(`            case ${ap.event} e: _Apply${ap.event}(e); break;`);
    }
    applierLines.push("        }");
    applierLines.push("    }");
    applierLines.push("");
    // The stream version this instance was folded to (M-T6.98) — the EXPECTED
    // version of its next append.  The event store continues from it and then
    // advances it, so a second handle loaded at the same version re-inserts a
    // version the first already wrote and loses the (stream_type, stream_id,
    // version) key — the RS-40 409 — instead of keeping a decision taken on a
    // stale fold.  Never on the wire.
    applierLines.push(
      "    /// <summary>Internal: the stream version this instance was folded to; the expected version of its next append.</summary>",
    );
    applierLines.push("    [System.Text.Json.Serialization.JsonIgnore]");
    applierLines.push("    public int _StreamVersion { get; set; }");
    applierLines.push("");
    // The stream's tenant is metadata of its stored events, not folded state:
    // the repository adopts it onto the `tenantOwned` properties after the fold
    // so the instance answers like a `tenantOwned` row.
    if (isRoot && isAgg(entity) && isTenantScopedStream(entity)) {
      applierLines.push(
        "    /// <summary>Internal: adopt the stream's tenant metadata (stored-event metadata, never an event payload).</summary>",
        `    internal void _AdoptStreamTenant(${STREAM_TENANT_METADATA.map((m) => `string? ${m.field}`).join(", ")})`,
        "    {",
        ...STREAM_TENANT_METADATA.map((m) => `        ${upperFirst(m.field)} = ${m.field}!;`),
        "    }",
        "",
      );
    }
    const folded = instanceLocal(entity.name);
    applierLines.push(
      `    public static ${entity.name} _FromEvents(${entity.name}Id id, IReadOnlyList<IDomainEvent> events)`,
    );
    applierLines.push("    {");
    applierLines.push(`        var ${folded} = new ${entity.name}();`);
    applierLines.push(`        ${folded}.Id = id;`);
    applierLines.push(`        foreach (var ev in events) ${folded}._Apply(ev);`);
    // A stream is gap-free from 1, so the folded count IS its head version.
    applierLines.push(`        ${folded}._StreamVersion = events.Count;`);
    applierLines.push(
      emitTrace
        ? `        ${folded}.${assertName}("<init>");`
        : `        ${folded}.${assertName}();`,
    );
    applierLines.push(`        return ${folded};`);
    applierLines.push("    }");
    applierLines.push("");
  }

  // Event-sourced construction (appliers A2.2b): the single `create`
  // action's emit-only body runs against a fresh empty shell via `_Init`,
  // where each `emit` records-and-folds the creation event.  Input is the
  // create action's params (the command shape).  Replaces the state-writing
  // public factory for event-sourced aggregates.
  const esLocal = instanceLocal(entity.name);
  const esCreateFactoryLines: string[] =
    isRoot && eventSourced && esCreate
      ? [
          `    public static ${entity.name} Create(${esCreate.params
            .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.binding(p.name)}`)
            .join(", ")})`,
          "    {",
          `        var ${esLocal} = new ${entity.name}();`,
          `        ${esLocal}.Id = new ${idClass}(${csNewIdValue(renderCtx.memberScope)});`,
          `        ${esLocal}._Init(${esCreate.params.map((p) => DOMAIN_NAMES.csharp.binding(p.name)).join(", ")});`,
          `        return ${esLocal};`,
          "    }",
          "",
          `    private void _Init(${esCreate.params
            .map((p) => `${renderCsType(p.type)} ${paramIdent(p.name)}`)
            .join(", ")})`,
          "    {",
          renderCsStatements(esCreate.statements, renderCtx, {
            emitTrace,
            aggregate: entity.name,
            op: esCreate.name,
            eventSourced,
          }),
          "    }",
          "",
        ]
      : [];

  // Per-invariant body.  Trace-off: the one-liner if-throw.  Trace-on:
  // bind the boolean to `__invariantHolds_<i>` so BOTH pass and fail outcomes
  // log (invariant_evaluated) before the conditional throw fires off
  // the same temp.  A GUARDED invariant logs ONLY when its guard
  // applies — the wrap sits inside `if (guard) { … }` so an
  // inapplicable invariant doesn't pollute the stream.  Op context
  // comes from the `__op` parameter on the trace-on AssertInvariants
  // signature.
  const invariantLines = entity.invariants.flatMap((inv, i) => {
    // A NAMED rule carries its wire code + pointer THROUGH the throw; an
    // unnamed one keeps the text-only throw with the generic text.
    const code = domainFloorCode(inv.message);
    const text = JSON.stringify(floorRuleText(inv));
    const params = code ? csRuleParams(inv, (e) => renderCsExpr(e, renderCtx)) : undefined;
    const thrown = code
      ? `throw new ${CS_NAME.DomainException}(${text}, DomainErrorKind.Invariant, ${JSON.stringify(code)}, ${JSON.stringify(domainFloorPointer(inv))}${params ? `, ${params}` : ""})`
      : `throw new ${CS_NAME.DomainException}(${text}, DomainErrorKind.Invariant)`;
    if (!emitTrace) {
      const check = inv.guard
        ? `if ((${renderCsExpr(inv.guard, renderCtx)}) && !(${renderCsExpr(inv.expr, renderCtx)}))`
        : `if (!(${renderCsExpr(inv.expr, renderCtx)}))`;
      return [`        ${check} ${thrown};`];
    }
    const ok = `__invariantHolds_${i}`;
    const traceCall = `${csDomainLog(renderCtx)}.LogTrace("{Event} aggregate={Aggregate} op={Op} expr={Expr} passed={Passed}", "invariant_evaluated", "${entity.name}", __op, ${JSON.stringify(inv.source)}, ${ok});`;
    if (inv.guard) {
      return [
        `        if (${renderCsExpr(inv.guard, renderCtx)})`,
        "        {",
        `            var ${ok} = (${renderCsExpr(inv.expr, renderCtx)});`,
        `            ${traceCall}`,
        `            if (!${ok}) ${thrown};`,
        "        }",
      ];
    }
    return [
      `        var ${ok} = (${renderCsExpr(inv.expr, renderCtx)});`,
      `        ${traceCall}`,
      `        if (!${ok}) ${thrown};`,
    ];
  });

  const stateLines: string[] = [];
  stateLines.push(`    public sealed class ${CS_STATE_HOLDER}`);
  stateLines.push("    {");
  stateLines.push(`        public ${idClass} Id { get; init; } = default!;`);
  if (!isRoot) {
    stateLines.push(`        public ${parentName}Id ParentId { get; init; } = default!;`);
  }
  for (const f of entity.fields) {
    stateLines.push(
      `        public ${renderCsType(f.type)} ${upperFirst(f.name)} { get; init; } = default!;`,
    );
  }
  // Co-located provenance lineage (provenance.md): the `<Field>Provenance`
  // property is `{ get; private set; }` on the entity, so a persistence adapter
  // that hydrates through `_Create(State)` (Dapper) rehydrates the current
  // lineage via a matching State slot.  Root-only (the property is root-only);
  // EF hydrates it through its own materializer, so this slot is inert there.
  for (const f of provFields) {
    stateLines.push(`        public ProvLineage? ${upperFirst(f.name)}Provenance { get; init; }`);
  }
  // Containment State slots.  A PART with its OWN nested containments accepts
  // those children as optional State slots (`new Shipment.State { …, Labels =
  // [...] }`); `_Create` seeds the collection so a cascade save writes them (EF
  // stamps the owned FK from graph position).  The ROOT'S own containments also
  // get slots — the Dapper relational repository hydrates a root's children
  // through `_Create` (EF instead loads them via navigation and never calls
  // `_Create` for the root, so the slots are inert on the EF path, exactly like
  // the provenance slots above).
  for (const c of entity.contains) {
    stateLines.push(
      c.collection
        ? `        public IReadOnlyList<${c.partName}>? ${upperFirst(c.name)} { get; init; }`
        : `        public ${c.partName}? ${upperFirst(c.name)} { get; init; }`,
    );
  }
  stateLines.push("    }");

  const instance = instanceLocal(entity.name);
  const createInternalLines: string[] = [];
  createInternalLines.push(
    `    public static ${entity.name} _Create(${CS_STATE_HOLDER} ${STATE_LOCAL})`,
  );
  createInternalLines.push("    {");
  createInternalLines.push(`        var ${instance} = new ${entity.name}();`);
  createInternalLines.push(`        ${instance}.Id = ${STATE_LOCAL}.Id;`);
  if (!isRoot) createInternalLines.push(`        ${instance}.ParentId = ${STATE_LOCAL}.ParentId;`);
  for (const f of entity.fields) {
    createInternalLines.push(
      `        ${instance}.${upperFirst(f.name)} = ${STATE_LOCAL}.${upperFirst(f.name)};`,
    );
  }
  // Rehydrate the co-located provenance lineage (see the State slot above).
  for (const f of provFields) {
    createInternalLines.push(
      `        ${instance}.${upperFirst(f.name)}Provenance = ${STATE_LOCAL}.${upperFirst(f.name)}Provenance;`,
    );
  }
  // Seed containment children supplied at construction into the owned
  // collections.  Null-guarded, so a caller that omits the slot (EF's root
  // navigation load, or a part with no nested containments) is byte-identical;
  // only the Dapper relational repository fills these on a root `_Create`.
  for (const c of entity.contains) {
    createInternalLines.push(
      c.collection
        ? `        if (${STATE_LOCAL}.${upperFirst(c.name)} != null) ${instance}._${c.name}.AddRange(${STATE_LOCAL}.${upperFirst(c.name)});`
        : `        if (${STATE_LOCAL}.${upperFirst(c.name)} != null) ${instance}.${upperFirst(c.name)} = ${STATE_LOCAL}.${upperFirst(c.name)};`,
    );
  }
  // Hydration path — repository's _Create.  Under --trace, label as
  // `"<init>"` so the invariant_evaluated lines for ctor / hydration
  // runs are distinguishable from in-operation evaluations.
  createInternalLines.push(
    emitTrace
      ? `        ${instance}.${assertName}("<init>");`
      : `        ${instance}.${assertName}();`,
  );
  createInternalLines.push(`        return ${instance};`);
  createInternalLines.push("    }");

  // Public `Create(...)` factory gated on constructibility — a
  // non-constructible aggregate exposes no public factory; it is
  // reconstructed only via `_Create` (hydration).  Assigns each create-input
  // field from its positional param.
  // A declared default is a CONSTRUCTION rule, so the factory materializes it
  // and the caller may omit the argument.  Server-sourced defaults (`now()`,
  // `currentUser.*`) keep their existing path — the wire treats those as
  // server-supplied rather than as defaults.
  const csFactoryDefault = (f: FieldIR): string | undefined => {
    if (isRequiredCreateInput(f)) return undefined;
    const omission = createOmissionValue(f);
    if (omission.kind === "default") {
      return isServerSourcedDefault(omission.expr)
        ? undefined
        : renderCsExpr(omission.expr, renderCtx);
    }
    if (omission.kind === "false") return "false";
    // A non-nullable collection materializes as the empty collection; the
    // target type (the field's `List<T>`) infers the element type.
    if (omission.kind === "empty-collection") return "[]";
    return undefined; // plain optional — already nullable
  };
  const pubLocal = instanceLocal(entity.name);
  const createAssignments = createInputFieldList.map((f) => {
    const dflt = csFactoryDefault(f);
    // `??`, not a truthiness test: an explicit 0/""/false must survive.
    // A value-object list is element-copied (`vo-collection-copy.ts`): the
    // caller may hand over another aggregate's loaded, EF-tracked instances.
    const arg = DOMAIN_NAMES.csharp.binding(f.name);
    const voList = isVoList(f.type);
    const copied = voList
      ? `${arg}${dflt === undefined && !f.optional && f.type.kind !== "optional" ? "" : "?"}.Select(__vo => __vo with { }).ToList()`
      : arg;
    return `        ${pubLocal}.${upperFirst(f.name)} = ${dflt === undefined ? copied : `${copied} ?? ${dflt}`};`;
  });
  // Server-seeded literal defaults (RS-11): fields outside the create-input set
  // (`token`/`protected`/`stamped`/`internal`) whose default is a construction-time
  // constant — the `versioned` capability's `token version: int = 1` is the
  // canonical case.  Without this the field falls to the CLR zero and the ORM
  // writes it into the INSERT, so a created `versioned` aggregate reads back at
  // version 0 (the DB column `DEFAULT 1` never fires).  Seeding it in the
  // factory is persistence-agnostic (EF, Dapper, and document rebuild all flow
  // through `Create`).  `money` counts: the seed is a factory-body STATEMENT,
  // not a record-parameter default, so `renderCsExpr`'s `2.50m` is legal here
  // (CS1736 constrains the wire DTO, not this).
  const createDefaultSeeds = isAgg(entity)
    ? [
        ...constructionSeededFields(
          entity.fields,
          new Set(createInputFieldList.map((f) => f.name)),
        ).map(
          (f) =>
            `        ${pubLocal}.${upperFirst(f.name)} = ${renderCsExpr(f.default, renderCtx)};`,
        ),
        // A server-owned field with no default (`protected openedAt: datetime`)
        // takes the shared language-defined seed — the value node and python
        // name too.  Left to the CLR default it read back as 0001-01-01, and a
        // `string` / list one went in as NULL (500).
        ...serverSeededFields(entity).map(
          ({ field, seed }) =>
            `        ${pubLocal}.${upperFirst(field.name)} = ${csServerInitSeed(seed, field.type)};`,
        ),
      ]
    : [];
  // A field a narrowed `create(…)` leaves out with no declared default is a
  // bare `bool` or a collection (`loom.create-param-required-omitted` refuses
  // the rest); the CLR leaves a `List<T>` null, so seed its omission value.
  const createInputNames = new Set(createInputFieldList.map((f) => f.name));
  const createNarrowedSeeds = isAgg(entity)
    ? forCreateInput(entity.fields)
        .filter((f) => !createInputNames.has(f.name) && f.default === undefined)
        .flatMap((f) => {
          const v = csFactoryDefault(f);
          return v === undefined ? [] : [`        ${pubLocal}.${upperFirst(f.name)} = ${v};`];
        })
    : [];
  const createBody = isAgg(entity) ? createBodyStatements(entity) : [];
  const createParams = isAgg(entity) ? createBodyParams(entity) : [];
  const createPublicLines =
    isRoot && isAgg(entity) && hasCreate(entity) && !eventSourced
      ? [
          // Defaultable parameters must TRAIL the required ones (CS1737: "an
          // optional parameter cannot precede a required parameter").  A stable
          // partition, not a sort, so declared order is preserved within each
          // group; the handler calls by name, so the reorder is invisible.
          `    public static ${entity.name} Create(${[
            ...createInputFieldList.filter((f) => csFactoryDefault(f) === undefined),
            ...createInputFieldList.filter((f) => csFactoryDefault(f) !== undefined),
          ]
            .map((f) => {
              const dflt = csFactoryDefault(f);
              if (dflt === undefined)
                return `${renderCsType(f.type)} ${DOMAIN_NAMES.csharp.binding(f.name)}`;
              // `T? x = null` rather than `T x = <default>`: a C# optional
              // parameter default must be a compile-time constant, which a
              // rendered default expression (a VO ctor, an enum member, a
              // decimal) need not be.  The body applies it instead.
              const t = renderCsType(f.type);
              return `${t.endsWith("?") ? t : `${t}?`} ${DOMAIN_NAMES.csharp.binding(f.name)} = null`;
            })
            .join(", ")})`,
          "    {",
          `        var ${pubLocal} = new ${entity.name}();`,
          `        ${pubLocal}.Id = new ${idClass}(${csNewIdValue(renderCtx.memberScope)});`,
          ...createAssignments,
          ...createDefaultSeeds,
          ...createNarrowedSeeds,
          // Public Create factory — same "<init>" label as the hydration path.
          emitTrace
            ? `        ${pubLocal}.${assertName}("<init>");`
            : `        ${pubLocal}.${assertName}();`,
          // The create body (`createBodyStatements`) runs against the
          // constructed instance, exactly like an operation body: params as
          // locals, unlisted fields already at their declared defaults.
          ...(createBody.length > 0
            ? [
                `        ${pubLocal}._CreateBody(${createParams.map((p) => DOMAIN_NAMES.csharp.binding(p.name)).join(", ")});`,
              ]
            : []),
          `        return ${pubLocal};`,
          "    }",
          ...(createBody.length > 0
            ? [
                "",
                `    private void _CreateBody(${createParams
                  .map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.binding(p.name)}`)
                  .join(", ")})`,
                "    {",
                renderCsStatements(createBody, renderCtx, {
                  emitTrace,
                  aggregate: entity.name,
                  op: "create",
                  eventSourced,
                  domainFloorCodes: true,
                }),
                "    }",
              ]
            : []),
        ]
      : [];

  // Document-shape (shape: document) round-trip mapping.  Emitted
  // ONLY for entities inside a document aggregate.  Both methods live
  // on the entity class so they can reach private setters + the
  // `_<containment>` backing lists; the repository calls them across
  // the same assembly via `internal`.  `ToSnapshot` copies state out;
  // `FromSnapshot` rebuilds it (running AssertInvariants once, AFTER
  // the contained parts are rehydrated, so part-dependent invariants
  // see the full tree — unlike `_Create`, which only knows fields).
  // A DOCUMENT root persists as one jsonb column, so it is never an EF-tracked
  // entity with mapped stamp COLUMNS — the AuditableInterceptor's
  // `Entry(e).Property(x => x.TenantId)` write has nothing to bind to and the
  // `tenantOwned` onCreate stamps never ran.  The row was written with an EMPTY
  // TenantId and became invisible to every principal including its creator.
  // Emit the stamps as an explicit method the document repository calls on its
  // INSERT branch (mirroring node's `stampInsert` and python's
  // `_stamp_on_create`); the update branch must NOT re-stamp, since the whole
  // blob is rewritten from the rehydrated aggregate, which already carries them.
  const docCreateStamps =
    isRoot && (document || (isAgg(entity) && isTenantScopedStream(entity))) && isAgg(entity)
      ? csClaimStampsFor(entity, "create")
      : [];
  const docStampLines =
    docCreateStamps.length > 0
      ? [
          "    /// <summary>Applies the `onCreate` claim stamps from the ambient",
          "    /// principal.  Called by the document repository on INSERT only —",
          "    /// a jsonb aggregate is not EF-tracked, so the AuditableInterceptor",
          "    /// never sees it.  A principal-less save (seed / system) is a no-op,",
          "    /// matching the interceptor's null-safe behaviour.</summary>",
          "    internal void _StampOnCreate()",
          "    {",
          `        var currentUser = ${csProjectType("RequestContext", `${ROLE_ROOT.Domain}.Common`, renderCtx.memberScope)}.Current?.CurrentUser;`,
          "        if (currentUser == null) return;",
          ...docCreateStamps.map(
            (st) => `        ${upperFirst(st.field)} = ${renderCsExpr(st.value, renderCtx)};`,
          ),
          "    }",
          "",
        ]
      : [];

  const snapshotLines: string[] = [];
  if (document) {
    const toInit: string[] = [];
    toInit.push("            Id = Id,");
    if (!isRoot) toInit.push("            ParentId = ParentId,");
    for (const f of entity.fields) {
      toInit.push(`            ${upperFirst(f.name)} = ${upperFirst(f.name)},`);
    }
    for (const c of entity.contains) {
      toInit.push(
        c.collection
          ? `            ${upperFirst(c.name)} = _${c.name}.Select(__x => __x.ToSnapshot()).ToList(),`
          : `            ${upperFirst(c.name)} = ${upperFirst(c.name)}.ToSnapshot(),`,
      );
    }
    snapshotLines.push(
      `    internal ${entity.name}Snapshot ToSnapshot()`,
      "    {",
      `        return new ${entity.name}Snapshot`,
      "        {",
      ...toInit,
      "        };",
      "    }",
      "",
      `    internal static ${entity.name} FromSnapshot(${entity.name}Snapshot snapshot)`,
      "    {",
      `        var ${instance} = new ${entity.name}();`,
      `        ${instance}.Id = snapshot.Id;`,
    );
    if (!isRoot) snapshotLines.push(`        ${instance}.ParentId = snapshot.ParentId;`);
    for (const f of entity.fields) {
      snapshotLines.push(
        `        ${instance}.${upperFirst(f.name)} = snapshot.${upperFirst(f.name)};`,
      );
    }
    for (const c of entity.contains) {
      if (c.collection) {
        snapshotLines.push(
          `        foreach (var __it in snapshot.${upperFirst(c.name)}) ${instance}._${c.name}.Add(${c.partName}.FromSnapshot(__it));`,
        );
      } else {
        snapshotLines.push(
          `        ${instance}.${upperFirst(c.name)} = ${c.partName}.FromSnapshot(snapshot.${upperFirst(c.name)});`,
        );
      }
    }
    snapshotLines.push(
      emitTrace
        ? `        ${instance}.${assertName}("<init>");`
        : `        ${instance}.${assertName}();`,
      `        return ${instance};`,
      "    }",
    );
  }

  const extraUsings = sortedCsUsings(usings);
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      ...extraUsings,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Events;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      anyOpUsesCurrentUser ? `using ${ns}.Auth;` : null,
      // A concrete TPC subtype lives in its own `Domain.<Plural>` namespace
      // and inherits the abstract base from `Domain.<BasePlural>`.
      superType ? `using ${ns}.${ROLE_ROOT.Domain}.${plural(superType.name)};` : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Domain}.${plural(rootName)};`,
      "",
      // Extern (b): an aggregate with an extern op is `partial` so the
      // user's co-located scaffold-once file can supply the implementing half
      // of each `<Op>Core` hook.
      `public sealed ${isRoot && hasExtern ? "partial " : ""}class ${entity.name}${
        superType ? ` : ${superType.name}` : ""
      }`,
      "{",
      ...propLines,
      ...eventBlock,
      ...provBlock,
      ...(isRoot ? [] : [""]),
      ...ctorLines,
      "",
      ...derivedLines,
      ...fnLines,
      ...opLines,
      ...partialHookLines,
      "",
      ...pullEventsLines,
      `    private void ${assertName}(${emitTrace ? 'string __op = "<init>"' : ""})`,
      "    {",
      // When no invariants are declared the body is empty, which trips CA1822
      // ("can be marked as static").  AssertInvariants is intentionally kept
      // on the instance because it is called via `e.AssertInvariants()` from
      // the event-sourcing applier (line ~295) where `e` is an instance.  Emit
      // a `this` discard so the analyzer sees the method as instance-bound.
      ...(invariantLines.length === 0 ? ["        _ = this;"] : invariantLines),
      "    }",
      "",
      ...stateLines,
      "",
      ...createInternalLines,
      ...createPublicLines,
      ...(applierLines.length > 0 ? ["", ...applierLines] : []),
      ...esCreateFactoryLines,
      ...(docStampLines.length > 0 ? ["", ...docStampLines] : []),
      ...(snapshotLines.length > 0 ? ["", ...snapshotLines] : []),
      "}",
    ) + "\n"
  );
}

/** The abstract TPC base class (aggregate-inheritance.md, `ownTable`).
 *
 *  An abstract `ownTable` base has no table and is never instantiated; each
 *  concrete subtype is a standalone EF entity carrying the merged base + own
 *  fields.  This emits the shared C# base the concretes inherit so the
 *  polymorphic reader can return `IReadOnlyList<<Base>>`.  It declares the
 *  base's fields with `internal set` accessors (the concrete's hydration —
 *  ctor / `_Create` / `Create` — assigns them across the same assembly) plus
 *  any base-declared `derived` getters.
 *
 *  Identity stays per-concrete (each concrete keeps its own strongly-typed
 *  `<Concrete>Id`), so the base declares no `Id`; EF maps each concrete
 *  standalone via `modelBuilder.Ignore<<Base>>()` (the base is excluded from
 *  the model, its properties flatten onto each concrete's own table). */
export function renderAbstractBaseEntity(
  base: EnrichedAggregateIR,
  ns: string,
  /** TPH (`sharedTable`): the base is a *mapped* abstract entity that owns
   *  the single shared-table primary key, so it declares `Id` (concretes
   *  inherit it).  TPC (`ownTable`, the default): the base is Id-less and
   *  excluded from the EF model via `Ignore<Base>()`. */
  options: { tph?: boolean } = {},
): string {
  // TPC bases own no typed `Id` (each concrete carries its own strongly-typed
  // id); a base derived body that reads `id` must go through the boxed accessor
  // the concretes override (`IdBoxed`).  TPH bases own the shared typed `Id`.
  const memberScope = csMemberScope(typeMemberNames(base), ns);
  const renderCtx = options.tph
    ? { thisName: "this", agg: base, memberScope }
    : { thisName: "this", agg: base, idAccessor: "IdBoxed", memberScope };
  const usings = new Set<string>();
  for (const d of base.derived) collectCsExprUsings(d.expr, usings, ns);
  // A `File` field's type is the shared `FileRef` record in Domain.Common (M-T1.2)
  // — the base header (unlike the concrete one) does not import it unconditionally.
  if (base.fields.some((f) => typeIsFile(f.type))) usings.add(`${ns}.${ROLE_ROOT.Domain}.Common`);
  // A TPH base owns the shared `Id`; the concretes inherit it.  `internal set`
  // matches the field accessors so hydration (`_Create` / `Create`) assigns it
  // across the same assembly.  A TPC base owns no table/identity; it exposes a
  // boxed `IdBoxed` accessor each concrete overrides so base derived members
  // (e.g. the synthesized `inspect`) can read the concrete's id polymorphically.
  const idLines = options.tph
    ? [`    public ${base.name}Id Id { get; internal set; } = default!;`]
    : [`    public abstract object IdBoxed { get; }`];
  const propLines = base.fields.map((f) => {
    // Optional fields default to null on their own — emitting `= default`
    // explicitly trips CA1805 ("redundant initialization to default").
    // Non-optional reference types still need the null-forgiving `= default!`
    // so the non-null analyzer accepts the auto-property declaration.
    const def = f.optional ? "" : " = default!;";
    return `    public ${renderCsType(f.type)} ${upperFirst(f.name)} { get; internal set; }${def}`;
  });
  const derivedLines = base.derived.map(
    (d) =>
      `    public ${renderCsType(d.type)} ${upperFirst(d.name)} => ${renderCsExpr(d.expr, renderCtx)};`,
  );
  const extraUsings = sortedCsUsings(usings);
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      ...extraUsings,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Domain}.${plural(base.name)};`,
      "",
      ...(options.tph
        ? [
            `// Abstract TPH base — the whole hierarchy maps to one table named`,
            `// for this base; it owns the shared Id + a 'kind' discriminator.`,
            `// Each concrete subtype is a derived EF entity sharing this table.`,
          ]
        : [
            `// Abstract TPC base — never instantiated; each concrete subtype is its`,
            `// own EF entity/table.  Excluded from the EF model via Ignore<${base.name}>().`,
          ]),
      `public abstract class ${base.name}`,
      "{",
      ...idLines,
      ...propLines,
      ...(derivedLines.length > 0 ? ["", ...derivedLines] : []),
      "}",
    ) + "\n"
  );
}

/** The C# spelling of a shared server-init seed kind
 *  (`src/ir/util/server-init-seed.ts`) for a field of type `t`. */
function csServerInitSeed(seed: ServerInitSeed, t: TypeIR): string {
  const name = t.kind === "primitive" ? t.name : "";
  switch (seed) {
    case "now":
      return `${CS_NAME.DateTime}.UtcNow`;
    case "zero":
      return name === "decimal" ? "0m" : name === "long" ? "0L" : "0";
    case "false":
      return "false";
    case "empty-string":
      return '""';
    case "empty-collection":
      return "new()";
  }
}
