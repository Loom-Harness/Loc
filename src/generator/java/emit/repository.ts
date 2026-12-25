import { type ReadOrderTerm, readSortFor } from "../../../ir/enrich/read-scope.js";
import { aggregateTableName } from "../../../ir/enrich/storage-names.js";
import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import { clientSortTieBreak, domainFindShape, singleReadOrder } from "../../../ir/plan/index.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
import type {
  EnrichedAggregateIR,
  FindIR,
  PayloadIR,
  RepositoryIR,
  RetrievalIR,
  SortTermIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { type AggPool, discriminatorValue } from "../../../ir/util/inheritance.js";
import { findRaisesNotFound } from "../../../ir/util/key-lookup.js";
import { responseWireFor } from "../../../ir/util/response-wire.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import {
  bypassedFilterNames,
  type FilterBypass,
  wrapWithFilterBypass,
  writeScopeFilterName,
} from "../capability-filter.js";
import { isMangled, javaLocals, localOf, movedLocalOrUndefined } from "../java-ident.js";
import { J } from "../java-symbols.js";
import { configPkg, kernelPkg, projectTypesImport } from "../layout.js";
import {
  boxedJavaType,
  javaSortComparator,
  renderJavaExpr,
  renderJavaType,
} from "../render-expr.js";
import { renderJpqlWhere } from "../render-jpql.js";
import { sqlRestrictionIdent } from "../sql-ident.js";
import { renderJavaCacheEvict } from "./by-id-cache.js";
import { JAVA_FIND_ABSENCE_THROW, javaNotFoundThrow } from "./common.js";
import {
  guardHelperLines,
  guardMethodLines,
  takesExpectedVersion,
} from "./jpa-save-precondition.js";
import { ADMIT_METHOD, hasAdmittedReferences, refAdmissionMethod } from "./ref-admission.js";

const N = DOMAIN_NAMES.java;
const OPTIONAL = javaRef("java.util", "Optional");
const COMPARATOR = javaRef("java.util", "Comparator");
const PAGE = javaRef("org.springframework.data.domain", "Page");
const PAGEABLE = javaRef("org.springframework.data.domain", "Pageable");
const PAGE_REQUEST = javaRef("org.springframework.data.domain", "PageRequest");
const SORT = javaRef("org.springframework.data.domain", "Sort");
const QUERY = javaRef("org.springframework.data.jpa.repository", "Query");
const MODIFYING = javaRef("org.springframework.data.jpa.repository", "Modifying");
const JPA_SPECIFICATION_EXECUTOR = javaRef(
  "org.springframework.data.jpa.repository",
  "JpaSpecificationExecutor",
);
const PARAM = javaRef("org.springframework.data.repository.query", "Param");
const ENTITY_MANAGER = javaRef("jakarta.persistence", "EntityManager");
const PERSISTENCE_CONTEXT = javaRef("jakarta.persistence", "PersistenceContext");
const TRANSACTIONAL = javaRef("org.springframework.transaction.annotation", "Transactional");
const OPTIMISTIC_LOCK_FAILURE = javaRef(
  "org.springframework.orm",
  "ObjectOptimisticLockingFailureException",
);

/** The cross-backend `Paged<T>` carrier (`domain.common`). */
function pagedRef(basePkg: string): string {
  return javaRef(kernelPkg(basePkg), "Paged");
}

// ---------------------------------------------------------------------------
// Repository emission — three artifacts per aggregate:
//
//   1. `<Agg>Repository`        (domain)        — the port the domain and
//      application layers see: save / findById / getById / findAll /
//      delete + the declared finds.
//   2. `<Agg>JpaRepository`     (infrastructure) — Spring Data JPA
//      interface; IR-derived finds render as `@Query` JPQL (derived
//      method names can't express an arbitrary ExprIR filter —
//      java-backend.md).
//   3. `<Agg>RepositoryImpl`    (infrastructure) — @Repository bean
//      delegating to (2); getById maps the miss to
//      AggregateNotFoundException (→ 404 in the controller advice).
// ---------------------------------------------------------------------------

export interface JavaRepoCtx {
  basePkg: string;
  /** The package of a generated enum, by name (enum literals in JPQL). */
  enumPkgOf: (enumName: string) => string;
  /** The aggregate's cached by-id read (`src/ir/plan/cache.ts`): its `save` /
   *  `delete` evict the written id's entry. */
  cache?: CachedByIdRead;
  /** Package of the domain interface (layout-resolved). */
  domainPkg: string;
  /** Package of the Spring Data interface + impl (layout-resolved). */
  infraPkg: string;
  /** Package the entity classes live in (imported by infra when it differs). */
  entityPkg: string;
  /** Package the reified `<Agg>Criteria` factories live in. */
  criteriaPkg?: string;
  /** Package `OffsetLimitPageRequest` lives in (infrastructure.persistence). */
  persistencePkg?: string;
  /** True when some workflow / handler body drops a tentative change to this
   *  aggregate (the error arm of a `match` over a guarded call's result,
   *  `discardedAggregates`): the repository then carries `discard`. */
  discards?: boolean;
  /** Retrievals targeting this aggregate (named query bundles). */
  retrievals?: RetrievalIR[];
  /** The method that runs a retrieval (`queryMethodName`). */
  queryMethod: (retrieval: string) => string;
  /** The `<Agg>Criteria` factory of a criterion (`criterionFactoryName`). */
  criterionFactory: (criterion: string) => string;
  /** True when the retrieval's `where` is exactly an eligible criterion
   *  reference — the impl then consumes the Specification factory. */
  isReified?: (r: RetrievalIR) => boolean;
  /** True when this aggregate declares a `provenanced` field (provenance.md):
   *  the save impl drains the per-write lineage buffer into provenance_records
   *  in the same `@Transactional` boundary as the aggregate save. */
  provenance?: boolean;
  /** §11.6: the PROMOTED non-principal capabilities for this aggregate — those
   *  some read `ignoring`s, emitted as bypassable Hibernate named @Filters on the
   *  entity (capability-filter.ts).  A find / retrieval that drops one of
   *  these is wrapped with `session.disableFilter`/`enableFilter` in the impl. */
  promotedCaps?: ReadonlySet<string>;
  /** The Hibernate named filters a read of this aggregate runs under, by
   *  capability (capability-filter.ts `bypassFilterNames`) — under TPH they
   *  are hosted on the root, so a concrete's bypass names the root's filters. */
  bypassFilters?: ReadonlyMap<string, readonly string[]>;
  /** True when this aggregate's entity host declares a static restriction
   *  (capability-filter.ts `hasStaticRestriction`): its `findById` is then a
   *  JPQL query, so a row already in the session is still re-checked in SQL. */
  staticRestriction?: boolean;
  /** §11.6: per-retrieval-name UNION bypass spec, drawn from the inline
   *  `Repo.run(<Retrieval>(…)) ignoring …` call-sites in the context's workflows.
   *  A retrieval's impl method is SHARED across call-sites, so its
   *  promoted-cap disable set is the union of every site's bypass. */
  bypassByRetrieval?: ReadonlyMap<string, FilterBypass>;
  /** The schema the aggregate's table lives in (binding-resolved), for the
   *  native version-counter SQL; absent for the default schema. */
  schema?: string;
  /** Enums whose Java constants are mangled; the guarded write binds their
   *  stored spelling through the codec. */
  mangledEnums?: ReadonlySet<string>;
  /** The aggregate pool, to resolve a TPH concrete's shared table + `kind`. */
  pool?: AggPool;
  /** The context's payloads — the declared `<Agg>Response` record the in-memory
   *  sort reads its column types from. */
  payloads: readonly PayloadIR[];
}

/** The version-counter CAS of a row-version-guarded save, as NATIVE SQL over
 *  the aggregate's table.
 *
 *  It cannot be JPQL: Hibernate applies an entity's enabled `@Filter`s (and its
 *  `@SQLRestriction`) to a bulk `update` and to `existsById` exactly as to a
 *  read.  A save is keyed by the id of a row the caller already loaded, so a
 *  read restriction has no say in it — yet `softDelete()` flushes
 *  `is_deleted = true` before the bump, after which `not (is_deleted)` hid the
 *  row from both statements: the bump matched nothing, the existence probe
 *  said "no row", no 409 was raised, and the version silently stayed put
 *  (`restore()` likewise, on a row the filter already hid).  Native SQL carries
 *  no filter and no restriction.  A TPH concrete keeps the discriminator guard
 *  JPQL `update <Concrete>` applied implicitly, so a foreign-subtype id still
 *  matches nothing. */
function versionCasSql(
  agg: EnrichedAggregateIR,
  ctx: JavaRepoCtx,
): { bump: string; count: string } {
  const pool = ctx.pool ?? [agg];
  const table = sqlRestrictionIdent(aggregateTableName(agg, pool));
  const qualified = ctx.schema ? `${sqlRestrictionIdent(ctx.schema)}.${table}` : table;
  const vc = sqlRestrictionIdent(snake(ROW_VERSION_FIELD));
  const kind = discriminatorValue(agg, pool);
  const kindGuard = kind ? ` and kind = '${kind}'` : "";
  return {
    bump: `update ${qualified} set ${vc} = ${vc} + 1 where id = :id and ${vc} = :expected${kindGuard}`,
    count: `select count(*) from ${qualified} where id = :id${kindGuard}`,
  };
}

// A JPA property PATH — every segment is the (possibly mangled) java field the
// entity emitter declared, not the `.ddd` name.
const dottedSortPath = (t: SortTermIR): string => t.path.map((s) => N.field(s.name)).join(".");

/** `Sort.by(Sort.Order.asc("a.b"), …, Sort.Order.asc("id"))` for the
 *  Specification path — the declared terms with the `id` tie-break, or `id`
 *  alone (`readSortFor`), never `Sort.unsorted()`. */
function springSort(sort: readonly SortTermIR[]): string {
  const orders = readSortFor(sort).map(
    (t) => `${SORT}.Order.${t.direction}(${JSON.stringify(dottedSortPath(t))})`,
  );
  return `${SORT}.by(${orders.join(", ")})`;
}

/** `.and(Sort.by(Sort.Order.asc("id")))` — the terms a page sorted by the
 *  caller's `?sort=` key takes after that key (`clientSortTieBreak`). */
function javaClientSortTieBreak(): string {
  const orders = clientSortTieBreak().map(
    (t) => `${SORT}.Order.${t.direction}(${JSON.stringify(N.field(t.field))})`,
  );
  return `.and(${SORT}.by(${orders.join(", ")}))`;
}

/** The Spring `Sort` of a page sorted by the caller's whitelisted key (held
 *  in `prop`, its java attribute name), then the tie-break.  A text or enum
 *  key sorts by code point like every other sort (`src/ir/plan/sort-order.ts`):
 *  Spring's `Sort` has no collation, so that key is an unsafe JPQL order over
 *  the read's `@Query`. */
function javaClientSort(agg: EnrichedAggregateIR, prop: string): string {
  const dir = `"desc".equals(dir) ? ${SORT}.Direction.DESC : ${SORT}.Direction.ASC`;
  const byField = `${SORT}.by(${dir}, ${prop})`;
  const codePoint = codePointSortFields(agg.fields);
  const collated = sortableFields(agg).filter((wf) => wf !== "id" && codePoint.has(wf));
  if (collated.length === 0) return `${byField}${javaClientSortTieBreak()}`;
  const keys = collated.map((wf) => JSON.stringify(wf)).join(", ");
  return `(java.util.Set.of(${keys}).contains(__sortField) ? org.springframework.data.jpa.domain.JpaSort.unsafe(${dir}, "collate(" + ${prop} + " as ucs_basic)") : ${byField})${javaClientSortTieBreak()}`;
}

/** The Spring `Sort` of a read's declared order (`defaultSortOrder`): a text
 *  or enum column through an unsafe JPQL `collate(… as ucs_basic)` order. */
function javaDeclaredSort(terms: readonly ReadOrderTerm[], codePoint: ReadonlySet<string>): string {
  const one = (t: ReadOrderTerm): string => {
    const name = N.field(t.field);
    const dir = `${SORT}.Direction.${t.direction === "desc" ? "DESC" : "ASC"}`;
    return codePoint.has(t.field)
      ? `org.springframework.data.jpa.domain.JpaSort.unsafe(${dir}, ${JSON.stringify(`collate(${name} as ucs_basic)`)})`
      : `${SORT}.by(${dir}, ${JSON.stringify(name)})`;
  };
  return terms.map(one).reduce((acc, t) => `${acc}.and(${t})`);
}

/** ` order by e.a.b asc, …, e.id asc` for the JPQL path (`readSortFor`).  A
 *  text or enum column sorts by code point (the one sort order —
 *  `src/ir/plan/sort-order.ts`): HQL's `collate(… as …)`. */
function jpqlOrderBy(sort: readonly SortTermIR[], codePoint: ReadonlySet<string>): string {
  return ` order by ${readSortFor(sort)
    .map((t) =>
      t.path.length === 1 && codePoint.has(t.path[0]!.name)
        ? `collate(e.${dottedSortPath(t)} as ucs_basic) ${t.direction}`
        : `e.${dottedSortPath(t)} ${t.direction}`,
    )
    .join(", ")}`;
}

/** Whether a retrieval's order needs a code-point collation on any term. */
function sortCollates(sort: readonly SortTermIR[], codePoint: ReadonlySet<string>): boolean {
  return readSortFor(sort).some((t) => t.path.length === 1 && codePoint.has(t.path[0]!.name));
}

/** A Specification that only ORDERS — the retrieval's terms, text and enum
 *  columns collated by code point through Hibernate's `collate`.  A Spring
 *  `Sort` cannot carry a collation, so this read passes `Sort.unsorted()` and
 *  orders inside the query (Spring drops a spec's ordering from the count
 *  query itself). */
function javaOrderingSpec(sort: readonly SortTermIR[], codePoint: ReadonlySet<string>): string {
  const orders = readSortFor(sort).map((t) => {
    const name = t.path[0]!.name;
    const path = t.path.map((s) => `.get(${JSON.stringify(N.field(s.name))})`).join("");
    const key =
      t.path.length === 1 && codePoint.has(name)
        ? `((org.hibernate.query.criteria.HibernateCriteriaBuilder) cb).collate(root${path}.as(String.class), "ucs_basic")`
        : `root${path}`;
    return `cb.${t.direction}(${key})`;
  });
  return `(root, query, cb) -> { query.orderBy(java.util.List.of(${orders.join(", ")})); return null; }`;
}

/** A `sort:` term as a chained accessor key extractor over `x`
 *  (`x.a().b()`) for an in-memory `Comparator`. */
function inMemorySortKey(t: SortTermIR): string {
  return `x -> x.${t.path.map((s) => `${N.prop(s.name)}()`).join(".")}`;
}

/** The in-memory `Comparator<Agg>` chain for a retrieval's `sort:`, or
 *  null when unsorted.  Each term is keyed off the accessor path; `desc`
 *  reverses that single term (`Comparator.comparing(...).reversed()`). */
function inMemoryComparator(sort: readonly SortTermIR[], agg: EnrichedAggregateIR): string | null {
  if (sort.length === 0) return null;
  const term = (t: SortTermIR): string => {
    // A root field compares by the one sort order; a deeper path by value.
    const keyType =
      t.path.length === 1 ? agg.fields.find((f) => f.name === t.path[0]!.name)?.type : undefined;
    const base = keyType
      ? `${COMPARATOR}.comparing((${javaProjectRef(agg.name)} x) -> x.${t.path.map((p) => `${N.prop(p.name)}()`).join(".")}, ${javaSortComparator(keyType)})`
      : `${COMPARATOR}.<${agg.name}, Comparable>comparing(${inMemorySortKey(t)})`;
    return t.direction === "desc" ? `${base}.reversed()` : base;
  };
  return sort
    .map(term)
    .reduce((acc, t, i) => (i === 0 ? t : `${acc}.thenComparing(${term(sort[i])})`));
}

/** Document- / event-sourced repositories can't push a retrieval into the
 *  store (the jsonb document / event log is not a query target), so each
 *  one rehydrates every aggregate via `findAll()`, evaluates the
 *  retrieval's `where` predicate (a typed `ExprIR`) in memory through the
 *  Java expression renderer, applies the `sort:` as a `Comparator`, and —
 *  for the paged overload — offset/limits the result (null offset → 0,
 *  null limit → unbounded).  The .NET document/event repos take the same
 *  hydrate-then-filter shape.  Returns the method lines (their types —
 *  `Comparator` for a sorted retrieval — are referenced as markers). */
/** Names an in-memory (document / event-store) read method spells itself —
 *  the `x` / `o` lambda parameters of its predicate and comparators, the
 *  `all` / `items` / `result` / `__comparator` / `__sortField` locals, the paging
 *  controls, and the principal binding.  A find / retrieval param landing
 *  here moves to `<name>_` (`javaLocals`); every other param keeps `jid`. */
export const IN_MEMORY_READ_NAMES: ReadonlySet<string> = new Set([
  "x",
  "o",
  "all",
  "items",
  "result",
  "__comparator",
  "__sortField",
  "page",
  "pageSize",
  "sort",
  "dir",
  "offset",
  "limit",
  "currentUser",
  "currentUserAccessor",
]);

/** The `paramExpr` render hook for an in-memory read's moved params — spread
 *  into the render context, and absent (so the context is unchanged) when
 *  nothing moved. */
export function inMemoryParamExpr(locals: ReadonlyMap<string, string>): {
  paramExpr?: (name: string) => string | undefined;
} {
  return [...locals].some(([n, l]) => l !== N.binding(n))
    ? { paramExpr: (n) => movedLocalOrUndefined(locals, n) }
    : {};
}

export function inMemoryRetrievalLines(
  agg: EnrichedAggregateIR,
  retrievals: readonly RetrievalIR[],
  /** The method that runs a retrieval (`queryMethodName`). */
  queryMethod: (retrieval: string) => string,
  /** §11.6: the promoted-cap `.filter(...)` clause to re-apply for a retrieval's
   *  method (minus the caps the retrieval's inline `Repo.run` call-sites
   *  `ignoring`).  `findAll()` applies only the always-on caps here, so a
   *  document repo must conjoin the promoted ones it doesn't bypass.  Returns ""
   *  when there are none.  Absent → no promoted re-application (event store /
   *  the relational path's always-on @Filter handles it at the DB). */
  promotedClauseFor?: (retrievalName: string, varName: string) => string,
  /** The rehydrate call each method streams off.  Defaults to the
   *  canonical `findAll()`.  A document repo whose aggregate carries a
   *  BYPASSABLE capability filter passes the unfiltered `rehydrateAll()`
   *  instead — `findAll()` is itself a scoped read there, so a
   *  retrieval that `ignoring`s a cap cannot widen out of it. */
  baseCall?: string,
  /** Statement lines emitted before a retrieval's `return` (e.g. binding
   *  `currentUser` for a principal capability conjunct evaluated in-app). */
  preludeFor?: (retrievalName: string) => readonly string[],
): string[] {
  if (retrievals.length === 0) return [];
  return retrievals.flatMap((r) => {
    // The params are closed over by the `x ->` predicate / comparator lambdas
    // and sit beside `offset` / `limit` — a param named like one moves.
    const locals = javaLocals(
      r.params.map((p) => p.name),
      IN_MEMORY_READ_NAMES,
    );
    const declared = r.params.map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`);
    const where = renderJavaExpr(r.where, {
      thisName: "x",
      agg,
      accessorProps: true,
      ...inMemoryParamExpr(locals),
    });
    const cmp = inMemoryComparator(r.sort, agg);
    const promotedClause = promotedClauseFor?.(r.name, "x") ?? "";
    const filtered = `${baseCall ?? "findAll()"}.stream().filter(x -> ${where})${promotedClause}`;
    const sorted = cmp ? `${filtered}.sorted(${cmp})` : filtered;
    const prelude = [...(preludeFor?.(r.name) ?? [])];
    const bareParams = declared.join(", ");
    const pagedParams = [bareParams, "Integer offset, Integer limit"].filter(Boolean).join(", ");
    return [
      `    @Override`,
      `    public ${J.List}<${javaProjectRef(agg.name)}> ${queryMethod(r.name)}(${bareParams}) {`,
      ...prelude,
      `        return ${sorted}.toList();`,
      `    }`,
      ``,
      `    @Override`,
      `    public ${J.List}<${javaProjectRef(agg.name)}> ${queryMethod(r.name)}(${pagedParams}) {`,
      ...prelude,
      `        return ${sorted}`,
      `            .skip(offset == null ? 0L : offset.longValue())`,
      `            .limit(limit == null ? Long.MAX_VALUE : limit.longValue())`,
      `            .toList();`,
      `    }`,
      ``,
    ];
  });
}

/** The enrichment-injected parameterless `all` find — already covered by
 *  the canonical `findAll()` surface (and the GET / route), so every
 *  emitter skips it. */
export function isAutoAllFind(f: FindIR): boolean {
  return f.name === "all" && f.params.length === 0 && !f.filter;
}

/** The declared finds an emitter should surface. */
export function declaredFinds(repo: RepositoryIR | undefined): FindIR[] {
  return (repo?.finds ?? []).filter((f) => !isAutoAllFind(f));
}

/** `find x(): T paged` — the carrier-bounded paged find. */
export function isPagedFind(f: FindIR): boolean {
  return f.returnType.kind === "genericInstance" && f.returnType.ctor === "paged";
}

/** True when the implicit `all` findAll returns the `paged` wire — the
 *  plain single-table relational case.  Document / embedded / event-sourced /
 *  inheritance-subtype aggregates keep the bare `List` findAll (excluded by the
 *  enrichment predicate), so this is false for them.  Drives the paged relational
 *  `all<Agg>` surface (repository `findAllPaged` + the `Paged`/​`<Agg>Paged`
 *  service/controller shapes). */
export function isPagedAutoAll(repo: RepositoryIR | undefined): boolean {
  const all = (repo?.finds ?? []).find(isAutoAllFind);
  return all ? isPagedFind(all) : false;
}

/** In-memory server-side sort for the non-relational paged impls
 *  (document-store / event-store, which page a materialised `List<Agg>`).
 *  Emits a typed `Comparator<Agg>` switched on the whitelisted `sort` key —
 *  `comparingInt`/`comparingLong` for numeric columns, `comparing` for the
 *  rest, `id.toString()` as the stable default — reversed for `dir == "desc"`.
 *  Returns the declaration lines; the caller sorts `<listVar>` through `__comparator`.
 *  Uses record-style accessors (`Agg::field`). */
export function inMemoryPagedSortLines(
  agg: EnrichedAggregateIR,
  payloads: readonly PayloadIR[],
  find: FindIR,
): string[] {
  const fields = sortableFields(agg).filter((wf) => wf !== "id");
  const wireType = (wf: string): TypeIR | undefined =>
    responseWireFor(payloads, agg).find((f) => f.name === wf)?.type;
  const arm = (wf: string): string => {
    const t = wireType(wf);
    const prim = t?.kind === "primitive" ? t.name : undefined;
    // The `case` label is the WIRE sort key (`?sort=case`); the method
    // reference names the java accessor, which is mangled when the `.ddd` name
    // is a reserved word.
    if (prim === "int")
      return `            case "${wf}" -> java.util.Comparator.comparingInt(${javaProjectRef(agg.name)}::${N.prop(wf)});`;
    if (prim === "long")
      return `            case "${wf}" -> java.util.Comparator.comparingLong(${javaProjectRef(agg.name)}::${N.prop(wf)});`;
    // The one sort order (`src/ir/plan/sort-order.ts`): text by code point,
    // an enum by name, an absent key last ascending.
    const field = agg.fields.find((f) => f.name === wf)?.type ?? t;
    return `            case "${wf}" -> java.util.Comparator.comparing(${javaProjectRef(agg.name)}::${N.prop(wf)}, ${javaSortComparator(field)});`;
  };
  return [
    `        String __sortField = java.util.List.of(${sortableFields(agg)
      .map((wf) => `"${wf}"`)
      .join(", ")}).contains(sort) ? sort : "id";`,
    `        java.util.Comparator<${javaProjectRef(agg.name)}> __comparator = switch (__sortField) {`,
    ...fields.map(arm),
    `            default -> java.util.Comparator.comparing(o -> o.id().toString());`,
    `        };`,
    `        if ("desc".equals(dir)) __comparator = __comparator.reversed();`,
    ...declaredInMemoryOrderLines(agg, find),
  ];
}

/** An unwhitelisted `sort` (the route's `""` default) takes the read's
 *  declared order (`defaultSortOrder`), term by term, by the one sort order. */
function declaredInMemoryOrderLines(agg: EnrichedAggregateIR, find: FindIR): string[] {
  const declared = defaultSortOrder(find.defaultSort);
  if (!declared) return [];
  const term = (t: ReadOrderTerm): string => {
    const type = agg.fields.find((f) => f.name === t.field)?.type;
    // The `id` tie-break compares its text, as the unsorted default does.
    const cmp = type
      ? `java.util.Comparator.comparing(${javaProjectRef(agg.name)}::${N.prop(t.field)}, ${javaSortComparator(type)})`
      : `java.util.Comparator.comparing((${javaProjectRef(agg.name)} o) -> o.${N.prop(t.field)}().toString())`;
    return t.direction === "desc" ? `${cmp}.reversed()` : cmp;
  };
  const chain = declared.map(term).reduce((acc, t) => `${acc}.thenComparing(${t})`);
  const whitelist = sortableFields(agg)
    .map((wf) => `"${wf}"`)
    .join(", ");
  return [`        if (!java.util.List.of(${whitelist}).contains(sort)) __comparator = ${chain};`];
}

/** Names a declared-find delegate in the repository IMPL spells itself — the
 *  `jpa` / `em` / `currentUserAccessor` fields and the `result` / `__sortOrder` /
 *  `__sortField` / `__session` locals.  A find param landing here is declared
 *  under a `_`-suffixed name in the impl (`javaLocals`); the port's parameter
 *  names are irrelevant to the override, so only the impl moves. */
const REPO_IMPL_FIND_NAMES: ReadonlySet<string> = new Set([
  "jpa",
  "em",
  "currentUserAccessor",
  "result",
  "__sortOrder",
  "__sortField",
  "__session",
]);

/** Names a JPA retrieval's overloads spell themselves: the paged
 *  overload's `offset` / `limit` params plus everything a find delegate spells
 *  (`REPO_IMPL_FIND_NAMES` — the `jpa` / accessor fields, the bypass
 *  session).  A retrieval param landing here moves to `<name>_`. */
const RETRIEVAL_IMPL_NAMES: ReadonlySet<string> = new Set([
  ...REPO_IMPL_FIND_NAMES,
  "offset",
  "limit",
]);

/** Finds keep their DSL name; a find returning `T[]` → `List<T>`,
 *  a single `T` → `T` (nullable); `T paged` → `Paged<T>` with trailing
 *  `int page, int pageSize` parameters (1-based, cross-backend).
 *  `locals` names each param's Java identifier when it differs from `jid`. */
function findSignature(
  find: FindIR,
  basePkg: string,
  locals: ReadonlyMap<string, string> = new Map(),
): string {
  const params = [
    ...find.params.map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`),
    ...(isPagedFind(find) ? ["int page", "int pageSize", "String sort", "String dir"] : []),
  ].join(", ");
  const ret = findReturn(find.returnType, basePkg);
  return `${ret} ${N.op(find.name)}(${params})`;
}

function findReturn(t: TypeIR, basePkg: string): string {
  if (t.kind === "array") {
    return `${J.List}<${boxedJavaType(t.element)}>`;
  }
  if (t.kind === "genericInstance" && t.ctor === "paged") {
    return `${pagedRef(basePkg)}<${boxedJavaType(t.arg)}>`;
  }
  return renderJavaType(t);
}

export function renderJavaRepositoryInterface(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: JavaRepoCtx,
  idClass: string,
): string {
  const findLines = declaredFinds(repo).map(
    (f) => `    ${findSignature(domainFindShape(f, agg.name), ctx.basePkg)};`,
  );
  // Two overloads per retrieval, mirroring .NET's optional call-site
  // `page` tuple: the bare run plus `(…, Integer offset, Integer limit)`
  // (either may be null — partial pages are legal in the DSL).
  const retrievalLines = (ctx.retrievals ?? []).flatMap((r) => {
    // Same spelling as the impl's overrides (`RETRIEVAL_IMPL_NAMES`): a param
    // named `offset` / `limit` would redeclare the paged overload's own.
    const locals = javaLocals(
      r.params.map((p) => p.name),
      RETRIEVAL_IMPL_NAMES,
    );
    const params = r.params
      .map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`)
      .join(", ");
    const pagedParams = [params, "Integer offset, Integer limit"].filter(Boolean).join(", ");
    return [
      `    List<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${params});`,
      ``,
      `    List<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${pagedParams});`,
    ];
  });
  const pagedAll = isPagedAutoAll(repo);
  return lines(
    `package ${ctx.domainPkg};`,
    ``,
    `import java.util.List;`,
    `import java.util.Optional;`,
    ``,
    projectTypesImport(ctx.basePkg),
    projectTypesImport(ctx.basePkg),
    ``,
    `@org.jmolecules.ddd.annotation.Repository`,
    `public interface ${agg.name}Repository {`,
    `    ${javaProjectRef(agg.name)} save(${javaProjectRef(agg.name)} aggregate);`,
    // A write guarded by a `token` the client echoes takes it as `If-Match`.
    ...(takesExpectedVersion(agg)
      ? [
          ``,
          `    ${javaProjectRef(agg.name)} save(${javaProjectRef(agg.name)} aggregate, Integer expectedVersion);`,
        ]
      : []),
    ``,
    `    Optional<${javaProjectRef(agg.name)}> findById(${idClass} id);`,
    ``,
    `    /** @throws ${kernelPkg(ctx.basePkg)}.AggregateNotFoundException on a miss (→ 404). */`,
    `    ${javaProjectRef(agg.name)} getById(${idClass} id);`,
    ``,
    `    List<${javaProjectRef(agg.name)}> findAll();`,
    ``,
    // Paged relational findAll — a bounded page over the single table,
    // server-side sorted.  The plain `List findAll()` above stays for the
    // internal retrieval / in-memory readers.
    pagedAll
      ? `    ${pagedRef(ctx.basePkg)}<${javaProjectRef(agg.name)}> findAllPaged(int page, int pageSize, String sort, String dir);\n`
      : null,
    `    void delete(${javaProjectRef(agg.name)} aggregate);`,
    ...(takesExpectedVersion(agg)
      ? [``, `    void delete(${javaProjectRef(agg.name)} aggregate, Integer expectedVersion);`]
      : []),
    // Drop a loaded aggregate's unsaved changes, so no later flush writes them.
    // A store that writes only on `save` has nothing to drop, hence the no-op
    // default; the JPA impl detaches the managed entity.
    ...(ctx.discards
      ? [
          ``,
          `    /** Drop the unsaved changes of a loaded aggregate: nothing writes them later. */`,
          `    default void discard(${javaProjectRef(agg.name)} aggregate) { }`,
        ]
      : []),
    findLines.length > 0 ? `` : null,
    ...findLines,
    retrievalLines.length > 0 ? `` : null,
    ...retrievalLines,
    `}`,
    ``,
  );
}

export function renderJavaSpringDataRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: JavaRepoCtx,
  idClass: string,
): string {
  const finds = declaredFinds(repo).map((f) => domainFindShape(f, agg.name));
  const retrievals = ctx.retrievals ?? [];
  const anyReified = retrievals.some((r) => ctx.isReified?.(r));
  const enumPkgOf = ctx.enumPkgOf;
  // Every read restriction — tenancy included — is a Hibernate filter or
  // `@SQLRestriction` on the entity (capability-filter.ts `restrictionHostFor`),
  // which Hibernate applies to every query below and to Spring Data's own
  // derived ones (`findAll`, `count`, `existsById`, the `bumpVersion` update).
  // So a query names only the read's own predicate; an `ignoring` read
  // disables the filters it drops in the impl (`wrapBypass`).
  const jpqlWhere = (base: string | null, _bypass?: FilterBypass): string =>
    base ? ` where ${base}` : "";
  const methodLines = finds.flatMap((f) => {
    // A clause-less find (`find byReference(reference: string)`) still filters
    // — by its implicit key match.  Without it the @Query selects every row:
    // a miss answers 200 with some other row, two rows a non-unique 500.
    const own = f.filter;
    const where = jpqlWhere(
      own
        ? renderJpqlWhere(own, {
            alias: "e",
            enumPkgOf,
            mode: "jpql-spring-data",
            aggs: ctx.pool,
          })
        : null,
      { bypassAll: f.bypassAll, bypassCaps: f.bypassCaps },
    );
    const declaredParams = f.params.map(
      (p) => `@${PARAM}("${N.binding(p.name)}") ${renderJavaType(p.type)} ${N.binding(p.name)}`,
    );
    if (isPagedFind(f)) {
      // Spring Data derives the count query from the @Query + Pageable.
      const arg = f.returnType.kind === "genericInstance" ? f.returnType.arg : f.returnType;
      return [
        `    @${QUERY}("select e from ${agg.name} e${where}")`,
        `    ${PAGE}<${boxedJavaType(arg)}> ${N.op(f.name)}(${[...declaredParams, `${PAGEABLE} pageable`].join(", ")});`,
        ``,
      ];
    }
    // A first-match read may match many rows, which a single-entity @Query
    // answers with IncorrectResultSizeDataAccessException; it pages one row
    // in id order instead and the impl takes the head.
    const firstMatch = singleReadOrder(f);
    if (firstMatch) {
      const order = firstMatch
        .map((t) => (t.direction === "asc" ? `e.${t.field}` : `e.${t.field} desc`))
        .join(", ");
      return [
        `    @${QUERY}("select e from ${agg.name} e${where} order by ${order}")`,
        `    java.util.List<${javaProjectRef(agg.name)}> ${N.op(f.name)}(${[...declaredParams, `${PAGEABLE} pageable`].join(", ")});`,
        ``,
      ];
    }
    const ret = findReturn(f.returnType, ctx.basePkg);
    return [
      `    @${QUERY}("select e from ${agg.name} e${where}")`,
      `    ${ret} ${N.op(f.name)}(${declaredParams.join(", ")});`,
      ``,
    ];
  });
  // Non-reified retrievals render as @Query JPQL (where + order by); the
  // reified ones ride JpaSpecificationExecutor in the impl instead.
  const retrievalLines = retrievals
    .filter((r) => !ctx.isReified?.(r))
    .flatMap((r) => {
      // Trailing Pageable carries the call-site offset/limit page; the
      // impl passes Pageable.unpaged() for the bare run.  The `order by`
      // is baked into the JPQL (an unsorted Pageable leaves it alone).
      const where = jpqlWhere(
        renderJpqlWhere(r.where, {
          alias: "e",
          enumPkgOf,
          mode: "jpql-spring-data",
          aggs: ctx.pool,
        }),
        ctx.bypassByRetrieval?.get(r.name),
      );
      const params = r.params
        .map(
          (p) => `@${PARAM}("${N.binding(p.name)}") ${renderJavaType(p.type)} ${N.binding(p.name)}`,
        )
        .join(", ");
      const sigParams = [params, `${PAGEABLE} pageable`].filter(Boolean).join(", ");
      return [
        `    @${QUERY}("select e from ${agg.name} e${where}${jpqlOrderBy(r.sort, codePointSortFields(agg.fields))}")`,
        `    ${J.List}<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${sigParams});`,
        ``,
      ];
    });
  // `JpaRepository.findById` is `EntityManager.find`: for a row the session
  // already manages it answers from the persistence context, with no SQL and
  // so no `@SQLRestriction` / `@Filter` — a row soft-deleted earlier in the
  // same transaction, or loaded under another principal, reads back.  A query
  // flushes and re-filters.
  const principalOverrides: string[] = [];
  if (ctx.staticRestriction) {
    principalOverrides.push(
      `    @${QUERY}("select e from ${agg.name} e where e.id = :id")`,
      `    ${OPTIONAL}<${javaProjectRef(agg.name)}> findById(@${PARAM}("id") ${idClass} id);`,
      ``,
    );
  }
  // Paged relational findAll: a `Page<Agg> findAllPaged(Pageable)` the
  // impl drives with a `PageRequest` (page/size/sort).  Declared as an explicit
  // @Query so a principal (tenancy) `filter` is AND-ed in — Spring derives the
  // count query from it; a non-principal aggregate gets the bare `select e`,
  // still subject to the entity's static @SQLRestriction.
  const pagedAllLines: string[] = [];
  if (isPagedAutoAll(repo)) {
    pagedAllLines.push(
      `    @${QUERY}("select e from ${agg.name} e")`,
      `    ${PAGE}<${javaProjectRef(agg.name)}> findAllPaged(${PAGEABLE} pageable);`,
      ``,
    );
  }
  // Optimistic concurrency (`versioned`): the guarded command-counter bump the
  // impl's `save` drives.  `version` is NOT mapped as JPA `@Version` (RS-20 —
  // Hibernate's counter tracks ROOT-entity dirtiness, so a command confined to a
  // contained child or one that re-assigns an unchanged value never bumped it,
  // and a create that also wrote a value-object collection bumped it twice).
  // This is the java twin of the node `eq(version, expected)` guarded update and
  // the elixir `optimistic_lock`: one UPDATE, one row, `+1` per persisted
  // command, and zero rows == another writer moved the row (→ 409).
  const versionBump: string[] = [];
  if (rowVersionGuarded(agg)) {
    const sql = versionCasSql(agg, ctx);
    versionBump.push(
      // `flushAutomatically` writes the command's pending field/child changes
      // BEFORE the bump (so they carry the pre-bump version, matching the row);
      // `clearAutomatically = false` keeps the persistence context — the impl
      // reflects the new counter onto the live instance right after.  Native
      // SQL bound to the id's raw value — see `versionCasSql`.
      `    @${MODIFYING}(flushAutomatically = true, clearAutomatically = false)`,
      `    @${QUERY}(value = ${JSON.stringify(sql.bump)}, nativeQuery = true)`,
      `    int bumpVersion(@${PARAM}("id") Object id, @${PARAM}("expected") int expected);`,
      ``,
      `    @${QUERY}(value = ${JSON.stringify(sql.count)}, nativeQuery = true)`,
      `    long countRowsById(@${PARAM}("id") Object id);`,
      ``,
    );
  }
  const allMethodLines = [
    ...principalOverrides,
    ...pagedAllLines,
    ...versionBump,
    ...methodLines,
    ...retrievalLines,
  ];
  while (allMethodLines.length > 0 && allMethodLines[allMethodLines.length - 1] === "")
    allMethodLines.pop();
  return lines(
    `package ${ctx.infraPkg};`,
    ``,
    `import org.springframework.data.jpa.repository.JpaRepository;`,
    ``,
    projectTypesImport(ctx.basePkg),
    projectTypesImport(ctx.basePkg),
    ``,
    `public interface ${agg.name}JpaRepository extends JpaRepository<${javaRef(ctx.entityPkg, agg.name)}, ${idClass}>${anyReified ? `, ${JPA_SPECIFICATION_EXECUTOR}<${javaProjectRef(agg.name)}>` : ""} {`,
    ...allMethodLines,
    `}`,
    ``,
  );
}

export function renderJavaRepositoryImpl(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ctx: JavaRepoCtx,
  idClass: string,
): string {
  const finds = declaredFinds(repo).map((f) => domainFindShape(f, agg.name));
  const retrievals = ctx.retrievals ?? [];
  // Same-package types resolve without an import line.
  const persistencePkg = ctx.persistencePkg ?? ctx.infraPkg;
  const criteria = javaRef(ctx.criteriaPkg ?? ctx.infraPkg, `${agg.name}Criteria`);
  const offsetLimitPageRequest = javaRef(persistencePkg, "OffsetLimitPageRequest");
  const requestContext = javaRef(configPkg(ctx.basePkg), "RequestContext");
  const provenance = !!ctx.provenance;
  const versioned = rowVersionGuarded(agg);
  const versionField = ROW_VERSION_FIELD;
  // Save-time preconditions: a lock-and-check statement per guarded write, run
  // in the write's own transaction ahead of the flush.
  const guardCtx = { schema: ctx.schema, pool: ctx.pool, mangledEnums: ctx.mangledEnums };
  const guardUpdate = guardMethodLines(agg, "update", guardCtx);
  const guardDelete = guardMethodLines(agg, "delete", guardCtx);
  const guarded = guardUpdate.length > 0 || guardDelete.length > 0;
  const takesToken = takesExpectedVersion(agg);
  const expectedArg = takesToken ? "expectedVersion" : "null";
  // Selective bypass: a find / retrieval read that `ignoring`s a capability
  // runs with that capability's Hibernate named filters DISABLED — tenancy's
  // included.  The impl wraps the delegate body with
  // `session.disableFilter/enableFilter`; the never-bypassed restrictions in
  // `@SQLRestriction` are untouched.
  const bypassFilters = ctx.bypassFilters ?? new Map<string, readonly string[]>();
  // `discard` detaches through the EntityManager.
  let needsEntityManager = !!ctx.discards || guarded;
  const wrapBypass = (bypass: FilterBypass | undefined, body: string[]): string[] => {
    const caps = bypassedFilterNames(bypassFilters, bypass);
    if (caps.length === 0) return body;
    needsEntityManager = true;
    return wrapWithFilterBypass(caps, body);
  };
  // find_executed (debug) per criterion/retrieval run, labelled with the run
  // method: a list read, so `rows` is the size.
  const runLogged = (r: RetrievalIR, call: string): string[] => [
    `        var result = ${call};`,
    `        StructuredLog.event(${javaLogEvent("findExecuted")}, "aggregate", "${agg.name}", "find", "${ctx.queryMethod(r.name)}", "rows", result.size());`,
    `        return result;`,
  ];
  const retrievalDelegates = retrievals.flatMap((r) => {
    const retrievalBypass = ctx.bypassByRetrieval?.get(r.name);
    // The paged overload declares its own `offset` / `limit` beside the
    // retrieval's params, and the body spells the `jpa` / accessor fields — a
    // param named like one moves to `<name>_` (`javaLocals`).  The JPA
    // `@Param` key / JPQL `:name` binding keep the declared spelling.
    const locals = javaLocals(
      r.params.map((p) => p.name),
      RETRIEVAL_IMPL_NAMES,
    );
    const params = r.params
      .map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`)
      .join(", ");
    const pagedParams = [params, "Integer offset, Integer limit"].filter(Boolean).join(", ");
    const bareArgs = r.params.map((p) => localOf(locals, p.name)).join(", ");
    if (ctx.isReified?.(r) && r.criterionRef) {
      // A reified `criterion` retrieval reads via
      // JpaSpecificationExecutor.findAll(spec); the scoped findAll/findById
      // @Query overrides don't apply, so a principal (tenancy) filter is AND-ed
      // in via `<Agg>Criteria.tenantScope(currentUserAccessor.user())`
      // (`tenantScopeAnd`).  The non-reified path below is scoped via `jpqlWhere`.
      const args = r.criterionRef.args.map((a) =>
        renderJavaExpr(a, { thisName: "this", ...inMemoryParamExpr(locals) }),
      );
      const spec = `${criteria}.${ctx.criterionFactory(r.criterionRef.name)}(${args.join(", ")})`;
      const codePoint = codePointSortFields(agg.fields);
      const collated = sortCollates(r.sort, codePoint);
      const orderedSpec = collated ? `${spec}.and(${javaOrderingSpec(r.sort, codePoint)})` : spec;
      const sortArg = collated ? `${SORT}.unsorted()` : springSort(r.sort);
      return [
        `    @Override`,
        `    public List<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${params}) {`,
        ...wrapBypass(retrievalBypass, [
          ...runLogged(r, `jpa.findAll(${orderedSpec}, ${sortArg})`),
        ]),
        `    }`,
        ``,
        `    @Override`,
        `    public List<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${pagedParams}) {`,
        ...wrapBypass(retrievalBypass, [
          ...runLogged(
            r,
            `jpa.findAll(${orderedSpec}, new ${offsetLimitPageRequest}(offset, limit, ${sortArg})).getContent()`,
          ),
        ]),
        `    }`,
        ``,
      ];
    }
    const jpaArgs = (pageable: string): string => [bareArgs, pageable].filter(Boolean).join(", ");
    return [
      `    @Override`,
      `    public List<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${params}) {`,
      ...wrapBypass(retrievalBypass, [
        ...runLogged(r, `jpa.${ctx.queryMethod(r.name)}(${jpaArgs(`${PAGEABLE}.unpaged()`)})`),
      ]),
      `    }`,
      ``,
      `    @Override`,
      `    public List<${javaProjectRef(agg.name)}> ${ctx.queryMethod(r.name)}(${pagedParams}) {`,
      ...wrapBypass(retrievalBypass, [
        ...runLogged(
          r,
          `jpa.${ctx.queryMethod(r.name)}(${jpaArgs(`new ${offsetLimitPageRequest}(offset, limit, ${SORT}.unsorted())`)})`,
        ),
      ]),
      `    }`,
      ``,
    ];
  });
  // find_executed (debug) per declared find — the `rows` field is just an
  // integer count, so map every cardinality to a number (paged → total
  // elements, list → size, single nullable → 0/1).  Mirrors the .NET/Hono repo
  // emission so cross-backend consumers see the same event identity + fields.
  const findExecutedLog = (f: FindIR, rowsExpr: string): string =>
    `        StructuredLog.event(${javaLogEvent("findExecuted")}, "aggregate", "${agg.name}", "find", "${f.name}", "rows", ${rowsExpr});`;
  const delegateLines = finds.flatMap((f) => {
    const findLocals = javaLocals(
      f.params.map((p) => p.name),
      REPO_IMPL_FIND_NAMES,
    );
    const sig = findSignature(f, ctx.basePkg, findLocals);
    const findBypass: FilterBypass = { bypassAll: f.bypassAll, bypassCaps: f.bypassCaps };
    if (isPagedFind(f)) {
      const args = [
        ...f.params.map((p) => localOf(findLocals, p.name)),
        `${PAGE_REQUEST}.of(page - 1, pageSize, __sortOrder)`,
      ].join(", ");
      // Server-side sort: whitelist the wire key against the sortable
      // columns (unknown → `id`, the stable default) so the derived query can't
      // resolve an invalid / injected property path.
      const sortWhitelist = sortableFields(agg)
        .map((wf) => JSON.stringify(wf))
        .join(", ");
      const declaredTerms = defaultSortOrder(f.defaultSort);
      const declaredOrder = declaredTerms
        ? javaDeclaredSort(declaredTerms, codePointSortFields(agg.fields))
        : undefined;
      return [
        `    @Override`,
        `    public ${sig} {`,
        ...wrapBypass(findBypass, [
          `        String __sortField = java.util.List.of(${sortWhitelist}).contains(sort) ? sort : "id";`,
          ...sortPropertyLines(agg),
          // An unwhitelisted `sort` (the route's `""` default) takes the read's
          // declared order (`defaultSortOrder`).
          declaredOrder
            ? `        ${SORT} __sortOrder = java.util.List.of(${sortWhitelist}).contains(sort) ? ${javaClientSort(agg, sortPropertyVar(agg))} : ${declaredOrder};`
            : `        ${SORT} __sortOrder = ${javaClientSort(agg, sortPropertyVar(agg))};`,
          `        var result = jpa.${N.op(f.name)}(${args});`,
          findExecutedLog(f, "result.getTotalElements()"),
          `        return new ${pagedRef(ctx.basePkg)}<>(result.getContent(), page, pageSize, (int) result.getTotalElements(), result.getTotalPages());`,
        ]),
        `    }`,
        ``,
      ];
    }
    const args = f.params.map((p) => localOf(findLocals, p.name)).join(", ");
    const rowsExpr = f.returnType.kind === "array" ? "result.size()" : "result == null ? 0 : 1";
    return [
      `    @Override`,
      `    public ${sig} {`,
      ...wrapBypass(findBypass, [
        singleReadOrder(f)
          ? `        var result = jpa.${f.name}(${[args, `${PAGE_REQUEST}.of(0, 1)`].filter(Boolean).join(", ")}).stream().findFirst().orElse(null);`
          : `        var result = jpa.${f.name}(${args});`,
        findExecutedLog(f, rowsExpr),
        // A natural-key `getBy` answers the find-absence 404, never a null.
        ...(findRaisesNotFound(f)
          ? [`        if (result == null) throw ${JAVA_FIND_ABSENCE_THROW};`]
          : []),
        `        return result;`,
      ]),
      `    }`,
      ``,
    ];
  });
  while (delegateLines.length > 0 && delegateLines[delegateLines.length - 1] === "")
    delegateLines.pop();
  // Constructor wiring — `jpa` plus any of: the principal accessor (reified +
  // tenancy), the provenance-records repo, and (§11.6) the EntityManager when a
  // read bypasses a promoted @Filter (the impl unwraps it to a Hibernate Session
  // to disableFilter/enableFilter).
  // M-T6.93: a versioned aggregate's repeat load / stale-handle save reaches
  // the Hibernate Session (`independentHandleLines` below).
  if (versioned) needsEntityManager = true;
  const pagedAll = isPagedAutoAll(repo);
  // The command load enables the entity's write-scope filter around its query.
  const writeScope = writeScopeFilterName(agg);
  if (writeScope) needsEntityManager = true;
  // Reference admission probes the target tables through the EntityManager.
  const admitsReferences = hasAdmittedReferences(agg, ctx);
  if (admitsReferences) needsEntityManager = true;
  const pagedAllSortWhitelist = pagedAll
    ? sortableFields(agg)
        .map((wf) => JSON.stringify(wf))
        .join(", ")
    : "";
  const ctorParams = [`${agg.name}JpaRepository jpa`];
  const ctorAssigns = [`        this.jpa = jpa;`];
  if (provenance) {
    ctorParams.push(`${javaRef(persistencePkg, "ProvenanceRecordRepository")} provenanceRecords`);
    ctorAssigns.push("        this.provenanceRecords = provenanceRecords;");
  }
  return lines(
    `package ${ctx.infraPkg};`,
    ``,
    `import java.util.List;`,
    `import java.util.Optional;`,
    ``,
    `import org.springframework.stereotype.Repository;`,
    ``,
    `import ${configPkg(ctx.basePkg)}.StructuredLog;`,
    ctx.cache ? `import ${configPkg(ctx.basePkg)}.ByIdCaches;` : null,
    `import ${kernelPkg(ctx.basePkg)}.AggregateNotFoundException;`,
    guarded ? `import ${kernelPkg(ctx.basePkg)}.SavePreconditionException;` : null,
    projectTypesImport(ctx.basePkg),
    projectTypesImport(ctx.basePkg),
    ``,
    `@Repository`,
    `public class ${agg.name}RepositoryImpl implements ${javaRef(ctx.domainPkg, `${agg.name}Repository`)} {`,
    `    private final ${agg.name}JpaRepository jpa;`,
    provenance
      ? `    private final ${javaRef(persistencePkg, "ProvenanceRecordRepository")} provenanceRecords;`
      : null,
    needsEntityManager ? `    @${PERSISTENCE_CONTEXT}` : null,
    needsEntityManager ? `    private ${ENTITY_MANAGER} em;` : null,
    ``,
    `    public ${agg.name}RepositoryImpl(${ctorParams.join(", ")}) {`,
    ...ctorAssigns,
    `    }`,
    ``,
    ...(takesToken
      ? [
          `    @Override`,
          `    public ${javaRef(ctx.entityPkg, agg.name)} save(${javaProjectRef(agg.name)} aggregate) {`,
          `        return save(aggregate, null);`,
          `    }`,
          ``,
        ]
      : []),
    provenance || versioned || guardUpdate.length > 0 ? `    @${TRANSACTIONAL}` : null,
    `    @Override`,
    `    public ${javaRef(ctx.entityPkg, agg.name)} save(${javaProjectRef(agg.name)} aggregate${takesToken ? ", Integer expectedVersion" : ""}) {`,
    // Reference admission runs first, so a refused reference leaves the row unwritten.
    admitsReferences ? `        ${ADMIT_METHOD}(aggregate);` : null,
    // The guard reads the stored row and the writer's values before anything is
    // flushed, so before a persist-time stamp runs.
    guardUpdate.length > 0 ? `        _guardUpdate(aggregate, ${expectedArg});` : null,
    // Optimistic concurrency (`versioned`): the counter is COMMAND-driven, not
    // Hibernate-dirtiness-driven (RS-20).  Every persisted command bumps it
    // exactly once — including one that only mutates a contained child, and one
    // that re-assigns a value the row already holds — because the bump is an
    // explicit guarded UPDATE, not a by-product of the flush.  Zero rows on an
    // EXISTING row means another writer moved it inside our load→save window:
    // the same ObjectOptimisticLockingFailureException the service's If-Match
    // guard raises, so the 409 arm is unchanged.  Zero rows on a row that isn't
    // there yet is a CREATE — the factory already seeded `1` and the insert
    // below carries it.
    ...(versioned
      ? [
          `        var __expectedVersion = aggregate.${versionField}();`,
          `        if (jpa.bumpVersion(aggregate.id().value(), __expectedVersion) == 1) {`,
          `            aggregate._applyVersion(__expectedVersion + 1);`,
          `        } else if (jpa.countRowsById(aggregate.id().value()) > 0) {`,
          `            throw new ${OPTIMISTIC_LOCK_FAILURE}(${javaProjectRef(agg.name)}.class, aggregate.id().value());`,
          `        }`,
        ]
      : []),
    versioned
      ? `        var saved = _isDetachedCopy(aggregate) ? _saveDetached(aggregate) : jpa.save(aggregate);`
      : `        var saved = jpa.save(aggregate);`,
    // Provenance flush (provenance.md): drain the per-write lineage buffer and
    // persist one provenance_records row per write, BEFORE the @Transactional
    // method returns, so the history commits atomically with the state (the
    // Java mirror of the Hono/.NET transactional `drainLineages()` insert).
    ...(provenance
      ? [
          `        var __now = ${J.Instant}.now();`,
          `        var __lineages = aggregate.drainLineages();`,
          `        for (var __lineage : __lineages) {`,
          `            provenanceRecords.save(new ${javaRef(persistencePkg, "ProvenanceRecord")}(`,
          `                java.util.UUID.randomUUID().toString(),`,
          `                __lineage.snapshotId(),`,
          `                __lineage.target().type(),`,
          `                __lineage.target().field(),`,
          `                __lineage.inputs(),`,
          `                __lineage.computedValue(),`,
          `                __now,`,
          `                ${requestContext}.correlationId(),`,
          `                ${requestContext}.scopeId(),`,
          `                ${requestContext}.actorId(),`,
          `                ${requestContext}.parentId()));`,
          `        }`,
          `        if (!__lineages.isEmpty()) {`,
          `            StructuredLog.event(${javaLogEvent("provenanceRecorded")}, "aggregate", "${agg.name}", "count", __lineages.size());`,
          `        }`,
        ]
      : []),
    // repository_save (debug) — after the save committed; field set mirrors the
    // Hono/.NET emission's (aggregate, id) prefix (children omitted — not
    // cheaply available here).
    `        StructuredLog.event(${javaLogEvent("repositorySave")}, "aggregate", "${agg.name}", "id", String.valueOf(saved.id().value()));`,
    ctx.cache ? renderJavaCacheEvict(ctx.cache, "save", "saved.id().value()") : null,
    `        return saved;`,
    `    }`,
    ``,
    ...(admitsReferences ? refAdmissionMethod(agg, ctx) : []),
    `    @Override`,
    `    public Optional<${javaProjectRef(agg.name)}> findById(${idClass} id) {`,
    ...(versioned
      ? [
          `        var __alreadyManaged = _isManaged(id);`,
          `        var found = jpa.findById(id);`,
          `        return __alreadyManaged && found.isPresent() ? Optional.of(_loadDetached(id)) : found;`,
        ]
      : [`        return jpa.findById(id);`]),
    `    }`,
    ``,
    `    @Override`,
    `    public ${javaProjectRef(agg.name)} getById(${idClass} id) {`,
    // Command load (authorization): when the aggregate's write scope is
    // narrower than its read scope, the by-id query runs with the entity's
    // `<Agg>_writeScope` filter enabled on top of the read filters — a
    // readable-but-not-writable (or missing) row → 404.
    // M-T6.93: whether an earlier load in this transaction already holds the
    // row is read BEFORE the load — the scoped load still runs (its 404 / write
    // scope is the authority), and only then is a shared instance swapped for
    // an independent handle.
    versioned ? `        var __alreadyManaged = _isManaged(id);` : null,
    ...(writeScope
      ? [
          `        var __session = em.unwrap(org.hibernate.Session.class);`,
          `        __session.enableFilter(${JSON.stringify(writeScope)});`,
          `        ${OPTIONAL}<${javaProjectRef(agg.name)}> found;`,
          `        try {`,
          `            found = jpa.findById(id);`,
          `        } finally {`,
          `            __session.disableFilter(${JSON.stringify(writeScope)});`,
          `        }`,
        ]
      : [`        var found = jpa.findById(id);`]),
    // aggregate_loaded (debug) — mirrors the Hono/.NET repo emission; `found` is
    // a bool so a downstream filter can grep failed loads by
    // (event="aggregate_loaded", found=false).
    `        StructuredLog.event(${javaLogEvent("aggregateLoaded")}, "aggregate", "${agg.name}", "id", String.valueOf(id.value()), "found", found.isPresent());`,
    ...(versioned
      ? [
          `        var aggregate = found.orElseThrow(() ->`,
          `            ${javaNotFoundThrow(agg.name)});`,
          `        return __alreadyManaged ? _loadDetached(id) : aggregate;`,
        ]
      : [`        return found.orElseThrow(() ->`, `            ${javaNotFoundThrow(agg.name)});`]),
    `    }`,
    ...(versioned ? independentHandleLines(agg.name, idClass) : []),
    ``,
    `    @Override`,
    `    public List<${javaProjectRef(agg.name)}> findAll() {`,
    `        return jpa.findAll();`,
    `    }`,
    ``,
    // Paged relational findAll — whitelist the wire sort key (unknown →
    // `id`, the stable default), build the `PageRequest`, and wrap the Spring
    // `Page` in the cross-backend `Paged<>` envelope.
    ...(pagedAll
      ? [
          `    @Override`,
          `    public ${pagedRef(ctx.basePkg)}<${javaProjectRef(agg.name)}> findAllPaged(int page, int pageSize, String sort, String dir) {`,
          `        String __sortField = java.util.List.of(${pagedAllSortWhitelist}).contains(sort) ? sort : "id";`,
          ...sortPropertyLines(agg),
          `        ${SORT} __sortOrder = ${javaClientSort(agg, sortPropertyVar(agg))};`,
          `        var result = jpa.findAllPaged(${PAGE_REQUEST}.of(page - 1, pageSize, __sortOrder));`,
          `        StructuredLog.event(${javaLogEvent("findExecuted")}, "aggregate", "${agg.name}", "find", "all", "rows", result.getTotalElements());`,
          `        return new ${pagedRef(ctx.basePkg)}<>(result.getContent(), page, pageSize, (int) result.getTotalElements(), result.getTotalPages());`,
          `    }`,
          ``,
        ]
      : []),
    ...(takesToken
      ? [
          `    @Override`,
          `    public void delete(${javaProjectRef(agg.name)} aggregate) {`,
          `        delete(aggregate, null);`,
          `    }`,
          ``,
        ]
      : []),
    guardDelete.length > 0 ? `    @${TRANSACTIONAL}` : null,
    `    @Override`,
    `    public void delete(${javaProjectRef(agg.name)} aggregate${takesToken ? ", Integer expectedVersion" : ""}) {`,
    guardDelete.length > 0 ? `        _guardDelete(aggregate, ${expectedArg});` : null,
    `        jpa.delete(aggregate);`,
    ctx.cache ? renderJavaCacheEvict(ctx.cache, "delete", "aggregate.id().value()") : null,
    `    }`,
    ...(guarded ? [``, ...guardHelperLines(), ...guardUpdate, ...guardDelete] : []),
    // A managed entity is flushed at commit whether or not it was saved, so a
    // dropped change must leave the persistence context.
    ...(ctx.discards
      ? [
          ``,
          `    @Override`,
          `    public void discard(${javaProjectRef(agg.name)} aggregate) {`,
          `        em.detach(aggregate);`,
          `    }`,
        ]
      : []),
    delegateLines.length > 0 ? `` : null,
    ...delegateLines,
    ...(retrievalDelegates.length > 0 ? [``] : []),
    ...retrievalDelegates,
    `}`,
    ``,
  );
}

/** M-T6.93 — two loads of one row are two HANDLES, each carrying the version
 *  it read (node / python / .NET after M-T6.90).  JPA's persistence context is
 *  an identity map: a second `findById` of a row the transaction already
 *  manages returns the SAME instance, so `save(first)` bumps the version the
 *  second handle then reads, its CAS succeeds and a stale write commits.
 *
 *  The fix stays out of the single-load path entirely:
 *  - a REPEAT load (the row is already managed) reads a DETACHED copy through
 *    a child Session that shares the transaction's JDBC connection — so it sees
 *    the transaction's own writes (the parent is flushed first) and carries the
 *    version the row has NOW;
 *  - saving such a handle (detached, while another instance of the row is
 *    managed) merges + flushes it in a child Session too, so the managed first
 *    handle is NOT overwritten: it keeps the version it read, and its own later
 *    save is the stale one (409), exactly as on node.
 *  The `bumpVersion` CAS stays the conflict authority on both paths; a merge
 *  onto the managed instance would have copied the bumped version onto it. */
function independentHandleLines(aggName: string, idClass: string): string[] {
  return [
    ``,
    // `getManagedEntities(Class)` matches by instance, so a TPH/TPC subtype row
    // managed under a subtype class still matches.  (`Session.contains(String,
    // Object)` is deprecated for removal in Hibernate 7, and the SPI
    // `EntityKey` route trips a javac classfile warning — both fatal under the
    // -Werror build.)  The entity-count guard is load-bearing: Hibernate 7.4's
    // `getManagedEntities` NPEs on a persistence context that has never held
    // an entity (its by-key map is created lazily) — i.e. on every create.
    `    /** True when this transaction's persistence context already manages the row. */`,
    `    private boolean _isManaged(${idClass} id) {`,
    `        if (!org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()) return false;`,
    `        var __session = em.unwrap(org.hibernate.Session.class);`,
    `        if (__session.getStatistics().getEntityCount() == 0) return false;`,
    `        return __session.getManagedEntities(${javaProjectRef(aggName)}.class).stream()`,
    `            .anyMatch(__managed -> __managed.id().equals(id));`,
    `    }`,
    ``,
    `    /** A handle that is not the managed instance of a row another handle holds. */`,
    `    private boolean _isDetachedCopy(${javaProjectRef(aggName)} aggregate) {`,
    `        return !em.contains(aggregate) && _isManaged(aggregate.id());`,
    `    }`,
    ``,
    `    /** An independent, detached handle on a row an earlier load already holds. */`,
    `    private ${javaProjectRef(aggName)} _loadDetached(${idClass} id) {`,
    `        var __session = em.unwrap(org.hibernate.Session.class);`,
    `        __session.flush();`,
    `        try (var __isolatedSession = __session.sessionWithOptions().connection().flushMode(org.hibernate.FlushMode.MANUAL).openSession()) {`,
    `            return __isolatedSession.find(${javaProjectRef(aggName)}.class, id);`,
    `        }`,
    `    }`,
    ``,
    `    /** Write a second handle without merging it onto the managed first one. */`,
    `    private ${javaProjectRef(aggName)} _saveDetached(${javaProjectRef(aggName)} aggregate) {`,
    `        var __session = em.unwrap(org.hibernate.Session.class);`,
    `        try (var __isolatedSession = __session.sessionWithOptions().connection().flushMode(org.hibernate.FlushMode.MANUAL).openSession()) {`,
    `            __isolatedSession.merge(aggregate);`,
    `            __isolatedSession.flush();`,
    `        }`,
    `        return aggregate;`,
    `    }`,
  ];
}

/** The offset/limit `Pageable` behind the call-site `page:` tuple on
 *  `Repo.run(...)` — Spring's `PageRequest` is page-number based, so an
 *  arbitrary offset needs its own implementation (the analog of .NET's
 *  `ApplyPaging` Skip/Take extension).  Null offset → 0, null limit →
 *  unbounded.  Emitted once per project when any retrieval exists. */
export function renderOffsetLimitPageRequest(pkg: string): string {
  return lines(
    `package ${pkg};`,
    ``,
    `import org.springframework.data.domain.Pageable;`,
    `import org.springframework.data.domain.Sort;`,
    ``,
    `public final class OffsetLimitPageRequest implements Pageable {`,
    `    private final long offset;`,
    `    private final int limit;`,
    `    private final Sort sort;`,
    ``,
    `    public OffsetLimitPageRequest(Integer offset, Integer limit, Sort sort) {`,
    `        this.offset = offset == null ? 0L : offset.longValue();`,
    `        this.limit = limit == null ? Integer.MAX_VALUE : limit;`,
    `        this.sort = sort == null ? Sort.unsorted() : sort;`,
    `    }`,
    ``,
    `    @Override`,
    `    public int getPageNumber() {`,
    `        return limit == 0 ? 0 : (int) (offset / limit);`,
    `    }`,
    ``,
    `    @Override`,
    `    public int getPageSize() {`,
    `        return limit;`,
    `    }`,
    ``,
    `    @Override`,
    `    public long getOffset() {`,
    `        return offset;`,
    `    }`,
    ``,
    `    @Override`,
    `    public Sort getSort() {`,
    `        return sort;`,
    `    }`,
    ``,
    `    @Override`,
    `    public Pageable next() {`,
    `        return new OffsetLimitPageRequest((int) (offset + limit), limit, sort);`,
    `    }`,
    ``,
    `    @Override`,
    `    public Pageable previousOrFirst() {`,
    `        return new OffsetLimitPageRequest((int) Math.max(0L, offset - limit), limit, sort);`,
    `    }`,
    ``,
    `    @Override`,
    `    public Pageable first() {`,
    `        return new OffsetLimitPageRequest(0, limit, sort);`,
    `    }`,
    ``,
    `    @Override`,
    `    public Pageable withPage(int pageNumber) {`,
    `        return new OffsetLimitPageRequest(pageNumber * limit, limit, sort);`,
    `    }`,
    ``,
    `    @Override`,
    `    public boolean hasPrevious() {`,
    `        return offset > 0;`,
    `    }`,
    `}`,
    ``,
  );
}

// The `?sort=` whitelist above holds WIRE keys; `Sort.by` resolves a
// JPA PROPERTY path.  They are the same string for every ordinary name, and
// diverge exactly when the `.ddd` name is a Java reserved word and the entity
// declared it mangled.  One translation line, emitted only when a sortable
// field actually mangles.
function mangledSortables(agg: EnrichedAggregateIR): string[] {
  return sortableFields(agg).filter((wf) => isMangled(wf));
}

function sortPropertyVar(agg: EnrichedAggregateIR): string {
  return mangledSortables(agg).length > 0 ? "__sortProperty" : "__sortField";
}

function sortPropertyLines(agg: EnrichedAggregateIR): string[] {
  const mangled = mangledSortables(agg);
  if (mangled.length === 0) return [];
  const arms = mangled
    .map((wf) => `case ${JSON.stringify(wf)} -> ${JSON.stringify(N.field(wf))}; `)
    .join("");
  return [
    `        String __sortProperty = switch (__sortField) { ${arms}default -> __sortField; };`,
  ];
}
