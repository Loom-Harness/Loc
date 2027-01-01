import type { AggregateIR, BoundedContextIR } from "../../ir/types/loom-ir.js";

/** What the rows are kept under: two contexts may have an aggregate of one name and ids that
 *  meet. */
export const keptAs = (agg: AggregateIR, ctx: BoundedContextIR): string =>
  JSON.stringify(`${ctx.name}.${agg.name}`);
