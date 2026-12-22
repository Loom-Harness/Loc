// The read port of a context: what the contexts of a deployable's OTHER
// databases read of it.
//
// A deployable may keep its contexts in several databases (`databasesOf`).  No
// query and no transaction spans two of them, so a context reaches the rows of
// a context in another database only through the port generated in that
// producer's own folder.  The port runs on the producer's database and applies
// the producer's read contract inside itself (its by-id read gate and its row
// scope), so a reader holds no table, scope or repository of the producer and
// has nothing to forget.
//
// `readPorts` lists, per producer, exactly the reads some hosted context makes:
//
//   - `admits`: a save of a persisted `X id` asks whether every id names a row
//     the caller may read (`foreignReferences` → `reach: "port"`).
//
// A producer nobody reads across databases has no port.

import type {
  AggregateIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  SystemIR,
} from "../types/loom-ir.js";
import { byIdRouteFind } from "../util/read-gates.js";
import { foreignReferences } from "./ref-scope.js";

/** One aggregate a port serves. */
export interface ReadPortAggregate<A extends AggregateIR = AggregateIR> {
  aggregate: A;
  /** The producer's by-id read gate, evaluated as the caller; undefined when
   *  ungated. */
  gate?: ExprIR;
}

/** The port of one producer context. */
export interface ReadPort<C extends BoundedContextIR = BoundedContextIR> {
  context: C;
  /** The aggregates whose ids a save in another database checks. */
  admits: ReadPortAggregate<C["aggregates"][number]>[];
}

/** The read ports deployable `dep` needs, in hosting order, over the hosted
 *  `contexts`. */
export function readPorts<C extends BoundedContextIR>(
  contexts: readonly C[],
  deployment: {
    sys: Pick<SystemIR, "dataSources">;
    dep: Pick<DeployableIR, "contextNames" | "dataSourceNames">;
  },
): ReadPort<C>[] {
  const admitted = new Set<string>();
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      for (const ref of foreignReferences(agg, ctx, contexts, deployment)) {
        if (ref.reach === "port") admitted.add(`${ref.context}.${ref.target}`);
      }
    }
  }
  return contexts.flatMap((context) => {
    const admits = context.aggregates
      .filter((a) => admitted.has(`${context.name}.${a.name}`))
      .map((aggregate) => {
        const repo = context.repositories.find((r) => r.aggregateName === aggregate.name);
        const gate = byIdRouteFind(repo)?.requires;
        return { aggregate, ...(gate ? { gate } : {}) };
      });
    return admits.length > 0 ? [{ context, admits }] : [];
  });
}
