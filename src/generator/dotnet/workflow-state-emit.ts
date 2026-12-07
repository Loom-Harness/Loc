import { requiredStateFields, stateRowWorkflows, stateZero } from "../../ir/plan/index.js";
import type { TypeIR, WorkflowIR } from "../../ir/types/loom-ir.js";
import { lines } from "../../util/code-builder.js";
import { plural, snake, workflowStateTableName } from "../../util/naming.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { CS_NAME } from "./cs-symbols.js";
import { ROLE_ROOT } from "./layout.js";
import { renderCsType } from "./render-expr.js";

// ---------------------------------------------------------------------------
// Persisted workflow-correlation state (.NET / EF Core).
//
// The .NET counterpart of the Hono persisted-correlation slice: a workflow
// that declares a correlation field (one id-shaped state field) gets a
// saga-instance table keyed by that field, with the remaining state fields as
// columns.  This emits the EF-mapped POCO + its `IEntityTypeConfiguration`;
// the DbSet + `ApplyConfiguration` wiring lives in `renderDbContext`
// (emit/efcore.ts), and the load-or-allocate / route-or-drop+log handler
// logic lives in `renderEventReactorHandler` (workflow-emit.ts).  The
// CREATE TABLE migration is already derived platform-neutrally
// (`workflowStateTableShape` in src/system/migrations-builder.ts).
//
// The table name (`workflowStateTableName(wf.name)`, e.g. `order_fulfillments`) matches
// the migration's, so EF's runtime model and the canonical migration agree.
// ---------------------------------------------------------------------------

/** The EF table name for a workflow's state row — matches
 *  `workflowStateTableShape` in the migrations builder. */
export function workflowStateTable(wf: WorkflowIR): string {
  return workflowStateTableName(wf.name);
}

/** The DbSet property name (`OrderFulfillments`) the handlers load/save through. */
export function workflowStateDbSet(wf: WorkflowIR): string {
  return plural(DOMAIN_NAMES.csharp.type(wf.name));
}

/** The state POCO class name (`OrderFulfillmentState`). */
export function workflowStateClass(wf: WorkflowIR): string {
  return `${DOMAIN_NAMES.csharp.type(wf.name)}State`;
}

/** Emit the state POCO + its EF configuration for every correlation-bearing
 *  workflow in the context.  No-op when none — byte-identical for projects
 *  without a saga. */
export function emitWorkflowStatePersistence(
  workflows: readonly WorkflowIR[],
  ns: string,
  out: Map<string, string>,
  /** The saga table's owning-context schema (workflow → context map-back);
   *  undefined → unqualified, byte-identical. */
  resolveWorkflowSchema: (wf: WorkflowIR) => string | undefined = () => undefined,
): void {
  for (const wf of stateRowWorkflows(workflows)) {
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Workflows/${workflowStateClass(wf)}.cs`,
      renderWorkflowStateEntity(wf, ns),
    );
    out.set(
      `${ROLE_ROOT.Infrastructure}/Persistence/Configurations/${workflowStateClass(wf)}Configuration.cs`,
      renderWorkflowStateConfiguration(wf, ns, resolveWorkflowSchema(wf)),
    );
  }
}

/** The saga-instance POCO: the correlation field plus every other state field
 *  as a public auto-property (EF maps it; handler bodies read/write
 *  `state.<Prop>` via the `thisName: "state"` seam). */
export function renderWorkflowStateEntity(wf: WorkflowIR, ns: string): string {
  const props = (wf.stateFields ?? []).map((f) => {
    // Non-optional reference types need `= default!` to satisfy nullable
    // reference types; value types (int / record-struct ids) accept it too.
    const def = f.optional ? "" : " = default!;";
    return `    public ${renderCsType(f.type)} ${DOMAIN_NAMES.csharp.prop(f.name)} { get; set; }${def}`;
  });
  return (
    lines(
      "// Auto-generated.",
      "using System;",
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows;`,
      "",
      `public sealed class ${workflowStateClass(wf)}`,
      "{",
      ...props,
      "}",
    ) + "\n"
  );
}

/** The state row's EF configuration — mirrors the aggregate configuration's
 *  `ToTable` / `HasKey` / per-field `HasConversion` shape, keyed by the
 *  correlation field instead of `Id`. */
function renderWorkflowStateConfiguration(wf: WorkflowIR, ns: string, schema?: string): string {
  const corr = wf.correlationField as string;
  const cls = workflowStateClass(wf);
  // Saga state table lands in the workflow's context schema (two-arg ToTable);
  // undefined → single-arg, byte-identical.
  const toTableArgs = schema
    ? `"${workflowStateTable(wf)}", "${schema}"`
    : `"${workflowStateTable(wf)}"`;
  const fieldConfigs = (wf.stateFields ?? []).flatMap((f) => {
    // EVERY column carries an explicit `.HasColumnName(snake(f.name))` so the EF
    // model column name EQUALS the migration DDL column name — the migration
    // (migrations-builder.ts) names every column `snake(f.name)`.  Without it, EF
    // falls back to the PascalCase property name and a correlation lookup /
    // column read throws "column does not exist" at runtime (compile-green).
    const col = `.HasColumnName("${snake(f.name)}")`;
    if (f.type.kind === "id") {
      return [
        `        builder.Property(x => x.${DOMAIN_NAMES.csharp.prop(f.name)}).HasConversion(v => v.Value, v => new ${f.type.targetName}Id(v))${col};`,
      ];
    }
    if (f.type.kind === "enum") {
      return [
        `        builder.Property(x => x.${DOMAIN_NAMES.csharp.prop(f.name)}).HasConversion<string>()${col};`,
      ];
    }
    return [`        builder.Property(x => x.${DOMAIN_NAMES.csharp.prop(f.name)})${col};`];
  });
  return (
    lines(
      "// Auto-generated.",
      "using Microsoft.EntityFrameworkCore;",
      "using Microsoft.EntityFrameworkCore.Metadata.Builders;",
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Workflows;`,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.Configurations;`,
      "",
      `public sealed class ${cls}Configuration : IEntityTypeConfiguration<${cls}>`,
      "{",
      `    public void Configure(EntityTypeBuilder<${cls}> builder)`,
      "    {",
      `        builder.ToTable(${toTableArgs});`,
      `        builder.HasKey(x => x.${DOMAIN_NAMES.csharp.prop(corr)});`,
      ...fieldConfigs,
      "    }",
      "}",
    ) + "\n"
  );
}

/** A backend-zero C# literal for a required saga-state column at allocation —
 *  the .NET analogue of the Hono `defaultLiteralFor`.  The correlation field
 *  is seeded from the routing key, never this. */
export function csStateDefault(t: TypeIR): string {
  const z = stateZero(t);
  switch (z.kind) {
    case "int":
    case "long":
      return "0";
    case "decimal":
    case "money":
      return "0m";
    case "bool":
      return "false";
    case "datetime":
      return `${CS_NAME.DateTime}.UtcNow`;
    case "date":
      return `DateOnly.FromDateTime(${CS_NAME.DateTime}.UtcNow)`;
    case "json":
    case "text":
      return '""';
    case "array":
      return "new()";
    default:
      return "default!";
  }
}

/** The allocate-object initializer for a fresh saga instance: the correlation
 *  key plus a typed default for each required (non-optional, non-correlation)
 *  state field. */
export function workflowAllocateInitializer(wf: WorkflowIR, keyExpr: string): string {
  const corr = wf.correlationField as string;
  const parts = [`${DOMAIN_NAMES.csharp.prop(corr)} = ${keyExpr}`];
  for (const f of requiredStateFields(wf)) {
    parts.push(`${DOMAIN_NAMES.csharp.prop(f.name)} = ${csStateDefault(f.type)}`);
  }
  return `new ${workflowStateClass(wf)} { ${parts.join(", ")} }`;
}
