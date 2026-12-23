// The storage layout of an aggregate as its `resource` binding declares it.
//
// `shape:` and `inheritanceUsing:` are written per aggregate on the
// `kind: state` binding of the aggregate's bounded context:
//
//   resource shop { for: Shopping, kind: state, use: pg,
//                   shape: { Cart: document }, inheritanceUsing: { Payment: ownTable } }
//
// A binding is a deployment member, so it may sit in any file of the project's
// import closure (a root-level `resource` folds into the one `system`).  This
// is the AST-level reader the macro layer and the AST validators share; the
// context is matched by identifier text, so it answers before linking as well
// as after.  The IR carries the same facts folded onto each aggregate by the
// lowerer.

import { type AstNode, AstUtils } from "langium";
import { composedFor } from "./composed-roots.js";
import type { Aggregate, LayoutEntry, Model, Resource, ShapeEntry } from "./generated/ast.js";
import { isBoundedContext, isModel, isResource, isSystem } from "./generated/ast.js";
import { menuValue } from "./validators/value-menus.js";

export type SavingShapeName = "relational" | "embedded" | "document";
export type InheritanceLayoutName = "sharedTable" | "ownTable";

/** What a binding declares for one aggregate. */
export interface DeclaredLayout {
  readonly shape?: SavingShapeName;
  readonly inheritanceUsing?: InheritanceLayoutName;
  /** The map entries the facts came from — the diagnostic targets. */
  readonly shapeEntry?: ShapeEntry;
  readonly layoutEntry?: LayoutEntry;
}

function resourcesIn(members: readonly AstNode[], out: Resource[]): void {
  for (const m of members) {
    if (isResource(m)) out.push(m);
    else if (isSystem(m)) resourcesIn(m.members, out);
  }
}

/** Every `resource` of the project's composed system that binds `contextName`
 *  with `kind: state` — the binding the layout maps live on. */
export function stateBindingsOf(root: Model, contextName: string): Resource[] {
  const all: Resource[] = [];
  resourcesIn(root.members, all);
  for (const other of composedFor(root)) resourcesIn(other.members, all);
  return all.filter((r) => r.kind === "state" && r.context?.$refText === contextName);
}

/** The layout `bindings` declare for the aggregate named `aggName`. */
function layoutFromBindings(bindings: readonly Resource[], aggName: string): DeclaredLayout {
  let shapeEntry: ShapeEntry | undefined;
  let layoutEntry: LayoutEntry | undefined;
  for (const b of bindings) {
    shapeEntry ??= b.shapes.find((e) => e.aggregate === aggName && menuValue(e, "shape"));
    layoutEntry ??= b.layouts.find((e) => e.aggregate === aggName && menuValue(e, "layout"));
  }
  return {
    ...(shapeEntry ? { shape: shapeEntry.shape as SavingShapeName, shapeEntry } : {}),
    ...(layoutEntry
      ? { inheritanceUsing: layoutEntry.layout as InheritanceLayoutName, layoutEntry }
      : {}),
  };
}

/** The layout of the aggregate named `aggName`: its binding entry, plus the one
 *  layout no entry can carry.  An event-sourced concrete of a `sharedTable`
 *  hierarchy is stored as a stream, which has no row to share with its base, so
 *  its layout is `ownTable` by derivation — a binding entry for an event-sourced
 *  aggregate is refused (`loom.resource-layout-on-event-sourced`). */
export function layoutOfAggregate(agg: Aggregate, bindings: readonly Resource[]): DeclaredLayout {
  const own = layoutFromBindings(bindings, agg.name);
  if (own.inheritanceUsing || agg.persistedAs !== "eventLog" || !agg.superType) return own;
  let root: Aggregate = agg;
  const seen = new Set<Aggregate>();
  while (root.superType?.ref && !seen.has(root)) {
    seen.add(root);
    root = root.superType.ref;
  }
  const rootLayout = layoutFromBindings(bindings, root.name).inheritanceUsing ?? "sharedTable";
  return rootLayout === "sharedTable" ? { ...own, inheritanceUsing: "ownTable" } : own;
}

/** The layout of `agg` (empty when no binding names it and none is derived). */
export function declaredLayoutOf(agg: Aggregate): DeclaredLayout {
  const ctx = AstUtils.getContainerOfType(agg, isBoundedContext);
  const root = AstUtils.findRootNode(agg);
  if (!ctx || !isModel(root)) return {};
  return layoutOfAggregate(agg, stateBindingsOf(root, ctx.name));
}

/** The saving shape the binding declares for `agg`, if any. */
export function declaredShapeOf(agg: Aggregate): SavingShapeName | undefined {
  return declaredLayoutOf(agg).shape;
}

/** The inheritance layout the binding declares for `agg`, if any. */
export function declaredInheritanceOf(agg: Aggregate): InheritanceLayoutName | undefined {
  return declaredLayoutOf(agg).inheritanceUsing;
}
