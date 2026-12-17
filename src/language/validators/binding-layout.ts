// A `resource` binding's per-aggregate layout maps —
// `shape: { Cart: document }` and `inheritanceUsing: { Payment: ownTable }`.
//
// The map is read from the context's `kind: state` binding, so an entry must
// name a state-stored aggregate of the bound context; this check holds the
// entries to that, with the entry itself as the diagnostic target.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { nearestName } from "../../util/edit-distance.js";
import { contextMembers } from "../builtin-libraries.js";
import {
  type Aggregate,
  isAggregate,
  isResource,
  type LayoutEntry,
  type Model,
  type ShapeEntry,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkBindingLayout(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isResource(node)) continue;
    const maps = [
      { clause: "shape", entries: node.shapes },
      { clause: "inheritanceUsing", entries: node.layouts },
    ] as const;
    const ctx = node.context?.ref;
    const aggregates = new Map<string, Aggregate>(
      ctx
        ? contextMembers(ctx)
            .filter(isAggregate)
            .map((a) => [a.name, a] as const)
        : [],
    );
    for (const { clause, entries } of maps) {
      if (entries.length === 0) continue;
      if (node.kind && node.kind !== "state") {
        accept(
          "error",
          diagMessage("loom.resource-layout-not-state", {
            name: node.name,
            clause,
            kind: node.kind,
          }),
          { node, property: "kind", code: "loom.resource-layout-not-state" },
        );
        continue;
      }
      const seen = new Set<string>();
      for (const entry of entries as readonly (ShapeEntry | LayoutEntry)[]) {
        const at = { node: entry, property: "aggregate" } as const;
        if (seen.has(entry.aggregate)) {
          accept(
            "error",
            diagMessage("loom.resource-layout-duplicate", {
              name: node.name,
              clause,
              aggregate: entry.aggregate,
            }),
            { ...at, code: "loom.resource-layout-duplicate" },
          );
          continue;
        }
        seen.add(entry.aggregate);
        // An unresolved `for:` is the linker's error, not ours.
        if (!ctx) continue;
        const agg = aggregates.get(entry.aggregate);
        if (!agg) {
          accept(
            "error",
            diagMessage("loom.resource-layout-unknown-aggregate", {
              name: node.name,
              clause,
              aggregate: entry.aggregate,
              context: ctx.name,
              suggestion: nearestName(entry.aggregate, [...aggregates.keys()]),
            }),
            { ...at, code: "loom.resource-layout-unknown-aggregate" },
          );
          continue;
        }
        if (agg.persistedAs === "eventLog") {
          accept(
            "error",
            diagMessage("loom.resource-layout-on-event-sourced", {
              name: node.name,
              clause,
              aggregate: agg.name,
            }),
            { ...at, code: "loom.resource-layout-on-event-sourced" },
          );
          continue;
        }
        // An inheritance layout belongs to a hierarchy: an `abstract` base or an
        // `extends` subtype.
        if (clause === "inheritanceUsing" && !agg.isAbstract && !agg.superType) {
          accept(
            "error",
            diagMessage("loom.inheritance-modifier-misplaced", {
              inheritanceUsing: (entry as LayoutEntry).layout,
              name: agg.name,
            }),
            { ...at, code: "loom.inheritance-modifier-misplaced" },
          );
        }
      }
    }
  }
}
