// -------------------------------------------------------------------------
// `n.patch(cmd)` in a commandHandler — write the fields the command carries to
// the row, as a JSON Merge Patch, without going through `update`.
//
// It lowers to an operation of the aggregate, `patch<Command>`, whose body is
// `patch(…)` over the command's fields, plus the call passing the command
// whole.  So the write runs the aggregate's invariants and mask write gates and
// saves like any other operation, and every reader of a partial update reads
// this one too.
// -------------------------------------------------------------------------

import { upperFirst } from "../../util/naming.js";
import type {
  AggregateIR,
  CommandHandlerIR,
  ExprIR,
  FieldIR,
  PayloadIR,
  StmtIR,
  TypeIR,
} from "../types/loom-ir.js";
import type { LoweredOperationIR } from "../types/lowered.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";

const operationName = (record: string): string => `patch${upperFirst(record)}`;

/** The row's own id on a command: `id`, or a field typed `<Agg> id` — it names
 *  the row and is never written. */
const namesTheRow = (field: { name: string; type: TypeIR }, aggName: string): boolean =>
  field.name === "id" || (field.type.kind === "id" && field.type.targetName === aggName);

/** The call `<row>.patch(cmd)` makes, or `undefined` when `args` is not one
 *  command. */
export function rowPatchCall(
  aggName: string,
  args: readonly ExprIR[],
  record: PayloadIR | undefined,
  fieldTypes: (name: string) => TypeIR | undefined,
): { op: string; args: ExprIR[]; fromRecord: true } | undefined {
  const [cmd] = args;
  if (args.length !== 1 || cmd?.kind !== "ref" || !cmd.type || !record) return undefined;
  const recordType = cmd.type;
  return {
    op: operationName(record.name),
    args: record.fields.flatMap((f): ExprIR[] => {
      const type = fieldTypes(f.name);
      if (!type || namesTheRow(f, aggName)) return [];
      return [
        {
          kind: "member",
          receiver: structuredClone(cmd),
          member: f.name,
          receiverType: recordType,
          memberType: f.type,
        },
      ];
    }),
    fromRecord: true,
  };
}

/** A field the aggregate or an `extends` base declares.  Lowered fields are
 *  own-only until enrichment merges the chain. */
function chainField(
  aggregates: readonly AggregateIR[],
  agg: AggregateIR,
  name: string,
): FieldIR | undefined {
  const seen = new Set<AggregateIR>();
  let cur: AggregateIR | undefined = agg;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const own = cur.fields.find((f) => f.name === name);
    if (own) return own;
    const base: string | undefined = cur.extendsAggregate;
    cur = aggregates.find((a) => a.name === base);
  }
  return undefined;
}

/** Add to each aggregate the `patch<Command>` operations its handlers call. */
export function addPatchOperations(
  aggregates: AggregateIR[],
  handlers: readonly CommandHandlerIR[],
  payloads: readonly PayloadIR[],
): void {
  for (const handler of handlers) {
    for (const top of handler.statements) {
      walkWorkflowStmtsDeep(top, (st) => {
        if (st.kind !== "op-call" || !st.fromRecord) return;
        const agg = aggregates.find((a) => a.name === st.aggName);
        const record = payloads.find((p) => operationName(p.name) === st.op);
        if (!agg || !record || agg.operations.some((o) => o.name === st.op)) return;
        const params = record.fields.flatMap((f) => {
          const field = chainField(aggregates, agg, f.name);
          return field && !namesTheRow(f, agg.name) ? [{ name: f.name, type: field.type }] : [];
        });
        const operation: LoweredOperationIR = {
          name: st.op,
          kind: "mutate",
          canonical: false,
          // Private: no route, `can…` or wire contract serves it — only the
          // handler calls it.
          visibility: "private",
          params,
          statements: params.map(
            (p): StmtIR => ({
              kind: "assign",
              target: { segments: [p.name] },
              value: { kind: "ref", name: p.name, refKind: "param", type: p.type },
              targetType: p.type,
              origin: handler.origin,
            }),
          ),
          extern: false,
          audited: false,
          patch: true,
          origin: handler.origin,
        };
        agg.operations = [...agg.operations, operation];
      });
    }
  }
}
