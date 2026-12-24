import { streamTenancyFor } from "../../../ir/enrich/stream-tenancy.js";
import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { clientSortTieBreak, domainFindShape, foldedEventNames } from "../../../ir/plan/index.js";
import {
  readFilterRestrictions,
  rowScopeRestrictions,
  rowScopeWriteGuard,
} from "../../../ir/plan/row-scope.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  AssociationIR,
  EnrichedAggregateIR,
  ExprIR,
  FindIR,
  ParamIR,
  RepositoryIR,
  RetrievalIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import type { AggPool } from "../../../ir/util/inheritance.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { eventsCarryRowTenant, isDenyFilter } from "../../../ir/util/tenant-stance.js";
import { lines } from "../../../util/code-builder.js";
import { plural } from "../../../util/naming.js";
import { ROW_VERSION_PASCAL } from "../../../util/row-version.js";
import { csNsRef, csUsing } from "../../_imports/dotnet.js";
import { renderDotnetLogCall } from "../../_obs/render-dotnet.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { collidingNamesOfAggregate, csTaskType, taskInScopeOfAggregate } from "../bcl-collision.js";
import { CS_NAME } from "../cs-symbols.js";
import { efReadSource, efWriteSet } from "../ef-read-source.js";
import { inMemoryOrderByClauseFor, renderCsOrderTerms } from "../find-emit.js";
import { csFindMethodName } from "../find-method-name.js";
import { ROLE_ROOT } from "../layout.js";
import { csLocalNamer, csReadOwnParams } from "../local-names.js";
import {
  AMBIENT_CURRENT_USER,
  csSortComparer,
  csValueTypeForId,
  renderCsExpr,
  renderCsType,
} from "../render-expr.js";
import {
  retrievalRepositoryWhere,
  retrievalWhereInRepository,
  specClassName,
} from "../spec-emit.js";
import { csSentence } from "../wire-policy-cs.js";
import { documentFindCapFilter } from "./document-cap-filter.js";
import { EF_GUARD_COMMIT, EF_GUARD_TX, efGuardLines } from "./ef-save-precondition.js";
import { bypassableFilterNames, hasNonBypassableFilter, queryFilterNames } from "./efcore.js";
import { csClaimStampsFor } from "./entity.js";
import {
  eventDbSetName,
  eventRecordClass,
  recordDurableLines,
  rowDispatchLines,
  rowOriginDeclLines,
  streamCaptureLines,
  streamOriginFrameLines,
  streamScopePredicate,
  streamScopeWhere,
} from "./event-store.js";
import { joinDbSetName, joinEntityName, joinFkPropName } from "./join-entities.js";
import { efRefAdmissionLines } from "./ref-admission.js";
import {
  deleteInterfaceLines,
  deleteParamsCs,
  handleDeleteOverloadLines,
  handleSaveOverloadLines,
  saveInterfaceLines,
  saveParamsCs,
} from "./version-check-cs.js";

const N = DOMAIN_NAMES.csharp;

/** Ardalis' `IQueryable.WithSpecification` extension (a retrieval run). */
const ARDALIS_EF = csNsRef("Ardalis.Specification.EntityFrameworkCore");

/** The locals an EF relational `find` method (plain + paged) declares for
 *  itself — each yields to a same-named find param. */
const EF_FIND_LOCALS = [
  "offset",
  "sortColumn",
  "total",
  "totalPages",
  "ordered",
  "items",
  "result",
];

// Repository interface (Domain layer) + EF-backed implementation
// (Infrastructure layer).  Both surfaces own a `GetByIdAsync` /
// `SaveAsync` plus one method per DSL `find`.  A find whose `where`
// references `currentUser` gets a trailing
// `User currentUser` parameter that the closure-captured filter
// expression reads from.

export function renderRepositoryInterface(
  agg: AggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  retrievals: RetrievalIR[] = [],
  /** The strongly-typed id class this aggregate's key uses.  Defaults to the
   *  aggregate's own `<Agg>Id`; a TPH (`sharedTable`) concrete passes its base's
   *  `<Base>Id` (the shared single-table key it inherits). */
  idClass: string = `${agg.name}Id`,
  /** True when some workflow / handler body drops a tentative change to this
   *  aggregate (`discardedAggregates`): the interface then carries `Discard`. */
  discards = false,
): string {
  // Union-returning finds (P4c) reach the Domain repository as their optional
  // twin (single-row select returning `Agg?`); the Application query handler
  // owns the union mapping, so the Domain layer never names the Response-side
  // union type.  A `T envelope` return is unwrapped to `T` in the same step
  // (M-T6.57 — the carrier is a single-row find).  See `domainFindShape` in
  // find-emit.ts.
  // A type named `Task` in this aggregate's own namespace (the one this file
  // DECLARES) beats the implicit `global using System.Threading.Tasks`, so a
  // bare `Task` return here would silently mean the DOMAIN type — which is what
  // made `ITaskRepository.SaveAsync` disagree with its impl (CS0535/CS0738).
  // `Task<…>` is unaffected: a non-generic type cannot bind a type argument.
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const finds = (repo?.finds ?? []).map((f) => domainFindShape(f, agg.name));
  const anyFindUsesUser = finds.some(findUsesCurrentUser);
  const anyFindIsPaged = finds.some((f) => pagedReturn(f.returnType));
  const findLines = finds.map((f) => {
    const usesUser = findUsesCurrentUser(f);
    const pageExtra = pagedReturn(f.returnType)
      ? ["int page", "int pageSize", "string sort", "string dir"]
      : [];
    return [
      `    Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParamsWithCt(f.params, usesUser, pageExtra)});`,
    ];
  });
  // `<Query>Async(args, page?, cancellationToken)` per context retrieval (retrieval.md).
  const retrievalLines = retrievals.map((r) => [
    `    Task<IReadOnlyList<${agg.name}>> ${N.type(r.name)}Async(${renderRetrievalParamsWithCt(r.params)});`,
  ]);
  return (
    lines(
      "// Auto-generated.",
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      // An enum-typed find/retrieval param (`ByStatus(status: Status)`) names a
      // `Domain.Enums` type in the interface signature; the concrete repository
      // already imports it unconditionally, so mirror that here.
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      // `Domain.Common` carries `Paged<T>` (paged finds) AND `FilterBypass`
      // (the `ignoring`-clause bypass param on every `<Query>Async`).
      anyFindIsPaged || retrievals.length > 0 ? `using ${ns}.${ROLE_ROOT.Domain}.Common;` : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      "",
      `public interface I${agg.name}Repository`,
      "{",
      `    Task<${agg.name}?> GetByIdAsync(${idClass} id, CancellationToken cancellationToken = default);`,
      // Command-load path (authorization): a write-scope-narrowed
      // GetById the mutation handlers load through.  Only when the aggregate's
      // write scope is narrower than its read scope.
      ...(rowScopeWriteGuard(agg)
        ? [
            `    Task<${agg.name}?> GetByIdForWriteAsync(${idClass} id, CancellationToken cancellationToken = default);`,
          ]
        : []),
      `    Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${idClass}> ids, CancellationToken cancellationToken = default);`,
      ...saveInterfaceLines(agg, bclTask),
      // Hard delete — only when the aggregate has a canonical `destroy`
      // (declared or via `crud`); keeps plain repos unchanged.
      ...(canonicalDestroy(agg) ? deleteInterfaceLines(agg, bclTask) : []),
      // Drop a loaded aggregate's unsaved changes, so no later flush writes
      // them.  A store that writes only on `SaveAsync` has nothing to drop,
      // hence the no-op default; the EF impl detaches the tracked graph.
      ...(discards
        ? [
            "    /// <summary>Drop the unsaved changes of a loaded aggregate: nothing writes them later.</summary>",
            `    void Discard(${agg.name} aggregate) { }`,
          ]
        : []),
      ...findLines.flat(),
      ...retrievalLines.flat(),
      "}",
    ) + "\n"
  );
}

export function renderRepositoryImpl(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  /** The context's aggregate pool — resolves this aggregate's EF named-filter
   *  identity, which is TPH-dependent (`queryFilterNames`). */
  pool: AggPool,
  findBodies: Array<{
    name: string;
    ignoreClause: string;
    filterClause: string;
    orderClause?: string;
    projectionClause: string;
  }>,
  options?: {
    /** Extra namespaces find-filter expressions reach into (e.g.
     *  `System.Text.RegularExpressions` when a filter uses
     *  `.matches(...)`).  Spliced into the file's using block. */
    extraUsings?: readonly string[];
    /** True when --trace is in effect — brackets the EF
     *  SaveChangesAsync with tx_begin / tx_commit / tx_rollback. */
    emitTrace?: boolean;
    /** Emit `Discard` (see `renderRepositoryInterface`'s `discards`). */
    discards?: boolean;
    /** Context retrievals targeting this aggregate + their LINQ body
     *  fragments — emit a `<Query>Async` method each. */
    retrievals?: RetrievalIR[];
    retrievalBodies?: Array<{ name: string; whereClause: string; orderByClause: string }>;
    /** Strongly-typed id class for this aggregate's key (default `<Agg>Id`); a
     *  TPH concrete passes its base's `<Base>Id` (the shared inherited key). */
    idClass?: string;
    /** True when this is a `shape: embedded` aggregate: its reference
     *  collections (`X id[]`) fold into a JSONB column on the root row
     *  (mapped by `<Agg>Configuration` via a value-converter), NOT a join
     *  table — so EF round-trips the `List<TargetId>` property automatically
     *  and the repository emits NO join-table load/save sync (nor the
     *  `JoinTables` using). */
    embedded?: boolean;
  },
): string {
  // A type named `Task` reached through this file's `using <ns>.Domain.<Plural>;`
  // is CS0104-ambiguous with the implicit `System.Threading.Tasks.Task`. The
  // alias below binds the bare name to the DOMAIN type (a file-scoped alias
  // outranks a wildcard import, and being non-generic it leaves `Task<…>` alone),
  // so every `${agg.name}` reference resolves; the NON-GENERIC async returns are
  // spelled through `bclTask` instead. Both are no-ops without a collision, so
  // output stays byte-identical.
  // Alias EVERY colliding name in scope (general — `Type`, `Stream`, `Queue`,
  // … all need it); qualify non-generic returns only for `Task` (the sole name
  // the emitter also uses as a return type).
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const domainAliases = collidingNamesOfAggregate(agg).map(
    (n) => `using ${n} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${n};`,
  );
  const emitTrace = !!options?.emitTrace;
  const idClass = options?.idClass ?? `${agg.name}Id`;
  // Union-returning finds (P4c) reach the Domain repository as their optional
  // twin (single-row select returning `Agg?`); the Application query handler
  // owns the union mapping, so the Domain layer never names the Response-side
  // union type.  A `T envelope` return is unwrapped to `T` in the same step
  // (M-T6.57 — the carrier is a single-row find).  See `domainFindShape` in
  // find-emit.ts.
  const finds = (repo?.finds ?? []).map((f) => domainFindShape(f, agg.name));
  const anyFindUsesUser = finds.some(findUsesCurrentUser);
  // A TPH concrete reads from its root (`Vehicles.OfType<Car>()`) and writes
  // through the root's set — see ef-read-source.ts.
  const readSet = efReadSource(agg, pool);
  const writeSet = efWriteSet(agg, pool);
  // Embedded aggregates persist their reference collections as a JSONB column
  // on the root (EF maps the `List<TargetId>` property directly), so there are
  // no join tables to load/save — drop the associations for join-sync purposes.
  const associations = options?.embedded ? [] : agg.associations;
  // Reference-collection (`Id<T>[]`) load + save lines.  Each
  // association is a separate `_db.<JoinDbSet>` whose rows are
  // explicitly queried/inserted/deleted by the repository — we don't
  // model the join as an EF navigation, so the patterns mirror the
  // TS/Hono Drizzle implementation line-for-line (see
  // src/generator/typescript/repository-builder.ts).
  const loadByIdLines = buildLoadByIdLines(associations);
  const loadManyByIdsLines = buildLoadManyByIdsLines(agg.name, readSet, associations);
  // A find returning aggregates hydrates their reference collections (`X id[]`
  // join rows) the way `GetByIdAsync` / `FindManyByIdsAsync` do.  Without it the
  // collection stayed null on every find — the paged `all` included — and the
  // query handler's `d.Tags.Select(…)` threw (500).  A criterion runner
  // (`<Query>Async`) returns aggregates too, so it hydrates the same
  // way.  Emitted only when a read needs it, so the helper is never unused.
  const findsHydrate =
    associations.length > 0 &&
    ((options?.retrievals ?? []).length > 0 ||
      finds.some(
        (f) =>
          !!pagedReturn(f.returnType) ||
          hydrateFindResultLine(f.returnType, agg.name, "r").length > 0,
      ));
  const saveDiffSyncLines = buildSaveDiffSyncLines(associations);
  // Optimistic concurrency (`versioned`): on an UPDATE (the entity is tracked,
  // not freshly added), guard the write on the loaded version — overridden by
  // the client's `If-Match` expected version when supplied (ambient
  // RequestContext, populated by RequestContextMiddleware) — and bump it.  EF's
  // native concurrency token (efcore.ts `IsConcurrencyToken()`) turns that into
  // `UPDATE ... SET version = @next WHERE id = @id AND version = @expected`; a
  // zero-row result raises DbUpdateConcurrencyException, which the
  // DomainExceptionFilter maps to 409.  Not applied to INSERTs (a new row keeps
  // its seeded version).  Empty (byte-identical) for a non-versioned aggregate.
  const versionGuardLines = rowVersionGuarded(agg)
    ? [
        "        if (__entry.State != EntityState.Added && __entry.State != EntityState.Detached)",
        "        {",
        `            var __versionProperty = __entry.Property(x => x.${ROW_VERSION_PASCAL});`,
        "            if (expectedVersion.HasValue) __versionProperty.OriginalValue = expectedVersion.Value;",
        "            __versionProperty.CurrentValue = __versionProperty.OriginalValue + 1;",
        "        }",
      ]
    : [];
  // Save-time preconditions (the plan fact, `ir/plan/save-preconditions.ts`):
  // an UPDATE of a row already in the store is guarded by a lock-and-check
  // statement in the save's own transaction, before `SaveChanges` stamps or
  // writes anything.  An insert is never guarded.  Empty (byte-identical) for
  // an aggregate with no save-time precondition.
  const guardedUpdate = efGuardLines(agg, "update", "aggregate", "            ");
  const savePreconditionLines =
    guardedUpdate.length > 0
      ? [
          `        ${EF_GUARD_TX}`,
          "        if (__entry.State != EntityState.Added && __entry.State != EntityState.Detached)",
          "        {",
          ...guardedUpdate,
          "        }",
        ]
      : [];
  const guardedDelete = efGuardLines(agg, "delete", "aggregate", "        ");
  const savePreconditionCommit = guardedUpdate.length > 0 ? [`        ${EF_GUARD_COMMIT}`] : [];
  // Provenance flush (provenance.md): drain the per-write lineage buffer and
  // stage one provenance_records row per write.  Added to the same scoped
  // AppDbContext as the aggregate change, BEFORE SaveChangesAsync, so the
  // history commits atomically with the state (the .NET mirror of the Hono
  // transactional `drainProv()` insert).  Empty (byte-identical) when the
  // aggregate has no `provenanced` fields.
  const provFlushLines = agg.fields.some((f) => f.provenanced)
    ? [
        "        var __prov = aggregate.DrainProv();",
        "        foreach (var __lin in __prov)",
        "        {",
        "            _db.ProvenanceRecords.Add(new ProvenanceRecord",
        "            {",
        "                TraceId = Guid.NewGuid().ToString(),",
        "                SnapshotId = __lin.SnapshotId,",
        "                TargetType = __lin.Target.Type,",
        "                Field = __lin.Target.Field,",
        "                Inputs = System.Text.Json.JsonSerializer.Serialize(__lin.Inputs, ProvJson.Options),",
        "                ComputedValue = System.Text.Json.JsonSerializer.Serialize(__lin.ComputedValue, ProvJson.Options),",
        `                At = ${CS_NAME.DateTime}.UtcNow,`,
        `                CorrelationId = ${CS_NAME.RequestContext}.Current?.CorrelationId,`,
        `                ScopeId = ${CS_NAME.RequestContext}.Current?.ScopeId,`,
        `                ActorId = ${CS_NAME.RequestContext}.Current?.ActorId,`,
        `                ParentId = ${CS_NAME.RequestContext}.Current?.ParentId,`,
        "            });",
        "        }",
        "        if (__prov.Count > 0)",
        "        {",
        `            ${renderDotnetLogCall("provenanceRecorded", [
          { name: "aggregate", valueExpr: JSON.stringify(agg.name) },
          { name: "count", valueExpr: "__prov.Count" },
        ])}`,
        "        }",
      ]
    : [];
  // Per-find catalog log: `find_executed` (debug) at every method's
  // return.  Mirrors the Hono repo emission so cross-backend log
  // consumers see the same event identity + field set.  Array finds
  // use `result.Count` (IReadOnlyList) or the projection's terminal
  // method's return — we bind to `result` either way.
  const findMethodLines = finds.flatMap((f) => {
    const body = findBodies.find((b) => b.name === f.name);
    const filter = body?.filterClause ?? "";
    // `.IgnoreQueryFilters(…)` for an `ignoring` clause (named-filter-bypass.md
    // §11) — installed on the IQueryable BEFORE `.Where(...)`, so the bypassed
    // capability filter(s) never compose into this read.
    const ignore = body?.ignoreClause ?? "";
    const { ct } = csReadOwnParams(f.params.map((p) => p.name));
    const projection = `${body?.orderClause ?? ""}${body?.projectionClause ?? `.ToListAsync(${ct})`}`;
    const usesUser = findUsesCurrentUser(f);
    // The method's own locals yield (`__`-prefixed) to a same-named find param
    // (CS0136) — only on a collision, so every other model is byte-identical.
    const L = csLocalNamer(
      f.params.map((p) => p.name),
      EF_FIND_LOCALS,
    );
    // Paged (P3b): a count query + a `Skip`/`Take` page query (the find's
    // `where` threaded into both), returning the domain `Paged<Agg>`
    // envelope (1-based).  The query handler maps items to response DTOs.
    if (pagedReturn(f.returnType)) {
      // Server-side sort (M-T2.6): map each whitelisted wire key to its CLR
      // (PascalCase) property and order via `EF.Property<object>` (translates to
      // `ORDER BY` server-side).  An unknown key falls through to `Id` (the
      // stable default order); the query record's binding can't inject SQL.
      const sortArms = sortableFields(agg)
        .filter((wf) => wf !== "id")
        .map((wf) => `"${wf}" => "${N.prop(wf)}"`)
        .join(", ");
      const declaredTerms = defaultSortOrder(f.defaultSort);
      const declaredOrder = declaredTerms
        ? renderCsOrderTerms(declaredTerms, "e", false, codePointSortFields(agg.fields))
        : undefined;
      const byProperty = (asc: boolean): string =>
        `_db.${readSet}${ignore}${filter}.${asc ? "OrderBy" : "OrderByDescending"}(e => EF.Property<object>(e, ${L("sortColumn")}))${renderCsOrderTerms(clientSortTieBreak(), "e", true)}`;
      // A text or enum key sorts by code point like every other sort
      // (`src/ir/plan/sort-order.ts`): `Collate` needs the typed property, so
      // each such key is its own arm; the rest order by name.
      const codePoint = codePointSortFields(agg.fields);
      const collatedArms = sortableFields(agg)
        .filter((wf) => wf !== "id" && codePoint.has(wf))
        .map((wf) => {
          const by = (dir: "asc" | "desc") =>
            `_db.${readSet}${ignore}${filter}${renderCsOrderTerms([{ field: wf, direction: dir }, ...clientSortTieBreak()], "e", false, codePoint)}`;
          return `"${wf}" => dir == "desc" ? ${by("desc")} : ${by("asc")}`;
        });
      const orderExpr = (asc: boolean): string =>
        collatedArms.length > 0
          ? `(sort switch { ${collatedArms.join(", ")}, _ => ${byProperty(asc)} })`
          : byProperty(asc);
      return [
        `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParamsWithCt(f.params, usesUser, ["int page", "int pageSize", "string sort", "string dir"])})`,
        "    {",
        `        var ${L("offset")} = (page - 1) * pageSize;`,
        `        var ${L("sortColumn")} = sort switch { ${sortArms}${sortArms ? ", " : ""}_ => ${declaredOrder ? "(string?)null" : '"Id"'} };`,
        `        var ${L("total")} = await _db.${readSet}${ignore}${filter}.CountAsync(${ct});`,
        `        var ${L("totalPages")} = pageSize > 0 ? (int)System.Math.Ceiling((double)${L("total")} / pageSize) : 0;`,
        declaredOrder
          ? // An unwhitelisted `sort` (the route's `""` default) takes the
            // read's declared order (`defaultSortOrder`).
            `        var ${L("ordered")} = ${L("sortColumn")} is null ? _db.${readSet}${ignore}${filter}${declaredOrder} : dir == "desc" ? ${orderExpr(false)} : ${orderExpr(true)};`
          : `        var ${L("ordered")} = dir == "desc" ? ${orderExpr(false)} : ${orderExpr(true)};`,
        `        var ${L("items")} = await ${L("ordered")}.Skip(${L("offset")}).Take(pageSize).ToListAsync(${ct});`,
        ...(associations.length > 0
          ? [`        await HydrateReferenceCollectionsAsync(${L("items")}, ${ct});`]
          : []),
        `        ${renderDotnetLogCall("findExecuted", [
          { name: "aggregate", valueExpr: `"${agg.name}"` },
          { name: "find", valueExpr: `"${f.name}"` },
          { name: "rows", valueExpr: `${L("items")}.Count` },
        ])}`,
        `        return new Paged<${agg.name}>(${L("items")}, page, pageSize, ${L("total")}, ${L("totalPages")});`,
        "    }",
      ];
    }
    const rowsExpr = findRowsExpr(f.returnType, L("result"));
    const hydrate =
      associations.length > 0 ? hydrateFindResultLine(f.returnType, agg.name, L("result")) : [];
    return [
      `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParamsWithCt(f.params, usesUser)})`,
      "    {",
      `        var ${L("result")} = await _db.${readSet}${ignore}${filter}${projection};`,
      ...hydrate,
      `        ${renderDotnetLogCall("findExecuted", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "find", valueExpr: `"${f.name}"` },
        { name: "rows", valueExpr: rowsExpr },
      ])}`,
      `        return ${L("result")};`,
      "    }",
    ];
  });
  // `<Query>Async` per context retrieval: where + sort baked in; page
  // applied from the call-site argument.
  //
  // The retrieval's `loadPlan` is a deliberate no-op on EF Core: owned
  // containments map to `OwnsOne`/`OwnsMany` (see efcore.ts), and EF Core
  // *always* materialises owned types with their owner — there is no
  // `.Include` step to gate, and an owned navigation can't be projected
  // away. So `whole(T)` is satisfied for free (every part rides along) and
  // an explicit `loads:` neither widens nor narrows the query. Contrast
  // Phoenix, where relational containments are separate `has_many`s that
  // start `%NotLoaded{}` and the plan drives `prepare build(load:)`. The
  // regression guard in retrieval-emit.test.ts pins that whole and an
  // explicit-`loads` retrieval emit the identical query body here.
  const retrievals = options?.retrievals ?? [];
  // Adapter-side translation of a domain `FilterBypass` (capability names) to
  // this aggregate's EF Core named query filters (audit S7 — the EF filter
  // names never appear on the domain PORT; the adapter owns the mapping).  One
  // `(capability, filterName)` pair per named filter that has a capability
  // origin (a base filter with no origin can only be dropped via `bypass.All`).
  const writeGuard = rowScopeWriteGuard(agg);
  const filterNames = queryFilterNames(agg, pool);
  const filterOrigins = readFilterRestrictions(rowScopeRestrictions(agg, pool)).map(
    (r) => r.capability,
  );
  const bypassPairs = filterNames
    .map((filter, i) => ({ cap: filterOrigins[i], filter }))
    .filter((p): p is { cap: string; filter: string } => p.cap != null);
  // `bypass.All` drops every BYPASSABLE filter.  The parameterless overload
  // drops all of them, so it is only safe when nothing on this aggregate is
  // non-bypassable; a `policy { deny on X }` always-false sentinel is (deny
  // wins over an authored `ignoring *`), and then the droppable filters are
  // enumerated by name instead — or the branch disappears entirely when the
  // deny carve-out is the only filter.
  const allBypassNames = hasNonBypassableFilter(agg, pool)
    ? bypassableFilterNames(agg, pool)
    : null;
  // `q` is the method's IQueryable local (`__q` unless a retrieval param takes
  // that name — see csLocalNamer).
  const bypassAllLines = (q: string, bypass: string): string[] =>
    allBypassNames === null
      ? [`        if (${bypass}.All) ${q} = ${q}.IgnoreQueryFilters();`]
      : allBypassNames.length > 0
        ? [
            `        if (${bypass}.All) ${q} = ${q}.IgnoreQueryFilters([${allBypassNames
              .map((n) => JSON.stringify(n))
              .join(", ")}]);`,
          ]
        : [];
  const bypassBody = (q: string, bypass: string): string[] => [
    ...bypassAllLines(q, bypass),
    ...(bypassPairs.length > 0
      ? [
          `        ${bypassAllLines(q, bypass).length > 0 ? "else if" : "if"} (${bypass}.Capabilities is { Count: > 0 })`,
          "        {",
          `            var __ignore = new (string Capability, string Filter)[] { ${bypassPairs
            .map((p) => `(${JSON.stringify(p.cap)}, ${JSON.stringify(p.filter)})`)
            .join(", ")} }`,
          `                .Where(m => ${bypass}.Capabilities.Contains(m.Capability)).Select(m => m.Filter).ToArray();`,
          `            if (__ignore.Length > 0) ${q} = ${q}.IgnoreQueryFilters(__ignore);`,
          "        }",
        ]
      : []),
  ];
  const retrievalMethodLines = retrievals.flatMap((r) => {
    // The retrieval is a reified Ardalis Specification (where + sort, emitted
    // by spec-emit.ts); the method applies it and layers call-site paging.
    const specArgs = r.params.map((p) => N.binding(p.name)).join(", ");
    // `result` / `__q` yield to a same-named retrieval param (CS0136).
    const L = csLocalNamer(
      r.params.map((p) => p.name),
      ["__q", "result"],
    );
    const own = csReadOwnParams(r.params.map((p) => p.name));
    // A `where` over a join table (`this.<refColl>.contains(x)`) needs the
    // DbContext, so it is applied here and the spec carries only the sort.
    const repoWhere = retrievalWhereInRepository(r, agg);
    const applySpec = repoWhere
      ? `${retrievalRepositoryWhere(r, agg)}${ARDALIS_EF}.WithSpecification(new ${specClassName(r.name, agg.name)}())`
      : `${ARDALIS_EF}.WithSpecification(new ${specClassName(r.name, agg.name)}(${specArgs}))`;
    return [
      `    public async Task<IReadOnlyList<${agg.name}>> ${N.type(r.name)}Async(${renderRetrievalParamsWithCt(r.params)})`,
      "    {",
      // Apply an inline read's `ignoring` clause (named-filter-bypass.md §11)
      // to the base IQueryable BEFORE the spec composes its WHERE/ORDER.  The
      // domain `bypass` (capability names) is translated to EF filter names
      // adapter-side, above.
      `        var ${L("__q")} = _db.${readSet}.AsQueryable();`,
      ...bypassBody(L("__q"), own.bypass),
      `        var ${L("result")} = await ${L("__q")}${applySpec}.ApplyPaging(${own.page}).ToListAsync(${own.ct});`,
      ...(associations.length > 0
        ? [`        await HydrateReferenceCollectionsAsync(${L("result")}, ${own.ct});`]
        : []),
      `        ${renderDotnetLogCall("findExecuted", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "find", valueExpr: `"${N.type(r.name)}"` },
        { name: "rows", valueExpr: `${L("result")}.Count` },
      ])}`,
      `        return ${L("result")};`,
      "    }",
    ];
  });
  const extraUsings = (options?.extraUsings ?? []).map((n) => `using ${n};`);
  return (
    lines(
      "// Auto-generated.",
      "using System.Linq;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      ...extraUsings,
      "using Microsoft.EntityFrameworkCore;",
      "using Microsoft.Extensions.Logging;",
      // `.WithSpecification(...)` for `<Query>Async` retrieval methods.
      csUsing("Ardalis.Specification.EntityFrameworkCore"),
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      ...domainAliases,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      associations.length > 0
        ? `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.JoinTables;`
        : null,
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${agg.name}Repository : I${agg.name}Repository`,
      "{",
      "    private readonly AppDbContext _db;",
      "    private readonly IDomainEventDispatcher _events;",
      // Per-class ILogger injection — same idiom .NET v1 used
      // for the controllers + DomainExceptionFilter, so the entire
      // generated codebase keeps one logging pattern.
      `    private readonly ILogger<${agg.name}Repository> _log;`,
      "",
      `    public ${agg.name}Repository(AppDbContext db, IDomainEventDispatcher events, ILogger<${agg.name}Repository> log)`,
      "    {",
      "        _db = db;",
      "        _events = events;",
      "        _log = log;",
      "    }",
      "",
      `    public async Task<${agg.name}?> GetByIdAsync(${idClass} id, CancellationToken cancellationToken = default)`,
      "    {",
      // M-T6.90 — two loads of one row are two handles, each with the version
      // it read (node semantics).  A row this scope already tracks is loaded
      // into a fork (AppDbContext.Fork) instead of being handed back as the
      // SAME instance by EF's identity map, so a stale second handle's save
      // still trips the version guard → 409.
      `        var __db = _db.${writeSet}.Local.Any(x => x.Id == id) ? _db.Fork() : _db;`,
      `        var found = await __db.${readSet}.FirstOrDefaultAsync(x => x.Id == id, cancellationToken);`,
      // aggregate_loaded (debug) — mirrors the Hono repo emission;
      // `found` is a bool so a downstream filter can grep failed loads
      // by (event="aggregate_loaded", Found=false).
      `        ${renderDotnetLogCall("aggregateLoaded", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "id", valueExpr: "id.Value" },
        { name: "found", valueExpr: "found != null" },
      ])}`,
      ...loadByIdLines,
      "        return found;",
      "    }",
      "",
      // Command-load path (authorization): a write-scope existence
      // pre-guard (EF applies the read query-filter automatically; the extra
      // predicate narrows to the write scope, which is always ⊆ the read scope),
      // then the ordinary hydrating `GetByIdAsync`.  A row the caller may READ
      // but not WRITE (out of write scope) reads as missing → 404 (no existence
      // leak).  Principal via the ambient accessor (re-read per call, so no
      // stale-plan pitfall of a static EF query filter).  Emitted only when the
      // aggregate carries a `writeScopeFilter`.
      ...(writeGuard
        ? [
            `    public async Task<${agg.name}?> GetByIdForWriteAsync(${idClass} id, CancellationToken cancellationToken = default)`,
            "    {",
            `        var inScope = await _db.${readSet}.AnyAsync(x => x.Id == id && (${renderCsExpr(
              writeGuard.predicate,
              { thisName: "x", currentUserExpr: AMBIENT_CURRENT_USER, agg, efQuery: true },
            )}), cancellationToken);`,
            "        if (!inScope) return null;",
            "        return await GetByIdAsync(id, cancellationToken);",
            "    }",
            "",
          ]
        : []),
      `    public async Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${idClass}> ids, CancellationToken cancellationToken = default)`,
      "    {",
      `        if (ids.Count == 0) return ${CS_NAME.Array}.Empty<${agg.name}>();`,
      ...loadManyByIdsLines,
      "    }",
      "",
      ...(findsHydrate
        ? [...buildHydrateReferenceCollectionsLines(agg.name, associations), ""]
        : []),
      ...handleSaveOverloadLines(agg, bclTask),
      `    public async ${bclTask} SaveAsync(${agg.name} aggregate, ${saveParamsCs(agg)})`,
      "    {",
      // Reference admission (ref-admission.ts): a refused reference throws
      // before anything is tracked or written.
      ...efRefAdmissionLines(agg, pool),
      // The context tracking this handle — a fork for a second load of a row
      // (see GetByIdAsync), else the scoped context.
      "        var __db = _db.TrackerOf(aggregate);",
      "        var __entry = __db.Entry(aggregate);",
      "        if (__entry.State == EntityState.Detached)",
      "        {",
      `            _db.${writeSet}.Add(aggregate);`,
      "        }",
      ...savePreconditionLines,
      ...versionGuardLines,
      ...saveDiffSyncLines,
      ...provFlushLines,
      // Transactional outbox (docs/channels.md): the pending
      // events are drained and the DURABLE ones staged on the SAME change
      // tracker BEFORE the single SaveChangesAsync below, so their
      // _outbox rows land in the same round trip — and therefore the same
      // implicit transaction — as the aggregate write.  Inserting from
      // DispatchAsync AFTER the commit, on a second SaveChangesAsync, loses an
      // owed event to a crash in between.
      // `__deferred` is what still needs dispatching post-commit (everything,
      // when no durable channel is wired — the inline at-most-once path).
      "        var __pending = aggregate.PullEvents();",
      ...recordDurableLines(
        ns,
        eventsCarryRowTenant(agg),
        "_events.RecordDurableAsync(__pending, null, cancellationToken)",
        "        ",
      ),
      // tx_* (trace) — emitted ONLY under --trace.  EF's SaveChangesAsync
      // runs an implicit transaction; the trio (begin/commit/rollback)
      // brackets it so an operator can correlate a failed save with
      // the catch-throw at the seam.  Trace-off keeps the original
      // one-liner shape.
      ...(emitTrace
        ? [
            `        ${renderDotnetLogCall("txBegin", [
              { name: "aggregate", valueExpr: `"${agg.name}"` },
              { name: "id", valueExpr: "aggregate.Id.Value" },
            ])}`,
            "        try",
            "        {",
            "            await _db.SaveChangesWithAsync(__db, cancellationToken);",
            `            ${renderDotnetLogCall("txCommit", [
              { name: "aggregate", valueExpr: `"${agg.name}"` },
              { name: "id", valueExpr: "aggregate.Id.Value" },
            ])}`,
            // repository_save (debug) AFTER tx_commit so the line fires
            // only when the underlying save actually committed.
            `            ${renderDotnetLogCall("repositorySave", [
              { name: "aggregate", valueExpr: `"${agg.name}"` },
              { name: "id", valueExpr: "aggregate.Id.Value" },
            ])}`,
            "        }",
            "        catch (Exception __exception)",
            "        {",
            `            ${renderDotnetLogCall("txRollback", [
              { name: "aggregate", valueExpr: `"${agg.name}"` },
              { name: "id", valueExpr: "aggregate.Id.Value" },
              { name: "error", valueExpr: "__exception.Message" },
            ])}`,
            "            throw;",
            "        }",
          ]
        : [
            "        await _db.SaveChangesWithAsync(__db, cancellationToken);",
            // repository_save (debug) after SaveChangesAsync — the EF
            // transaction has committed at this point.  Field set mirrors
            // the Hono emission's (aggregate, id) prefix.
            `        ${renderDotnetLogCall("repositorySave", [
              { name: "aggregate", valueExpr: `"${agg.name}"` },
              { name: "id", valueExpr: "aggregate.Id.Value" },
            ])}`,
          ]),
      ...savePreconditionCommit,
      ...rowDispatchLines(ns, eventsCarryRowTenant(agg), [
        "        foreach (var ev in __deferred)",
        "        {",
        // event_dispatched (info) per drained event.  `ev.GetType().Name`
        // gives the concrete DomainEvent subclass name, which on .NET IS the
        // event identity — C# events are emitted as real classes.  (The Hono
        // side used to be described as "the same identity via
        // `constructor.name`"; it was not — TS emits events as interfaces, so
        // that read `"Object"`. Hono now reads the `type` discriminator.)
        `            ${renderDotnetLogCall("eventDispatched", [
          { name: "event_type", valueExpr: "ev.GetType().Name" },
          { name: "aggregate", valueExpr: `"${agg.name}"` },
          { name: "id", valueExpr: "aggregate.Id.Value" },
        ])}`,
        "            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);",
        "        }",
      ]),
      "    }",
      // Hard delete — gated on a canonical `destroy`.  `Remove` + Save;
      // containment children and join-table rows drop via the schema's
      // ON DELETE CASCADE FKs (mirrors the Hono Drizzle delete).
      ...(canonicalDestroy(agg)
        ? [
            "",
            ...handleDeleteOverloadLines(agg, bclTask),
            `    public async ${bclTask} DeleteAsync(${agg.name} aggregate, ${deleteParamsCs(agg)})`,
            "    {",
            // A save-time `onDelete` precondition guards the row in the delete's
            // own transaction, ahead of the `Remove`.
            ...(guardedDelete.length > 0 ? [`        ${EF_GUARD_TX}`, ...guardedDelete] : []),
            "        var __db = _db.TrackerOf(aggregate);",
            `        __db.${writeSet}.Remove(aggregate);`,
            "        await _db.SaveChangesWithAsync(__db, cancellationToken);",
            ...(guardedDelete.length > 0 ? [`        ${EF_GUARD_COMMIT}`] : []),
            "    }",
          ]
        : []),
      // A tracked entity is written by the next SaveChanges on its context
      // whether or not it was saved, so a dropped change leaves the tracker:
      // the root and every loaded containment below it.
      ...(options?.discards
        ? [
            "",
            `    public void Discard(${agg.name} aggregate)`,
            "    {",
            "        var __db = _db.TrackerOf(aggregate);",
            "        var __pending = new Stack<object>();",
            "        __pending.Push(aggregate);",
            "        while (__pending.Count > 0)",
            "        {",
            "            var __entry = __db.Entry(__pending.Pop());",
            "            if (__entry.State == EntityState.Detached) continue;",
            "            foreach (var __nav in __entry.Navigations)",
            "            {",
            "                if (__nav.CurrentValue is System.Collections.IEnumerable __many)",
            "                {",
            "                    foreach (var __child in __many) __pending.Push(__child);",
            "                }",
            "                else if (__nav.CurrentValue is { } __one)",
            "                {",
            "                    __pending.Push(__one);",
            "                }",
            "            }",
            "            __entry.State = EntityState.Detached;",
            "        }",
            "    }",
          ]
        : []),
      ...findMethodLines,
      ...retrievalMethodLines,
      "}",
    ) + "\n"
  );
}

/** Inline per-association load inside `GetByIdAsync`, executed after
 * the root row materialises but before `return found`.  Skipped when
 * the aggregate has no reference collections (the `if` block stays
 * empty, no lines emitted). */
function buildLoadByIdLines(associations: AssociationIR[]): string[] {
  if (associations.length === 0) return [];
  const out: string[] = [];
  out.push("        if (found != null)");
  out.push("        {");
  for (const a of associations) {
    const dbSet = joinDbSetName(a);
    const owner = joinFkPropName(a.ownerFk);
    const target = joinFkPropName(a.targetFk);
    const prop = N.prop(a.fieldName);
    out.push(`            found.${prop} = await _db.${dbSet}`);
    out.push(`                .Where(j => j.${owner} == id)`);
    out.push(`                .OrderBy(j => j.${target})`);
    out.push(`                .Select(j => j.${target})`);
    out.push(`                .ToListAsync(cancellationToken);`);
  }
  out.push("        }");
  return out;
}

/** The hydrate call a non-paged find makes over its result, when that result
 *  is the aggregate itself (a list, or a single possibly-absent row).  Empty for
 *  any other projection (a count, a scalar). */
function hydrateFindResultLine(returnType: TypeIR, aggName: string, result: string): string[] {
  const t = returnType.kind === "optional" ? returnType.inner : returnType;
  const isAgg = (x: TypeIR): boolean => x.kind === "entity" && x.name === aggName;
  if (t.kind === "array" && isAgg(t.element)) {
    return [`        await HydrateReferenceCollectionsAsync(${result}, cancellationToken);`];
  }
  if (isAgg(t)) {
    return [
      `        if (${result} is not null) await HydrateReferenceCollectionsAsync([${result}], cancellationToken);`,
    ];
  }
  return [];
}

/** `HydrateReferenceCollectionsAsync` — loads every reference collection's join
 *  rows for a set of already-loaded roots, grouped by owner (one query per
 *  association), the body `FindManyByIdsAsync` runs after its root query. */
function buildHydrateReferenceCollectionsLines(
  aggName: string,
  associations: AssociationIR[],
): string[] {
  const out: string[] = [
    `    private async Task HydrateReferenceCollectionsAsync(List<${aggName}> roots, CancellationToken cancellationToken)`,
    "    {",
    "        if (roots.Count == 0) return;",
    "        var ids = roots.Select(r => r.Id).ToList();",
  ];
  for (const a of associations) {
    const cap = N.prop(a.fieldName);
    const dbSet = joinDbSetName(a);
    const owner = joinFkPropName(a.ownerFk);
    const target = joinFkPropName(a.targetFk);
    const targetType = `${a.targetAgg}Id`;
    out.push(`        var __${a.fieldName}Rows = await _db.${dbSet}`);
    out.push(`            .Where(j => ids.Contains(j.${owner}))`);
    out.push(`            .OrderBy(j => j.${owner}).ThenBy(j => j.${target})`);
    out.push(`            .Select(j => new { Owner = j.${owner}, Target = j.${target} })`);
    out.push(`            .ToListAsync(cancellationToken);`);
    out.push(`        var __${a.fieldName}ByOwner = __${a.fieldName}Rows`);
    out.push(`            .GroupBy(r => r.Owner)`);
    out.push(`            .ToDictionary(g => g.Key, g => g.Select(r => r.Target).ToList());`);
    out.push("        foreach (var __root in roots)");
    out.push("        {");
    out.push(
      `            __root.${cap} = __${a.fieldName}ByOwner.TryGetValue(__root.Id, out var __${a.fieldName}List) ? __${a.fieldName}List : new List<${targetType}>();`,
    );
    out.push("        }");
  }
  out.push("    }");
  return out;
}

/** `FindManyByIdsAsync` body — when no associations, falls back to the
 * single-line `return await ...` shape.  When associations exist,
 * loads roots into a list, bulk-loads each join table grouped by
 * owner, and hydrates each root's reference collections. */
function buildLoadManyByIdsLines(
  aggName: string,
  setName: string,
  associations: AssociationIR[],
): string[] {
  if (associations.length === 0) {
    return [
      `        return await _db.${setName}.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken);`,
    ];
  }
  const out: string[] = [];
  out.push(
    `        var roots = await _db.${setName}.Where(x => ids.Contains(x.Id)).ToListAsync(cancellationToken);`,
  );
  out.push("        if (roots.Count == 0) return roots;");
  for (const a of associations) {
    const cap = N.prop(a.fieldName);
    const dbSet = joinDbSetName(a);
    const owner = joinFkPropName(a.ownerFk);
    const target = joinFkPropName(a.targetFk);
    const ownerType = `${a.ownerAgg}Id`;
    const targetType = `${a.targetAgg}Id`;
    out.push(`        var __${a.fieldName}Rows = await _db.${dbSet}`);
    out.push(`            .Where(j => ids.Contains(j.${owner}))`);
    out.push(`            .OrderBy(j => j.${owner}).ThenBy(j => j.${target})`);
    out.push(`            .Select(j => new { Owner = j.${owner}, Target = j.${target} })`);
    out.push(`            .ToListAsync(cancellationToken);`);
    out.push(`        var __${a.fieldName}ByOwner = __${a.fieldName}Rows`);
    out.push(`            .GroupBy(r => r.Owner)`);
    out.push(`            .ToDictionary(g => g.Key, g => g.Select(r => r.Target).ToList());`);
    out.push("        foreach (var __root in roots)");
    out.push("        {");
    out.push(
      `            __root.${cap} = __${a.fieldName}ByOwner.TryGetValue(__root.Id, out var __${a.fieldName}List) ? __${a.fieldName}List : new List<${targetType}>();`,
    );
    out.push("        }");
    void ownerType;
    void aggName;
  }
  out.push("        return roots;");
  return out;
}

/** Diff-sync block inside `SaveAsync`, emitted after the
 * detached-check Add and before `SaveChangesAsync`.  For every
 * reference collection on the aggregate: load existing join rows,
 * compare against the current `aggregate.<Prop>` set, delete pairs
 * that are absent from it, and insert new ones.  Set semantics —
 * the wire contract for `Id<T>[]` is a set (membership only, no order),
 * so the join row carries no payload: it's added if missing, left as-is
 * otherwise.  Mirrors the TS Drizzle save diff-sync. */
function buildSaveDiffSyncLines(associations: AssociationIR[]): string[] {
  if (associations.length === 0) return [];
  const out: string[] = [];
  for (const a of associations) {
    const cap = N.prop(a.fieldName);
    const dbSet = joinDbSetName(a);
    const cls = joinEntityName(a);
    const owner = joinFkPropName(a.ownerFk);
    const target = joinFkPropName(a.targetFk);
    const targetType = `${a.targetAgg}Id`;
    out.push("");
    out.push(`        var __existing${cap} = await _db.${dbSet}`);
    out.push(`            .Where(x => x.${owner} == aggregate.Id).ToListAsync(cancellationToken);`);
    out.push(`        var __current${cap} = aggregate.${cap}.ToList();`);
    out.push(`        var __currentIds${cap} = new HashSet<${targetType}>(__current${cap});`);
    out.push(
      `        foreach (var __stale in __existing${cap}.Where(x => !__currentIds${cap}.Contains(x.${target})).ToList())`,
    );
    out.push("        {");
    out.push(`            _db.${dbSet}.Remove(__stale);`);
    out.push("        }");
    out.push(`        foreach (var __tid in __current${cap})`);
    out.push("        {");
    out.push(`            if (!__existing${cap}.Any(x => x.${target} == __tid))`);
    out.push("            {");
    out.push(`                _db.${dbSet}.Add(new ${cls}(aggregate.Id, __tid));`);
    out.push("            }");
    out.push("        }");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Document-shaped (`shape: document`) repository implementation.
//
// Backed by the `<Agg>Document` persistence record (one JSONB column)
// rather than the normalised entity table.  `GetById` / `FindManyByIds`
// deserialise the `Data` column into the aggregate's snapshot DTO and
// rehydrate via `<Agg>.FromSnapshot(...)`; `Save` serialises
// `aggregate.ToSnapshot()` back, bumping the concurrency `Version`.
//
// Finds evaluate client-side (load all documents → rehydrate → apply
// the LINQ-to-objects predicate) — the document column carries no
// queryable per-field shape in v1.  Reference-collection diff-sync and
// join tables don't apply: those references fold into the document.
//
// CAPABILITY FILTERS (`tenantOwned`, `softDeletable`, a hand-written
// `filter`, a `policy` read ladder) apply IN-APP here, over the
// rehydrated aggregate — NOT as an EF `HasQueryFilter`.  A document
// aggregate's persistence record is `(Id, Data jsonb, Version)`, so the
// filter's columns (`tenantId`, `isDeleted`) live INSIDE the
// blob and there is no mapped column for EF to attach a predicate to.
// Without it a `tenantOwned` document aggregate reads UNFILTERED across
// tenants while `validateContextFilterSupport` claims .NET filters every
// shape — a silent cross-tenant read.  node/java/python filter document reads
// in-app the same way.
// ---------------------------------------------------------------------------
export function renderDocumentRepositoryImpl(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  findBodies: Array<{
    name: string;
    ignoreClause: string;
    filterClause: string;
    projectionClause: string;
  }>,
  options?: {
    extraUsings?: readonly string[];
    idClass?: string;
    /** Context retrievals over this aggregate — each a `<Query>Async`
     *  answered in memory (`inMemoryRunMethodLines`). */
    retrievals?: readonly RetrievalIR[];
    /** The context's aggregates — the pool the read scope resolves in. */
    pool?: AggPool;
  },
): string {
  // A type named `Task` reached through this file's `using <ns>.Domain.<Plural>;`
  // is CS0104-ambiguous with the implicit `System.Threading.Tasks.Task`. The
  // alias below binds the bare name to the DOMAIN type (a file-scoped alias
  // outranks a wildcard import, and being non-generic it leaves `Task<…>` alone),
  // so every `${agg.name}` reference resolves; the NON-GENERIC async returns are
  // spelled through `bclTask` instead. Both are no-ops without a collision, so
  // output stays byte-identical.
  // Alias EVERY colliding name in scope (general — `Type`, `Stream`, `Queue`,
  // … all need it); qualify non-generic returns only for `Task` (the sole name
  // the emitter also uses as a return type).
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const domainAliases = collidingNamesOfAggregate(agg).map(
    (n) => `using ${n} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${n};`,
  );
  const idClass = options?.idClass ?? `${agg.name}Id`;
  // Union-returning finds (P4c) reach the Domain repository as their optional
  // twin (single-row select returning `Agg?`); the Application query handler
  // owns the union mapping, so the Domain layer never names the Response-side
  // union type.  A `T envelope` return is unwrapped to `T` in the same step
  // (M-T6.57 — the carrier is a single-row find).  See `domainFindShape` in
  // find-emit.ts.
  const finds = (repo?.finds ?? []).map((f) => domainFindShape(f, agg.name));
  const anyFindUsesUser = finds.some(findUsesCurrentUser);
  const setName = plural(N.type(agg.name));
  const snap = `${agg.name}Snapshot`;
  // Both halves of the document-stamp contract read `csClaimStampsFor`: the
  // entity emits `_StampOnCreate()` when it is non-empty, and the INSERT branch
  // below emits the call.  Computing it twice is how the halves drift (§89).
  const docCreateStamps = csClaimStampsFor(agg, "create").length > 0;
  const deser = `${agg.name}.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<${snap}>(__d.Data, __json)!)`;
  // The aggregate's capability filters, AND-ed into ONE in-app predicate over
  // the rehydrated instance (see the header note).  Hoisted into a private
  // static method rather than inlined at each call site for two reasons: the
  // three read paths must not drift apart, and a `deny` ladder renders the
  // constant `false` — inlined as `if (!(false)) return null;` that makes the
  // following statement unreachable (CS0162 → an error under /warnaserror),
  // while a method body `=> false;` is clean.  Principal claims resolve through
  // the ambient accessor, re-read per call, exactly like the reified retrieval
  // spec and the Dapper adapter's non-EF reads.
  const readRestrictions = readFilterRestrictions(rowScopeRestrictions(agg, options?.pool ?? []));
  const docFilterTerms = readRestrictions.map((r) =>
    r.capability !== undefined
      ? { predicate: r.predicate, capability: r.capability }
      : { predicate: r.predicate },
  );
  const capPredicate =
    readRestrictions.length > 0
      ? readRestrictions
          .map(
            (r) =>
              `(${renderCsExpr(r.predicate, { thisName: "x", agg, currentUserExpr: AMBIENT_CURRENT_USER })})`,
          )
          .join(" && ")
      : null;
  const capMethod = capPredicate
    ? [
        "",
        `    /// <summary>Capability read filter (shape: document) — evaluated in-app over the`,
        `    /// rehydrated aggregate, since the filtered fields live inside the jsonb blob.</summary>`,
        `    private static bool _CapabilityVisible(${agg.name} x) => ${capPredicate};`,
      ]
    : [];
  // Write-scope narrowing (authorization): the document twin of the
  // relational `AnyAsync(x => x.Id == id && (<scope>))` pre-guard.  `GetByIdAsync`
  // already applies the READ filter above (EF gets that for free on the
  // relational path via the query filter), so this only adds the write-scope
  // predicate on top — write scope ∩ read scope, same as relational.  Without
  // it, a `policy { allow … }` on a document aggregate failed CS0535: the
  // interface declares `GetByIdForWriteAsync` and the document impl had no
  // implementation (#2527's follow-up 2).
  const writeGuard = rowScopeWriteGuard(agg);
  const writeScopeMethod = writeGuard
    ? [
        "",
        `    public async Task<${agg.name}?> GetByIdForWriteAsync(${idClass} id, CancellationToken cancellationToken = default)`,
        "    {",
        "        var __found = await GetByIdAsync(id, cancellationToken);",
        "        if (__found == null) return null;",
        "        return _WriteScopeAllows(__found) ? __found : null;",
        "    }",
        "",
        `    private static bool _WriteScopeAllows(${agg.name} x) => ${renderCsExpr(
          writeGuard.predicate,
          { thisName: "x", agg, currentUserExpr: AMBIENT_CURRENT_USER },
        )};`,
      ]
    : [];
  const findMethodLines = finds.flatMap((f) => {
    const body = findBodies.find((b) => b.name === f.name);
    const filter = inMemoryFilter(body?.filterClause ?? "");
    // De-async the EF terminal — finds run in-memory over the rehydrated
    // documents, so the async EF operators become their LINQ-to-objects
    // equivalents.
    const { ct } = csReadOwnParams(f.params.map((p) => p.name));
    const projection = (body?.projectionClause ?? `.ToListAsync(${ct})`)
      .replace(`.ToListAsync(${ct})`, ".ToList()")
      .replace(`.FirstOrDefaultAsync(${ct})`, ".FirstOrDefault()")
      .replace(`.FirstAsync(${ct})`, ".First()");
    const usesUser = findUsesCurrentUser(f);
    // `result` yields to a same-named find param (CS0136).
    const result = csLocalNamer(f.params.map((p) => p.name))("result");
    const rowsExpr = findRowsExpr(f.returnType, result);
    // The capability filter narrows the visible set BEFORE the find's own
    // predicate runs, so a find never returns a capability-hidden (foreign
    // tenant, soft-deleted) document.
    // OrderBy(Id) — the document carrier's whole-table read answers in
    // Postgres heap order without it, and an `update` rewrites the tuple, so a
    // row MOVES after an unrelated write.  Java's document store has ordered
    // by id since it was written; the other four did not, so one fixture
    // answered two different orders across the backends.  Id is the primary
    // key, so this is an index scan.
    //
    // C2 (M-T6.75): the find's `ignoring` clause (named-filter-bypass.md §11)
    // narrows WHICH capability filters apply — the in-app twin of the
    // relational `.IgnoreQueryFilters(…)`.  No clause keeps the shared
    // `_CapabilityVisible`; a bypass renders only the retained conjuncts
    // inline, so the root reads (`GetByIdAsync` / `FindManyByIdsAsync`) keep
    // every filter whatever a find bypasses.  A deny sentinel is never
    // bypassable (deny wins over `ignoring *`).
    const loadAll = `var __all = (await _db.${setName}.OrderBy(__d => __d.Id).ToListAsync(${ct})).Select(__d => ${deser})${documentFindCapFilter(agg, docFilterTerms, f)};`;
    // `find … paged` over a document carrier — see `inMemoryPagedFindLines`.
    if (pagedReturn(f.returnType)) {
      return inMemoryPagedFindLines(agg, f, { loadAll, filter, usesUser });
    }
    return [
      `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParamsWithCt(f.params, usesUser)})`,
      "    {",
      `        ${loadAll}`,
      `        var ${result} = __all${filter}${projection};`,
      `        ${renderDotnetLogCall("findExecuted", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "find", valueExpr: `"${f.name}"` },
        { name: "rows", valueExpr: rowsExpr },
      ])}`,
      `        return ${result};`,
      "    }",
    ];
  });
  // Criterion reads (`<Query>Async`): the port declares one per retrieval
  // whatever the saving shape, so the blob answers it in-app over a RAW load,
  // re-applying each capability restriction the call-site bypass keeps.
  const docRunLines = inMemoryRunMethodLines(agg, options?.retrievals ?? [], {
    loadAll: (ct) => [
      `var __all = (await _db.${setName}.OrderBy(__d => __d.Id).ToListAsync(${ct})).Select(__d => ${deser});`,
    ],
    capFilters: readRestrictions.map((r) => ({
      predicate: r.predicate,
      ...(r.capability !== undefined && !isDenyFilter(r.predicate)
        ? { capability: r.capability }
        : {}),
    })),
  });
  const extraUsings = (options?.extraUsings ?? []).map((n) => `using ${n};`);
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      "using System.Linq;",
      "using System.Collections.Generic;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      ...extraUsings,
      "using Microsoft.EntityFrameworkCore;",
      "using Microsoft.Extensions.Logging;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      ...domainAliases,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Documents;`,
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${agg.name}Repository : I${agg.name}Repository`,
      "{",
      "    private readonly AppDbContext _db;",
      "    private readonly IDomainEventDispatcher _events;",
      `    private readonly ILogger<${agg.name}Repository> _log;`,
      "    private static readonly System.Text.Json.JsonSerializerOptions __json =",
      "        new(System.Text.Json.JsonSerializerDefaults.Web);",
      "",
      `    public ${agg.name}Repository(AppDbContext db, IDomainEventDispatcher events, ILogger<${agg.name}Repository> log)`,
      "    {",
      "        _db = db;",
      "        _events = events;",
      "        _log = log;",
      "    }",
      "",
      `    public async Task<${agg.name}?> GetByIdAsync(${idClass} id, CancellationToken cancellationToken = default)`,
      "    {",
      `        var __doc = await _db.${setName}.FirstOrDefaultAsync(x => x.Id == id.Value, cancellationToken);`,
      `        ${renderDotnetLogCall("aggregateLoaded", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "id", valueExpr: "id.Value" },
        { name: "found", valueExpr: "__doc != null" },
      ])}`,
      "        if (__doc == null) return null;",
      // With a capability filter, a row OUTSIDE the caller's scope reads as
      // missing (→ 404), matching what EF's query filter does to the relational
      // twin's `FirstOrDefaultAsync`.  Without one, the emission is unchanged.
      ...(capPredicate
        ? [
            `        var __rec = ${agg.name}.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<${snap}>(__doc.Data, __json)!);`,
            "        return _CapabilityVisible(__rec) ? __rec : null;",
          ]
        : [
            `        return ${agg.name}.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<${snap}>(__doc.Data, __json)!);`,
          ]),
      "    }",
      ...writeScopeMethod,
      "",
      `    public async Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${idClass}> ids, CancellationToken cancellationToken = default)`,
      "    {",
      `        if (ids.Count == 0) return ${CS_NAME.Array}.Empty<${agg.name}>();`,
      "        var __raw = ids.Select(i => i.Value).ToList();",
      `        var __docs = await _db.${setName}.Where(x => __raw.Contains(x.Id)).ToListAsync(cancellationToken);`,
      `        return __docs.Select(__d => ${deser})${capPredicate ? ".Where(_CapabilityVisible)" : ""}.ToList();`,
      "    }",
      ...capMethod,
      "",
      ...handleSaveOverloadLines(agg, bclTask),
      `    public async ${bclTask} SaveAsync(${agg.name} aggregate, ${saveParamsCs(agg)})`,
      "    {",
      // RS-14 — a document aggregate's `version` is served from the SNAPSHOT
      // inside `data`, while the optimistic-concurrency counter EF bumps lives
      // on the ROOT ROW.  Bumping only the row left the wire `version` frozen
      // at its created value forever (golden 2, we read 1) — so a client could
      // never observe a change, and lost-update detection had nothing to
      // compare.  Fix: resolve the next version FIRST and stamp it into the
      // serialized snapshot, so `data.version` and the row agree.  The
      // relational path needs no equivalent — there the bumped column IS the
      // wire value (see `versionGuardLines`).
      ...(rowVersionGuarded(agg)
        ? [
            `        var __existing = await _db.${setName}.FirstOrDefaultAsync(x => x.Id == aggregate.Id.Value, cancellationToken);`,
            // M-T6.98 — the write-time CAS compares against the version THIS
            // handle was loaded at (or the client's `If-Match`), not the row
            // just re-read: `__existing` is EF's tracked instance, which a
            // sibling handle's save has already advanced, so bumping it
            // `+ 1` let a stale handle overwrite the row.  Setting the
            // concurrency token's ORIGINAL value makes SaveChanges issue
            // `UPDATE … WHERE version = <expected>`; zero rows raise EF's
            // native DbUpdateConcurrencyException → the RS-40 409.
            `        var __expected = expectedVersion ?? aggregate.${ROW_VERSION_PASCAL};`,
            `        if (__existing != null) _db.Entry(__existing).Property(x => x.${ROW_VERSION_PASCAL}).OriginalValue = __expected;`,
            "        var __nextVersion = __existing == null ? 1 : __expected + 1;",
            // INSERT only: a jsonb aggregate is not EF-tracked, so the
            // AuditableInterceptor never stamps it.  Must run BEFORE the
            // snapshot is serialized.  The update path rewrites the whole blob
            // from the rehydrated aggregate, which already carries the stamps.
            ...(docCreateStamps
              ? ["        if (__existing == null) aggregate._StampOnCreate();"]
              : []),
            `        var __data = System.Text.Json.JsonSerializer.Serialize(aggregate.ToSnapshot() with { ${ROW_VERSION_PASCAL} = __nextVersion }, __json);`,
            "        if (__existing == null)",
            "        {",
            `            _db.${setName}.Add(new ${agg.name}Document { Id = aggregate.Id.Value, Data = __data, ${ROW_VERSION_PASCAL} = __nextVersion });`,
            "        }",
            "        else",
            "        {",
            "            __existing.Data = __data;",
            `            __existing.${ROW_VERSION_PASCAL} = __nextVersion;`,
            "        }",
          ]
        : [
            // `__existing` is resolved BEFORE the snapshot here (it was the
            // other way round) so the create-only stamps can be applied to the
            // aggregate first — serializing an unstamped snapshot is what wrote
            // rows with an empty tenant.
            `        var __existing = await _db.${setName}.FirstOrDefaultAsync(x => x.Id == aggregate.Id.Value, cancellationToken);`,
            ...(docCreateStamps
              ? ["        if (__existing == null) aggregate._StampOnCreate();"]
              : []),
            "        var __data = System.Text.Json.JsonSerializer.Serialize(aggregate.ToSnapshot(), __json);",
            "        if (__existing == null)",
            "        {",
            `            _db.${setName}.Add(new ${agg.name}Document { Id = aggregate.Id.Value, Data = __data, ${ROW_VERSION_PASCAL} = 1 });`,
            "        }",
            "        else",
            "        {",
            "            __existing.Data = __data;",
            `            __existing.${ROW_VERSION_PASCAL} += 1;`,
            "        }",
          ]),
      "        await _db.SaveChangesAsync(cancellationToken);",
      `        ${renderDotnetLogCall("repositorySave", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "id", valueExpr: "aggregate.Id.Value" },
      ])}`,
      ...(eventsCarryRowTenant(agg) ? rowOriginDeclLines(ns, "        ") : []),
      ...rowDispatchLines(ns, eventsCarryRowTenant(agg), [
        "        foreach (var ev in aggregate.PullEvents())",
        "        {",
        `            ${renderDotnetLogCall("eventDispatched", [
          { name: "event_type", valueExpr: "ev.GetType().Name" },
          { name: "aggregate", valueExpr: `"${agg.name}"` },
          { name: "id", valueExpr: "aggregate.Id.Value" },
        ])}`,
        "            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);",
        "        }",
      ]),
      "    }",
      // Hard delete — gated on a canonical `destroy` (declared or via `crud`),
      // exactly like the relational impl.  The DbSet holds `<Agg>Document` rows
      // (one JSONB column keyed by the raw id value), so load the row by id and
      // `Remove` it; a missing row is a no-op.  Without this, a document-shaped
      // aggregate with `crud` fails CS0535 — the interface declares
      // `DeleteAsync` but the impl wouldn't provide it.
      ...(canonicalDestroy(agg)
        ? [
            "",
            `    public async ${bclTask} DeleteAsync(${agg.name} aggregate, CancellationToken cancellationToken = default)`,
            "    {",
            `        var __existing = await _db.${setName}.FirstOrDefaultAsync(x => x.Id == aggregate.Id.Value, cancellationToken);`,
            "        if (__existing != null)",
            "        {",
            `            _db.${setName}.Remove(__existing);`,
            "            await _db.SaveChangesAsync(cancellationToken);",
            "        }",
            "    }",
          ]
        : []),
      ...findMethodLines,
      ...docRunLines,
      "}",
    ) + "\n"
  );
}

// ---------------------------------------------------------------------------
// Event-sourced (`persistedAs: eventLog`) repository for the .NET/EF backend
// (appliers A2.2b).  The .NET counterpart of the Hono
// `repository-eventsourced-builder.ts`.
//
// The aggregate's truth is its `<agg>_events` stream (an EF entity
// `<Agg>EventRecord`, no state table).  `GetByIdAsync` reads the stream in
// version order and folds it via `<Agg>._FromEvents`; `SaveAsync` appends
// `PullEvents()` with gap-free versions then dispatches; finds load every
// stream, fold each, and filter in-memory (fold-from-zero MVP).  Event
// payloads round-trip through System.Text.Json (Web defaults) — the records
// are STJ-friendly (positional records over id / value-object / enum types).
// ---------------------------------------------------------------------------
export function renderEventSourcedRepositoryImpl(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  findBodies: Array<{
    name: string;
    ignoreClause: string;
    filterClause: string;
    projectionClause: string;
  }>,
  contextName: string,
  options?: {
    extraUsings?: readonly string[];
    idClass?: string;
    /** The context's aggregates — the pool the stream-tenancy fact resolves in. */
    pool?: AggPool;
    /** Context retrievals over this aggregate — each a `<Query>Async`
     *  answered in memory (`inMemoryRunMethodLines`). */
    retrievals?: readonly RetrievalIR[];
    /** The context routes events through the transactional outbox: the
     *  append's SaveChangesAsync also writes the durable events' outbox rows. */
    durable?: boolean;
  },
): string {
  // A type named `Task` reached through this file's `using <ns>.Domain.<Plural>;`
  // is CS0104-ambiguous with the implicit `System.Threading.Tasks.Task`. The
  // alias below binds the bare name to the DOMAIN type (a file-scoped alias
  // outranks a wildcard import, and being non-generic it leaves `Task<…>` alone),
  // so every `${agg.name}` reference resolves; the NON-GENERIC async returns are
  // spelled through `bclTask` instead. Both are no-ops without a collision, so
  // output stays byte-identical.
  // Alias EVERY colliding name in scope (general — `Type`, `Stream`, `Queue`,
  // … all need it); qualify non-generic returns only for `Task` (the sole name
  // the emitter also uses as a return type).
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const domainAliases = collidingNamesOfAggregate(agg).map(
    (n) => `using ${n} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${n};`,
  );
  const idClass = options?.idClass ?? `${agg.name}Id`;
  // Stream tenancy (stream-tenancy.ts): the tenant is metadata of the stored
  // events, adopted onto the folded instance; every read applies the fact's
  // tenancy restrictions in-app over it.
  const pool = options?.pool ?? [];
  const tenancy = streamTenancyFor(agg, pool);
  const durable = options?.durable ?? false;
  const defaultScope = streamScopePredicate(agg, pool);
  // Union-returning finds (P4c) reach the Domain repository as their optional
  // twin (single-row select returning `Agg?`); the Application query handler
  // owns the union mapping, so the Domain layer never names the Response-side
  // union type.  A `T envelope` return is unwrapped to `T` in the same step
  // (M-T6.57 — the carrier is a single-row find).  See `domainFindShape` in
  // find-emit.ts.
  const finds = (repo?.finds ?? []).map((f) => domainFindShape(f, agg.name));
  const anyFindUsesUser = finds.some(findUsesCurrentUser);
  // The single per-context event log (event-log-architecture.md): the shared
  // `_db.Events` DbSet over the `EventRecord` POCO.  This aggregate's stream is
  // the subset tagged `StreamType == "<Agg>"` — every load/append/fold filters
  // on it so a sibling aggregate/workflow sharing the `<ctx>_events` table is
  // never folded through this aggregate's appliers (the correctness trap).
  const dbSet = eventDbSetName(contextName);
  const streamType = agg.name;
  // The event types this aggregate's stream can contain — the events its
  // appliers fold.  Drives the `RowToEvent` deserialiser dispatch.
  const eventNames = foldedEventNames(agg);
  const idValue = csValueTypeForId();
  const parseId =
    idValue === "Guid"
      ? "Guid.Parse(__kv.Key)"
      : idValue === "int"
        ? "int.Parse(__kv.Key)"
        : idValue === "long"
          ? "long.Parse(__kv.Key)"
          : "__kv.Key";

  const rowToEventArms = eventNames.map(
    (e) =>
      `            "${e}" => System.Text.Json.JsonSerializer.Deserialize<${e}>(__r.Data, __json)!,`,
  );
  const recordCls = eventRecordClass(contextName);

  // Write-scope narrowing (authorization): the EVENT-SOURCED twin
  // of the document `writeScopeMethod` above.  A stream has no queryable row to
  // pre-guard with `AnyAsync`, so — exactly like the document blob — fold the
  // stream through `GetByIdAsync` and apply the scope predicate in-app.
  // Without it, a narrowed write ladder (or `policy { deny write on X }`) on an
  // event-sourced aggregate failed CS0535: the port declares
  // `GetByIdForWriteAsync` whenever `agg.writeScopeFilter` is set (see the
  // interface emitter), and this impl had no implementation.
  //
  // The pairwise compile oracle reported the same CS0535 independently as F9,
  // and its provenance is worth keeping: #2527's follow-up 2 fixed this exact
  // error for the DOCUMENT shape (the comment on the document
  // `writeScopeMethod` above says so) and left the event-sourced impl behind.
  // That is the SHAPE-axis twin of F2's TARGET-axis partial fix — one more
  // instance of a fix being marked closed when it lands on the first shape or
  // target it was reported against.
  const writeGuard = rowScopeWriteGuard(agg);
  const writeScopeMethod = writeGuard
    ? [
        "",
        `    public async Task<${agg.name}?> GetByIdForWriteAsync(${idClass} id, CancellationToken cancellationToken = default)`,
        "    {",
        "        var __found = await GetByIdAsync(id, cancellationToken);",
        "        if (__found == null) return null;",
        "        return _WriteScopeAllows(__found) ? __found : null;",
        "    }",
        "",
        `    private static bool _WriteScopeAllows(${agg.name} x) => ${renderCsExpr(
          writeGuard.predicate,
          { thisName: "x", agg, currentUserExpr: AMBIENT_CURRENT_USER },
        )};`,
      ]
    : [];

  const findMethodLines = finds.flatMap((f) => {
    const body = findBodies.find((b) => b.name === f.name);
    // The unscoped fold, narrowed by the tenancy restrictions this find does
    // not `ignoring`.
    const filter = inMemoryFilter(body?.filterClause ?? "") + streamScopeWhere(agg, pool, f);
    const { ct } = csReadOwnParams(f.params.map((p) => p.name));
    const projection = (body?.projectionClause ?? `.ToListAsync(${ct})`)
      .replace(`.ToListAsync(${ct})`, ".ToList()")
      .replace(`.FirstOrDefaultAsync(${ct})`, ".FirstOrDefault()")
      .replace(`.FirstAsync(${ct})`, ".First()");
    const usesUser = findUsesCurrentUser(f);
    // `result` yields to a same-named find param (CS0136).
    const result = csLocalNamer(f.params.map((p) => p.name))("result");
    const rowsExpr = findRowsExpr(f.returnType, result);
    const loadAll = `var __all = await _LoadAllAsync(${ct});`;
    // `find … paged` over an event-log carrier — see `inMemoryPagedFindLines`.
    if (pagedReturn(f.returnType)) {
      return inMemoryPagedFindLines(agg, f, { loadAll, filter, usesUser });
    }
    return [
      `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParamsWithCt(f.params, usesUser)})`,
      "    {",
      `        ${loadAll}`,
      `        var ${result} = __all${filter}${projection};`,
      `        ${renderDotnetLogCall("findExecuted", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "find", valueExpr: `"${f.name}"` },
        { name: "rows", valueExpr: rowsExpr },
      ])}`,
      `        return ${result};`,
      "    }",
    ];
  });

  // Criterion reads (`<Query>Async`): a stream has no state columns, so the
  // folded aggregates answer it in memory, like the declared finds above.
  const esRunLines = inMemoryRunMethodLines(agg, options?.retrievals ?? [], {
    loadAll: (ct) => [`var __all = await _LoadAllAsync(${ct});`],
  });
  const extraUsings = (options?.extraUsings ?? []).map((n) => `using ${n};`);
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      "using System.Linq;",
      "using System.Collections.Generic;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      ...extraUsings,
      "using Microsoft.EntityFrameworkCore;",
      "using Microsoft.Extensions.Logging;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      ...domainAliases,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Events;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Events;`,
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${agg.name}Repository : I${agg.name}Repository`,
      "{",
      "    private readonly AppDbContext _db;",
      "    private readonly IDomainEventDispatcher _events;",
      `    private readonly ILogger<${agg.name}Repository> _log;`,
      "    private static readonly System.Text.Json.JsonSerializerOptions __json =",
      "        new(System.Text.Json.JsonSerializerDefaults.Web);",
      "",
      `    public ${agg.name}Repository(AppDbContext db, IDomainEventDispatcher events, ILogger<${agg.name}Repository> log)`,
      "    {",
      "        _db = db;",
      "        _events = events;",
      "        _log = log;",
      "    }",
      "",
      `    public async Task<${agg.name}?> GetByIdAsync(${idClass} id, CancellationToken cancellationToken = default)`,
      "    {",
      "        var __sid = id.Value.ToString();",
      `        var __rows = await _db.${dbSet}.Where(e => e.StreamType == "${streamType}" && e.StreamId == __sid).OrderBy(e => e.Version).ToListAsync(cancellationToken);`,
      `        ${renderDotnetLogCall("aggregateLoaded", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "id", valueExpr: "id.Value" },
        { name: "found", valueExpr: "__rows.Count > 0" },
      ])}`,
      "        if (__rows.Count == 0) return null;",
      ...(tenancy
        ? [
            // A foreign tenant's stream reads as absent (404): no existence leak.
            // The command (append) load rides this too.
            `        var __inst = ${agg.name}._FromEvents(id, __rows.Select(RowToEvent).ToList());`,
            `        __inst._AdoptStreamTenant(${tenancy.metadata.map((m) => `__rows[0].${N.prop(m.field)}`).join(", ")});`,
            ...(defaultScope
              ? [`        return _TenantVisible(__inst) ? __inst : null;`]
              : [`        return __inst;`]),
          ]
        : [`        return ${agg.name}._FromEvents(id, __rows.Select(RowToEvent).ToList());`]),
      "    }",
      ...(defaultScope
        ? ["", `    private static bool _TenantVisible(${agg.name} x) => ${defaultScope};`]
        : []),
      ...writeScopeMethod,
      "",
      `    public async Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${idClass}> ids, CancellationToken cancellationToken = default)`,
      "    {",
      `        if (ids.Count == 0) return ${CS_NAME.Array}.Empty<${agg.name}>();`,
      `        var __out = new List<${agg.name}>();`,
      "        foreach (var __id in ids)",
      "        {",
      "            var __loaded = await GetByIdAsync(__id, cancellationToken);",
      "            if (__loaded != null) __out.Add(__loaded);",
      "        }",
      "        return __out;",
      "    }",
      "",
      `    public async ${bclTask} SaveAsync(${agg.name} aggregate, CancellationToken cancellationToken = default)`,
      "    {",
      "        var __pending = aggregate.PullEvents();",
      ...(durable ? ["        IReadOnlyList<IDomainEvent> __afterCommit = __pending;"] : []),
      "        if (__pending.Count > 0)",
      "        {",
      "            var __sid = aggregate.Id.Value.ToString();",
      // Expected-version append (M-T6.98): continue from the version THIS
      // handle was folded to, not from a `Max(Version)` re-read here — a
      // re-read lets a handle loaded before another append keep a decision
      // taken on its stale fold.
      "            var __version = aggregate._StreamVersion;",
      // A NEW stream is stamped from the principal (the capability's `onCreate`
      // stamp); every later append carries the loaded stream's tenant forward.
      ...(tenancy ? ["            if (__version == 0) aggregate._StampOnCreate();"] : []),
      `            var __appended = new List<${recordCls}>();`,
      "            foreach (var __ev in __pending)",
      "            {",
      "                __version++;",
      `                var __rec = new ${recordCls}`,
      "                {",
      `                    StreamType = "${streamType}",`,
      "                    StreamId = __sid,",
      "                    Version = __version,",
      "                    Type = __ev.GetType().Name,",
      "                    Data = System.Text.Json.JsonSerializer.Serialize((object)__ev, __json),",
      `                    OccurredAt = ${CS_NAME.DateTime}.UtcNow,`,
      ...(tenancy
        ? tenancy.metadata.map(
            (m) => `                    ${N.prop(m.field)} = aggregate.${N.prop(m.field)},`,
          )
        : []),
      "                };",
      `                _db.${dbSet}.Add(__rec);`,
      "                __appended.Add(__rec);",
      "            }",
      // The (stream_id, version) PK IS the event stream's optimistic-concurrency
      // control: a stale handle's append re-inserts a version that exists and
      // loses with a Postgres 23505.  EF surfaces it as a
      // DbUpdateException with a PostgresException inner; translate it to the EF
      // concurrency exception the DomainExceptionFilter maps to 409 (parity with
      // the `versioned` guarded write's stale-write rejection).
      // Transactional outbox: the durable events' outbox rows are staged on the
      // same change tracker BEFORE the one SaveChangesAsync, so they commit with
      // the stream rows; only the rest dispatch after it.
      ...(durable
        ? streamCaptureLines(
            ns,
            "            ",
            "_events.RecordDurableAsync(__pending, null, cancellationToken)",
            !!tenancy,
          )
        : []),
      "            try",
      "            {",
      "                await _db.SaveChangesAsync(cancellationToken);",
      "            }",
      "            catch (Microsoft.EntityFrameworkCore.DbUpdateException __ex)",
      '                when (__ex.InnerException is Npgsql.PostgresException { SqlState: "23505" })',
      "            {",
      "                foreach (var __rec in __appended) _db.Entry(__rec).State = EntityState.Detached;",
      `                throw new Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException(${csSentence("version-conflict", `${agg.name} {__sid}`)}, __ex);`,
      "            }",
      // Append-only rows are never updated through this context, so they are
      // detached once written.  Left tracked, a second handle's stale append
      // of the same (stream_type, stream_id, version) key failed IN EF —
      // "another instance with the same key value is already being tracked",
      // a 500 — instead of reaching the database's key and its 409.
      "            foreach (var __rec in __appended) _db.Entry(__rec).State = EntityState.Detached;",
      "            aggregate._StreamVersion = __version;",
      "        }",
      `        ${renderDotnetLogCall("repositorySave", [
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "id", valueExpr: "aggregate.Id.Value" },
      ])}`,
      ...(tenancy ? streamOriginFrameLines(ns, "        ") : []),
      `        foreach (var ev in ${durable ? "__afterCommit" : "__pending"})`,
      "        {",
      `            ${renderDotnetLogCall("eventDispatched", [
        { name: "event_type", valueExpr: "ev.GetType().Name" },
        { name: "aggregate", valueExpr: `"${agg.name}"` },
        { name: "id", valueExpr: "aggregate.Id.Value" },
      ])}`,
      "            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);",
      "        }",
      "    }",
      "",
      // Load every stream, fold each — the in-memory source for finds.
      `    private async Task<List<${agg.name}>> _LoadAllAsync(CancellationToken cancellationToken)`,
      "    {",
      `        var __rows = await _db.${dbSet}.Where(e => e.StreamType == "${streamType}").OrderBy(e => e.StreamId).ThenBy(e => e.Version).ToListAsync(cancellationToken);`,
      "        var __byStream = new Dictionary<string, List<IDomainEvent>>();",
      "        foreach (var __r in __rows)",
      "        {",
      "            if (!__byStream.TryGetValue(__r.StreamId, out var __streamEvents))",
      "            {",
      "                __streamEvents = new List<IDomainEvent>();",
      "                __byStream[__r.StreamId] = __streamEvents;",
      "            }",
      "            __streamEvents.Add(RowToEvent(__r));",
      "        }",
      ...(tenancy
        ? [
            // Each stream adopts its first row's tenant metadata.
            "        var __first = __rows.GroupBy(__r => __r.StreamId).ToDictionary(__stream => __stream.Key, __stream => __stream.First());",
            "        return __byStream.Select(__kv =>",
            "        {",
            `            var __inst = ${agg.name}._FromEvents(new ${idClass}(${parseId}), __kv.Value);`,
            `            __inst._AdoptStreamTenant(${tenancy.metadata.map((m) => `__first[__kv.Key].${N.prop(m.field)}`).join(", ")});`,
            "            return __inst;",
            "        }).ToList();",
          ]
        : [
            `        return __byStream.Select(__kv => ${agg.name}._FromEvents(new ${idClass}(${parseId}), __kv.Value)).ToList();`,
          ]),
      "    }",
      "",
      `    private static IDomainEvent RowToEvent(${recordCls} __r)`,
      "    {",
      "        return __r.Type switch",
      "        {",
      ...rowToEventArms,
      '            _ => throw new InvalidOperationException($"Unknown event type: {__r.Type}"),',
      "        };",
      "    }",
      ...findMethodLines,
      ...esRunLines,
      "}",
    ) + "\n"
  );
}

/** The `rows=` value for a find's `find_executed` log line.  The catalog field
 *  is an integer count, so an array maps to `.Count` and a single row to 1/0.
 *
 *  A NON-optional single find must NOT spell that as `result == null ? 0 : 1`:
 *  its terminal is `FirstOrDefault(…) ?? throw` (`find-emit.ts` — a miss leaves
 *  as the not-found rung, so the row reaching this line is never null), and the
 *  comparison teaches C#'s flow analysis the opposite — the
 *  following `return result;` becomes **CS8603 Possible null reference return**,
 *  fatal under `/warnaserror`.  A `T?` find keeps the comparison: there the
 *  terminal really is `FirstOrDefault` and the return type admits null. */
/** A find's filter clause as LINQ-to-objects.  The in-memory carriers
 *  (document, event log) filter a rehydrated `IEnumerable`, whose `Where` takes
 *  a `Func`; a criterion-backed clause names the criterion's EF query face
 *  (`.ToExpression()`, an `Expression<Func<…>>`), so it is compiled first. */
export function inMemoryFilter(filter: string): string {
  return filter.replace(/\.ToExpression\(\)\)/g, ".ToExpression().Compile())");
}

/** One in-app capability read restriction an in-memory carrier re-applies to
 *  a retrieval: its predicate over the rehydrated instance, and the capability
 *  an `ignoring` clause names to drop it (absent → never dropped). */
export interface InMemoryCapFilter {
  predicate: ExprIR;
  capability?: string;
}

/** `<Query>Async` for the carriers whose state is not queryable columns —
 *  the document blob and the event-sourced fold, on EF and Dapper alike.  The
 *  port declares the method whatever the saving shape (the handler calls it),
 *  so these carriers answer it in memory: `loadAll` binds `__all` to every
 *  rehydrated candidate, each capability restriction re-applies unless the
 *  call-site `bypass` drops it (deny-sentinel restrictions carry no capability,
 *  so nothing drops them), then the retrieval's `where`, its `sort:` and the
 *  call-site `(offset, limit)` page apply to the sequence. */
export function inMemoryRunMethodLines(
  agg: EnrichedAggregateIR,
  retrievals: readonly RetrievalIR[],
  opts: {
    /** Statement lines (unindented) binding `__all`, given the method's token
     *  and its local namer (a local yields to a same-named retrieval param). */
    loadAll: (ct: string, local: (base: string) => string) => readonly string[];
    capFilters?: readonly InMemoryCapFilter[];
    /** False for the Dapper adapter, whose repositories carry no `_log`. */
    log?: boolean;
  },
): string[] {
  return retrievals.flatMap((r) => {
    const names = r.params.map((p) => p.name);
    const L = csLocalNamer(names, ["__q", "result", "x", "__p", "__skip", "__take"]);
    const own = csReadOwnParams(names);
    const x = L("x");
    const caps = (opts.capFilters ?? []).map((c) => {
      const pred = `(${renderCsExpr(c.predicate, { thisName: x, agg, currentUserExpr: AMBIENT_CURRENT_USER })})`;
      return c.capability
        ? `(${own.bypass}.All || (${own.bypass}.Capabilities?.Contains(${JSON.stringify(c.capability)}) ?? false) || ${pred})`
        : pred;
    });
    const where = renderCsExpr(r.where, {
      thisName: x,
      agg,
      currentUserExpr: AMBIENT_CURRENT_USER,
    });
    const conds = [...caps, `(${where})`].join(" && ");
    const order = inMemoryOrderByClauseFor(r, x, agg);
    return [
      "",
      `    public async Task<IReadOnlyList<${agg.name}>> ${N.type(r.name)}Async(${renderRetrievalParamsWithCt(r.params)})`,
      "    {",
      ...opts.loadAll(own.ct, L).map((l) => `        ${l}`),
      `        IEnumerable<${agg.name}> ${L("__q")} = __all.Where(${x} => ${conds})${order};`,
      `        if (${own.page} is { } ${L("__p")})`,
      "        {",
      `            if (${L("__p")}.offset is { } ${L("__skip")}) ${L("__q")} = ${L("__q")}.Skip(${L("__skip")});`,
      `            if (${L("__p")}.limit is { } ${L("__take")}) ${L("__q")} = ${L("__q")}.Take(${L("__take")});`,
      "        }",
      `        var ${L("result")} = ${L("__q")}.ToList();`,
      ...(opts.log === false
        ? []
        : [
            `        ${renderDotnetLogCall("findExecuted", [
              { name: "aggregate", valueExpr: `"${agg.name}"` },
              { name: "find", valueExpr: `"${N.type(r.name)}"` },
              { name: "rows", valueExpr: `${L("result")}.Count` },
            ])}`,
          ]),
      `        return ${L("result")};`,
      "    }",
    ];
  });
}

/**
 * An IN-MEMORY paged find over a NON-RELATIONAL carrier (`shape: document`,
 * `persistedAs: eventLog`) — ledger row `F2-CB-C1`.
 *
 * Both those repositories rehydrate the whole set and run the find's predicate
 * as LINQ-to-objects, and neither had a paged branch: the interface, controller
 * and query handler all read `pagedReturn(find.returnType)` and declared the
 * 5-argument `Paged<T>` contract, while the implementation kept emitting the
 * 1-argument unpaged method — CS0535 (interface member not implemented) plus
 * CS0029 on the return.  The route was built for a contract the repository never
 * offered, from a model that generates and validates clean.
 *
 * The semantics are java's shipped in-memory implementation
 * (`AccountRepositoryImpl.byOwner` — filter, then a whitelisted sort, then
 * skip/limit, with `total` counted BEFORE the page): `sortableFields` is the
 * same allowlist the relational branch uses, so an unknown `?sort=` key can
 * never reach a property name, and the default order is the id.  Sorting goes
 * through ONE boxing key selector rather than a switch of lambdas, because the
 * sortable set spans `string` / `int` / `decimal` / `DateTime` / enum and only
 * `object?` unifies them; the id sorts on its `.Value`, since the generated id
 * is a `readonly record struct` and record structs are not `IComparable`.
 */
export function inMemoryPagedFindLines(
  agg: EnrichedAggregateIR,
  f: FindIR,
  opts: { loadAll: string; filter: string; usesUser: boolean; log?: boolean },
): string[] {
  // `items` yields to a same-named find param (CS0136).
  const items = csLocalNamer(f.params.map((p) => p.name))("items");
  // One typed arm per sortable key, ordered by the one sort order
  // (`src/ir/plan/sort-order.ts`) through its comparer; LINQ's sort is stable.
  const ordered = (key: string, comparer: string | undefined) => {
    const c = comparer ? `, ${comparer}` : "";
    return `dir == "desc" ? __matched.OrderByDescending(__x => ${key}${c}) : __matched.OrderBy(__x => ${key}${c})`;
  };
  const sortArms = sortableFields(agg)
    .filter((wf) => wf !== "id")
    .map(
      (wf) =>
        `"${wf}" => ${ordered(`__x.${N.prop(wf)}`, csSortComparer(agg.fields.find((x) => x.name === wf)?.type))}`,
    )
    .join(", ");
  return [
    `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParamsWithCt(
      f.params,
      opts.usesUser,
      ["int page", "int pageSize", "string sort", "string dir"],
    )})`,
    "    {",
    `        ${opts.loadAll}`,
    `        var __matched = __all${opts.filter}.ToList();`,
    "        var __total = __matched.Count;",
    "        var __totalPages = pageSize > 0 ? (int)System.Math.Ceiling((double)__total / pageSize) : 0;",
    `        var __ordered = sort switch { ${sortArms}${sortArms ? ", " : ""}_ => ${declaredInMemoryOrder(agg, f) ?? ordered("__x.Id.Value", undefined)} };`,
    `        var ${items} = __ordered.Skip((page - 1) * pageSize).Take(pageSize).ToList();`,
    // The Dapper mirrors carry no `_log` (no Dapper repository logs a read
    // today), so the caller can drop the event rather than reference a field
    // the class does not declare (CS0103).
    ...(opts.log === false
      ? []
      : [
          `        ${renderDotnetLogCall("findExecuted", [
            { name: "aggregate", valueExpr: `"${agg.name}"` },
            { name: "find", valueExpr: `"${f.name}"` },
            { name: "rows", valueExpr: `${items}.Count` },
          ])}`,
        ]),
    `        return new Paged<${agg.name}>(${items}, page, pageSize, __total, __totalPages);`,
    "    }",
  ];
}

/** An unwhitelisted `sort` (the route's `""` default) takes the read's
 *  declared order (`defaultSortOrder`) — term by term, each through the one
 *  sort order's comparer; `undefined` when the read declares none. */
function declaredInMemoryOrder(agg: EnrichedAggregateIR, f: FindIR): string | undefined {
  const declared = defaultSortOrder(f.defaultSort);
  if (!declared) return undefined;
  return `__matched${declared
    .map((t, i) => {
      const comparer = csSortComparer(agg.fields.find((x) => x.name === t.field)?.type);
      const method =
        i === 0
          ? t.direction === "desc"
            ? "OrderByDescending"
            : "OrderBy"
          : t.direction === "desc"
            ? "ThenByDescending"
            : "ThenBy";
      return `.${method}(__x => __x.${N.prop(t.field)}${comparer ? `, ${comparer}` : ""})`;
    })
    .join("")}`;
}

function findRowsExpr(returnType: TypeIR, result = "result"): string {
  if (returnType.kind === "array") return `${result}.Count`;
  return returnType.kind === "optional" ? `${result} == null ? 0 : 1` : "1";
}

function renderParamsWithCt(
  params: ParamIR[],
  usesUser: boolean = false,
  extra: string[] = [],
): string {
  const head = [
    ...params.map((p) => `${renderCsType(p.type)} ${N.binding(p.name)}`),
    ...extra,
    usesUser ? "User currentUser" : null,
  ]
    .filter(Boolean)
    .join(", ");
  const { ct } = csReadOwnParams(params.map((p) => p.name));
  return head.length > 0
    ? `${head}, CancellationToken ${ct} = default`
    : `CancellationToken ${ct} = default`;
}

/** Retrieval params + an optional call-site `page` argument
 *  (`(int? offset, int? limit)? page`) + CancellationToken.  `page` is
 *  never part of the retrieval declaration (retrieval.md) — it rides on
 *  the run method. */
export function renderRetrievalParamsWithCt(params: ParamIR[]): string {
  const own = csReadOwnParams(params.map((p) => p.name));
  const head = [
    ...params.map((p) => `${renderCsType(p.type)} ${N.binding(p.name)}`),
    `(int? offset, int? limit)? ${own.page} = null`,
  ].join(", ");
  // The `bypass` param carries an inline read's `ignoring` clause
  // (named-filter-bypass.md §11) from the call site to the shared retrieval
  // method — in DOMAIN terms (`FilterBypass`, capability names), NOT EF
  // `IgnoreQueryFilters` vocabulary, so the repository PORT stays ORM-neutral
  // (audit S7); the adapter translates it.  `cancellationToken` MUST stay last
  // (CA1068, an error under `/warnaserror`), so `bypass` sits before it; call
  // sites pass `cancellationToken` NAMED (it follows the optional `page`).
  // All three yield to a same-named retrieval param — see `csReadOwnParams`.
  return `${head}, FilterBypass ${own.bypass} = default, CancellationToken ${own.ct} = default`;
}
