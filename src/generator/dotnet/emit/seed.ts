// First-boot database seeding for the .NET/EF Core backend
// (database-seeding.md).  Emits `Infrastructure/Persistence/Seed.cs`
// from the context's `SeedIR` list.
//
// Per D-SEED-PATH the default path is **through the domain `Create`**: each
// row becomes `await <agg>Repo.SaveAsync(<Agg>.Create(…), cancellationToken)`, so the
// aggregate's invariants run.  The C# `Create(…)` factory declares every
// create-input field as a required parameter, but a seed row usually specifies
// only a subset — so the call uses **named args** over the full create-input
// set, supplying an omission value (optional → null, bare bool → false,
// `= default` → the default literal) for anything the row leaves out.  Values
// render through the shared `renderCsExpr` (value objects → `new Money(…)`,
// enums → `Tier.Free`, money → `1.0m`), with `datetime` string literals
// coerced to `DateTime`.  The repository is DI-resolved (its ctor needs an
// ILogger), so it is fetched via `sp.GetRequiredService`.
//
// Per D-SEED-IDEMPOTENCY v1 is **ship-once per dataset**: a `_seed`
// marker table holds one row per applied dataset; a dataset whose marker is
// present is skipped.  `default` always runs; others opt in via `SEED_DATA`.
//
// The `raw` table-insert path is wired too: `raw` rows bypass the domain
// `Create` and emit direct SQL via the shared `renderSeedRowInsert`.
// Cross-row references use explicit ids per D-SEED-XREF (an `@handle`
// indirection was considered and not adopted).

import type { EnrichedBoundedContextIR, SeedRowIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { enumPool } from "../../../ir/util/reachable-types.js";
import { lines } from "../../../util/code-builder.js";
import { escapeCsharpIdent, lowerFirst, plural, upperFirst } from "../../../util/naming.js";
import { RUNTIME_TABLES } from "../../../util/runtime-tables.js";
import { RUNTIME_ENV } from "../../../util/runtime-wire-names.js";
import { csUsing } from "../../_imports/dotnet.js";
import {
  type Entry,
  groupByDataset,
  type SeederAggregate,
  type SeederCreateParam,
  seederAggregates,
} from "../../_persistence/seed-datasets.js";
import { renderSeedRowInsert } from "../../sql-pg.js";
import { csCalendarDateParseExact } from "../codec-spelling.js";
import { CS, CS_NAME, CS_PERSISTENCE_USINGS } from "../cs-symbols.js";
import { renderCsExpr } from "../render-expr.js";
import { ROLE_ROOT } from "../layout.js";

export function emitDotnetSeeds(
  ctx: EnrichedBoundedContextIR,
  ns: string,
  out: Map<string, string>,
  /** `persistence: dapper` — frame the seeder on `NpgsqlDataSource` + Dapper
   *  (`conn.ExecuteAsync`) instead of the EF `AppDbContext` + `ExecuteSqlRawAsync`.
   *  The domain-`Create` path (`sp.GetRequiredService<I<Agg>Repository>()`) is
   *  persistence-agnostic and identical; only the marker table / raw-insert /
   *  idempotency plumbing swaps to raw Npgsql. */
  dapper = false,
  /** Postgres schema an aggregate's table lives in (its dataSource's).  The
   *  DOMAIN path is qualified by EF's own model mapping; the RAW path builds
   *  SQL by hand, so it has to be told — unqualified, `INSERT INTO "widgets"`
   *  cannot see a table created as `"catalog"."widgets"` and every `seed raw`
   *  row failed at first boot (python/java qualified theirs from the start). */
  schemaFor: (aggName: string) => string | undefined = () => undefined,
): void {
  const datasets = groupByDataset(ctx);
  if (datasets.length === 0) return;

  // The shared seeder model (M-T6.52): which aggregates are seedable, and
  // each one's ordered create-call parameters — the aggregate's full
  // create-input set for a state aggregate, or the event-sourced `create`
  // action's OWN declared params for an event-sourced one (`renderArgs`
  // below no longer re-derives that distinction itself).
  const aggByName = seederAggregates(ctx);

  const fnBlocks: string[] = [];
  const callLines: string[] = [];
  const usedAggs = new Set<string>();
  for (const ds of datasets) {
    const entries = ds.entries.filter((e) => aggByName.has(e.row.aggregate));
    if (entries.length === 0) continue;
    fnBlocks.push(
      renderDatasetFn(ds.name, ds.marker, ds.ident, entries, aggByName, dapper, schemaFor),
    );
    callLines.push(
      `        await Seed${upperFirst(ds.ident)}(db, sp, requested, cancellationToken);`,
    );
    // raw rows emit SQL only — they import no aggregate class/repository.
    for (const e of entries) if (!e.raw) usedAggs.add(e.row.aggregate);
  }
  if (callLines.length === 0) return;

  out.set(
    `${ROLE_ROOT.Infrastructure}/Persistence/Seed.cs`,
    renderSeedFile(ns, fnBlocks, callLines, [...usedAggs].sort(), ctx, dapper),
  );
}

function renderDatasetFn(
  dataset: string,
  marker: string,
  ident: string,
  entries: Entry[],
  aggByName: Map<string, SeederAggregate>,
  dapper: boolean,
  schemaFor: (aggName: string) => string | undefined,
): string {
  const domainAggs = [...new Set(entries.filter((e) => !e.raw).map((e) => e.row.aggregate))];
  const repoDecls = domainAggs.map(
    (a) => `        var ${repoVar(a)} = sp.GetRequiredService<I${a}Repository>();`,
  );
  const hasRaw = entries.some((e) => e.raw);
  const saveLines = entries.map((e) => {
    if (e.raw) {
      // raw path (D-SEED-XREF): direct INSERT with explicit id + FK columns,
      // qualified with the aggregate's dataSource schema (see `schemaFor`).
      const insert = renderSeedRowInsert(e.table, e.row.fields, schemaFor(e.row.aggregate));
      return dapper
        ? `        await conn.ExecuteAsync(new CommandDefinition(${csVerbatim(insert)}, cancellationToken: cancellationToken));`
        : `        await db.Database.ExecuteSqlRawAsync(${csVerbatim(insert)}, cancellationToken);`;
    }
    const agg = aggByName.get(e.row.aggregate)!;
    return `        await ${repoVar(e.row.aggregate)}.SaveAsync(${e.row.aggregate}.Create(${renderArgs(e.row, agg)}), cancellationToken);`;
  });
  // Dapper raw inserts share one connection opened for this dataset; the domain
  // saves run through their own repository connections (persistence-agnostic).
  const rawConn =
    dapper && hasRaw
      ? ["        await using var conn = await db.OpenConnectionAsync(cancellationToken);"]
      : [];
  return lines(
    `    private static async Task Seed${upperFirst(ident)}(`,
    dapper ? "        NpgsqlDataSource db," : "        AppDbContext db,",
    "        IServiceProvider sp,",
    "        HashSet<string> requested,",
    "        CancellationToken cancellationToken)",
    "    {",
    `        if (!DatasetEnabled(${csStr(dataset)}, requested)) return;`,
    `        if (await AlreadySeeded(db, ${csStr(marker)}, cancellationToken)) return;`,
    ...repoDecls,
    ...rawConn,
    ...saveLines,
    `        await MarkSeeded(db, ${csStr(marker)}, cancellationToken);`,
    "    }",
    "",
  );
}

/** Named `Create(…)` args over the aggregate's create-call parameters (the
 *  shared seeder model's `createParams` — the full create-input set for a
 *  state aggregate, or the event-sourced `create` action's OWN declared
 *  params for an event-sourced one; M-T6.52).  A seed row typically
 *  specifies only a subset, so every param the row omits is still supplied
 *  — provided fields from the row, omitted ones via their omission value
 *  (optional → `null`, bare bool → `false`, `= default` → the default
 *  literal).  Named args keep the call order-free and cover every required
 *  parameter (else CS7036).  Mirrors the workflow factory-let path in
 *  `workflow-emit.ts`. */
function renderArgs(row: SeedRowIR, agg: SeederAggregate): string {
  const byName = new Map(row.fields.map((f) => [f.name, f.value]));
  const args = agg.createParams.map((p) => {
    const provided = byName.get(p.name);
    const value =
      provided !== undefined
        ? coerceSeedValue(p.type, renderCsExpr(provided))
        : renderCsOmission(p.omission);
    return `${escapeCsharpIdent(p.name)}: ${value}`;
  });
  return args.join(", ");
}

/** A seed row's `datetime` field is written as a string literal (`"2024-…Z"`),
 *  but the `Create(...)` factory takes a `DateTime` — coerce it the same way
 *  the request DTO mapping does (InvariantCulture, assume+adjust to UTC). */
function coerceSeedValue(type: TypeIR, rendered: string): string {
  const leaf = type.kind === "optional" ? type.inner : type;
  if (leaf.kind === "primitive" && leaf.name === "datetime") {
    return `${CS_NAME.DateTime}.Parse(${rendered}, System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal)`;
  }
  if (leaf.kind === "primitive" && leaf.name === "date") {
    return csCalendarDateParseExact(rendered);
  }
  return rendered;
}

/** Render the omission value of a create-call parameter the seed row left
 *  unset into the C# its named `Create(...)` argument passes. */
function renderCsOmission(v: SeederCreateParam["omission"]): string {
  switch (v.kind) {
    case "default":
      return renderCsExpr(v.expr);
    case "false":
      return "false";
    // A C# collection expression: the target type (the `Create(...)`
    // parameter's `List<T>`) infers the element type, so this needs no
    // `new List<T>()` spelling and stays correct if that type changes.
    case "empty-collection":
      return "[]";
    case "null":
      return "null";
  }
}

function repoVar(agg: string): string {
  return `${lowerFirst(agg)}Repo`;
}

function csStr(s: string): string {
  return JSON.stringify(s);
}

/** A C# verbatim string literal (`@"…"`, doubling `"`) — keeps the SQL's own
 *  double-quoted identifiers + single-quoted values readable. */
function csVerbatim(s: string): string {
  return `@"${s.replace(/"/g, '""')}"`;
}

function renderSeedFile(
  ns: string,
  fnBlocks: string[],
  callLines: string[],
  aggs: string[],
  ctx: EnrichedBoundedContextIR,
  dapper: boolean,
): string {
  const body = lines(...fnBlocks);
  const scan = body.replace(/"(?:\\.|[^"\\])*"/g, '""');
  const usesVo = ctx.valueObjects.some((v) => new RegExp(`\\b${v.name}\\b`).test(scan));
  const usesEnum = enumPool(ctx).some((e) => new RegExp(`\\b${e.name}\\b`).test(scan));

  const usings = lines(
    "using System;",
    "using System.Collections.Generic;",
    // Rendered iff the seed body spells `CultureInfo` / `DateTimeStyles`
    // through `ref`.
    csUsing("System.Globalization"),
    "using System.Linq;",
    "using System.Threading;",
    "using System.Threading.Tasks;",
    // Dapper frames the marker/raw plumbing on Npgsql + Dapper; EF on the
    // AppDbContext's `Database.ExecuteSqlRawAsync`.
    CS_PERSISTENCE_USINGS,
    "using Microsoft.Extensions.DependencyInjection;",
    usesVo && `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
    usesEnum && `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
    // Each seeded aggregate's class + I<Agg>Repository share this namespace.
    ...aggs.map((a) => `using ${ns}.${ROLE_ROOT.Domain}.${plural(a)};`),
  );

  const dbType = dapper ? CS.NpgsqlDataSource : "AppDbContext";
  const markerCreate = dapper
    ? [
        "        await using (var conn = await db.OpenConnectionAsync(cancellationToken))",
        `            await conn${CS.Dapper}.ExecuteAsync(new CommandDefinition(`,
        `                "CREATE TABLE IF NOT EXISTS \\"${RUNTIME_TABLES.seed}\\" (\\"dataset\\" text PRIMARY KEY, \\"applied_at\\" timestamptz NOT NULL DEFAULT now())",`,
        "                cancellationToken: cancellationToken));",
      ]
    : [
        `        await db.Database${CS.EfCore}.ExecuteSqlRawAsync(`,
        `            "CREATE TABLE IF NOT EXISTS \\"${RUNTIME_TABLES.seed}\\" (\\"dataset\\" text PRIMARY KEY, \\"applied_at\\" timestamptz NOT NULL DEFAULT now())",`,
        "            cancellationToken);",
      ];
  const alreadySeeded = dapper
    ? [
        `    private static async Task<bool> AlreadySeeded(${dbType} db, string dataset, CancellationToken cancellationToken)`,
        "    {",
        "        await using var conn = await db.OpenConnectionAsync(cancellationToken);",
        `        return await conn${CS.Dapper}.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT 1 FROM \\"${RUNTIME_TABLES.seed}\\" WHERE \\"dataset\\" = @dataset OR \\"dataset\\" = split_part(@dataset, '/', 2)", new { dataset }, cancellationToken: cancellationToken)) is not null;`,
        "    }",
      ]
    : [
        `    private static async Task<bool> AlreadySeeded(${dbType} db, string dataset, CancellationToken cancellationToken)`,
        "    {",
        "        var conn = db.Database.GetDbConnection();",
        "        var opened = conn.State != System.Data.ConnectionState.Open;",
        "        if (opened) await conn.OpenAsync(cancellationToken);",
        "        try",
        "        {",
        "            await using var cmd = conn.CreateCommand();",
        `            cmd.CommandText = "SELECT 1 FROM \\"${RUNTIME_TABLES.seed}\\" WHERE \\"dataset\\" = @dataset OR \\"dataset\\" = split_part(@dataset, '/', 2)";`,
        "            var p = cmd.CreateParameter();",
        '            p.ParameterName = "@dataset";',
        "            p.Value = dataset;",
        "            cmd.Parameters.Add(p);",
        "            return await cmd.ExecuteScalarAsync(cancellationToken) is not null;",
        "        }",
        "        finally",
        "        {",
        "            if (opened) await conn.CloseAsync();",
        "        }",
        "    }",
      ];
  const markSeeded = dapper
    ? [
        `    private static async Task MarkSeeded(${dbType} db, string dataset, CancellationToken cancellationToken)`,
        "    {",
        "        await using var conn = await db.OpenConnectionAsync(cancellationToken);",
        `        await conn.ExecuteAsync(new CommandDefinition("INSERT INTO \\"${RUNTIME_TABLES.seed}\\" (\\"dataset\\") VALUES (@dataset)", new { dataset }, cancellationToken: cancellationToken));`,
        "    }",
      ]
    : [
        `    private static async Task MarkSeeded(${dbType} db, string dataset, CancellationToken cancellationToken) =>`,
        `        await db.Database${CS.EfCore}.ExecuteSqlRawAsync(`,
        `            "INSERT INTO \\"${RUNTIME_TABLES.seed}\\" (\\"dataset\\") VALUES ({0})",`,
        "            new object[] { dataset }, cancellationToken);",
      ];

  return (
    lines(
      "// Auto-generated.  Do not edit by hand.",
      usings,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
      "",
      "/// <summary>First-boot seed data (database-seeding.md).  Ship-once per",
      `/// dataset via the ${RUNTIME_TABLES.seed} marker; re-runs are`,
      "/// no-ops.</summary>",
      "public static class Seed",
      "{",
      `    public static async Task RunSeeds(${dbType} db, IServiceProvider sp, CancellationToken cancellationToken = default)`,
      "    {",
      ...markerCreate,
      `        var requested = (Environment.GetEnvironmentVariable("${RUNTIME_ENV.seed}") ?? "")`,
      "            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)",
      "            .ToHashSet();",
      ...callLines,
      "    }",
      "",
      `    // \`default\` always runs; other datasets opt in via ${RUNTIME_ENV.seed}.`,
      "    private static bool DatasetEnabled(string dataset, HashSet<string> requested) =>",
      '        dataset == "default" || requested.Contains(dataset);',
      "",
      ...alreadySeeded,
      "",
      ...markSeeded,
      "",
      body,
      "}",
    ) + "\n"
  );
}
