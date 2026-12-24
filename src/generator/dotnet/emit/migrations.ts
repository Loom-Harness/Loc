import { type ChainHistory, chainHistories } from "../../../ir/plan/migration-chains.js";
import type { MigrationsIR } from "../../../ir/types/migrations-ir.js";
import type { SystemIR } from "../../../ir/types/system.js";
import { splitTransactionalSteps } from "../../../ir/util/migration-steps.js";
import { upperFirst } from "../../../util/naming.js";
import { chainFolder } from "../../_persistence/chain-folders.js";
import { renderPgStep, splitPgStatements } from "../../sql-pg.js";
import { ROLE_ROOT } from "../layout.js";

// ---------------------------------------------------------------------------
// .NET EF Core migration emitter.
//
// One `Migrations/<chain folder>/<Version>_<Module>_<Name>.cs` class per
// `MigrationsIR`, each invoking `migrationBuilder.Sql(...)` with the rendered
// Postgres DDL from the shared `renderPgStep` helper.  Avoids EF's `dotnet ef
// migrations add` tooling entirely: we own the SQL, so EF only sees the
// migration classes at runtime via `Database.Migrate()`, which honours the
// `[Migration("<version>")]` attribute for ordering.
//
// Every migration chain the deployable hosts (`chainHistories`) has its own
// migrations DbContext — `<Context>ContextMigrations` for a context's chain,
// `<Deployable>DeployableMigrations` for the deployable's runtime tables — so
// each keeps its own `__EFMigrationsHistory`: a context's in the context's
// schema, the deployable's in `public`.  A migrations DbContext maps no
// entity: it only owns its chain's migrations (each class names it in its
// `[DbContext]` attribute) and its history table.  Each comes with its own
// registration extension (`Add<Context>ContextMigrations`) in its chain's
// folder, so a context's folder carries everything its migrations need, and
// Program.cs migrates the chains in order: the deployable's, then each
// context's in declaration order.
//
// No `ModelSnapshot` is emitted.  The snapshot is only used by
// `dotnet ef migrations add` to compute diffs against the DbContext —
// since Loom owns migration generation end-to-end, that tooling path
// is never taken, and skipping the snapshot avoids a perpetually
// stale stub.  EF's `PendingModelChangesWarning` is gated on a
// snapshot existing in the migrations assembly; with no snapshot
// class present, the warning has nothing to compare against and
// stays silent (validated via `LOOM_DOTNET_BUILD=1 /warnaserror`).
// ---------------------------------------------------------------------------

/** One chain's migrations DbContext, as Program.cs registers and migrates it. */
export interface EfMigrationChain {
  /** The DbContext class (`<Context>ContextMigrations`). */
  readonly contextClass: string;
  /** Its registration extension method (`Add<Context>ContextMigrations`). */
  readonly register: string;
}

/** The migrations DbContext class of a chain. */
function chainContextClass(h: Pick<ChainHistory, "kind" | "name">): string {
  const stem = h.name
    .split(/[^A-Za-z0-9]/)
    .filter(Boolean)
    .map(upperFirst)
    .join("");
  return `${stem}${h.kind === "context" ? "Context" : "Deployable"}Migrations`;
}

/** The chains' migrations DbContexts in apply order — what Program.cs
 *  migrates at boot and an integration test migrates before it runs. */
export function efMigrationChainsOf(
  migrations: readonly MigrationsIR[],
  sys?: Pick<SystemIR, "subdomains" | "deployables" | "dataSources">,
): EfMigrationChain[] {
  return chainHistories(sys, migrations).map((h) => {
    const contextClass = chainContextClass(h);
    return { contextClass, register: `Add${contextClass}` };
  });
}

/** The class of each migration, named after what it does to which module
 *  (`InitialSales`).  Two of one name in the project's one Migrations
 *  namespace differ by their version. */
function migrationClassNamer(): (
  m: Pick<MigrationsIR, "module" | "name" | "version">,
  suffix?: string,
) => string {
  const taken = new Set<string>();
  return (m, suffix = "") => {
    const stem = `${upperFirst(m.name)}${upperFirst(m.module)}${suffix}`.replace(/\W/g, "_");
    const word = /^\d/.test(stem) ? `Migration${stem}` : stem;
    const name = taken.has(word) ? `${word}_${m.version}` : word;
    taken.add(name);
    return name;
  };
}

export function emitDotnetMigrations(
  migrations: MigrationsIR[],
  ns: string,
  out: Map<string, string>,
  sys?: Pick<SystemIR, "subdomains" | "deployables" | "dataSources">,
): EfMigrationChain[] {
  const chains: EfMigrationChain[] = [];
  const className = migrationClassNamer();
  for (const h of chainHistories(sys, migrations)) {
    const dir = `${ROLE_ROOT.Migrations}/${chainFolder(h)}`;
    const contextClass = chainContextClass(h);
    const register = `Add${contextClass}`;
    out.set(`${dir}/${contextClass}.cs`, renderMigrationsContext(ns, h, contextClass, register));
    chains.push({ contextClass, register });
    for (const m of h.migrations) {
      // Qualify the migration identity with the module.  The version alone
      // is already unique across chains, but every chain's first generation
      // is named "Initial", and the module keeps the filename and class name
      // saying which chain the migration belongs to.  The class leaves the
      // version to the `[Migration]` id.
      const slug = `${m.version}_${upperFirst(m.module)}_${upperFirst(m.name)}`;
      const { transactional, nonTransactional } = splitTransactionalSteps(m.steps);
      if (transactional.length > 0) {
        const sql = transactional.map(renderPgStep).join("\n\n");
        out.set(
          `${dir}/${slug}.cs`,
          renderMigrationClass(ns, contextClass, className(m), slug, [
            `migrationBuilder.Sql(@"${verbatim(sql)}");`,
          ]),
        );
      }
      // The non-transactional unit (`CREATE INDEX CONCURRENTLY`) is a migration
      // of its own, `<slug>_Concurrent`, which EF orders right after `<slug>`
      // (ids sort ordinally) and records in the chain's history on its own —
      // so a failed concurrent build never leaves the transactional half
      // applied but unrecorded.  Each statement is its own `suppressTransaction`
      // command: Npgsql sends one command's statements as one batch, which
      // Postgres runs as an implicit transaction.
      if (nonTransactional.length > 0) {
        const id = `${slug}_Concurrent`;
        const calls = nonTransactional
          .flatMap((s) => splitPgStatements(renderPgStep(s)))
          .map((stmt) => `migrationBuilder.Sql(@"${verbatim(stmt)}", suppressTransaction: true);`);
        out.set(
          `${dir}/${id}.cs`,
          renderMigrationClass(ns, contextClass, className(m, "Concurrent"), id, calls),
        );
      }
    }
  }
  return chains;
}

/** A chain's migrations DbContext and its registration extension. */
function renderMigrationsContext(
  ns: string,
  h: ChainHistory,
  contextClass: string,
  register: string,
): string {
  const what =
    h.kind === "context" ? `context ${h.name}'s tables` : `deployable ${h.name}'s runtime tables`;
  return `// Auto-generated.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace ${ns}.Migrations
{
    // The migration chain of ${what}.  It maps no entity: it owns the
    // chain's migrations (each names it in its [DbContext] attribute) and the
    // chain's own history, "${h.schema}"."__EFMigrationsHistory".
    public sealed class ${contextClass}(DbContextOptions<${contextClass}> options) : DbContext(options)
    {
        public const string HistorySchema = ${JSON.stringify(h.schema)};
    }

    public static class ${contextClass}Registration
    {
        public static IServiceCollection ${register}(this IServiceCollection services, string? connectionString) =>
            services.AddDbContext<${contextClass}>(opts =>
                opts.UseNpgsql(connectionString, npgsql =>
                    npgsql.MigrationsHistoryTable("__EFMigrationsHistory", ${contextClass}.HistorySchema)));
    }
}
`;
}

/** C# verbatim string literal body: `@"..."` allows multi-line; embedded `"`
 *  characters double up to `""` (the renderer quotes every identifier). */
function verbatim(sql: string): string {
  return sql.replace(/"/g, '""');
}

function renderMigrationClass(
  ns: string,
  contextClass: string,
  className: string,
  migrationId: string,
  upCalls: readonly string[],
): string {
  return `// Auto-generated.
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ${ns}.Migrations
{
    // The [DbContext] attribute is REQUIRED for runtime discovery:
    // EF's MigrationsAssembly only surfaces Migration subclasses whose
    // DbContextAttribute matches the context passed to Migrate() — the
    // chain's migrations DbContext.  Without it, Database.Migrate() finds
    // zero migrations, creates only __EFMigrationsHistory, and every table
    // is silently missing (42P01 at first INSERT/SELECT).  global::
    // qualifies from the root namespace: this file's namespace ends in
    // .Migrations and some layouts (byFeature, TPH) nest a same-named child
    // namespace, so a relative reference resolves against the wrong scope
    // (CS0234); global:: sidesteps the ambiguity for every namespace.
    [DbContext(typeof(global::${ns}.${ROLE_ROOT.Migrations}.${contextClass}))]
    [Migration("${migrationId}")]
    public partial class ${className} : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
${upCalls.map((c) => `            ${c}`).join("\n")}
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // No-op.  Down migrations are best-effort and out of scope
            // for v1 — operators roll forward, not back.
        }
    }
}
`;
}
