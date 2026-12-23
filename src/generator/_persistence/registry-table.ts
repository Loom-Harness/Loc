// The tenancy registry's table — where each backend's switch gate reads the
// registry row a requested tenant names.

import { aggregateTableName } from "../../ir/enrich/storage-names.js";
import type { BoundedContextIR, SystemIR } from "../../ir/types/loom-ir.js";
import { registryContextName } from "../../ir/util/current-tenant.js";
import { resolveContextSchema } from "../../ir/util/resolve-datasource.js";

/** The quoted, schema-qualified table the registry's rows live in, or
 *  `undefined` when the system declares no registry context. */
export function registryTableSql(sys: SystemIR): string | undefined {
  const ctxName = registryContextName(sys);
  if (!ctxName) return undefined;
  const ctx: BoundedContextIR | undefined = sys.subdomains
    .flatMap((s) => s.contexts)
    .find((c) => c.name === ctxName);
  const registry = ctx?.aggregates.find((a) => a.name === sys.tenancy?.registryName);
  if (!ctx || !registry) return undefined;
  const table = `"${aggregateTableName(registry, ctx.aggregates)}"`;
  const schema = resolveContextSchema(ctx, sys);
  return schema ? `"${schema}".${table}` : table;
}
