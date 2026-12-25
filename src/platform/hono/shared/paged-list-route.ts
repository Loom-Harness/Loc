// The body of a paged route over a list that has an order of its own: a
// workflow's instances (`W.instances()`) or a projection's rows (`P.all()`,
// `P(args).all()`).  The gates ran before it; the reader applies the row scope and
// the masks.  A projection's reader answers its page serialized; an instance page
// holds rows as the store answers them, serialized here.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { SCHEMA_NAMES } from "../../../generator/_symbols/plan.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import {
  type EnrichedBoundedContextIR,
  type ExprIR,
  isQueryTimeProjection,
  type ProjectionIR,
  type TypeIR,
} from "../../../ir/types/loom-ir.js";
import type { returnedListRead } from "../../../ir/util/paged-run.js";
import { answered } from "./handler-answer.js";
import { instanceAnswer, instanceInBody } from "./instance-answer.js";
import { projectionPageReaderName, projectionRowSchemaName } from "./projection-builder.js";
import {
  queryProjectionPageReaderName,
  queryProjectionRowSchemaName,
} from "./projection-query-routes-builder.js";
import { instancePageReaderName } from "./workflow/instances.js";

/** The state fields a hand-declared `<W>Instance` record names, when it leaves
 *  some of the workflow's out: the page answers those and no others.
 *  `undefined` where the record holds the whole state. */
function keptInstanceFields(
  workflow: string,
  returns: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): readonly string[] | undefined {
  const state = ctx.workflows.find((w) => w.name === workflow)?.instanceWireShape ?? [];
  const row = returns && pagedReturn(returns)?.arg;
  const record = ctx.payloads.find((p) => row?.kind === "entity" && p.name === row.name);
  if (!record) return undefined;
  const kept = state
    .map((f) => f.name)
    .filter((name) => record.fields.some((f) => f.name === name));
  return kept.length < state.length ? kept : undefined;
}

/** The route's 200 schema: a page of rows whose schema the module that reads them
 *  declares. */
export function pagedListSchema(
  read: NonNullable<ReturnType<typeof returnedListRead>>,
  returns: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string {
  if (read.kind !== "instance-let") {
    const p = pagedProjection(read.projectionName, ctx);
    const row = ref(
      isQueryTimeProjection(p)
        ? tsNamed(NODE_MODULES.queryProjections, queryProjectionRowSchemaName(p))
        : tsNamed(NODE_MODULES.projections, projectionRowSchemaName(p)),
    );
    return `${pageOf(row)}.openapi("${SCHEMA_NAMES.paged(p.name)}")`;
  }
  const whole = ref(
    tsNamed(NODE_MODULES.workflows, SCHEMA_NAMES.instanceResponse(read.workflowName)),
  );
  const kept = keptInstanceFields(read.workflowName, returns, ctx);
  const row = kept ? `${whole}.pick({ ${kept.map((f) => `${f}: true`).join(", ")} })` : whole;
  return pageOf(row);
}

function pageOf(row: string): string {
  const int = "z.number().int()";
  return `z.object({ items: z.array(${row}), page: ${int}, pageSize: ${int}, total: ${int}, totalPages: ${int} })`;
}

function pagedProjection(name: string, ctx: EnrichedBoundedContextIR): ProjectionIR {
  const p = (ctx.projections ?? []).find((x) => x.name === name);
  if (!p) throw new Error(`internal: page of unknown projection '${name}'`);
  return p;
}

/** The serialized page `read` answers.  `wire` names the route's
 *  parsed query, `render` spells an argument of a parameterised projection. */
export function pagedListCall(
  read: NonNullable<ReturnType<typeof returnedListRead>>,
  returns: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
  wire: string,
  render: (e: ExprIR) => string,
): string {
  const page = `${wire}.page, ${wire}.pageSize`;
  if (read.kind === "instance-let") {
    const wf = ctx.workflows.find((w) => w.name === read.workflowName);
    if (!wf) throw new Error(`internal: page of unknown workflow '${read.workflowName}'`);
    const reader = ref(tsNamed(NODE_MODULES.workflows, instancePageReaderName(wf)));
    const row = returns && pagedReturn(returns)?.arg;
    const record = row?.kind === "entity" && ctx.payloads.some((p) => p.name === row.name);
    const wire = record
      ? answered(row, instanceInBody("__e", wf, ctx), ctx).value
      : instanceAnswer("__e", wf, ctx, ctx.name);
    return `${ref(tsNamed(NODE_MODULES.wire, "wirePage"))}(await ${reader}(db, ${page}), (__e) => ${wire})`;
  }
  const p = pagedProjection(read.projectionName, ctx);
  if (!isQueryTimeProjection(p))
    return `await ${ref(tsNamed(NODE_MODULES.projections, projectionPageReaderName(p)))}(db, ${page})`;
  const args = (read.args ?? []).map((a, i) => `${p.params[i]!.name}: ${render(a)}`);
  return `await ${ref(tsNamed(NODE_MODULES.queryProjections, queryProjectionPageReaderName(p)))}(${[
    "db",
    "events",
    ...(args.length > 0 ? [`{ ${args.join(", ")} }`] : []),
    `{ page: ${wire}.page, pageSize: ${wire}.pageSize }`,
  ].join(", ")})`;
}
