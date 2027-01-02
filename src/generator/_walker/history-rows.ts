// The History section's own words: a `QueryView` over `Get<Agg>History` tells its
// `Timeline` which aggregate the entries are of, so the live frontend shows each
// operation and field by its label and each value as the record's page shows it.

import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { camelId, opHandler } from "../_symbols/plan.js";
import type { WalkerAggregate } from "./walker-model.js";

/** The aggregate whose history the api read `of` answers. */
export function historyAggregate(
  of: ExprIR | undefined,
  aggregates: { keys(): Iterable<string> },
): string | undefined {
  if (of?.kind !== "call" || of.callKind !== "page-api-op") return undefined;
  const { operationId } = of.pageApiOp;
  return [...aggregates.keys()].find(
    (agg) => camelId(opHandler(`Get${agg}History`)) === operationId,
  );
}

/** What commands the trail of `agg` names: its operations, and the create a
 *  record begins with. */
export function historyActions(agg: WalkerAggregate): string[] {
  return [...new Set(["create", ...agg.operations.map((o) => o.name)])];
}

/** One member a change may name, and how its value shows. */
export interface HistoryField {
  readonly name: string;
  readonly type?: TypeIR;
  /** The entity part it holds. */
  readonly part?: string;
}

/** The members of `agg` a change may name.  `display` repeats the ones it is
 *  computed from, so the section leaves it out. */
export function historyFields(agg: WalkerAggregate): HistoryField[] {
  const seen = new Set(["id", "display"]);
  return [
    ...agg.fields,
    ...agg.contains.map((c) => ({ name: c.name, part: c.partName })),
    ...(agg.derivedFields ?? []),
  ]
    .filter((f) => !seen.has(f.name) && seen.add(f.name))
    .map((f) => ({
      name: f.name,
      ...("type" in f ? { type: f.type } : {}),
      ...("part" in f ? { part: f.part } : {}),
    }));
}

/** The value object `type` holds, one or a list. */
export function heldValueObject(type: TypeIR | undefined): string | undefined {
  if (type?.kind === "optional") return heldValueObject(type.inner);
  if (type?.kind === "array") return heldValueObject(type.element);
  return type?.kind === "valueobject" ? type.name : undefined;
}

/** How the value of `type` shows: an amount, a day or a time, a flag's word, the
 *  record a reference names, or as written.  A text is never read as anything
 *  else: `1.5000` may be a version. */
export function historyShow(
  type: TypeIR | undefined,
  carriesDisplay: (aggregate: string) => boolean,
):
  | { readonly as: "money" | "date" | "text" | "flag" }
  | { readonly ref: string }
  | { readonly enum: string }
  | undefined {
  if (type === undefined) return undefined;
  switch (type.kind) {
    case "slot":
    case "action":
    case "valueobject":
    case "entity":
    case "genericInstance":
    case "union":
    case "none":
      return undefined;
    case "optional":
      return historyShow(type.inner, carriesDisplay);
    case "array": {
      const item = historyShow(type.element, carriesDisplay);
      return item && "as" in item && item.as === "text" ? item : undefined;
    }
    case "enum":
      return { enum: type.name };
    case "id":
      return carriesDisplay(type.targetName)
        ? { ref: `/${routeSegmentFor(type.targetName)}/` }
        : undefined;
    case "primitive":
      if (type.name === "money") return { as: "money" };
      if (type.name === "string") return { as: "text" };
      if (type.name === "bool") return { as: "flag" };
      return type.name === "date" || type.name === "datetime" ? { as: "date" } : undefined;
    default: {
      const unhandled: never = type;
      return unhandled;
    }
  }
}
