// `docs/tables.md`: every table of each backend, and whose rows it holds.
//
// The classes are the plan fact the migrations, the tenant purge and the row policies read
// (`src/ir/plan/tenant-tables.ts`); the policies are those of `migrations/row-security.json`.
// The tables are the ones the last recorded generation leaves.

import { chainPasses, passHistories } from "../ir/plan/migration-chains.js";
import { finalTables } from "../ir/plan/ops-jobs.js";
import { deployableRowSecurity } from "../ir/plan/row-security.js";
import { systemTablesOf } from "../ir/plan/system-tables.js";
import {
  contextTenantTables,
  systemTableClass,
  type TableTenancy,
  type TenantClass,
} from "../ir/plan/tenant-tables.js";
import type { DeployableIR, EnrichedDeclaredSystemIR } from "../ir/types/loom-ir.js";
import type { MigrationsIR } from "../ir/types/migrations-ir.js";
import { columnNamingOf, withColumnNaming } from "../ir/util/column-name.js";
import { deployableView } from "../ir/util/tenancy-view.js";
import { inLanguageOf } from "../util/naming.js";
import { SYSTEM_TABLE_PLACEMENT } from "../util/system-table-placement.js";

const MEANING: Readonly<Record<TenantClass, string>> = {
  tenant: "every row belongs to a tenant",
  mixed: "a row belongs to a tenant, or to none",
  none: "no row belongs to a tenant: shared data, the tenants themselves, the app's own records",
};

export function renderTablesMd(
  sys: EnrichedDeclaredSystemIR,
  migrationsOf: (d: DeployableIR) => readonly MigrationsIR[],
): string {
  return inLanguageOf(sys, () => renderTablesMdIn(sys, migrationsOf));
}

function renderTablesMdIn(
  sys: EnrichedDeclaredSystemIR,
  migrationsOf: (d: DeployableIR) => readonly MigrationsIR[],
): string {
  const sections = sys.deployables
    // A frozen backend names its runtime's tables itself.
    .filter((d) => SYSTEM_TABLE_PLACEMENT[d.platform] === "deployableSchema")
    .flatMap((d) => withColumnNaming(columnNamingOf(d), () => section(sys, d, migrationsOf(d))));
  return `${[
    `# ${sys.name} — tables`,
    "",
    "Every table the migrations make, and whose rows it holds. The few an app makes for itself at its start (the migration ledgers, the seed marker, the timers) belong to no tenant and are not listed.",
    "",
    "| Class | Meaning |",
    "| --- | --- |",
    ...Object.entries(MEANING).map(([name, meaning]) => `| ${name} | ${meaning} |`),
    "",
    ...(sections.length > 0 ? sections : ["_No backend with tables to list._", ""]),
  ].join("\n")}`;
}

function section(
  declared: EnrichedDeclaredSystemIR,
  d: DeployableIR,
  migrations: readonly MigrationsIR[],
): string[] {
  const sys = deployableView(declared, d);
  const contexts = sys.subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => d.contextNames.includes(c.name));
  const systemTables = systemTablesOf(d);
  const classes = new Map(contexts.map((c) => [c.name, contextTenantTables(c, sys)] as const));
  const tables = finalTables(passHistories(chainPasses(sys, migrations)));
  if (tables.length === 0) return [];
  const security = deployableRowSecurity(sys, contexts, migrations, systemTables);
  const key = (t: { schema?: string; name: string }) => `${t.schema ?? "public"}.${t.name}`;
  const secured = new Map(security?.secured.map((t) => [key(t), t] as const));
  const rows = tables.map(({ table, chain }) => {
    const own = chain.kind === "deployable";
    const tenancy: TableTenancy | undefined = own
      ? { class: systemTableClass(table.name, systemTables, sys) }
      : classes.get(chain.name)?.get(table.name);
    const parents = tenancy?.parentTables?.map((p) => `\`${p}\``).join(", ") ?? "";
    const policies = secured.get(key(table));
    const held = !policies ? "—" : policies.openings ? "on, and opens shared rows" : "on";
    return [
      `\`${key(table)}\``,
      own ? "_the app itself_" : chain.name,
      // A table the model no longer fills stays until a migration drops it.
      tenancy?.class ?? "no longer used",
      parents,
      ...(security ? [held] : []),
    ];
  });
  const head = [
    "Table",
    "Context",
    "Class",
    "Part of",
    ...(security ? ["Row-level security"] : []),
  ];
  return [
    `## ${d.name}`,
    "",
    `| ${head.join(" | ")} |`,
    `|${" --- |".repeat(head.length)}`,
    ...rows.map((r) => `| ${r.join(" | ")} |`),
    "",
  ];
}
