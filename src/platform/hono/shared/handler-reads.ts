// The rows a handler body reads that come from a table or a stream as they are
// stored: a projection's and a workflow's.
//
// Such a row is not a domain value: its amounts are the numeric column's text,
// its instants and value objects are not the classes the body computes on.  A
// body that only answers the row hands it to the row's own serializer.  A body
// that reads a field of it binds the row in domain form, read back from the
// serialized row, so a field masked for the caller stays masked.
//
//   const r__row = await readSalesRow(db, q.product);
//   const r = { total: new Decimal(…), … };

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../generator/_symbols/plan.js";
import type { WorkflowStmtTarget } from "../../../generator/_workflow/stmt-target.js";
import { NODE_MODULES } from "../../../generator/typescript/layout.js";
import { recordMembers } from "../../../generator/typescript/record-wire.js";
import {
  type CommandHandlerIR,
  type EnrichedBoundedContextIR,
  isQueryTimeProjection,
  type QueryHandlerIR,
  type WireField,
} from "../../../ir/types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep } from "../../../ir/util/walk.js";
import { needsRevival, reviveRecordTs } from "./json-revive.js";
import { projectionWireName } from "./projection-builder.js";

type Handler = CommandHandlerIR | QueryHandlerIR;

/** Whether a body reads the local `name` for anything but answering it whole. */
export function readsLocal(h: Handler, name: string): boolean {
  let read = false;
  const see = (e: { kind: string; name?: string }): void => {
    if (e.kind === "ref" && e.name === name) read = true;
  };
  for (const st of h.statements) walkWorkflowStmtExprsDeep(st, (e) => walkExprDeep(e, see));
  if (h.returnValue && h.returnValue.kind !== "ref") walkExprDeep(h.returnValue, see);
  return read;
}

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
export const sentLocal = (name: string): string => `${name}__sent`;

/** The local holding the stored row (or rows) of the read bound to `name`. */
const rowLocal = (name: string): string => `${name}__row`;

/** `target` with the body's projection and instance rows bound in domain form,
 *  and `answered`: what a body that answers such a read whole hands out. */
export function rowReads<T extends WorkflowStmtTarget>(
  target: T,
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { target: T; answered: (name: string) => string } {
  const rows = new Set<string>();
  const inDomain = (
    name: string,
    many: boolean,
    fields: readonly WireField[],
    stored: boolean,
    serialized: (row: string) => string,
    read: (name: string) => string[],
    indent: string,
  ): string[] => {
    const differs = fields.some((f) => needsRevival(f.type, [ctx]) || (stored && holdsDecimal(f)));
    if (!differs || !readsLocal(h, name)) return read(name);
    rows.add(name);
    // A masked field, and a column added since the row was stored, hold null.
    const nullable = fields.map((f) => ({ ...f, optional: true }));
    const row = rowLocal(name);
    const of = (v: string): string =>
      `((json: unknown) => (${reviveRecordTs(nullable, "json", [ctx])}))(${serialized(v)})`;
    const value = many
      ? `${DOMAIN_NAMES.ts.binding(row)}.map((e) => ${of("e")})`
      : of(DOMAIN_NAMES.ts.binding(row));
    return [
      ...read(row),
      `${indent}const ${DOMAIN_NAMES.ts.binding(name)} = ${value} as unknown as { ${recordMembers(fields, ctx).join("; ")} }${many ? "[]" : ""};`,
    ];
  };
  return {
    answered: (name) => (rows.has(name) ? rowLocal(name) : name),
    target: {
      ...target,
      projectionLet: (st, indent) => {
        const p = (ctx.projections ?? []).find((x) => x.name === st.projectionName);
        const queryTime = !!p && isQueryTimeProjection(p);
        const wire = ref(
          tsNamed(NODE_MODULES.projections, projectionWireName({ name: st.projectionName })),
        );
        return inDomain(
          st.name,
          st.read.op === "all" && !st.single,
          p?.wireShape ?? [],
          !queryTime,
          (row) => (queryTime ? row : `${wire}(${row})`),
          (name) => target.projectionLet({ ...st, name }, indent),
          indent,
        );
      },
      instanceLet: (st, indent) =>
        inDomain(
          st.name,
          st.read.op === "all",
          ctx.workflows.find((w) => w.name === st.workflowName)?.instanceWireShape ?? [],
          false,
          (row) => row,
          (name) => target.instanceLet({ ...st, name }, indent),
          indent,
        ),
    },
  };
}

/** Whether a stored `f` is a numeric column's text where the wire is a number. */
function holdsDecimal(f: WireField): boolean {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  return t.kind === "primitive" && t.name === "decimal";
}
