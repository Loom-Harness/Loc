// -------------------------------------------------------------------------
// Universal (not per-backend) gates on the query-time projection shapes
// (read-path-architecture.md): column-less direct-table sources and
// capability-filtered document aggregations — plus the universal paged
// queryHandler body-shape refusal.  Split out of system-checks.ts by
// packet 2.6 (wave-2).  The per-backend support gates that used to live here
// (paged queryHandler, query-time / whole-table-aggregation / group-by /
// workflow-source / projection-source projections) were deleted once every
// backend emitted them: a support set naming all five backends gates nothing.
// When partial support reappears, a `loom.*-unsupported` code is the honest
// place for it.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { platformFamily } from "../../../language/validators/data/platform-rules.js";
import { backendPlatformNames, factsFor } from "../../../platform/metadata.js";
import { polymorphicReadFor } from "../../enrich/read-scope.js";
import { pagedReturn } from "../../stdlib/generics.js";
import type { DeclaredSystemIR, SystemIR } from "../../types/loom-ir.js";
import { isQueryTimeProjection } from "../../types/loom-ir.js";
import { macroNameOf } from "../../types/origin.js";
import {
  eventStreamReadStmt,
  pagedListIsSingleTable,
  pagedRowReadIsPure,
  pagedRunBodyIsPure,
  pagedRunReadsList,
  pagedRunStmt,
  returnedListReadIsPure,
} from "../../util/paged-run.js";
import { projectionSourceContext } from "../../util/projection-source.js";
import {
  columnlessProjectionSource,
  documentAggregationSource,
  queryProjectionArm,
  unappliedCapabilityFilters,
} from "../../util/query-projection-arm.js";
import type { LoomDiagnostic } from "./diagnostic.js";

// ---------------------------------------------------------------------------
// COLUMN-LESS direct-table projection source — universal, not per-backend.
//
// The two direct-table arms (`select n = count()/sum(o.x)`, `group by`) push
// the aggregation into SQL, which means they name COLUMNS on the source
// aggregate's own table.  Three source shapes have no such columns:
// `persistedAs: eventLog` (no state table at all), `shape: document` (one
// `(id, data, version)` triple, declared fields inside the jsonb blob), and a
// TPC abstract base (no table of its own).  Every backend then emitted a
// reference to something that does not exist — `schema.orders.total` (TS2339),
// `_db.Orders` / `o.Total` (CS0117 / CS1061), `sum(e.total)` in JPQL,
// `OrderRow.total` in SQLAlchemy, `record.total` in Ecto — with nothing said at
// generate time.
//
// This was a `persistence: dapper` gate until now, on the premise that EF Core
// translated the JSON itself.  It does not; Loom maps a document aggregate to
// a hand-rolled `<Agg>Document` row type.  So the gate is universal, and it is
// NOT a gate-SET: no backend emits this correctly, so there is no per-platform
// membership to keep honest.
//
// It stays PRECISE about the document case: a document table really does have
// an `id` column, so `select n = count()` over a document source emits and runs
// on all five backends — and must keep doing so, since that is the row-count
// tile `dashboard` synthesises.  Only a reference to some OTHER member
// is refused.  The condition is `columnlessProjectionSource`, which keys off the
// same `queryProjectionArm` classification the .NET emitter switches on
// (`ir/util/query-projection-arm.ts`), so the gate and the emission arm cannot
// disagree about WHICH arm is being refused.
// ---------------------------------------------------------------------------

export function validateColumnlessProjectionSources(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      for (const p of ctx.projections ?? []) {
        if (!isQueryTimeProjection(p)) continue;
        const reason = columnlessProjectionSource(p, ctx, sys);
        if (!reason) continue;
        diags.push({
          severity: "error",
          code: "loom.projection-columnless-source",
          message: diagMessage("loom.projection-columnless-source", {
            name: p.name,
            ctxName: ctx.name,
            reason,
          }),
          source: `${ctx.name}/${p.name}`,
          origin: p.origin,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// CAPABILITY-FILTERED direct-table aggregation over a `shape: document` source
// — universal, and the one gate here that closes a SILENT DATA LEAK rather
// than a miscompile.
//
// `columnlessProjectionSource` above deliberately lets `select n = count()`
// through over a document source: a document table really is `(id, data,
// version)`, so a row count names a real column and four of the five backends
// emit it correctly.  What that gate cannot see is the OTHER half of the SQL —
// the capability filters (tenancy scope, `softDeletable`, any `filter`
// capability) that the aggregation emitters splice in themselves, because the
// read bypasses the repository that would otherwise apply them.  Those
// predicates name `tenant_id` / `is_deleted`, and a document table has neither:
//
//   node/drizzle    `eq(schema.orders.tenantId, …)`        TS2339
//   node/mikroorm   `qb.where({ tenantId: … })`            not a property of OrderRow
//   python          `OrderRow.tenant_id == …`              AttributeError / mypy
//   elixir          `record.tenant_id`                     `mix compile` error
//   dotnet/dapper   `WHERE tenant_id = @currentUserOrg`          Postgres 42703 at runtime
//   dotnet/EF       — NOTHING —                            counts every tenant's rows
//
// The last row is why this is refused universally instead of being left to the
// per-backend compile.  EF applies capability filters through
// `modelBuilder.Entity<T>().HasQueryFilter(…)`, which Loom registers only for a
// RELATIONALLY-mapped aggregate; a document aggregate's filters live in-app, in
// the repository's `_CapabilityVisible`.  So the EF aggregation compiles clean,
// ships, and silently counts other tenants' (and soft-deleted) rows — the exact
// failure a compile gate can never catch.
//
// `ignoring` is honoured: a projection that explicitly waives the filters needs
// none applied, so it is not gated (`unappliedCapabilityFilters`).  That is the
// documented way out for an author who genuinely wants the unscoped total.
// ---------------------------------------------------------------------------

export function validateDocumentAggregationFilters(sys: SystemIR, diags: LoomDiagnostic[]): void {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      for (const p of ctx.projections ?? []) {
        if (!isQueryTimeProjection(p)) continue;
        const agg = documentAggregationSource(p, ctx, sys);
        if (!agg) continue;
        const caps = unappliedCapabilityFilters(p, agg);
        if (caps.length === 0) continue;
        diags.push({
          severity: "error",
          code: "loom.projection-document-source-capability-filtered",
          message: diagMessage("loom.projection-document-source-capability-filtered", {
            name: p.name,
            ctxName: ctx.name,
            source: agg.name,
            caps: caps.join(", "),
          }),
          source: `${ctx.name}/${p.name}`,
          origin: p.origin,
        });
      }
    }
  }
}

// CROSS-CONTEXT repository-sourced projection — per backend.
//
// The per-row arm reads its source through a find synthesised on the source
// aggregate's repository.  python and .NET synthesise those finds from the
// projections declared in the aggregate's OWN context, so a projection in
// another context calls a repository method that is never emitted.  node, java
// and elixir resolve the source's home context and emit it.  The direct-table
// arms (whole-table, grouped) and the workflow / projection sources read the
// table themselves and are not affected.
// ---------------------------------------------------------------------------

const CROSS_CONTEXT_REPOSITORY_ARM_FAMILIES: ReadonlySet<string> = new Set([
  "node",
  "java",
  "elixir",
]);

export function validateCrossContextRepositoryProjections(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const dep of sys.deployables) {
    const family = platformFamily(dep.platform);
    if (!family || CROSS_CONTEXT_REPOSITORY_ARM_FAMILIES.has(family)) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = contexts.find((c) => c.name === ctxName);
      if (!ctx) continue;
      for (const p of ctx.projections ?? []) {
        if (!isQueryTimeProjection(p) || queryProjectionArm(p) !== "repository") continue;
        const home: typeof ctx | undefined = projectionSourceContext(p, ctx, contexts);
        if (!home || home === ctx) continue;
        diags.push({
          severity: "error",
          code: "loom.projection-cross-context-source-unsupported",
          message: diagMessage("loom.projection-cross-context-source-unsupported", {
            name: p.name,
            ctxName: ctx.name,
            source: p.query!.source,
            homeName: home.name,
            platform: dep.platform,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: p.origin,
        });
      }
    }
  }
}

// A projection reading an ABSTRACT aggregate (`from` it, or `join` it).
//
// An abstract aggregate is read through its polymorphic read
// (`polymorphicReadFor`), so each concrete's own read scope applies.  An
// intermediate abstract of a `sharedTable` hierarchy, and a base no concrete
// extends, have none: no repository to call, and an aggregation over the root's
// table would count the sibling subtrees' rows under no subtype's restrictions.
// The frozen dotnet, java and python emitters have no base `find` / bulk load
// for a per-row read or a `join`.
// ---------------------------------------------------------------------------

const NO_BASE_PROJECTION_READ_FAMILIES: ReadonlySet<string> = new Set(["dotnet", "java", "python"]);

export function validateAbstractProjectionSources(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
  for (const ctx of contexts) {
    for (const p of ctx.projections ?? []) {
      if (!isQueryTimeProjection(p)) continue;
      const home = projectionSourceContext(p, ctx, contexts) ?? ctx;
      const source = home.aggregates.find((a) => a.name === p.query!.source);
      const joined = p.query!.auxiliaries.map((aux) => aux.aggName);
      const reads = [
        ...(source?.isAbstract ? [{ agg: source, pool: home, perRow: false }] : []),
        ...contexts.flatMap((c) =>
          c.aggregates
            .filter((a) => a.isAbstract && joined.includes(a.name))
            .map((agg) => ({ agg, pool: c, perRow: true })),
        ),
      ];
      for (const { agg, pool, perRow } of reads) {
        const refuse = (message: string, at: string): void => {
          diags.push({
            severity: "error",
            code: "loom.projection-abstract-source-unsupported",
            message,
            source: at,
            origin: p.origin,
          });
        };
        if (!polymorphicReadFor(agg, pool.aggregates)) {
          refuse(
            diagMessage("loom.projection-abstract-source-unsupported", {
              name: p.name,
              ctxName: ctx.name,
              base: agg.name,
            }),
            `${ctx.name}/${p.name}`,
          );
          continue;
        }
        if (!perRow && queryProjectionArm(p) !== "repository") continue;
        for (const dep of sys.deployables) {
          const family = platformFamily(dep.platform);
          if (!family || !NO_BASE_PROJECTION_READ_FAMILIES.has(family)) continue;
          if (!dep.contextNames.includes(ctx.name)) continue;
          refuse(
            diagMessage("loom.projection-abstract-source-unsupported#frozen-backend", {
              name: p.name,
              ctxName: ctx.name,
              base: agg.name,
              platform: dep.platform,
            }),
            `${sys.name}/${dep.name}`,
          );
        }
      }
    }
  }
}

// paged-run body shape: every backend's paged branch renders exactly
// `let r = Repo.all(<Criterion | Retrieval>(args)); return r` — a run the
// enrich pass turns into a paged FIND repo method.  Any other body passed
// validation and then crashed `generate` on all five backends with an
// `internal: … Please file a bug`; it is refused here instead.  A retrieval's
// declared `sort:` becomes the page's default order, which the five SQL paged
// finds apply; an event-log / document / embedded / inheritance-subtype
// aggregate pages in memory without it, so a sorted retrieval over one is
// refused rather than silently reordered.  Platform-independent (no backend
// renders another shape), so it is keyed on the context, not the deployable.
// An `extern` handler has no body to check.

/** True when a frozen backend deployable of `sys` hosts context `name`. */
function frozenHosts(sys: DeclaredSystemIR, name: string): boolean {
  const backends = new Set(backendPlatformNames());
  return sys.deployables.some(
    (d) =>
      backends.has(d.platform) &&
      factsFor(d.platform)?.frozen === true &&
      d.contextNames.includes(name),
  );
}

export function validatePagedQueryHandlerShape(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  for (const sd of sys.subdomains) {
    for (const c of sd.contexts) {
      for (const h of c.queryHandlers ?? []) {
        if (h.extern || !pagedReturn(h.returnType)) continue;
        // The event-stream read pages one row's stored events; its body is
        // checked with the read (`event-stream-checks.ts`).
        if (eventStreamReadStmt(h)) continue;
        // A history read pages one row's trail (`let h = X.history(id)`).
        if (pagedRowReadIsPure(h)) continue;
        // A workflow's instances or a projection's rows (`let r = P.all()`).
        if (returnedListReadIsPure(h)) continue;
        const run = pagedRunStmt(h);
        const runsNamedRead =
          !!run &&
          (pagedRunReadsList(run) ||
            !!run.synthCriterion ||
            (c.retrievals ?? []).some((x) => x.name === run.retrievalName));
        if (!run || !runsNamedRead || !pagedRunBodyIsPure(h)) {
          diags.push({
            severity: "error",
            code: "loom.paged-query-handler-shape",
            message: diagMessage("loom.paged-query-handler-shape", {
              name: h.name,
              hint: "Run a criterion or a named retrieval, bind it to a `let` at the top of the body, and return that name — a paged handler's body is its `requires` gates and that run, nothing else.",
            }),
            source: `${c.name}/${h.name}`,
          });
          continue;
        }
        if (pagedRunReadsList(run)) {
          // The whole collection pages through the aggregate's own list read,
          // which is paged by `sort`/`dir` only on a single-table relational
          // aggregate; an event-log, document, embedded, inheritance or
          // abstract one lists in memory or through its base.
          const agg = c.aggregates.find((a) => a.name === run.aggName);
          if (!agg || pagedListIsSingleTable(agg)) continue;
          // A `sharedTable` subtype pages too (enrichment pages its `all`), as does
          // an abstract base (its reader merges the subtypes and pages),
          // where no frozen backend would newly render it: a frozen one drops
          // the handler `handlers` wrote.
          const dropsOnFrozen = macroNameOf(h.origin) === "handlers";
          const listRead = c.repositories
            .find((r) => r.aggregateName === agg.name)
            ?.finds.find((f) => f.name === "all");
          const pagedSubtype =
            !!agg.extendsAggregate && !!listRead?.returnType && !!pagedReturn(listRead.returnType);
          if ((pagedSubtype || agg.isAbstract) && (dropsOnFrozen || !frozenHosts(sys, c.name)))
            continue;
          diags.push({
            severity: "error",
            code: "loom.paged-list-unsupported",
            message: diagMessage("loom.paged-list-unsupported", {
              name: h.name,
              aggName: agg.name,
            }),
            source: `${c.name}/${h.name}`,
          });
          continue;
        }
        if (run.synthCriterion) continue;
        const r = (c.retrievals ?? []).find((x) => x.name === run.retrievalName);
        const agg = c.aggregates.find((a) => a.name === run.aggName);
        if (!r || r.sort.length === 0 || !agg) continue;
        if (pagedListIsSingleTable(agg)) continue;
        diags.push({
          severity: "error",
          code: "loom.paged-query-handler-shape",
          message: diagMessage("loom.paged-query-handler-shape#sorted-retrieval-shape", {
            name: h.name,
            retrieval: r.name,
            aggName: agg.name,
          }),
          source: `${c.name}/${h.name}`,
        });
      }
    }
  }
}
