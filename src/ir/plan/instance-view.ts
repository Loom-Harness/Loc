// What a page's `InstanceView { of: SalesApi.getShipInstance(id: id) }` shows.
//
// Two decisions, asked by the validator, the Frontend Contract and the walker:
//
//   - which routed read answers ONE workflow instance (`instanceReadOf`): a
//     query handler that binds `W.instance(key)` and returns that binding.  The
//     list read (`W.instances()`) and a handler that computes something else
//     from the instance answer a different value, so neither is one;
//   - how a field of the answered record shows (`instanceFieldKind`): the kinds
//     a scaffolded detail page tells apart.  A list field has no one-line form,
//     so it is not shown, as on that page.
//
// `test/system/instance-view-plan-census.test.ts` keeps both answered here only.

import { camelId, opHandler } from "../../util/openapi-ids.js";
import type { BoundedContextIR, QueryHandlerIR, TypeIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";
import { isMoneyType } from "./money-ops.js";

/** The workflow whose instance `h` answers, or undefined when `h` is not a
 *  read of one instance. */
export function instanceReadOf(
  h: Pick<QueryHandlerIR, "statements" | "returnValue">,
): string | undefined {
  const returned = h.returnValue;
  if (returned?.kind !== "ref") return undefined;
  let workflow: string | undefined;
  for (const top of h.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "instance-let" && s.read.op === "one" && s.name === returned.name) {
        workflow = s.workflowName;
      }
    });
  }
  return workflow;
}

/** The reads of `ctx` that answer one instance of `workflow`: the operation id
 *  a page calls each by once an api routes it, and the record it answers. */
export function instanceReadsOf(
  ctx: Pick<BoundedContextIR, "queryHandlers">,
  workflow: string,
): { operation: string; record: string }[] {
  return (ctx.queryHandlers ?? []).flatMap((h) =>
    instanceReadOf(h) === workflow && h.returnType.kind === "entity"
      ? [{ operation: camelId(opHandler(h.name)), record: h.returnType.name }]
      : [],
  );
}

/** A record's fields, each marked with whether the page may find it absent: its
 *  type or the record says so, or the instance's own field (`instance`) does. */
export function instanceFields(
  record: readonly { readonly name: string; readonly type: TypeIR; readonly optional?: boolean }[],
  instance: readonly { readonly name: string; readonly optional: boolean }[] = [],
): { name: string; type: TypeIR; optional: boolean }[] {
  const absent = new Set(instance.filter((f) => f.optional).map((f) => f.name));
  return record.map((f) => ({
    name: f.name,
    type: f.type,
    optional: !!f.optional || f.type.kind === "optional" || absent.has(f.name),
  }));
}

/** How one state field shows. */
export type InstanceFieldKind =
  | { readonly kind: "idLink"; readonly target: string }
  | { readonly kind: "enum" }
  | { readonly kind: "money" }
  | { readonly kind: "date" }
  | { readonly kind: "bool" }
  | { readonly kind: "file" }
  | { readonly kind: "valueObject"; readonly name: string }
  | { readonly kind: "json" }
  | { readonly kind: "text" };

/** The kind a field of type `t` shows as; undefined for one that is not shown
 *  (a list).  An optional field shows as its inner type, or as absent. */
export function instanceFieldKind(t: TypeIR): InstanceFieldKind | undefined {
  switch (t.kind) {
    case "optional":
      return instanceFieldKind(t.inner);
    case "array":
      return undefined;
    case "id":
      return { kind: "idLink", target: t.targetName };
    case "enum":
      return { kind: "enum" };
    case "valueobject":
      return isMoneyType(t) ? { kind: "money" } : { kind: "valueObject", name: t.name };
    case "primitive":
      switch (t.name) {
        case "money":
          return { kind: "money" };
        case "datetime":
          return { kind: "date" };
        case "bool":
          return { kind: "bool" };
        case "File":
          return { kind: "file" };
        case "json":
          return { kind: "json" };
        default:
          return { kind: "text" };
      }
    default:
      return { kind: "json" };
  }
}
