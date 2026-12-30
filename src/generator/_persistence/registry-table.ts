// The tenancy registry's table — where each backend's switch gate reads the
// registry row a requested tenant names.

import { aggregateTableName } from "../../ir/enrich/storage-names.js";
import type { SystemIR } from "../../ir/types/loom-ir.js";
import { resolveContextSchema } from "../../ir/util/resolve-datasource.js";
import { registryOf } from "../../ir/util/tenancy-registry.js";

/** The quoted, schema-qualified table the registry's rows live in, or
 *  `undefined` when the system declares no registry context. */
export function registryTableSql(sys: SystemIR): string | undefined {
  const found = registryOf(sys);
  if (!found) return undefined;
  const { aggregate: registry, context: ctx } = found;
  const table = `"${aggregateTableName(registry, ctx.aggregates)}"`;
  const schema = resolveContextSchema(ctx, sys);
  return schema ? `"${schema}".${table}` : table;
}
