// The projection rows a handler body reads.
//
// A read answers a row as it is stored (a folded projection) or as its route shows it
// (a query-time one).  Neither is what a body computes on: an amount is text, an
// instant or a value object not yet its class.  A body that only answers the row hands
// it to the row's serializer; one that reads a field of it binds the row's values.
//
//   const __rRow = await readSalesRow(work, q.product);
//   const r = salesValue(__rRow);

import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { answerHeld, recordsRow } from "../../../generator/typescript/read-record.js";
import {
  type CommandHandlerIR,
  type EnrichedBoundedContextIR,
  type ExprIR,
  isQueryTimeProjection,
  type ProjectionIR,
  type QueryHandlerIR,
} from "../../../ir/types/loom-ir.js";
import { mergedFrom } from "../../../ir/util/merge-contexts.js";
import { valueObjectPool } from "../../../ir/util/reachable-types.js";
import { type AnsweredField, type AnswerShapes, answeredRecord } from "./json-revive.js";
import { holdsProjectionRows } from "./projection-query-routes-builder.js";
import { projectionRowValue } from "./projection-store-builder.js";
import { readsLocal } from "./read-locals.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** The top-level `let r = send …` whose result the body answers whole, as the
 *  dispatch serialized it, or undefined. */
export function answeredSend(
  h: Handler,
): (Extract<Handler["statements"][number], { kind: "send" }> & { result: object }) | undefined {
  const v = h.returnValue;
  if (v?.kind !== "ref") return undefined;
  for (const st of h.statements)
    if (st.kind === "send" && st.result?.name === v.name) return st as never;
  return undefined;
}

/** The local holding a sent record's answer as its dispatch serialized it. */
export const sentLocal = (name: string): string => `__${name}Sent`;

/** The local holding the stored row (or rows) of the read bound to `name`. */
const rowLocal = (name: string): string => `__${name}Row`;

/** Whether a history read of the aggregate `name` hands its entries over held. */
export const recordsHistory = (name: string, ctx: EnrichedBoundedContextIR): boolean =>
  mergedFrom(ctx).some((c) => c.aggregates.some((a) => a.name === name && recordsRow(a, c)));

/** The local a body keeps the held rows of the read `name` in. */
export const heldLocal = (name: string): string => `__${name}Held`;

/** `target` with the body's projection rows bound in domain form,
 *  and `answered`: what a body that answers such a read whole hands out. */
export function rowReads<T extends WorkflowStmtTarget>(
  target: T,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { target: T; answered: (e: ExprIR, render: (e: ExprIR) => string) => string } {
  const shapes: AnswerShapes = { records: new Map(), valueObjects: valueObjectPool(ctx) };
  /** What a body that answers the read `name` whole hands out, where that is not
   *  the local `name`. */
  const wholes = new Map<string, string>();
  /** `lines` of a held read: the answer takes the held rows, and a body that
   *  reads nothing of them needs no local for them. */
  const heldAs = (name: string, local: string, lines: string[]): string[] => {
    wholes.set(name, answerHeld(DOMAIN_NAMES.ts.binding(heldLocal(local))));
    return local === name && !readsLocal(h, name) ? lines.slice(0, -1) : lines;
  };
  /** The read of `name` bound by `readAs`, and `name` itself as the values the body
   *  computes on: each row through `value`. */
  const computed = (
    name: string,
    many: boolean,
    held: boolean,
    value: (row: string) => string,
    readAs: (name: string) => string[],
    indent: string,
  ): string[] => {
    const row = rowLocal(name);
    const bound = DOMAIN_NAMES.ts.binding(row);
    if (!held) wholes.set(name, bound);
    const values = many ? `${bound}.map((e) => (${value("e")}))` : value(bound);
    return [
      ...(held ? heldAs(name, row, readAs(row)) : readAs(row)),
      `${indent}const ${DOMAIN_NAMES.ts.binding(name)} = ${values};`,
    ];
  };
  return {
    answered: (e, render) => (e.kind === "ref" ? wholes.get(e.name) : undefined) ?? render(e),
    target: {
      ...target,
      projectionLet: (st, indent) => {
        const p = (ctx.projections ?? []).find((x) => x.name === st.projectionName);
        const readAs = (name: string): string[] => target.projectionLet({ ...st, name }, indent);
        const many = st.read.op === "all" && !st.single;
        const reads = readsLocal(h, st.name);
        if (!p || !isQueryTimeProjection(p))
          return reads
            ? computed(
                st.name,
                many,
                false,
                (row) => `${projectionRowValue({ name: st.projectionName })}(${row})`,
                readAs,
                indent,
              )
            : readAs(st.name);
        const held = holdsProjectionRows(p, ctx);
        const fields = answeredFields(p);
        const value = (row: string) => answeredRecord(fields, row, shapes);
        // The reader answers the row as its route does, which is the only form it has.
        if (reads && value("e") !== "e")
          return computed(st.name, many, held, value, readAs, indent);
        return held ? heldAs(st.name, st.name, readAs(st.name)) : readAs(st.name);
      },
      historyLet: (st, indent) => {
        const lines = target.historyLet(st, indent);
        return recordsHistory(st.aggName, ctx) ? heldAs(st.name, st.name, lines) : lines;
      },
    },
  };
}

/** The fields of a row the query-time projection `p` answers. */
function answeredFields(p: ProjectionIR): AnsweredField[] {
  const masked = new Set((p.query?.rowMasks ?? []).map((m) => m.field));
  return (p.wireShape ?? []).map((f) => ({
    name: f.name,
    type: f.type,
    optional: f.optional,
    masked: masked.has(f.name),
  }));
}
