import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { domainFindShape } from "../../../ir/plan/index.js";
import { readFilterRestrictions, rowScopeRestrictions } from "../../../ir/plan/row-scope.js";
import type { EnrichedAggregateIR, ExprIR, RepositoryIR } from "../../../ir/types/loom-ir.js";
import {
  aggregateUsesPrincipalContextFilter,
  exprUsesCurrentUser,
} from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { desugarAuthzFilterInApp } from "../../_expr/authz-filter-inapp.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { javaLogEvent } from "../../_obs/render-java.js";
import { bypassDrops, type FilterBypass } from "../capability-filter.js";
import { javaJsonSqlType } from "../codec-spelling.js";
import { javaLocals, localOf } from "../java-ident.js";
import { renderJavaExpr, renderJavaType } from "../render-expr.js";
import { renderJavaCacheEvict } from "./by-id-cache.js";
import { javaNotFoundThrow } from "./common.js";
import type { JavaRepoCtx } from "./repository.js";
import {
  declaredFinds,
  IN_MEMORY_READ_NAMES,
  inMemoryPagedSortLines,
  inMemoryParamExpr,
  inMemoryRetrievalLines,
  isPagedFind,
} from "./repository.js";
import { javaBlobWriteGuardLines, writeScopeUsesPrincipal } from "./write-scope.js";
// ---------------------------------------------------------------------------
// Document-shaped persistence (`shape: document`, D-DOCUMENT-AXIS) — the
// whole aggregate (contained parts inline, cross-aggregate refs as id
// values) lives in ONE jsonb column: the shared MigrationsIR emits
// `(id, data jsonb, version int)` and this JdbcTemplate repository
// round-trips the entity class directly through a field-visibility
// Jackson mapper — package-private fields serialize as-is (no snapshot
// DTOs; the entity's package-private no-arg constructor instantiates),
// `transient` fields (`_domainEvents`) are excluded via
// PROPAGATE_TRANSIENT_MARKER, and the same mapper writes and reads so
// the storage dialect is consistent.  Saves upsert with a version
// bump; finds rehydrate every document and filter in memory (the .NET
// document-repository shape) — per-projection queries are the
// relational shape's job.
// ---------------------------------------------------------------------------

export function renderJavaDocumentRepositoryImpl(
  agg: EnrichedAggregateIR,
  /** The aggregate's table (`aggregateTableName`). */
  bare: string,
  repo: RepositoryIR | undefined,
  ctx: JavaRepoCtx,
  idClass: string,
  schema: string | undefined,
): string {
  const table = schema ? `${schema}.${bare}` : bare;
  const finds = declaredFinds(repo).map((f) => domainFindShape(f, agg.name));

  // A document aggregate's every field lives in the `data` jsonb column, so a
  // capability `filter` is applied in-app over the rehydrated aggregate (the
  // read already deserialises every row).
  //
  // TWO shapes (M-T6.54 F18):
  //
  //  - NO read on this aggregate carries an `ignoring` clause — the common case.
  //    `findById` / `findAll` apply the whole filter set and every declared find
  //    streams off `findAll()`, so one predicate gates them all.  Byte-identical
  //    to what this emitter always produced.
  //  - SOME read bypasses a capability.  `findAll()` is then itself a SCOPED
  //    read (it is the root LIST route's only source) and cannot double as the
  //    unfiltered base a bypassing find needs, so the rehydrate is split out as
  //    `rehydrateAll()` and EVERY read — `findAll()` included — conjoins the
  //    capabilities IT does not bypass.  The previous emission hoisted the
  //    promoted caps out of `findAll()` and re-applied them per find, which
  //    dropped them from the root list/by-id routes entirely (a soft-deleted row
  //    became readable through `GET /<plural>` as soon as any OTHER find said
  //    `ignoring softDeletable`), and gave the principal conjunct no per-read
  //    bypass at all.
  // The (predicate, origin) entries.  `principal` marks a predicate that reads
  // the request principal (`filter this.tenantId == currentUser.tenantId`): a
  // document aggregate can't push those to SQL/JPQL (the relational path does
  // via a SpEL @Query), so they are applied in-app too — but they need the
  // `currentUser` local bound from the injected accessor and a fail-closed null
  // guard (see `capBody`).  A BARE filter (`origin === undefined`) is never
  // bypassable, matching `capability-filter.ts`'s triage rule.
  const capEntries: { pred: ExprIR; origin: string | undefined; principal: boolean }[] =
    readFilterRestrictions(rowScopeRestrictions(agg, ctx.pool ?? [agg])).map((r) => ({
      pred: r.predicate,
      origin: r.capability,
      principal: exprUsesCurrentUser(r.predicate),
    }));
  const hasPrincipal = aggregateUsesPrincipalContextFilter(agg);
  // The command load's IN-APP write-scope guard can read the principal
  // even when no READ filter does, and it is the only other user of the
  // accessor bean — so the injection gate is the union of the two.
  const needsAccessor = hasPrincipal || writeScopeUsesPrincipal(agg);
  // An `authz-filter` SENTINEL (a `deny`) is desugared
  // to ordinary IR first — it exists to be intercepted by a QUERY-filter
  // translator (the relational path's JPQL/Criteria/@SQLRestriction renderers),
  // and a document read has no query to translate into (pairwise finding F1).
  const renderPred = (p: ExprIR, varName: string): string =>
    `(${renderJavaExpr(desugarAuthzFilterInApp(p, agg.name), { thisName: varName, agg, accessorProps: true })})`;
  /** True when `e` survives the read's own `ignoring` clause.  A bare filter
   *  (undefined origin) always survives. */
  const survives = (e: { origin: string | undefined }, bypass: FilterBypass | undefined): boolean =>
    !(e.origin !== undefined && bypassDrops(e.origin, bypass));
  /** The in-app capability predicate for a read with `bypass`, over `varName`.
   *  The principal conjunct is guarded fail-closed: a null `currentUser`
   *  (unauthenticated scope) short-circuits to NO rows rather than NPE-ing on
   *  `currentUser.tenantId()` — the in-app analogue of the relational path's
   *  null-safe SpEL (`@currentUserAccessor.user()?.tenantId()`), which a null
   *  principal makes match nothing.  Null when nothing narrows this read. */
  const capBody = (bypass: FilterBypass | undefined, varName: string): string | null => {
    const kept = capEntries.filter((e) => survives(e, bypass));
    const preds = kept.filter((e) => !e.principal).map((e) => renderPred(e.pred, varName));
    const principal = kept.filter((e) => e.principal).map((e) => renderPred(e.pred, varName));
    if (principal.length > 0) preds.push(`currentUser != null && ${principal.join(" && ")}`);
    return preds.length > 0 ? preds.join(" && ") : null;
  };
  /** True when `capBody(bypass, …)` reads the `currentUser` local, so the read
   *  has to bind it from the accessor first. */
  const capBodyBindsPrincipal = (bypass: FilterBypass | undefined): boolean =>
    capEntries.some((e) => e.principal && survives(e, bypass));
  const readBypass = (b: FilterBypass | undefined): boolean =>
    !!b && (b.bypassAll === true || (b.bypassCaps?.length ?? 0) > 0);
  // Does ANY read of this aggregate carry an `ignoring` clause?  `promotedCaps`
  // carries the context-wide non-principal answer (finds, inline `Repo.run`s and
  // query-time projections — capability-filter.ts); the two local scans add the
  // PRINCIPAL caps, which never enter that set (they ride the relational path's
  // JPQL, not a Hibernate @Filter).
  const perReadFilters =
    (ctx.promotedCaps?.size ?? 0) > 0 ||
    finds.some((f) => readBypass({ bypassAll: f.bypassAll, bypassCaps: f.bypassCaps })) ||
    (ctx.retrievals ?? []).some((r) => readBypass(ctx.bypassByRetrieval?.get(r.name)));
  /** The rehydrate call a declared find / retrieval streams off. */
  const baseCall = perReadFilters ? "rehydrateAll()" : "findAll()";
  /** The capability `.filter(...)` a declared read conjoins onto `baseCall`.
   *  Empty in the no-bypass shape — `findAll()` already applied it. */
  const capClauseFor = (bypass: FilterBypass | undefined, varName: string): string => {
    if (!perReadFilters) return "";
    const body = capBody(bypass, varName);
    return body ? `.filter(${varName} -> ${body})` : "";
  };
  const principalBindFor = (bypass: FilterBypass | undefined): string[] =>
    perReadFilters && capBodyBindsPrincipal(bypass)
      ? [`        var currentUser = currentUserAccessor.user();`]
      : [];
  const capRec = capBody(undefined, "rec");
  const capX = capBody(undefined, "x");
  // aggregate_loaded (debug) — shared by the plain and the write-scoped command
  // load so the two emissions stay one log line, not two spellings.
  const aggregateLoadedLog = `        CatalogLog.event(${javaLogEvent("aggregateLoaded")}, "aggregate", "${agg.name}", "id", String.valueOf(id.value()), "found", found.isPresent());`;
  const writeGuardLines = javaBlobWriteGuardLines(agg, idClass, aggregateLoadedLog);

  const paged = javaRef(`${ctx.basePkg}.domain.common`, "Paged");
  const accessorType = javaRef(`${ctx.basePkg}.auth`, "CurrentUserAccessor");

  // Retrievals (`retrieval` bundles) can't query the jsonb document, so each
  // `run<Name>` rehydrates every row and evaluates its `where` + `sort` in
  // memory (the .NET document-repository shape).
  const retrievalLines = inMemoryRetrievalLines(
    agg,
    ctx.retrievals ?? [],
    (retrievalName, varName) => capClauseFor(ctx.bypassByRetrieval?.get(retrievalName), varName),
    baseCall,
    (retrievalName) => principalBindFor(ctx.bypassByRetrieval?.get(retrievalName)),
  );

  // find_executed (debug) per declared find — the `rows` field is an integer
  // count (paged → total, list → size, single → 0/1).  Mirrors the relational
  // repo + .NET/Hono document emission.
  const findExecutedLog = (name: string, rowsExpr: string): string =>
    `        CatalogLog.event(${javaLogEvent("findExecuted")}, "aggregate", "${agg.name}", "find", "${name}", "rows", ${rowsExpr});`;
  const findLines = finds.flatMap((f) => {
    // Keyword-escaped (`jid`), and moved off the `x` predicate lambda / the
    // method's own locals on a collision.
    const locals = javaLocals(
      f.params.map((p) => p.name),
      IN_MEMORY_READ_NAMES,
    );
    const params = f.params.map((p) => `${renderJavaType(p.type)} ${localOf(locals, p.name)}`);
    // A clause-less find still filters — by its implicit key match.
    const own = f.filter;
    const ownFilter = own
      ? `.filter(x -> ${renderJavaExpr(own, { thisName: "x", agg, accessorProps: true, ...inMemoryParamExpr(locals) })})`
      : "";
    // Conjoin the capabilities this find does NOT `ignoring`, over the same `x`
    // — empty in the no-bypass shape, where `findAll()` already applied them.
    const bypass: FilterBypass = { bypassAll: f.bypassAll, bypassCaps: f.bypassCaps };
    const filter = ownFilter + capClauseFor(bypass, "x");
    const prelude = principalBindFor(bypass);
    if (isPagedFind(f)) {
      const sig = [...params, "int page", "int pageSize", "String sort", "String dir"].join(", ");
      return [
        `    @Override`,
        `    public ${paged}<${javaProjectRef(agg.name)}> ${f.name}(${sig}) {`,
        ...prelude,
        `        var all = ${baseCall}.stream()${filter}.toList();`,
        ...inMemoryPagedSortLines(agg, ctx.payloads, f),
        `        var items = all.stream().sorted(__cmp).skip((long) (page - 1) * pageSize).limit(pageSize).toList();`,
        findExecutedLog(f.name, "all.size()"),
        `        return new ${paged}<>(items, page, pageSize, all.size(), (all.size() + pageSize - 1) / pageSize);`,
        `    }`,
        ``,
      ];
    }
    if (f.returnType.kind !== "array") {
      return [
        `    @Override`,
        `    public ${javaProjectRef(agg.name)} ${f.name}(${params.join(", ")}) {`,
        ...prelude,
        `        var result = ${baseCall}.stream()${filter}.findFirst().orElse(null);`,
        findExecutedLog(f.name, "result == null ? 0 : 1"),
        `        return result;`,
        `    }`,
        ``,
      ];
    }
    return [
      `    @Override`,
      `    public List<${javaProjectRef(agg.name)}> ${f.name}(${params.join(", ")}) {`,
      ...prelude,
      `        var result = ${baseCall}.stream()${filter}.toList();`,
      findExecutedLog(f.name, "result.size()"),
      `        return result;`,
      `    }`,
      ``,
    ];
  });
  const methodLines = [...findLines, ...retrievalLines];
  while (methodLines.length > 0 && methodLines[methodLines.length - 1] === "") methodLines.pop();

  // Versioned save (M-T6.95) — the write-time CAS.  The upsert's update arm is
  // guarded on the version THIS handle was loaded at (the service has already
  // refused a stale `If-Match` against that same value), so a handle another
  // writer moved past matches no row: `returning` comes back empty and the
  // save throws the `ObjectOptimisticLockingFailureException(<Agg>.class, id)`
  // every other raise site passes — the RS-40 409.  Unguarded, two handles (or
  // two requests) that loaded one version both committed, the second silently
  // overwriting the first.  On success the bumped counter is reflected onto the
  // instance (`_applyVersion`), so the same handle saved again is not stale.
  //
  // RS-14 — the wire `rowVersion` of a document aggregate is served out of the
  // `data` jsonb (the serialized aggregate), while the concurrency counter
  // lives in the `row_version` COLUMN.  The aggregate is serialized BEFORE the
  // next value is known, so `jsonb_set` stamps the incremented counter back
  // into `data.rowVersion` in the upsert itself and the blob and the column can
  // never disagree.  (Versioned only — without the capability there is no
  // `rowVersion` key in `data` and `jsonb_set` would CREATE one.)
  const versionField = ROW_VERSION_FIELD;
  const versionedSaveLines = [
    `        var __expectedVersion = aggregate.${versionField}();`,
    `        String __data;`,
    `        try {`,
    `            __data = JSON.writeValueAsString(aggregate);`,
    `        } catch (tools.jackson.core.JacksonException e) {`,
    `            throw new IllegalStateException("document serialization failed", e);`,
    `        }`,
    `        var __written = jdbc.query(`,
    `            "insert into ${table} (id, data, ${ROW_VERSION_COLUMN}) values (?, ?::${javaJsonSqlType()}, 1) "`,
    `                + "on conflict (id) do update set "`,
    `                + "data = jsonb_set(excluded.data, '{${versionField}}', to_jsonb(${bare}.${ROW_VERSION_COLUMN} + 1)), "`,
    `                + "${ROW_VERSION_COLUMN} = ${bare}.${ROW_VERSION_COLUMN} + 1 "`,
    `                + "where ${bare}.${ROW_VERSION_COLUMN} = ? returning ${ROW_VERSION_COLUMN}",`,
    `            (rs, i) -> rs.getInt(1),`,
    `            aggregate.id().value(), __data, __expectedVersion);`,
    `        if (__written.isEmpty()) {`,
    `            throw new ${javaRef("org.springframework.orm", "ObjectOptimisticLockingFailureException")}(${javaProjectRef(agg.name)}.class, aggregate.id().value());`,
    `        }`,
    `        aggregate._applyVersion(__written.get(0));`,
  ];

  return lines(
    `package ${ctx.infraPkg};`,
    ``,
    `import java.util.ArrayList;`,
    `import java.util.List;`,
    `import java.util.Optional;`,
    ``,
    `import com.fasterxml.jackson.annotation.JsonAutoDetect;`,
    `import com.fasterxml.jackson.annotation.PropertyAccessor;`,
    `import tools.jackson.databind.MapperFeature;`,
    `import tools.jackson.databind.ObjectMapper;`,
    `import tools.jackson.databind.json.JsonMapper;`,
    `import org.springframework.jdbc.core.JdbcTemplate;`,
    `import org.springframework.stereotype.Repository;`,
    ``,
    `import ${ctx.basePkg}.config.CatalogLog;`,
    ctx.cache ? `import ${ctx.basePkg}.config.ByIdCaches;` : null,
    `import ${ctx.basePkg}.domain.common.AggregateNotFoundException;`,
    `import ${ctx.basePkg}.domain.ids.*;`,
    // The enums wildcard, matching the RELATIONAL impl (repository.ts:305).
    // A declared find's params are rendered with `renderJavaType`, which spells
    // an enum param as the bare enum name — so `find byGrade(grade: Grade)` on a
    // `shape: document` aggregate emitted `public List<Widget> byGrade(Grade
    // grade)` with nothing importing `Grade`, and `javac` answered "cannot find
    // symbol".  Found by compiling the F2-W-07 fixture; the defect is older and
    // independent of paging.
    `import ${ctx.basePkg}.domain.enums.*;`,
    ``,
    `/** Document repository — the whole aggregate round-trips one jsonb`,
    ` *  column in ${table} via a field-visibility Jackson mapper. */`,
    `@Repository`,
    `public class ${agg.name}RepositoryImpl implements ${javaRef(ctx.domainPkg, `${agg.name}Repository`)} {`,
    `    /** Field-visibility mapper: the entity's package-private fields`,
    ` *  round-trip directly (record-style accessors are not getters);`,
    ` *  transient fields (_domainEvents) stay out of the document. */`,
    `    private static final ObjectMapper JSON = JsonMapper.builder()`,
    `        .findAndAddModules()`,
    `        .configure(MapperFeature.PROPAGATE_TRANSIENT_MARKER, true)`,
    `        .changeDefaultVisibility(vc -> vc`,
    `            .withVisibility(PropertyAccessor.FIELD, JsonAutoDetect.Visibility.ANY)`,
    `            .withVisibility(PropertyAccessor.GETTER, JsonAutoDetect.Visibility.NONE)`,
    `            .withVisibility(PropertyAccessor.IS_GETTER, JsonAutoDetect.Visibility.NONE)`,
    // SETTER detection off too: a domain operation named `setX(…)` (`setLimit`)
    // is a Jackson setter by name, so rehydrating the document RAN the
    // operation — its preconditions threw out of the deserializer (a 500 on
    // every read of the row).  Fields are the only property source.
    `            .withVisibility(PropertyAccessor.SETTER, JsonAutoDetect.Visibility.NONE)`,
    `            .withVisibility(PropertyAccessor.CREATOR, JsonAutoDetect.Visibility.ANY))`,
    `        .build();`,
    ``,
    `    private final JdbcTemplate jdbc;`,
    // A principal (tenancy) capability filter is applied in-app
    // over the rehydrated document, so the impl needs the request principal —
    // inject the same CurrentUserAccessor bean the relational path uses.  Only
    // wired when the aggregate carries such a filter (non-principal document
    // aggregates stay byte-identical: no field, no ctor param, no import).
    needsAccessor ? `    private final ${accessorType} currentUserAccessor;` : null,
    ``,
    needsAccessor
      ? `    public ${agg.name}RepositoryImpl(JdbcTemplate jdbc, ${accessorType} currentUserAccessor) {`
      : `    public ${agg.name}RepositoryImpl(JdbcTemplate jdbc) {`,
    `        this.jdbc = jdbc;`,
    needsAccessor ? `        this.currentUserAccessor = currentUserAccessor;` : null,
    `    }`,
    ``,
    `    @Override`,
    `    public ${javaRef(ctx.entityPkg, agg.name)} save(${javaProjectRef(agg.name)} aggregate) {`,
    ...(rowVersionGuarded(agg)
      ? versionedSaveLines
      : [
          `        try {`,
          `            jdbc.update(`,
          `                "insert into ${table} (id, data, ${ROW_VERSION_COLUMN}) values (?, ?::${javaJsonSqlType()}, 1) "`,
          `                    + "on conflict (id) do update set data = excluded.data, ${ROW_VERSION_COLUMN} = ${bare}.${ROW_VERSION_COLUMN} + 1",`,
          `                aggregate.id().value(), JSON.writeValueAsString(aggregate));`,
          `        } catch (tools.jackson.core.JacksonException e) {`,
          `            throw new IllegalStateException("document serialization failed", e);`,
          `        }`,
        ]),
    // repository_save (debug) — after the upsert; (aggregate, id) prefix mirrors
    // the relational repo + .NET/Hono emission (children omitted).
    `        CatalogLog.event(${javaLogEvent("repositorySave")}, "aggregate", "${agg.name}", "id", String.valueOf(aggregate.id().value()));`,
    ctx.cache ? renderJavaCacheEvict(ctx.cache, "save", "aggregate.id().value()") : null,
    `        return aggregate;`,
    `    }`,
    ``,
    `    @Override`,
    `    public Optional<${javaProjectRef(agg.name)}> findById(${idClass} id) {`,
    `        var rows = jdbc.query("select data from ${table} where id = ?", (rs, i) -> rs.getString(1), id.value());`,
    ...(capRec
      ? [
          `        if (rows.isEmpty()) return Optional.empty();`,
          hasPrincipal ? `        var currentUser = currentUserAccessor.user();` : null,
          `        var rec = fromJson(rows.get(0));`,
          `        return (${capRec}) ? Optional.of(rec) : Optional.empty();`,
        ].filter((l): l is string => l != null)
      : [`        return rows.isEmpty() ? Optional.empty() : Optional.of(fromJson(rows.get(0)));`]),
    `    }`,
    ``,
    // `getById` IS the command load on java (the read route calls `findById`;
    // every mutation calls this), so the write-scope guard lives here.  A
    // document blob has no queryable columns for a `findByIdForWrite` @Query, so
    // the scope is checked IN-APP over the rehydrated aggregate — the same place
    // this repository already evaluates its capability READ filters.  Without a
    // write scope the load stays byte-identical.
    ...(writeGuardLines ?? [
      `    @Override`,
      `    public ${javaProjectRef(agg.name)} getById(${idClass} id) {`,
      `        var found = findById(id);`,
      // aggregate_loaded (debug) — `found` is a bool so a downstream filter can
      // grep failed loads by (event="aggregate_loaded", found=false).
      aggregateLoadedLog,
      `        return found.orElseThrow(() ->`,
      `            ${javaNotFoundThrow(agg.name)});`,
      `    }`,
    ]),
    ``,
    // `findAll()` is a SCOPED read — the root LIST route's only source — so it
    // applies the whole capability set.  When some OTHER read bypasses a
    // capability, the unfiltered rehydrate it needs is split out below rather
    // than taken out of `findAll()` (M-T6.54 F18).
    ...(perReadFilters
      ? [
          `    private List<${javaProjectRef(agg.name)}> rehydrateAll() {`,
          `        var rows = jdbc.query("select data from ${table} order by id", (rs, i) -> rs.getString(1));`,
          `        var out = new ArrayList<${javaProjectRef(agg.name)}>();`,
          `        for (var data : rows) out.add(fromJson(data));`,
          `        return out;`,
          `    }`,
          ``,
          `    @Override`,
          `    public List<${javaProjectRef(agg.name)}> findAll() {`,
          ...(capX
            ? [
                hasPrincipal ? `        var currentUser = currentUserAccessor.user();` : null,
                `        return rehydrateAll().stream().filter(x -> ${capX}).toList();`,
              ].filter((l): l is string => l != null)
            : [`        return rehydrateAll();`]),
          `    }`,
          ``,
        ]
      : [
          `    @Override`,
          `    public List<${javaProjectRef(agg.name)}> findAll() {`,
          `        var rows = jdbc.query("select data from ${table} order by id", (rs, i) -> rs.getString(1));`,
          `        var out = new ArrayList<${javaProjectRef(agg.name)}>();`,
          ...(capX
            ? [
                hasPrincipal ? `        var currentUser = currentUserAccessor.user();` : null,
                `        for (var data : rows) {`,
                `            var x = fromJson(data);`,
                `            if (${capX}) out.add(x);`,
                `        }`,
              ].filter((l): l is string => l != null)
            : [`        for (var data : rows) out.add(fromJson(data));`]),
          `        return out;`,
          `    }`,
          ``,
        ]),
    `    @Override`,
    `    public void delete(${javaProjectRef(agg.name)} aggregate) {`,
    `        jdbc.update("delete from ${table} where id = ?", aggregate.id().value());`,
    ctx.cache ? renderJavaCacheEvict(ctx.cache, "delete", "aggregate.id().value()") : null,
    `    }`,
    ``,
    `    private static ${javaProjectRef(agg.name)} fromJson(String data) {`,
    `        try {`,
    `            return JSON.readValue(data, ${javaProjectRef(agg.name)}.class);`,
    `        } catch (tools.jackson.core.JacksonException e) {`,
    `            throw new IllegalStateException("document deserialization failed", e);`,
    `        }`,
    `    }`,
    methodLines.length > 0 ? `` : null,
    ...methodLines,
    `}`,
    ``,
  );
}
