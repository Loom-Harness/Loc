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
import { answeredValue } from "./json-revive.js";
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
        const fields = p.wireShape ?? [];
        // The reader answers the row as its route does, which is the only form it has.
        if (reads && fields.some((f) => answeredValue(f.type, "v", ctx) !== "v"))
          return computed(st.name, many, held, (row) => answeredRow(p, row, ctx), readAs, indent);
        return held ? heldAs(st.name, st.name, readAs(st.name)) : readAs(st.name);
      },
      historyLet: (st, indent) => {
        const lines = target.historyLet(st, indent);
        return recordsHistory(st.aggName, ctx) ? heldAs(st.name, st.name, lines) : lines;
      },
    },
  };
}

/** An answered `row` of the query-time projection `p` as the values a body computes on. */
function answeredRow(p: ProjectionIR, row: string, ctx: EnrichedBoundedContextIR): string {
  const masked = new Set((p.query?.rowMasks ?? []).map((m) => m.field));
  const fields = (p.wireShape ?? []).flatMap((f) => {
    const at = `${row}.${f.name}`;
    const value = answeredValue(f.type.kind === "optional" ? f.type.inner : f.type, at, ctx);
    if (value === at) return [];
    if (f.optional || f.type.kind === "optional")
      return [`${f.name}: ${at} == null ? null : ${value}`];
    // The mask flow lets a body compute on a masked field only where the caller
    // passes the mask, so there it holds a value.
    return [`${f.name}: ${masked.has(f.name) ? `${at} == null ? null! : ` : ""}${value}`];
  });
  return `{ ...${row}, ${fields.join(", ")} }`;
}
