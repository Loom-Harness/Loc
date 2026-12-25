// The body of a paged route over a list that has an order of its own: a
// workflow's instances (`W.instances()`) or a projection's rows (`P.all()`,
// `P(args).all()`).  The gates ran before it; the reader applies the row scope and
// the masks.  A projection's reader answers its page serialized; an instance page
// holds rows as the store answers them, serialized here.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { SCHEMA_NAMES } from "../../../generator/_symbols/plan.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { answerHeld, servedArg } from "../../../generator/typescript/read-record.js";
import { projectionQueryParams } from "../../../ir/plan/projection-params.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import {
  type EnrichedBoundedContextIR,
  type ExprIR,
  isQueryTimeProjection,
  type TypeIR,
} from "../../../ir/types/loom-ir.js";
import type { returnedListRead } from "../../../ir/util/paged-run.js";
import { WORK } from "./body-frame.js";
import { answeredRow } from "./handler-answer.js";
import { instanceAnswer, instanceInBody } from "./instance-answer.js";
import { projectionPageReaderName, recordsProjection } from "./projection-builder.js";
import {
  holdsProjectionRows,
  queryProjectionPageReaderName,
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

/** The route's 200 schema: an instance page names its rows, whose schema the
 *  workflow module declares; a projection's rows are typed by their serializer. */
export function pagedListSchema(
  read: NonNullable<ReturnType<typeof returnedListRead>>,
  returns: TypeIR | undefined,
  ctx: EnrichedBoundedContextIR,
): string | undefined {
  if (read.kind !== "instance-let") return undefined;
  const whole = ref(
    tsNamed(NODE_MODULES.workflows, SCHEMA_NAMES.instanceResponse(read.workflowName)),
  );
  const kept = keptInstanceFields(read.workflowName, returns, ctx);
  const row = kept ? `${whole}.pick({ ${kept.map((f) => `${f}: true`).join(", ")} })` : whole;
  const int = "z.number().int()";
  return `z.object({ items: z.array(${row}), page: ${int}, pageSize: ${int}, total: ${int}, totalPages: ${int} })`;
}

/** The serialized page `read` answers; where its rows are recorded it names them, for
 *  the route to record (`recordedAnswer`).  `wire` names the route's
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
      ? answeredRow(row, instanceInBody("__e", wf, ctx), ctx)
      : instanceAnswer("__e", wf, ctx, ctx.name);
    return `${ref(tsNamed(NODE_MODULES.wire, "wirePage"))}(await ${reader}(${WORK}, ${page}), (__e) => ${wire})`;
  }
  const p = (ctx.projections ?? []).find((x) => x.name === read.projectionName);
  if (!p) throw new Error(`internal: page of unknown projection '${read.projectionName}'`);
  if (!isQueryTimeProjection(p))
    return `await ${ref(tsNamed(NODE_MODULES.projections, projectionPageReaderName(p)))}(${WORK}, ${page}${recordsProjection(p, ctx) ? servedArg : ""})`;
  const args = (read.args ?? []).map(
    (a, i) => `${projectionQueryParams(p, ctx)[i]!.name}: ${render(a)}`,
  );
  const call = `await ${ref(tsNamed(NODE_MODULES.queryProjectionStore, queryProjectionPageReaderName(p)))}(${[
    WORK,
    ...(args.length > 0 ? [`{ ${args.join(", ")} }`] : []),
    `{ page: ${wire}.page, pageSize: ${wire}.pageSize }`,
  ].join(", ")})`;
  return holdsProjectionRows(p, ctx) ? answerHeld(`(${call})`) : call;
}
