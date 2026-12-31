// ---------------------------------------------------------------------------
// layered — the StyleAdapter of the hono platform.  Per aggregate it emits one
// file, `<api>/<aggregate>.schemas.ts` (`buildSchemasFile`); the routes that
// name those schemas are the api's own (`explicit-handlers/`), so there is no
// per-operation endpoint or handler file and the per-op contract methods throw.
// ---------------------------------------------------------------------------

import {
  AdapterNotImplementedError,
  type EmitCtx,
  type EmittedArtifact,
  type Lines,
  type StyleAdapter,
} from "../../../../generator/_adapters/index.js";
import type { HonoArtifactCategory } from "../../../../generator/typescript/layout.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  OperationIR,
  RepositoryIR,
} from "../../../../ir/types/loom-ir.js";
import { lowerFirst } from "../../../../util/naming.js";
import { buildSchemasFile } from "../routes-builder.js";

function contextOf(ctx: EmitCtx, aggName: string): EnrichedBoundedContextIR | undefined {
  return ctx.contexts.find((c) => c.aggregates.some((a) => a.name === aggName));
}

function findRepoFor(ctx: EnrichedBoundedContextIR, aggName: string): RepositoryIR | undefined {
  return ctx.repositories.find((r) => r.aggregateName === aggName);
}

const realSiblings = (): readonly string[] => ["layered"];

export const layeredStyleAdapter: StyleAdapter = {
  name: "layered",

  emitEndpoint(_op: OperationIR, _ctx: EmitCtx): Lines {
    throw new AdapterNotImplementedError("style", "layered", "node", realSiblings());
  },

  emitHandlerOrService(_op: OperationIR, _ctx: EmitCtx): readonly EmittedArtifact[] {
    throw new AdapterNotImplementedError("style", "layered", "node", realSiblings());
  },

  emitDi(_ctx: EmitCtx): Lines {
    // `host/app.ts` mounts the routers; there is no container to register with.
    return [];
  },

  emitForAggregate(agg: AggregateIR, ctx: EmitCtx): readonly EmittedArtifact[] {
    const owningCtx = contextOf(ctx, agg.name);
    if (!owningCtx) return [];
    const enriched = agg as EnrichedAggregateIR;
    const repo = findRepoFor(owningCtx, agg.name);
    const content = buildSchemasFile(enriched, repo, owningCtx);
    const category: HonoArtifactCategory = "aggregate-schemas";
    return [
      {
        name: `${lowerFirst(agg.name)}.schemas.ts`,
        content,
        category,
        aggregateName: agg.name,
      } as EmittedArtifact,
    ];
  },
};
